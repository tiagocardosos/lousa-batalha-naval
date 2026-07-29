import type { AnnotationTone, PlaybackMode, ShipKind, ShipOwner } from "@battle/shared";

/**
 * Visão do estado da batalha no cliente.
 *
 * O cliente Colyseus decodifica o estado por reflexão, então recebe objetos cuja
 * forma espelha o `BattleState` do servidor. Estas interfaces são a versão
 * tipada dessa forma, convertida para JavaScript comum antes de chegar ao React:
 * `MapSchema` não notifica o React, e comparar identidade de objeto mutável não
 * dispara re-render.
 */

export interface ShipView {
  id: string;
  kind: ShipKind;
  name: string;
  owner: ShipOwner;
  x: number;
  y: number;
  rotation: number;
  length: number;
}

export interface WaypointView {
  id: string;
  x: number;
  y: number;
}

export interface RouteView {
  id: string;
  shipId: string;
  waypoints: WaypointView[];
}

export interface ParticipantView {
  sessionId: string;
  nickname: string;
  connected: boolean;
  selectedShipId: string;
}

export interface CapView {
  id: string;
  label: string;
  x: number;
  y: number;
  radius: number;
  /** Dono no instante zero. O dono corrente durante a execução é derivado. */
  owner: ShipOwner;
  captureSeconds: number;
}

export interface AnnotationView {
  id: string;
  text: string;
  x: number;
  y: number;
  tone: AnnotationTone;
}

/** Arraste em curso de um CAP ou anotação. */
export interface ElementPreviewView {
  elementId: string;
  bySessionId: string;
  x: number;
  y: number;
}

export interface PreviewView {
  shipId: string;
  bySessionId: string;
  x: number;
  y: number;
  rotation: number;
}

export interface BattleView {
  battleId: string;
  title: string;
  status: string;
  board: { width: number; height: number };
  playbackMode: PlaybackMode;
  playbackSpeed: number;
  /** Tempo decorrido de execução, contado pelo servidor. */
  playbackElapsedMs: number;
  /** Duração da travessia mais longa, para a barra de progresso. */
  playbackDurationMs: number;
  /** Última versão gravada no PostgreSQL, distinta do estado sincronizado. */
  persistedVersion: number;
  dirty: boolean;
  ready: boolean;
  ships: ShipView[];
  routes: RouteView[];
  caps: CapView[];
  annotations: AnnotationView[];
  participants: ParticipantView[];
  previews: PreviewView[];
  elementPreviews: ElementPreviewView[];
}

/** Forma mínima do estado bruto do Colyseus que o conversor consome. */
export interface RawCollection<T> {
  forEach(callback: (value: T, key: string) => void): void;
}

export interface RawBattleState {
  battleId: string;
  title: string;
  status: string;
  boardWidth: number;
  boardHeight: number;
  playbackMode: string;
  playbackSpeed: number;
  playbackElapsedMs: number;
  playbackDurationMs: number;
  routesVersion: number;
  persistedVersion: number;
  dirty: boolean;
  ready: boolean;
  ships: RawCollection<ShipView>;
  routes: RawCollection<{ id: string; shipId: string; waypoints: WaypointView[] }>;
  caps: RawCollection<CapView>;
  annotations: RawCollection<AnnotationView>;
  participants: RawCollection<ParticipantView>;
  previews: RawCollection<PreviewView>;
  elementPreviews: RawCollection<ElementPreviewView>;
}

/** Converte o estado sincronizado em objetos comuns, para o React comparar. */
export function toBattleView(state: RawBattleState): BattleView {
  const ships: ShipView[] = [];
  state.ships.forEach((ship) => {
    ships.push({
      id: ship.id,
      kind: ship.kind,
      name: ship.name,
      owner: ship.owner,
      x: ship.x,
      y: ship.y,
      rotation: ship.rotation,
      length: ship.length,
    });
  });

  const routes: RouteView[] = [];
  state.routes.forEach((route) => {
    routes.push({
      id: route.id,
      shipId: route.shipId,
      waypoints: Array.from(route.waypoints, (waypoint) => ({
        id: waypoint.id,
        x: waypoint.x,
        y: waypoint.y,
      })),
    });
  });

  const participants: ParticipantView[] = [];
  state.participants.forEach((participant) => {
    participants.push({
      sessionId: participant.sessionId,
      nickname: participant.nickname,
      connected: participant.connected,
      selectedShipId: participant.selectedShipId,
    });
  });

  const caps: CapView[] = [];
  state.caps.forEach((cap) => {
    caps.push({
      id: cap.id,
      label: cap.label,
      x: cap.x,
      y: cap.y,
      radius: cap.radius,
      owner: cap.owner,
      captureSeconds: cap.captureSeconds,
    });
  });
  // Ordem estável pela letra: o painel não deve reordenar a cada patch.
  caps.sort((a, b) => a.label.localeCompare(b.label));

  const annotations: AnnotationView[] = [];
  state.annotations.forEach((annotation) => {
    annotations.push({
      id: annotation.id,
      text: annotation.text,
      x: annotation.x,
      y: annotation.y,
      tone: annotation.tone,
    });
  });

  const elementPreviews: ElementPreviewView[] = [];
  state.elementPreviews.forEach((preview) => {
    elementPreviews.push({
      elementId: preview.elementId,
      bySessionId: preview.bySessionId,
      x: preview.x,
      y: preview.y,
    });
  });

  const previews: PreviewView[] = [];
  state.previews.forEach((preview) => {
    previews.push({
      shipId: preview.shipId,
      bySessionId: preview.bySessionId,
      x: preview.x,
      y: preview.y,
      rotation: preview.rotation,
    });
  });

  return {
    battleId: state.battleId,
    title: state.title,
    status: state.status,
    board: { width: state.boardWidth, height: state.boardHeight },
    playbackMode: state.playbackMode as PlaybackMode,
    playbackSpeed: state.playbackSpeed,
    playbackElapsedMs: state.playbackElapsedMs,
    playbackDurationMs: state.playbackDurationMs,
    persistedVersion: state.persistedVersion,
    dirty: state.dirty,
    ready: state.ready,
    ships,
    routes,
    caps,
    annotations,
    participants,
    previews,
    elementPreviews,
  };
}
