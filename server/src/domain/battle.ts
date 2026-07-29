import {
  BATTLE_LIMITS,
  newEntityId,
  nextCapLabel,
  pathDurationMs,
  REJECTION_CODE,
  routePath,
  SCHEMA_VERSION,
  type BattleSnapshot,
  type BattleStatus,
  type ClientPayload,
  type PersistedAnnotation,
  type PersistedCap,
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

export function updateWaypoint(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"route.waypoint.update">,
): CommandResult {
  const route = findRouteByShip(snapshot, payload.shipId);
  if (!route) {
    return reject(REJECTION_CODE.unknownShip, `o navio não tem rota: ${payload.shipId}`);
  }

  if (!route.waypoints.some((waypoint) => waypoint.id === payload.waypointId)) {
    return reject(REJECTION_CODE.unknownWaypoint, `waypoint inexistente: ${payload.waypointId}`);
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "waypoint fora do tabuleiro");
  }

  return accept(
    withBumpedRoutesVersion({
      ...snapshot,
      routes: snapshot.routes.map((current) =>
        current.id !== route.id
          ? current
          : {
              ...current,
              waypoints: current.waypoints.map((waypoint) =>
                waypoint.id === payload.waypointId
                  ? { ...waypoint, position: { ...payload.position } }
                  : waypoint,
              ),
            },
      ),
    }),
  );
}

export function deleteWaypoint(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"route.waypoint.delete">,
): CommandResult {
  const route = findRouteByShip(snapshot, payload.shipId);
  if (!route) {
    return reject(REJECTION_CODE.unknownShip, `o navio não tem rota: ${payload.shipId}`);
  }

  if (!route.waypoints.some((waypoint) => waypoint.id === payload.waypointId)) {
    return reject(REJECTION_CODE.unknownWaypoint, `waypoint inexistente: ${payload.waypointId}`);
  }

  const restantes = route.waypoints.filter((waypoint) => waypoint.id !== payload.waypointId);

  // Rota sem waypoint nenhum não tem significado: desaparece junto.
  const routes = restantes.length === 0
    ? snapshot.routes.filter((current) => current.id !== route.id)
    : snapshot.routes.map((current) =>
        current.id === route.id ? { ...current, waypoints: restantes } : current,
      );

  return accept(withBumpedRoutesVersion({ ...snapshot, routes }));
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
// Áreas de conquista (CAP)
// ---------------------------------------------------------------------------

export function findCap(snapshot: BattleSnapshot, capId: string): PersistedCap | undefined {
  return snapshot.caps.find((cap) => cap.id === capId);
}

export function createCap(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"cap.create">,
): CommandResult {
  if (snapshot.caps.length >= BATTLE_LIMITS.maxCaps) {
    return reject(REJECTION_CODE.limitExceeded, `a batalha já tem ${BATTLE_LIMITS.maxCaps} CAPs`);
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "posição fora do tabuleiro");
  }

  const label = nextCapLabel(snapshot.caps);
  if (!label) {
    return reject(REJECTION_CODE.labelUnavailable, "não há letra livre para um CAP novo");
  }

  const cap: PersistedCap = {
    id: newEntityId(),
    label,
    position: { ...payload.position },
    radius: payload.radius ?? BATTLE_LIMITS.defaultCapRadius,
    owner: payload.owner ?? "neutral",
    captureSeconds: payload.captureSeconds ?? BATTLE_LIMITS.defaultCaptureSeconds,
  };

  return accept({ ...snapshot, caps: [...snapshot.caps, cap] });
}

export function commitCapMove(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"cap.move.commit">,
): CommandResult {
  if (!findCap(snapshot, payload.capId)) {
    return reject(REJECTION_CODE.unknownCap, `CAP inexistente: ${payload.capId}`);
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "posição fora do tabuleiro");
  }

  return accept({
    ...snapshot,
    caps: snapshot.caps.map((cap) =>
      cap.id === payload.capId ? { ...cap, position: { ...payload.position } } : cap,
    ),
  });
}

export function updateCap(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"cap.update">,
): CommandResult {
  const cap = findCap(snapshot, payload.capId);
  if (!cap) {
    return reject(REJECTION_CODE.unknownCap, `CAP inexistente: ${payload.capId}`);
  }

  if (payload.label && payload.label !== cap.label) {
    const emUso = snapshot.caps.some((outro) => outro.label === payload.label);
    if (emUso) {
      return reject(REJECTION_CODE.labelUnavailable, `o rótulo ${payload.label} já está em uso`);
    }
  }

  const atualizado: PersistedCap = {
    ...cap,
    label: payload.label ?? cap.label,
    radius: payload.radius ?? cap.radius,
    owner: payload.owner ?? cap.owner,
    captureSeconds: payload.captureSeconds ?? cap.captureSeconds,
  };

  return accept({
    ...snapshot,
    caps: snapshot.caps.map((current) => (current.id === cap.id ? atualizado : current)),
  });
}

export function deleteCap(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"cap.delete">,
): CommandResult {
  if (!findCap(snapshot, payload.capId)) {
    return reject(REJECTION_CODE.unknownCap, `CAP inexistente: ${payload.capId}`);
  }

  return accept({
    ...snapshot,
    caps: snapshot.caps.filter((cap) => cap.id !== payload.capId),
  });
}

// ---------------------------------------------------------------------------
// Anotações
// ---------------------------------------------------------------------------

export function findAnnotation(
  snapshot: BattleSnapshot,
  annotationId: string,
): PersistedAnnotation | undefined {
  return snapshot.annotations.find((annotation) => annotation.id === annotationId);
}

export function createAnnotation(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"annotation.create">,
): CommandResult {
  if (snapshot.annotations.length >= BATTLE_LIMITS.maxAnnotations) {
    return reject(
      REJECTION_CODE.limitExceeded,
      `a batalha já tem ${BATTLE_LIMITS.maxAnnotations} anotações`,
    );
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "posição fora do tabuleiro");
  }

  const annotation: PersistedAnnotation = {
    id: newEntityId(),
    text: payload.text,
    position: { ...payload.position },
    tone: payload.tone ?? "neutral",
  };

  return accept({ ...snapshot, annotations: [...snapshot.annotations, annotation] });
}

export function commitAnnotationMove(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"annotation.move.commit">,
): CommandResult {
  if (!findAnnotation(snapshot, payload.annotationId)) {
    return reject(
      REJECTION_CODE.unknownAnnotation,
      `anotação inexistente: ${payload.annotationId}`,
    );
  }

  if (!isWithinBoard(snapshot, payload.position)) {
    return reject(REJECTION_CODE.outOfBoard, "posição fora do tabuleiro");
  }

  return accept({
    ...snapshot,
    annotations: snapshot.annotations.map((annotation) =>
      annotation.id === payload.annotationId
        ? { ...annotation, position: { ...payload.position } }
        : annotation,
    ),
  });
}

export function updateAnnotation(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"annotation.update">,
): CommandResult {
  const annotation = findAnnotation(snapshot, payload.annotationId);
  if (!annotation) {
    return reject(
      REJECTION_CODE.unknownAnnotation,
      `anotação inexistente: ${payload.annotationId}`,
    );
  }

  return accept({
    ...snapshot,
    annotations: snapshot.annotations.map((current) =>
      current.id === annotation.id
        ? {
            ...current,
            text: payload.text ?? current.text,
            tone: payload.tone ?? current.tone,
          }
        : current,
    ),
  });
}

export function deleteAnnotation(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"annotation.delete">,
): CommandResult {
  if (!findAnnotation(snapshot, payload.annotationId)) {
    return reject(
      REJECTION_CODE.unknownAnnotation,
      `anotação inexistente: ${payload.annotationId}`,
    );
  }

  return accept({
    ...snapshot,
    annotations: snapshot.annotations.filter(
      (annotation) => annotation.id !== payload.annotationId,
    ),
  });
}

// ---------------------------------------------------------------------------
// Tabuleiro
// ---------------------------------------------------------------------------

/**
 * Redimensiona o tabuleiro.
 *
 * Encolher é recusado se deixaria navio ou waypoint fora dos novos limites.
 * A alternativa — reposicionar o que sobrou para dentro — mexeria no cenário do
 * usuário sem ele pedir, e perder trabalho em silêncio é o defeito que esta PoC
 * existe para corrigir.
 */
export function resizeBoard(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"board.resize">,
): CommandResult {
  const redimensionado: BattleSnapshot = {
    ...snapshot,
    board: { width: payload.width, height: payload.height },
  };

  const forasDeBordo = snapshot.ships.filter((ship) => !isWithinBoard(redimensionado, ship.position));
  if (forasDeBordo.length > 0) {
    return reject(
      REJECTION_CODE.outOfBoard,
      `${forasDeBordo.length} navio(s) ficariam fora do tabuleiro`,
    );
  }

  const waypointsForaDeBordo = snapshot.routes
    .flatMap((route) => route.waypoints)
    .filter((waypoint) => !isWithinBoard(redimensionado, waypoint.position));
  if (waypointsForaDeBordo.length > 0) {
    return reject(
      REJECTION_CODE.outOfBoard,
      `${waypointsForaDeBordo.length} waypoint(s) ficariam fora do tabuleiro`,
    );
  }

  const capsForaDeBordo = snapshot.caps.filter(
    (cap) => !isWithinBoard(redimensionado, cap.position),
  );
  if (capsForaDeBordo.length > 0) {
    return reject(
      REJECTION_CODE.outOfBoard,
      `${capsForaDeBordo.length} CAP(s) ficariam fora do tabuleiro`,
    );
  }

  const anotacoesForaDeBordo = snapshot.annotations.filter(
    (annotation) => !isWithinBoard(redimensionado, annotation.position),
  );
  if (anotacoesForaDeBordo.length > 0) {
    return reject(
      REJECTION_CODE.outOfBoard,
      `${anotacoesForaDeBordo.length} anotação(ões) ficariam fora do tabuleiro`,
    );
  }

  return accept(redimensionado);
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

  // Play sobre uma execução concluída recomeça do zero: continuar de
  // `pausedElapsedMs` deixaria os navios parados no destino.
  const retomando = previous?.mode === "paused";

  return accept({
    ...snapshot,
    playback: {
      mode: "playing",
      startedAtServerMs: nowMs,
      pausedElapsedMs: retomando ? (previous?.pausedElapsedMs ?? 0) : 0,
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

/** Travessia mais longa entre todos os navios com rota, em tempo de cenário. */
function longestCrossingMs(snapshot: BattleSnapshot): number {
  let maior = 0;

  for (const route of snapshot.routes) {
    const ship = findShip(snapshot, route.shipId);
    if (!ship) {
      continue;
    }
    const path = routePath(
      ship.position,
      route.waypoints.map((waypoint) => waypoint.position),
    );
    maior = Math.max(maior, pathDurationMs(path));
  }

  return maior;
}

/**
 * Tempo extra depois da última chegada, para as conquistas em curso resolverem.
 *
 * Sem isso a execução terminaria no instante em que o último navio chega, e como
 * uma travessia típica leva poucos segundos contra os 60 s de uma conquista,
 * **nenhum CAP jamais seria conquistado** — o cronômetro acabaria antes.
 *
 * A cauda é acrescentada apenas quando algum navio termina dentro de uma área:
 * do contrário seria tempo morto assistindo a um cenário parado.
 */
function captureTailMs(snapshot: BattleSnapshot): number {
  if (snapshot.caps.length === 0) {
    return 0;
  }

  // Posição final de cada navio: o fim da rota, ou onde ele já está parado.
  const posicoesFinais = snapshot.ships.map((ship) => {
    const route = findRouteByShip(snapshot, ship.id);
    const ultimo = route?.waypoints.at(-1);
    return ultimo ? ultimo.position : ship.position;
  });

  let maior = 0;
  for (const cap of snapshot.caps) {
    const ocupado = posicoesFinais.some((position) => {
      const dx = position.x - cap.position.x;
      const dy = position.y - cap.position.y;
      return dx * dx + dy * dy <= cap.radius * cap.radius;
    });

    if (ocupado) {
      maior = Math.max(maior, cap.captureSeconds * 1_000);
    }
  }

  return maior;
}

/**
 * Duração da execução: a travessia mais longa, mais o tempo necessário para as
 * conquistas em andamento se resolverem.
 *
 * É o que define quando o playback termina.
 */
export function playbackDurationMs(snapshot: BattleSnapshot): number {
  return longestCrossingMs(snapshot) + captureTailMs(snapshot);
}

/** Tempo decorrido de execução no instante `nowMs`, conforme o modo. */
export function elapsedPlaybackMs(snapshot: BattleSnapshot, nowMs: number): number {
  const playback = snapshot.playback;
  if (!playback) {
    return 0;
  }

  const acumulado = playback.pausedElapsedMs ?? 0;
  if (playback.mode !== "playing" || playback.startedAtServerMs === undefined) {
    return acumulado;
  }

  return acumulado + Math.max(0, nowMs - playback.startedAtServerMs) * playback.speed;
}

/**
 * Encerra a execução quando o último navio chega ao fim da rota.
 *
 * `pausedElapsedMs` é fixado na duração total para que um cliente que entre
 * depois veja os navios no destino, e não no início.
 */
export function finishPlayback(snapshot: BattleSnapshot): CommandResult {
  const playback = snapshot.playback;
  if (!playback || playback.mode !== "playing") {
    return reject(REJECTION_CODE.playbackLocked, "a execução não está em andamento");
  }

  return accept({
    ...snapshot,
    playback: {
      ...playback,
      mode: "finished",
      startedAtServerMs: undefined,
      pausedElapsedMs: Math.round(playbackDurationMs(snapshot)),
    },
  });
}

/**
 * Altera a velocidade da execução.
 *
 * Se estiver em andamento, o tempo já percorrido é consolidado em
 * `pausedElapsedMs` e a contagem reinicia agora: sem isso, a nova velocidade
 * seria aplicada retroativamente a todo o trecho já navegado, e o navio saltaria.
 */
export function setPlaybackSpeed(
  snapshot: BattleSnapshot,
  payload: ClientPayload<"playback.speed">,
  nowMs: number,
): CommandResult {
  const playback = snapshot.playback;

  if (!playback) {
    return accept({
      ...snapshot,
      playback: {
        mode: "editing",
        speed: payload.speed,
        pausedElapsedMs: 0,
        routesVersion: 0,
      },
    });
  }

  if (playback.mode !== "playing") {
    return accept({ ...snapshot, playback: { ...playback, speed: payload.speed } });
  }

  return accept({
    ...snapshot,
    playback: {
      ...playback,
      speed: payload.speed,
      pausedElapsedMs: Math.round(elapsedPlaybackMs(snapshot, nowMs)),
      startedAtServerMs: nowMs,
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
