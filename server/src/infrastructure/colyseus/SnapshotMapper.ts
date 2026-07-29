import type {
  BattleSnapshot,
  PersistedAnnotation,
  PersistedCap,
  PersistedRoute,
  PersistedShip,
} from "@battle/shared";
import { ArraySchema } from "@colyseus/schema";
import {
  AnnotationState,
  CapState,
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

function toCapState(cap: PersistedCap): CapState {
  const state = new CapState();
  state.id = cap.id;
  state.label = cap.label;
  state.x = cap.position.x;
  state.y = cap.position.y;
  state.radius = cap.radius;
  state.owner = cap.owner;
  state.captureSeconds = cap.captureSeconds;
  return state;
}

function toAnnotationState(annotation: PersistedAnnotation): AnnotationState {
  const state = new AnnotationState();
  state.id = annotation.id;
  state.text = annotation.text;
  state.x = annotation.position.x;
  state.y = annotation.position.y;
  state.tone = annotation.tone;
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

  state.caps.clear();
  for (const cap of snapshot.caps) {
    state.caps.set(cap.id, toCapState(cap));
  }

  state.annotations.clear();
  for (const annotation of snapshot.annotations) {
    state.annotations.set(annotation.id, toAnnotationState(annotation));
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

export function syncCap(state: BattleState, cap: PersistedCap): void {
  const existing = state.caps.get(cap.id);
  if (!existing) {
    state.caps.set(cap.id, toCapState(cap));
    return;
  }

  existing.label = cap.label;
  existing.x = cap.position.x;
  existing.y = cap.position.y;
  existing.radius = cap.radius;
  existing.owner = cap.owner;
  existing.captureSeconds = cap.captureSeconds;
}

export function removeCap(state: BattleState, capId: string): void {
  state.caps.delete(capId);
  state.elementPreviews.delete(capId);
}

export function syncAnnotation(state: BattleState, annotation: PersistedAnnotation): void {
  const existing = state.annotations.get(annotation.id);
  if (!existing) {
    state.annotations.set(annotation.id, toAnnotationState(annotation));
    return;
  }

  existing.text = annotation.text;
  existing.x = annotation.position.x;
  existing.y = annotation.position.y;
  existing.tone = annotation.tone;
}

export function removeAnnotation(state: BattleState, annotationId: string): void {
  state.annotations.delete(annotationId);
  state.elementPreviews.delete(annotationId);
}

export function syncPlayback(state: BattleState, snapshot: BattleSnapshot): void {
  state.playbackMode = snapshot.playback?.mode ?? "editing";
  state.playbackSpeed = snapshot.playback?.speed ?? 1;
  state.routesVersion = snapshot.playback?.routesVersion ?? 0;
}
