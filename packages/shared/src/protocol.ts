import { z } from "zod";
import { entityIdSchema } from "./ids.js";
import {
  annotationToneSchema,
  BATTLE_LIMITS,
  capLabelSchema,
  playbackModeSchema,
  positionSchema,
  shipKindSchema,
  shipOwnerSchema,
} from "./snapshot.js";

/**
 * Protocolo de mensagens da BattleRoom.
 *
 * O estado do cenário chega ao cliente por sincronização de Schema do Colyseus,
 * não por mensagem. Estas mensagens são apenas comandos (cliente -> sala) e
 * avisos (sala -> cliente).
 *
 * Toda mensagem recebida é validada por estes schemas antes de tocar o estado
 * (RNF-07: nunca confiar em posição ou identificador vindo do cliente).
 */

// ---------------------------------------------------------------------------
// Cliente -> sala
// ---------------------------------------------------------------------------

export const CLIENT_MESSAGE = {
  shipCreate: "ship.create",
  shipDelete: "ship.delete",
  /** Transitório: alimenta o preview colaborativo do arraste, nunca persiste. */
  shipMovePreview: "ship.move.preview",
  /** Commit: encerra o arraste e marca o snapshot como sujo (PRD 12.2). */
  shipMoveCommit: "ship.move.commit",
  waypointAdd: "route.waypoint.add",
  waypointUpdate: "route.waypoint.update",
  waypointDelete: "route.waypoint.delete",
  routeClear: "route.clear",
  boardResize: "board.resize",

  capCreate: "cap.create",
  /** Transitório: arraste do CAP em curso. */
  capMovePreview: "cap.move.preview",
  capMoveCommit: "cap.move.commit",
  /** Letra, raio, dono inicial e tempo de conquista. */
  capUpdate: "cap.update",
  capDelete: "cap.delete",

  annotationCreate: "annotation.create",
  /** Transitório: arraste da anotação em curso. */
  annotationMovePreview: "annotation.move.preview",
  annotationMoveCommit: "annotation.move.commit",
  annotationUpdate: "annotation.update",
  annotationDelete: "annotation.delete",

  playbackPlay: "playback.play",
  playbackPause: "playback.pause",
  playbackReset: "playback.reset",
  playbackSpeed: "playback.speed",
  /** Transitório: presença. */
  cursorMove: "cursor.move",
  /**
   * Transitório: presença.
   *
   * Carrega só navio de propósito. Selecionar um CAP ou anotação envia `null` —
   * a presença que interessa aos outros participantes é "quem está mexendo em
   * qual navio", e generalizar a mensagem sem essa demanda seria churn.
   */
  selectionChange: "selection.change",
} as const;

export type ClientMessageName = (typeof CLIENT_MESSAGE)[keyof typeof CLIENT_MESSAGE];

const rotationSchema = z.number().min(0).lt(360);

export const clientPayloadSchemas = {
  [CLIENT_MESSAGE.shipCreate]: z.object({
    kind: shipKindSchema,
    name: z.string().min(1).max(60).optional(),
    owner: shipOwnerSchema,
    position: positionSchema,
    rotation: rotationSchema,
  }),
  [CLIENT_MESSAGE.shipDelete]: z.object({
    shipId: entityIdSchema,
  }),
  [CLIENT_MESSAGE.shipMovePreview]: z.object({
    shipId: entityIdSchema,
    position: positionSchema,
    rotation: rotationSchema,
  }),
  [CLIENT_MESSAGE.shipMoveCommit]: z.object({
    shipId: entityIdSchema,
    position: positionSchema,
    rotation: rotationSchema,
  }),
  [CLIENT_MESSAGE.waypointAdd]: z.object({
    shipId: entityIdSchema,
    position: positionSchema,
    /** Ausente insere no fim da rota. */
    index: z.number().int().nonnegative().max(BATTLE_LIMITS.maxWaypointsPerRoute).optional(),
  }),
  [CLIENT_MESSAGE.waypointUpdate]: z.object({
    shipId: entityIdSchema,
    waypointId: entityIdSchema,
    position: positionSchema,
  }),
  [CLIENT_MESSAGE.waypointDelete]: z.object({
    shipId: entityIdSchema,
    waypointId: entityIdSchema,
  }),
  [CLIENT_MESSAGE.routeClear]: z.object({
    shipId: entityIdSchema,
  }),
  [CLIENT_MESSAGE.boardResize]: z.object({
    width: z.number().int().min(BATTLE_LIMITS.minBoardSize).max(BATTLE_LIMITS.maxBoardSize),
    height: z.number().int().min(BATTLE_LIMITS.minBoardSize).max(BATTLE_LIMITS.maxBoardSize),
  }),
  [CLIENT_MESSAGE.capCreate]: z.object({
    position: positionSchema,
    radius: z
      .number()
      .min(BATTLE_LIMITS.minCapRadius)
      .max(BATTLE_LIMITS.maxCapRadius)
      .optional(),
    owner: shipOwnerSchema.optional(),
    captureSeconds: z.number().int().positive().max(BATTLE_LIMITS.maxCaptureSeconds).optional(),
  }),
  [CLIENT_MESSAGE.capMovePreview]: z.object({
    capId: entityIdSchema,
    position: positionSchema,
  }),
  [CLIENT_MESSAGE.capMoveCommit]: z.object({
    capId: entityIdSchema,
    position: positionSchema,
  }),
  [CLIENT_MESSAGE.capUpdate]: z.object({
    capId: entityIdSchema,
    label: capLabelSchema.optional(),
    radius: z
      .number()
      .min(BATTLE_LIMITS.minCapRadius)
      .max(BATTLE_LIMITS.maxCapRadius)
      .optional(),
    owner: shipOwnerSchema.optional(),
    captureSeconds: z.number().int().positive().max(BATTLE_LIMITS.maxCaptureSeconds).optional(),
  }),
  [CLIENT_MESSAGE.capDelete]: z.object({
    capId: entityIdSchema,
  }),

  [CLIENT_MESSAGE.annotationCreate]: z.object({
    position: positionSchema,
    text: z.string().min(1).max(BATTLE_LIMITS.maxAnnotationLength),
    tone: annotationToneSchema.optional(),
  }),
  [CLIENT_MESSAGE.annotationMovePreview]: z.object({
    annotationId: entityIdSchema,
    position: positionSchema,
  }),
  [CLIENT_MESSAGE.annotationMoveCommit]: z.object({
    annotationId: entityIdSchema,
    position: positionSchema,
  }),
  [CLIENT_MESSAGE.annotationUpdate]: z.object({
    annotationId: entityIdSchema,
    text: z.string().min(1).max(BATTLE_LIMITS.maxAnnotationLength).optional(),
    tone: annotationToneSchema.optional(),
  }),
  [CLIENT_MESSAGE.annotationDelete]: z.object({
    annotationId: entityIdSchema,
  }),

  [CLIENT_MESSAGE.playbackPlay]: z.object({}),
  [CLIENT_MESSAGE.playbackPause]: z.object({}),
  [CLIENT_MESSAGE.playbackReset]: z.object({}),
  [CLIENT_MESSAGE.playbackSpeed]: z.object({
    speed: z.number().positive().max(16),
  }),
  [CLIENT_MESSAGE.cursorMove]: z.object({
    position: positionSchema,
  }),
  [CLIENT_MESSAGE.selectionChange]: z.object({
    shipId: entityIdSchema.nullable(),
  }),
} as const satisfies Record<ClientMessageName, z.ZodType>;

export type ClientPayload<TName extends ClientMessageName> = z.infer<
  (typeof clientPayloadSchemas)[TName]
>;

/**
 * Comandos que produzem apenas estado transitório: são difundidos aos outros
 * participantes e descartados, sem marcar o snapshot como sujo.
 *
 * Consequência prática: se um comando está aqui, ele nunca pode chamar o
 * agendador de persistência. Ver RF-08 e RF-09.
 */
export const TRANSIENT_MESSAGES: ReadonlySet<ClientMessageName> = new Set([
  CLIENT_MESSAGE.shipMovePreview,
  CLIENT_MESSAGE.capMovePreview,
  CLIENT_MESSAGE.annotationMovePreview,
  CLIENT_MESSAGE.cursorMove,
  CLIENT_MESSAGE.selectionChange,
]);

/** Comandos que alteram o cenário durável e exigem persistência (PRD 12.1). */
export function isPersistingMessage(name: ClientMessageName): boolean {
  return !TRANSIENT_MESSAGES.has(name);
}

// ---------------------------------------------------------------------------
// Sala -> cliente
// ---------------------------------------------------------------------------

export const SERVER_MESSAGE = {
  /** Comando rejeitado: validação, limite ou estado incompatível. */
  commandRejected: "command.rejected",
  /** Situação da persistência, para o indicador de salvamento (PRD 25). */
  persistenceStatus: "persistence.status",
  /** Aviso informativo, como a pausa forçada após restauração (PRD 13.2). */
  notice: "notice",
} as const;

export type ServerMessageName = (typeof SERVER_MESSAGE)[keyof typeof SERVER_MESSAGE];

export const NOTICE_CODE = {
  /** "A execução foi pausada após a restauração do cenário" (PRD 13.2). */
  playbackPausedAfterRestore: "playback.paused_after_restore",
  snapshotRestored: "snapshot.restored",
} as const;

export const REJECTION_CODE = {
  invalidPayload: "invalid_payload",
  unknownShip: "unknown_ship",
  unknownWaypoint: "unknown_waypoint",
  unknownCap: "unknown_cap",
  unknownAnnotation: "unknown_annotation",
  /** Rótulo de CAP já usado, ou alfabeto esgotado. */
  labelUnavailable: "label_unavailable",
  limitExceeded: "limit_exceeded",
  outOfBoard: "out_of_board",
  playbackLocked: "playback_locked",
  roomClosing: "room_closing",
} as const;

export const serverPayloadSchemas = {
  [SERVER_MESSAGE.commandRejected]: z.object({
    command: z.string(),
    code: z.enum(Object.values(REJECTION_CODE) as [string, ...string[]]),
    message: z.string(),
  }),
  [SERVER_MESSAGE.persistenceStatus]: z.object({
    dirty: z.boolean(),
    lastSavedVersion: z.number().int().nonnegative(),
    lastSavedAt: z.string().nullable(),
    error: z.string().nullable(),
  }),
  [SERVER_MESSAGE.notice]: z.object({
    code: z.enum(Object.values(NOTICE_CODE) as [string, ...string[]]),
    message: z.string(),
    playbackMode: playbackModeSchema.optional(),
  }),
} as const satisfies Record<ServerMessageName, z.ZodType>;

export type ServerPayload<TName extends ServerMessageName> = z.infer<
  (typeof serverPayloadSchemas)[TName]
>;

// ---------------------------------------------------------------------------
// Entrada na sala
// ---------------------------------------------------------------------------

/**
 * Opções aceitas no join. A sala confia no `battleId` recebido aqui apenas
 * depois de validar o formato; a existência da batalha é responsabilidade do
 * coordenador, que roda antes de reservar o assento (PRD 15).
 */
export const joinOptionsSchema = z.object({
  battleId: z.string(),
  nickname: z.string().min(1).max(40).optional(),
});
export type JoinOptions = z.infer<typeof joinOptionsSchema>;

/** Nome de registro da sala no matchmaker do Colyseus. */
export const BATTLE_ROOM_NAME = "battle_room";
