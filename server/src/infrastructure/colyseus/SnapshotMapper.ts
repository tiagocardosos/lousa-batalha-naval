import type { BattleSnapshot, PersistedRoute, PersistedShip } from "@battle/shared";
import { ArraySchema } from "@colyseus/schema";
import {
  RouteState,
  ShipState,
  WaypointState,
  type BattleState,
} from "./BattleState.js";

/**
 * Conversão bidirecional entre snapshot durável e estado sincronizado.
 *
 * A conversão é de mão única, e isso é uma decisão: a Room guarda o snapshot
 * como autoridade e projeta daqui para o estado. Ver a nota "Por que não existe
 * `toSnapshot`" mais abaixo.
 *
 * Campos transitórios do estado (participantes, previews, seleção) não têm
 * contrapartida no snapshot e nunca são lidos por este módulo (RF-09).
 */

function toShipState(ship: PersistedShip): ShipState {
  const state = new ShipState();
  state.id = ship.id;
  state.kind = ship.kind;
  state.name = ship.name;
  state.owner = ship.owner;
  state.x = ship.position.x;
  state.y = ship.position.y;
  state.rotation = ship.rotation;
  state.length = ship.length;
  return state;
}

function toRouteState(route: PersistedRoute): RouteState {
  const state = new RouteState();
  state.id = route.id;
  state.shipId = route.shipId;
  state.waypoints = new ArraySchema<WaypointState>();
  for (const waypoint of route.waypoints) {
    const waypointState = new WaypointState();
    waypointState.id = waypoint.id;
    waypointState.x = waypoint.position.x;
    waypointState.y = waypoint.position.y;
    state.waypoints.push(waypointState);
  }
  return state;
}

/** Reconstrói o estado sincronizado a partir do snapshot, no `onCreate`. */
export function applySnapshot(state: BattleState, snapshot: BattleSnapshot): void {
  state.boardWidth = snapshot.board.width;
  state.boardHeight = snapshot.board.height;

  state.ships.clear();
  for (const ship of snapshot.ships) {
    state.ships.set(ship.id, toShipState(ship));
  }

  state.routes.clear();
  for (const route of snapshot.routes) {
    state.routes.set(route.id, toRouteState(route));
  }

  state.playbackMode = snapshot.playback?.mode ?? "editing";
  state.playbackSpeed = snapshot.playback?.speed ?? 1;
  state.routesVersion = snapshot.playback?.routesVersion ?? 0;

  // Campos transitórios não são tocados: participantes já conectados durante uma
  // restauração não devem desaparecer da lista.
}

// ---------------------------------------------------------------------------
// Por que não existe `toSnapshot`
// ---------------------------------------------------------------------------
//
// A Room guarda o snapshot como **autoridade única** e usa o estado apenas como
// projeção para sincronização. A persistência grava o snapshot direto.
//
// A alternativa — reprojetar o estado de volta em snapshot na hora de gravar —
// exigiria que o estado carregasse todo campo durável, inclusive
// `startedAtServerMs` e `pausedElapsedMs`, que nenhum cliente precisa receber.
// Duas autoridades para o mesmo dado é como se perde um campo em silêncio ao
// evoluir o modelo: a projeção esquece de copiá-lo e a próxima gravação o apaga.

// ---------------------------------------------------------------------------
// Sincronização incremental
// ---------------------------------------------------------------------------
//
// Após um comando aceito, o handler aplica a mutação correspondente ao estado em
// vez de reprojetar tudo. Mantém os patches do Colyseus pequenos e torna
// explícito o que cada comando altera.

export function syncShip(state: BattleState, ship: PersistedShip): void {
  const existing = state.ships.get(ship.id);
  if (!existing) {
    state.ships.set(ship.id, toShipState(ship));
    return;
  }

  existing.x = ship.position.x;
  existing.y = ship.position.y;
  existing.rotation = ship.rotation;
  existing.name = ship.name;
  existing.owner = ship.owner;
}

export function removeShip(state: BattleState, shipId: string): void {
  state.ships.delete(shipId);

  // A rota pertence ao navio: deixá-la para trás produziria rota órfã, que o
  // schema do snapshot rejeita na próxima gravação.
  const orphans: string[] = [];
  state.routes.forEach((route, key) => {
    if (route.shipId === shipId) {
      orphans.push(key);
    }
  });
  for (const key of orphans) {
    state.routes.delete(key);
  }
}

/** Reprojeta as rotas de um navio. Rotas são pequenas; substituir é mais simples que diferenciar. */
export function syncRoutesForShip(
  state: BattleState,
  shipId: string,
  snapshot: BattleSnapshot,
): void {
  const stale: string[] = [];
  state.routes.forEach((route, key) => {
    if (route.shipId === shipId) {
      stale.push(key);
    }
  });
  for (const key of stale) {
    state.routes.delete(key);
  }

  for (const route of snapshot.routes) {
    if (route.shipId === shipId) {
      state.routes.set(route.id, toRouteState(route));
    }
  }

  state.routesVersion = snapshot.playback?.routesVersion ?? state.routesVersion;
}

export function syncPlayback(state: BattleState, snapshot: BattleSnapshot): void {
  state.playbackMode = snapshot.playback?.mode ?? "editing";
  state.playbackSpeed = snapshot.playback?.speed ?? 1;
  state.routesVersion = snapshot.playback?.routesVersion ?? 0;
}
