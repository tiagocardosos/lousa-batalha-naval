import {
  BATTLE_LIMITS,
  newEntityId,
  REJECTION_CODE,
  SCHEMA_VERSION,
  type BattleSnapshot,
  type BattleStatus,
  type ClientPayload,
  type PersistedRoute,
  type PersistedShip,
  type Position,
} from "@battle/shared";

/**
 * Regras do cenário, como funções puras sobre o snapshot.
 *
 * Esta camada não conhece Colyseus, `pg` nem HTTP. É o que permite testar as
 * regras sem Docker e sem banco, e é a fronteira que sustenta a evolução do
 * projeto: trocar transporte ou persistência não toca nada aqui.
 *
 * Cada função devolve um snapshot novo ou uma recusa tipada. Nada é mutado no
 * lugar — o chamador decide o que fazer com o resultado.
 */

export type RejectionCode = (typeof REJECTION_CODE)[keyof typeof REJECTION_CODE];

export interface CommandRejection {
  code: RejectionCode;
  message: string;
}

export type CommandResult =
  | { ok: true; snapshot: BattleSnapshot }
  | { ok: false; rejection: CommandRejection };

function reject(code: RejectionCode, message: string): CommandResult {
  return { ok: false, rejection: { code, message } };
}

function accept(snapshot: BattleSnapshot): CommandResult {
  return { ok: true, snapshot };
}

// ---------------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------------

export function findShip(snapshot: BattleSnapshot, shipId: string): PersistedShip | undefined {
  return snapshot.ships.find((ship) => ship.id === shipId);
}

export function findRouteByShip(
  snapshot: BattleSnapshot,
  shipId: string,
): PersistedRoute | undefined {
  return snapshot.routes.find((route) => route.shipId === shipId);
}

export function totalWaypoints(snapshot: BattleSnapshot): number {
  return snapshot.routes.reduce((total, route) => total + route.waypoints.length, 0);
}

function isWithinBoard(snapshot: BattleSnapshot, position: Position): boolean {
  return (
    position.x >= 0 &&
    position.y >= 0 &&
    position.x <= snapshot.board.width &&
    position.y <= snapshot.board.height
  );
}

const DEFAULT_SHIP_NAMES: Record<PersistedShip["kind"], string> = {
  carrier: "Porta-aviões",
  battleship: "Encouraçado",
  cruiser: "Cruzador",
  submarine: "Submarino",
  destroyer: "Destroier",
};

const SHIP_LENGTHS: Record<PersistedShip["kind"], number> = {
  carrier: 5,
  battleship: 4,
  cruiser: 3,
  submarine: 3,
  destroyer: 2,
};

// ---------------------------------------------------------------------------
// Comandos de navio
// ---------------------------------------------------------------------------

export function createShip(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"ship.create">,
): CommandResult {
  if (snapshot.ships.length >= BATTLE_LIMITS.maxShips) {
    return reject(
      REJECTION_CODE.limitExceeded,
      `a batalha já tem ${BATTLE_LIMITS.maxShips} navios`,
    );
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "posição fora do tabuleiro");
  }

  const ship: PersistedShip = {
    id: newEntityId(),
    kind: payload.kind,
    name: payload.name ?? DEFAULT_SHIP_NAMES[payload.kind],
    owner: payload.owner,
    position: { ...payload.position },
    rotation: payload.rotation,
    length: SHIP_LENGTHS[payload.kind],
  };

  return accept({ ...snapshot, ships: [...snapshot.ships, ship] });
}

export function deleteShip(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"ship.delete">,
): CommandResult {
  if (!findShip(snapshot, payload.shipId)) {
    return reject(REJECTION_CODE.unknownShip, `navio inexistente: ${payload.shipId}`);
  }

  // A rota pertence ao navio: excluir o navio sem a rota deixaria uma rota
  // órfã, que o schema do snapshot rejeita na próxima gravação.
  return accept({
    ...snapshot,
    ships: snapshot.ships.filter((ship) => ship.id !== payload.shipId),
    routes: snapshot.routes.filter((route) => route.shipId !== payload.shipId),
  });
}

/**
 * Commit de movimento: o único caminho pelo qual uma posição entra no snapshot
 * durável. O preview correspondente é transitório e nunca chega aqui.
 */
export function commitShipMove(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"ship.move.commit">,
): CommandResult {
  const ship = findShip(snapshot, payload.shipId);
  if (!ship) {
    return reject(REJECTION_CODE.unknownShip, `navio inexistente: ${payload.shipId}`);
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "posição fora do tabuleiro");
  }

  const moved: PersistedShip = {
    ...ship,
    position: { ...payload.position },
    rotation: payload.rotation,
  };

  return accept({
    ...snapshot,
    ships: snapshot.ships.map((current) => (current.id === ship.id ? moved : current)),
  });
}

// ---------------------------------------------------------------------------
// Comandos de rota
// ---------------------------------------------------------------------------

export function addWaypoint(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"route.waypoint.add">,
): CommandResult {
  if (!findShip(snapshot, payload.shipId)) {
    return reject(REJECTION_CODE.unknownShip, `navio inexistente: ${payload.shipId}`);
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "waypoint fora do tabuleiro");
  }

  if (totalWaypoints(snapshot) >= BATTLE_LIMITS.maxWaypointsPerBattle) {
    return reject(
      REJECTION_CODE.limitExceeded,
      `a batalha já tem ${BATTLE_LIMITS.maxWaypointsPerBattle} waypoints`,
    );
  }

  const existing = findRouteByShip(snapshot, payload.shipId);

  if (existing && existing.waypoints.length >= BATTLE_LIMITS.maxWaypointsPerRoute) {
    return reject(
      REJECTION_CODE.limitExceeded,
      `a rota já tem ${BATTLE_LIMITS.maxWaypointsPerRoute} waypoints`,
    );
  }

  const waypoint = { id: newEntityId(), position: { ...payload.position } };

  if (!existing) {
    const route: PersistedRoute = {
      id: newEntityId(),
      shipId: payload.shipId,
      waypoints: [waypoint],
    };
    return accept(withBumpedRoutesVersion({ ...snapshot, routes: [...snapshot.routes, route] }));
  }

  const waypoints = [...existing.waypoints];
  const index = payload.index ?? waypoints.length;
  waypoints.splice(Math.min(index, waypoints.length), 0, waypoint);

  return accept(
    withBumpedRoutesVersion({
      ...snapshot,
      routes: snapshot.routes.map((route) =>
        route.id === existing.id ? { ...route, waypoints } : route,
      ),
    }),
  );
}

export function clearRoute(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"route.clear">,
): CommandResult {
  if (!findShip(snapshot, payload.shipId)) {
    return reject(REJECTION_CODE.unknownShip, `navio inexistente: ${payload.shipId}`);
  }

  if (!findRouteByShip(snapshot, payload.shipId)) {
    return reject(REJECTION_CODE.unknownShip, `o navio não tem rota: ${payload.shipId}`);
  }

  return accept(
    withBumpedRoutesVersion({
      ...snapshot,
      routes: snapshot.routes.filter((route) => route.shipId !== payload.shipId),
    }),
  );
}

/**
 * `routesVersion` invalida animação em curso: se as rotas mudaram, o playback
 * que estava rodando não corresponde mais ao cenário.
 */
function withBumpedRoutesVersion(snapshot: BattleSnapshot): BattleSnapshot {
  if (!snapshot.playback) {
    return snapshot;
  }
  return {
    ...snapshot,
    playback: { ...snapshot.playback, routesVersion: snapshot.playback.routesVersion + 1 },
  };
}

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------

const DEFAULT_SPEED = 1;

export function startPlayback(snapshot: BattleSnapshot, nowMs: number): CommandResult {
  if (snapshot.routes.length === 0) {
    return reject(REJECTION_CODE.playbackLocked, "não há rotas para executar");
  }

  const previous = snapshot.playback;

  return accept({
    ...snapshot,
    playback: {
      mode: "playing",
      startedAtServerMs: nowMs,
      pausedElapsedMs: previous?.pausedElapsedMs ?? 0,
      speed: previous?.speed ?? DEFAULT_SPEED,
      routesVersion: previous?.routesVersion ?? 0,
    },
  });
}

export function pausePlayback(snapshot: BattleSnapshot, nowMs: number): CommandResult {
  const playback = snapshot.playback;
  if (!playback || playback.mode !== "playing") {
    return reject(REJECTION_CODE.playbackLocked, "a execução não está em andamento");
  }

  const decorrido =
    (playback.pausedElapsedMs ?? 0) +
    Math.max(0, nowMs - (playback.startedAtServerMs ?? nowMs)) * playback.speed;

  return accept({
    ...snapshot,
    playback: {
      ...playback,
      mode: "paused",
      pausedElapsedMs: Math.round(decorrido),
      startedAtServerMs: undefined,
    },
  });
}

export function resetPlayback(snapshot: BattleSnapshot): CommandResult {
  if (!snapshot.playback) {
    return reject(REJECTION_CODE.playbackLocked, "não há execução a reiniciar");
  }

  return accept({
    ...snapshot,
    playback: {
      ...snapshot.playback,
      mode: "editing",
      startedAtServerMs: undefined,
      pausedElapsedMs: 0,
    },
  });
}

/**
 * Normaliza o playback ao restaurar um cenário (PRD 13.2).
 *
 * Uma batalha que estava em `playing` volta como `paused`: continuar a animação
 * com base no tempo decorrido durante a indisponibilidade produziria posições
 * que ninguém observou, e a ambiguidade não vale o custo.
 */
export function pauseIfWasPlaying(snapshot: BattleSnapshot): {
  snapshot: BattleSnapshot;
  wasPlaying: boolean;
} {
  const playback = snapshot.playback;
  if (!playback || playback.mode !== "playing") {
    return { snapshot, wasPlaying: false };
  }

  return {
    snapshot: {
      ...snapshot,
      playback: { ...playback, mode: "paused", startedAtServerMs: undefined },
    },
    wasPlaying: true,
  };
}

/**
 * Status durável da batalha, derivado do playback (PRD 7.1).
 *
 * `editing` e playback ausente colapsam em `draft`: a coluna `status` descreve
 * a situação da batalha, e "em edição" e "nunca executada" são a mesma coisa
 * para quem lê a lista de batalhas.
 */
export function deriveStatus(snapshot: BattleSnapshot): BattleStatus {
  const playback = snapshot.playback;
  if (!playback || playback.mode === "editing") {
    return "draft";
  }
  return playback.mode;
}

export const SNAPSHOT_SCHEMA_VERSION = SCHEMA_VERSION;
