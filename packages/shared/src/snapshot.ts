import { z } from "zod";
import { entityIdSchema } from "./ids.js";

/**
 * Contrato durável da batalha (PRD 8.2 e 8.3).
 *
 * Este arquivo é a única definição do snapshot; servidor e frontend importam daqui.
 * Os tipos são inferidos dos schemas zod de propósito: validação e tipagem não
 * podem divergir.
 *
 * Regra que atravessa todo o projeto: só entra aqui o que é durável. Cursor,
 * seleção, zoom, preview de arraste, soft lock e estado de conexão são
 * transitórios e vivem apenas no estado da Room (RF-09, PRD 8.3).
 */

/**
 * Versão do formato do snapshot. Incremente ao mudar a forma dos dados
 * persistidos e adicione o passo correspondente em `migrateSnapshot`.
 *
 * Histórico:
 * - 1: tabuleiro, navios, rotas e playback.
 * - 2: acrescenta `caps` (áreas de conquista) e `annotations` (rótulos livres).
 */
export const SCHEMA_VERSION = 2;

/** Limites explícitos de tamanho de cenário (PRD 24, RNF-05). */
export const BATTLE_LIMITS = {
  maxShips: 100,
  maxWaypointsPerBattle: 1000,
  maxWaypointsPerRoute: 200,
  maxTitleLength: 120,
  minBoardSize: 4,
  maxBoardSize: 200,
  maxCaps: 8,
  minCapRadius: 0.5,
  maxCapRadius: 6,
  defaultCapRadius: 2,
  /** Tempo de permanência para conquistar, em segundos. */
  defaultCaptureSeconds: 60,
  maxCaptureSeconds: 600,
  maxAnnotations: 40,
  maxAnnotationLength: 40,
} as const;

export const battleStatusSchema = z.enum(["draft", "playing", "paused", "finished"]);
export type BattleStatus = z.infer<typeof battleStatusSchema>;

export const shipOwnerSchema = z.enum(["blue", "red", "neutral"]);
export type ShipOwner = z.infer<typeof shipOwnerSchema>;

export const shipKindSchema = z.enum([
  "carrier",
  "battleship",
  "cruiser",
  "submarine",
  "destroyer",
]);
export type ShipKind = z.infer<typeof shipKindSchema>;

/**
 * Posição lógica no tabuleiro, não pixel de tela. O zoom e o viewport de cada
 * participante são locais e não persistidos.
 */
export const positionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type Position = z.infer<typeof positionSchema>;

export const persistedShipSchema = z.object({
  id: entityIdSchema,
  kind: shipKindSchema,
  name: z.string().min(1).max(60),
  /** Proprietário lógico (PRD 8.3). Não é usuário nem sessão. */
  owner: shipOwnerSchema,
  position: positionSchema,
  /** Proa em graus, 0 = norte, sentido horário. */
  rotation: z.number().min(0).lt(360),
  /** Comprimento em células do tabuleiro. */
  length: z.number().int().min(1).max(6),
});
export type PersistedShip = z.infer<typeof persistedShipSchema>;

export const persistedWaypointSchema = z.object({
  id: entityIdSchema,
  position: positionSchema,
});
export type PersistedWaypoint = z.infer<typeof persistedWaypointSchema>;

export const persistedRouteSchema = z.object({
  id: entityIdSchema,
  shipId: entityIdSchema,
  waypoints: z.array(persistedWaypointSchema).max(BATTLE_LIMITS.maxWaypointsPerRoute),
});
export type PersistedRoute = z.infer<typeof persistedRouteSchema>;

// ---------------------------------------------------------------------------
// Áreas de conquista (CAP)
// ---------------------------------------------------------------------------

/**
 * Área de conquista, o "CAP" do jogo: um círculo identificado por letra que
 * passa a pertencer ao time que permanecer dentro dele pelo tempo configurado.
 *
 * Só o estado **inicial** é durável. O dono corrente durante a execução, o
 * progresso de captura e a disputa são derivados da rota mais o tempo decorrido,
 * exatamente como a posição do navio. Ver `capture.ts` e
 * docs/adr/0006-conquista-derivada.md.
 */
export const capLabelSchema = z
  .string()
  .regex(/^[A-Z]$/, "o rótulo do CAP deve ser uma única letra maiúscula");

export const persistedCapSchema = z.object({
  id: entityIdSchema,
  /** Letra exibida no centro, única na batalha. */
  label: capLabelSchema,
  position: positionSchema,
  radius: z.number().min(BATTLE_LIMITS.minCapRadius).max(BATTLE_LIMITS.maxCapRadius),
  /** Dono no instante zero do cenário. */
  owner: shipOwnerSchema,
  /** Permanência necessária para conquistar, em segundos. */
  captureSeconds: z.number().int().positive().max(BATTLE_LIMITS.maxCaptureSeconds),
});
export type PersistedCap = z.infer<typeof persistedCapSchema>;

// ---------------------------------------------------------------------------
// Anotações
// ---------------------------------------------------------------------------

/** Ênfase visual da anotação. Não carrega semântica de domínio. */
export const annotationToneSchema = z.enum(["neutral", "blue", "red", "warning"]);
export type AnnotationTone = z.infer<typeof annotationToneSchema>;

/** Rótulo de texto livre posicionado no tabuleiro, como "DPM CAs" ou "RADAR". */
export const persistedAnnotationSchema = z.object({
  id: entityIdSchema,
  text: z.string().min(1).max(BATTLE_LIMITS.maxAnnotationLength),
  position: positionSchema,
  tone: annotationToneSchema,
});
export type PersistedAnnotation = z.infer<typeof persistedAnnotationSchema>;

export const playbackModeSchema = z.enum(["editing", "playing", "paused", "finished"]);
export type PlaybackMode = z.infer<typeof playbackModeSchema>;

/** PRD 13.1. */
export const persistedPlaybackSchema = z.object({
  mode: playbackModeSchema,
  startedAtServerMs: z.number().int().nonnegative().optional(),
  pausedElapsedMs: z.number().int().nonnegative().optional(),
  speed: z.number().positive().max(16),
  /** Invalida animações em curso quando as rotas mudam. */
  routesVersion: z.number().int().nonnegative(),
});
export type PersistedPlayback = z.infer<typeof persistedPlaybackSchema>;

export const boardSchema = z.object({
  width: z.number().int().min(BATTLE_LIMITS.minBoardSize).max(BATTLE_LIMITS.maxBoardSize),
  height: z.number().int().min(BATTLE_LIMITS.minBoardSize).max(BATTLE_LIMITS.maxBoardSize),
});
export type Board = z.infer<typeof boardSchema>;

/** PRD 8.2. */
export const battleSnapshotSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    board: boardSchema,
    ships: z.array(persistedShipSchema).max(BATTLE_LIMITS.maxShips),
    routes: z.array(persistedRouteSchema),
    caps: z.array(persistedCapSchema).max(BATTLE_LIMITS.maxCaps),
    annotations: z.array(persistedAnnotationSchema).max(BATTLE_LIMITS.maxAnnotations),
    playback: persistedPlaybackSchema.nullable(),
  })
  .superRefine((snapshot, ctx) => {
    const totalWaypoints = snapshot.routes.reduce((sum, route) => sum + route.waypoints.length, 0);
    if (totalWaypoints > BATTLE_LIMITS.maxWaypointsPerBattle) {
      ctx.addIssue({
        code: "custom",
        path: ["routes"],
        message: `a batalha excede ${BATTLE_LIMITS.maxWaypointsPerBattle} waypoints`,
      });
    }

    const shipIds = new Set(snapshot.ships.map((ship) => ship.id));
    for (const [index, route] of snapshot.routes.entries()) {
      if (!shipIds.has(route.shipId)) {
        ctx.addIssue({
          code: "custom",
          path: ["routes", index, "shipId"],
          message: `rota referencia navio inexistente: ${route.shipId}`,
        });
      }
    }

    // A letra identifica o CAP para quem lê o cenário: duas iguais tornariam o
    // diagrama ambíguo justamente no elemento que organiza a leitura.
    const labels = new Set<string>();
    for (const [index, cap] of snapshot.caps.entries()) {
      if (labels.has(cap.label)) {
        ctx.addIssue({
          code: "custom",
          path: ["caps", index, "label"],
          message: `rótulo de CAP repetido: ${cap.label}`,
        });
      }
      labels.add(cap.label);
    }
  });
export type BattleSnapshot = z.infer<typeof battleSnapshotSchema>;

/** Metadados persistidos da batalha (PRD 7.1). O snapshot fica em coluna JSONB separada. */
export const battleRecordSchema = z.object({
  battleId: z.string(),
  title: z.string().max(BATTLE_LIMITS.maxTitleLength),
  status: battleStatusSchema,
  version: z.number().int().nonnegative(),
  snapshot: battleSnapshotSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BattleRecord = z.infer<typeof battleRecordSchema>;

export const DEFAULT_BOARD: Board = { width: 20, height: 20 };

/**
 * Snapshot inicial gravado na criação da batalha (PRD 10.1, passo 4).
 * `playback` nasce nulo: uma batalha em `draft` nunca esteve em execução.
 */
export function createEmptySnapshot(board: Board = DEFAULT_BOARD): BattleSnapshot {
  return {
    schemaVersion: SCHEMA_VERSION,
    board: { ...board },
    ships: [],
    routes: [],
    caps: [],
    annotations: [],
    playback: null,
  };
}

/**
 * Próxima letra livre para um CAP novo.
 *
 * Reaproveita letras liberadas por exclusão em vez de continuar do fim: um
 * cenário com CAPs A, C e D deve receber B, não E.
 */
export function nextCapLabel(caps: readonly PersistedCap[]): string | null {
  const usadas = new Set(caps.map((cap) => cap.label));
  for (let codigo = 65; codigo <= 90; codigo += 1) {
    const letra = String.fromCharCode(codigo);
    if (!usadas.has(letra)) {
      return letra;
    }
  }
  return null;
}

/**
 * Normaliza um snapshot lido do banco para a versão corrente do formato.
 *
 * Mitiga o risco "snapshot incompatível após mudança de schema" (PRD 24):
 * ao subir `SCHEMA_VERSION`, acrescente um passo aqui em vez de falhar a
 * restauração. Lança se a versão for do futuro — um snapshot gravado por um
 * servidor mais novo não pode ser interpretado por um mais velho.
 */
export function migrateSnapshot(raw: unknown): BattleSnapshot {
  const versioned = z.object({ schemaVersion: z.number().int().positive() }).safeParse(raw);
  if (!versioned.success) {
    throw new Error("snapshot sem schemaVersion legível");
  }

  const { schemaVersion } = versioned.data;
  if (schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      `snapshot na versão ${schemaVersion} é mais novo que a suportada (${SCHEMA_VERSION})`,
    );
  }

  // Passos aplicados em ordem. Nenhum é removido ao subir a versão: existem
  // batalhas gravadas em cada uma delas.
  let candidato = raw as Record<string, unknown>;

  if (schemaVersion < 2) {
    // v1 -> v2: CAPs e anotações passam a existir. Um cenário antigo simplesmente
    // não tem nenhum, e assumir listas vazias preserva o que já estava lá.
    candidato = { ...candidato, caps: [], annotations: [], schemaVersion: 2 };
  }

  return battleSnapshotSchema.parse(candidato);
}
