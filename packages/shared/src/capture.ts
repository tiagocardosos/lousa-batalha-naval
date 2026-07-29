import { poseAtElapsed, routePath } from "./playback.js";
import type {
  PersistedCap,
  PersistedRoute,
  PersistedShip,
  Position,
  ShipOwner,
} from "./snapshot.js";

/**
 * Simulação da conquista de CAPs durante a execução.
 *
 * Só o estado inicial do CAP é durável. Quem domina cada área em cada instante é
 * **derivado** da rota mais o tempo decorrido — mesma regra que já vale para a
 * posição do navio. Ver docs/adr/0006-conquista-derivada.md.
 *
 * Por que uma linha do tempo em vez de avaliar o instante: "permanecer por N
 * segundos" depende do histórico, não do momento. Reamostrar toda a execução a
 * cada quadro custaria dezenas de milhares de operações por frame. A linha do
 * tempo é construída uma vez por mudança de rotas ou CAPs e consultada em
 * O(log n).
 */

/** Passo de amostragem, no eixo de tempo de execução. */
export const CAPTURE_TICK_MS = 250;

export interface CaptureSample {
  atMs: number;
  /** Dono ao final deste passo. */
  owner: ShipOwner;
  /** Progresso rumo à próxima virada, de 0 a 1. */
  progress: number;
  /** Time que está capturando agora, ou `null` se ninguém avança. */
  claimedBy: ShipOwner | null;
  /** `true` quando times opostos ocupam a área e o progresso congela. */
  contested: boolean;
}

export interface CapTimeline {
  capId: string;
  samples: CaptureSample[];
}

export type CaptureTimeline = ReadonlyMap<string, CapTimeline>;

export interface CaptureState {
  owner: ShipOwner;
  progress: number;
  claimedBy: ShipOwner | null;
  contested: boolean;
}

function isInside(cap: PersistedCap, position: Position): boolean {
  const dx = position.x - cap.position.x;
  const dy = position.y - cap.position.y;
  return dx * dx + dy * dy <= cap.radius * cap.radius;
}

/**
 * Times presentes dentro do CAP num instante.
 *
 * `neutral` é ignorado de propósito: um navio sem lado definido marca o cenário
 * mas não disputa área.
 */
function occupyingTeams(
  cap: PersistedCap,
  positions: ReadonlyMap<string, Position>,
  ships: readonly PersistedShip[],
): Set<Exclude<ShipOwner, "neutral">> {
  const times = new Set<Exclude<ShipOwner, "neutral">>();

  for (const ship of ships) {
    if (ship.owner === "neutral") {
      continue;
    }
    const position = positions.get(ship.id);
    if (position && isInside(cap, position)) {
      times.add(ship.owner);
    }
  }

  return times;
}

/**
 * Constrói a linha do tempo de cada CAP para uma execução inteira.
 *
 * Regras, que são decisão deste projeto e não uma réplica do jogo:
 *
 * - um único time presente faz o progresso subir;
 * - times opostos presentes deixam a área **disputada** e congelam o progresso;
 * - progresso completo transfere o domínio e zera o contador;
 * - o time sai antes de completar e o progresso **decai** na mesma taxa;
 * - navio parado dentro da área também conquista: é a forma normal de fazê-lo.
 *
 * `captureSeconds` é contado em tempo de cenário, o mesmo eixo de `durationMs`.
 */
export function buildCaptureTimeline(input: {
  caps: readonly PersistedCap[];
  ships: readonly PersistedShip[];
  routes: readonly PersistedRoute[];
  durationMs: number;
}): CaptureTimeline {
  const { caps, ships, routes, durationMs } = input;

  const timelines = new Map<string, CapTimeline>();
  if (caps.length === 0) {
    return timelines;
  }

  const caminhoPorNavio = new Map<string, Position[]>();
  for (const ship of ships) {
    const rota = routes.find((route) => route.shipId === ship.id);
    caminhoPorNavio.set(
      ship.id,
      routePath(
        ship.position,
        (rota?.waypoints ?? []).map((waypoint) => waypoint.position),
      ),
    );
  }

  const estados = caps.map((cap) => ({
    cap,
    owner: cap.owner,
    progress: 0,
    claimedBy: null as ShipOwner | null,
    samples: [] as CaptureSample[],
  }));

  // O horizonte inclui o instante final: sem o passo extra, uma conquista que
  // completa exatamente no fim da travessia não apareceria.
  const ultimoPasso = Math.max(0, Math.ceil(durationMs / CAPTURE_TICK_MS));

  for (let passo = 0; passo <= ultimoPasso; passo += 1) {
    const atMs = Math.min(passo * CAPTURE_TICK_MS, durationMs);

    const posicoes = new Map<string, Position>();
    for (const ship of ships) {
      const caminho = caminhoPorNavio.get(ship.id);
      posicoes.set(
        ship.id,
        caminho ? poseAtElapsed(caminho, atMs).position : ship.position,
      );
    }

    for (const estado of estados) {
      const times = occupyingTeams(estado.cap, posicoes, ships);
      const contested = times.size > 1;

      // Um time só avança se ainda não domina a área.
      const atacante =
        !contested && times.size === 1
          ? ([...times][0] as ShipOwner)
          : null;
      const avancando = atacante !== null && atacante !== estado.owner ? atacante : null;

      if (contested) {
        // Disputa congela: nem sobe nem decai.
      } else if (avancando) {
        if (estado.claimedBy !== avancando) {
          // Outro time assumiu a investida: o progresso anterior não lhe serve.
          estado.claimedBy = avancando;
          estado.progress = 0;
        }
        estado.progress += CAPTURE_TICK_MS / (estado.cap.captureSeconds * 1_000);

        if (estado.progress >= 1) {
          estado.owner = avancando;
          estado.progress = 0;
          estado.claimedBy = null;
        }
      } else if (estado.progress > 0) {
        estado.progress -= CAPTURE_TICK_MS / (estado.cap.captureSeconds * 1_000);
        if (estado.progress <= 0) {
          estado.progress = 0;
          estado.claimedBy = null;
        }
      }

      estado.samples.push({
        atMs,
        owner: estado.owner,
        progress: Math.min(1, Math.max(0, estado.progress)),
        claimedBy: estado.claimedBy,
        contested,
      });
    }
  }

  for (const estado of estados) {
    timelines.set(estado.cap.id, { capId: estado.cap.id, samples: estado.samples });
  }

  return timelines;
}

/** Estado do CAP quando não há execução: o que foi configurado à mão. */
function estadoInicial(cap: PersistedCap): CaptureState {
  return { owner: cap.owner, progress: 0, claimedBy: null, contested: false };
}

/**
 * Consulta o estado do CAP num instante da execução.
 *
 * Busca binária sobre as amostras — a consulta acontece a cada quadro de
 * animação, então precisa ser barata.
 */
export function captureStateAt(
  timeline: CaptureTimeline,
  cap: PersistedCap,
  elapsedMs: number,
): CaptureState {
  const linha = timeline.get(cap.id);
  if (!linha || linha.samples.length === 0) {
    return estadoInicial(cap);
  }

  const { samples } = linha;
  if (elapsedMs <= samples[0]!.atMs) {
    return estadoInicial(cap);
  }

  let baixo = 0;
  let alto = samples.length - 1;
  while (baixo < alto) {
    const meio = Math.ceil((baixo + alto) / 2);
    if (samples[meio]!.atMs <= elapsedMs) {
      baixo = meio;
    } else {
      alto = meio - 1;
    }
  }

  const amostra = samples[baixo]!;
  return {
    owner: amostra.owner,
    progress: amostra.progress,
    claimedBy: amostra.claimedBy,
    contested: amostra.contested,
  };
}

/** Assinatura das entradas da simulação, para memoizar a linha do tempo. */
export function captureInputsKey(input: {
  caps: readonly PersistedCap[];
  ships: readonly PersistedShip[];
  routes: readonly PersistedRoute[];
  durationMs: number;
}): string {
  const caps = input.caps
    .map((cap) => `${cap.id}:${cap.position.x},${cap.position.y}:${cap.radius}:${cap.owner}:${cap.captureSeconds}`)
    .join("|");
  const ships = input.ships
    .map((ship) => `${ship.id}:${ship.position.x},${ship.position.y}:${ship.owner}`)
    .join("|");
  const routes = input.routes
    .map(
      (route) =>
        `${route.shipId}:${route.waypoints.map((w) => `${w.position.x},${w.position.y}`).join(">")}`,
    )
    .join("|");

  return `${Math.round(input.durationMs)}/${caps}/${ships}/${routes}`;
}
