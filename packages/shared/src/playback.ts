import type { Position } from "./snapshot.js";

/**
 * Geometria do playback: onde cada navio está depois de um tempo decorrido.
 *
 * Funções puras, compartilhadas de propósito. O servidor usa para decidir quando
 * a execução terminou; o cliente usa para desenhar. Se as duas pontas
 * calculassem isso separadamente, divergiriam no arredondamento e o navio
 * "pularia" ao final da animação.
 *
 * A posição durante a execução é **derivada**, nunca persistida: o snapshot
 * guarda a rota e o tempo decorrido, não a posição interpolada. É o que faz o
 * Reset devolver o navio ao início sem precisar de histórico.
 *
 * ## Eixo de tempo
 *
 * Tudo aqui trabalha em **tempo de cenário**, não em relógio de parede. A
 * velocidade do playback não aparece nestas funções de propósito: ela pertence
 * só à conversão de relógio real para tempo de cenário, feita em
 * `elapsedPlaybackMs` no servidor e em `usePlaybackClock` no cliente.
 *
 * Aplicar a velocidade nos dois lugares a multiplicaria duas vezes — a 8x a
 * execução correria 64 vezes mais rápido. Consequência prática desta escolha: a
 * duração de um cenário é uma propriedade dele, e mudar a velocidade altera
 * apenas quanto tempo real se leva para assisti-lo.
 */

/** Células do tabuleiro percorridas por segundo, a velocidade 1. */
export const PLAYBACK_UNITS_PER_SECOND = 1.5;

/**
 * Caminho completo de um navio: parte da posição dele e passa pelos waypoints.
 *
 * Incluir a posição do navio como primeiro ponto é o que faz a rota começar
 * onde o navio está, e não no primeiro waypoint.
 */
export function routePath(shipPosition: Position, waypoints: readonly Position[]): Position[] {
  return [{ ...shipPosition }, ...waypoints.map((waypoint) => ({ ...waypoint }))];
}

function distanceBetween(from: Position, to: Position): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

export function pathLength(path: readonly Position[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i += 1) {
    total += distanceBetween(path[i - 1]!, path[i]!);
  }
  return total;
}

/** Duração total da travessia, em milissegundos de tempo de cenário. */
export function pathDurationMs(path: readonly Position[]): number {
  return (pathLength(path) / PLAYBACK_UNITS_PER_SECOND) * 1_000;
}

export interface PlaybackPose {
  position: Position;
  /** Proa em graus, 0 = norte, sentido horário — mesma convenção do navio. */
  heading: number;
  /** `true` quando o navio chegou ao fim da rota. */
  arrived: boolean;
}

function headingBetween(from: Position, to: Position): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) {
    return 0;
  }
  // `y` cresce para baixo, então norte é -y: atan2(dx, -dy) dá graus no sentido
  // horário a partir do norte.
  const graus = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return (graus + 360) % 360;
}

/**
 * Pose do navio após percorrer `distance` células ao longo do caminho.
 * Distância além do fim do caminho gruda no último ponto.
 */
export function poseAtDistance(path: readonly Position[], distance: number): PlaybackPose {
  const inicio = path[0];
  if (!inicio) {
    return { position: { x: 0, y: 0 }, heading: 0, arrived: true };
  }

  if (path.length === 1 || distance <= 0) {
    return {
      position: { ...inicio },
      heading: path[1] ? headingBetween(inicio, path[1]) : 0,
      arrived: path.length === 1,
    };
  }

  let restante = distance;

  for (let i = 1; i < path.length; i += 1) {
    const de = path[i - 1]!;
    const para = path[i]!;
    const trecho = distanceBetween(de, para);

    if (trecho === 0) {
      continue;
    }

    if (restante <= trecho) {
      const fracao = restante / trecho;
      return {
        position: {
          x: de.x + (para.x - de.x) * fracao,
          y: de.y + (para.y - de.y) * fracao,
        },
        heading: headingBetween(de, para),
        // Cobrir exatamente o último trecho é chegada, não "quase lá": a
        // duração calculada por `pathDurationMs` cai justo neste ponto.
        arrived: i === path.length - 1 && restante >= trecho,
      };
    }

    restante -= trecho;
  }

  const ultimo = path[path.length - 1]!;
  const penultimo = path[path.length - 2] ?? ultimo;
  return {
    position: { ...ultimo },
    heading: headingBetween(penultimo, ultimo),
    arrived: true,
  };
}

/** Pose do navio após `elapsedMs` de tempo de cenário. */
export function poseAtElapsed(path: readonly Position[], elapsedMs: number): PlaybackPose {
  return poseAtDistance(path, (Math.max(0, elapsedMs) / 1_000) * PLAYBACK_UNITS_PER_SECOND);
}
