import {
  buildCaptureTimeline,
  captureInputsKey,
  type CaptureTimeline,
  type PersistedCap,
  type PersistedRoute,
  type PersistedShip,
} from "@battle/shared";
import { useMemo, useRef } from "react";
import type { BattleView } from "./types.js";

/**
 * Linha do tempo da conquista dos CAPs, recalculada apenas quando necessário.
 *
 * A simulação percorre a execução inteira em passos de 250 ms. Refazê-la a cada
 * patch de estado — que chega 10 vezes por segundo durante o playback — seria
 * desperdício puro, porque as entradas não mudaram: rotas e CAPs ficam iguais
 * enquanto ninguém edita.
 *
 * A chave de memoização compara as entradas por valor. `useMemo` sozinho não
 * bastaria: `view` é um objeto novo a cada patch, então qualquer dependência
 * baseada em identidade invalidaria o cache sempre.
 */
export function useCaptureTimeline(view: BattleView | null): CaptureTimeline {
  const cache = useRef<{ key: string; timeline: CaptureTimeline } | null>(null);

  return useMemo(() => {
    if (!view || view.caps.length === 0) {
      return new Map();
    }

    const caps: PersistedCap[] = view.caps.map((cap) => ({
      id: cap.id,
      label: cap.label,
      position: { x: cap.x, y: cap.y },
      radius: cap.radius,
      owner: cap.owner,
      captureSeconds: cap.captureSeconds,
    }));

    const ships: PersistedShip[] = view.ships.map((ship) => ({
      id: ship.id,
      kind: ship.kind,
      name: ship.name,
      owner: ship.owner,
      position: { x: ship.x, y: ship.y },
      rotation: ship.rotation,
      length: ship.length,
    }));

    const routes: PersistedRoute[] = view.routes.map((route) => ({
      id: route.id,
      shipId: route.shipId,
      waypoints: route.waypoints.map((waypoint) => ({
        id: waypoint.id,
        position: { x: waypoint.x, y: waypoint.y },
      })),
    }));

    const entrada = { caps, ships, routes, durationMs: view.playbackDurationMs };

    const key = captureInputsKey(entrada);
    if (cache.current?.key === key) {
      return cache.current.timeline;
    }

    const timeline = buildCaptureTimeline(entrada);
    cache.current = { key, timeline };
    return timeline;
  }, [view]);
}
