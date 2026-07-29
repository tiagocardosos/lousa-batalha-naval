import { useEffect, useRef, useState } from "react";
import type { BattleView } from "./types.js";

/**
 * Relógio local de execução, ancorado no do servidor.
 *
 * O servidor envia `playbackElapsedMs` a cada 100 ms. Desenhar direto desse
 * valor produziria movimento aos saltos, então o cliente interpola entre tiques
 * com `requestAnimationFrame` e reancora sempre que um novo valor chega.
 *
 * A âncora é o que impede a animação de derivar: o tempo local só preenche o
 * intervalo entre dois tiques, e o servidor continua sendo a autoridade.
 */
export function usePlaybackClock(view: BattleView | null): number {
  const [elapsedMs, setElapsedMs] = useState(0);
  const ancora = useRef({ servidorMs: 0, localMs: 0 });

  const servidorElapsed = view?.playbackElapsedMs ?? 0;
  const modo = view?.playbackMode ?? "editing";
  const velocidade = view?.playbackSpeed ?? 1;

  // Reancora a cada valor novo do servidor.
  useEffect(() => {
    ancora.current = { servidorMs: servidorElapsed, localMs: performance.now() };
    setElapsedMs(servidorElapsed);
  }, [servidorElapsed]);

  useEffect(() => {
    if (modo !== "playing") {
      return;
    }

    let quadro = 0;
    const avancar = () => {
      const { servidorMs, localMs } = ancora.current;
      setElapsedMs(servidorMs + (performance.now() - localMs) * velocidade);
      quadro = requestAnimationFrame(avancar);
    };

    quadro = requestAnimationFrame(avancar);
    return () => cancelAnimationFrame(quadro);
  }, [modo, velocidade]);

  return modo === "playing" ? elapsedMs : servidorElapsed;
}
