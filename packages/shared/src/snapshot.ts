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
 */
export const SCHEMA_VERSION = 1;

/** Limites explícitos de tamanho de cenário (PRD 24, RNF-05). */
export const BATTLE_LIMITS = {
  maxShips: 100,
  maxWaypointsPerBattle: 1000,
  maxWaypointsPerRoute: 200,
  maxTitleLength: 120,
  minBoardSize: 4,
  maxBoardSize: 200,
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
    playback: null,
  };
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

  // Versão 1 é a inicial: nada a migrar. Passos futuros entram aqui, em ordem.
  return battleSnapshotSchema.parse(raw);
}
