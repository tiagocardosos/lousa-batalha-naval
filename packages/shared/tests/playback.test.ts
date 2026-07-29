import { describe, expect, it } from "vitest";
import {
  PLAYBACK_UNITS_PER_SECOND,
  pathDurationMs,
  pathLength,
  poseAtDistance,
  poseAtElapsed,
  routePath,
} from "../src/index.js";

/**
 * Geometria do playback.
 *
 * Servidor e cliente compartilham estas funções: o servidor decide quando a
 * execução terminou, o cliente desenha. Divergir aqui faria o navio pular no
 * último quadro da animação.
 */

describe("caminho da rota", () => {
  it("começa na posição do navio, não no primeiro waypoint", () => {
    const caminho = routePath({ x: 2, y: 2 }, [{ x: 5, y: 2 }]);

    expect(caminho).toHaveLength(2);
    expect(caminho[0]).toEqual({ x: 2, y: 2 });
  });

  it("soma os trechos do polígono", () => {
    // 3 para a direita, depois 4 para baixo: trechos 3 e 4.
    const caminho = routePath({ x: 0, y: 0 }, [
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ]);

    expect(pathLength(caminho)).toBe(7);
  });

  it("deriva a duração do comprimento, em tempo de cenário", () => {
    const umSegundo = routePath({ x: 0, y: 0 }, [{ x: PLAYBACK_UNITS_PER_SECOND, y: 0 }]);
    expect(pathDurationMs(umSegundo)).toBeCloseTo(1_000, 5);

    // O dobro do caminho leva o dobro do tempo. A velocidade do playback não
    // entra aqui: ela só muda quanto relógio real se gasta assistindo.
    const doisSegundos = routePath({ x: 0, y: 0 }, [
      { x: PLAYBACK_UNITS_PER_SECOND * 2, y: 0 },
    ]);
    expect(pathDurationMs(doisSegundos)).toBeCloseTo(2_000, 5);
  });
});

describe("pose ao longo do caminho", () => {
  const caminho = routePath({ x: 0, y: 0 }, [
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ]);

  it("no início fica na origem, apontando para o primeiro trecho", () => {
    const pose = poseAtDistance(caminho, 0);

    expect(pose.position).toEqual({ x: 0, y: 0 });
    // Rumo leste, na convenção 0 = norte e sentido horário.
    expect(pose.heading).toBe(90);
    expect(pose.arrived).toBe(false);
  });

  it("interpola dentro do primeiro trecho", () => {
    const pose = poseAtDistance(caminho, 4);

    expect(pose.position.x).toBeCloseTo(4);
    expect(pose.position.y).toBeCloseTo(0);
    expect(pose.arrived).toBe(false);
  });

  it("passa para o trecho seguinte e gira a proa", () => {
    const pose = poseAtDistance(caminho, 13);

    expect(pose.position.x).toBeCloseTo(10);
    expect(pose.position.y).toBeCloseTo(3);
    // Rumo sul.
    expect(pose.heading).toBe(180);
  });

  it("gruda no fim e marca chegada", () => {
    const pose = poseAtDistance(caminho, 9_999);

    expect(pose.position).toEqual({ x: 10, y: 10 });
    expect(pose.arrived).toBe(true);
  });

  it("trata distância negativa como início", () => {
    expect(poseAtDistance(caminho, -5).position).toEqual({ x: 0, y: 0 });
  });

  it("navio sem waypoints já está no destino", () => {
    const pose = poseAtDistance(routePath({ x: 3, y: 4 }, []), 100);

    expect(pose.position).toEqual({ x: 3, y: 4 });
    expect(pose.arrived).toBe(true);
  });
});

describe("pose pelo tempo decorrido", () => {
  it("avança na proporção do tempo de cenário", () => {
    const caminho = routePath({ x: 0, y: 0 }, [{ x: 100, y: 0 }]);

    expect(poseAtElapsed(caminho, 1_000).position.x).toBeCloseTo(PLAYBACK_UNITS_PER_SECOND);
    expect(poseAtElapsed(caminho, 2_000).position.x).toBeCloseTo(PLAYBACK_UNITS_PER_SECOND * 2);
  });

  it("chega exatamente ao fim na duração calculada", () => {
    const caminho = routePath({ x: 0, y: 0 }, [{ x: 7, y: 0 }]);
    const duracao = pathDurationMs(caminho);

    const pose = poseAtElapsed(caminho, duracao);

    expect(pose.position.x).toBeCloseTo(7);
    expect(pose.arrived).toBe(true);
  });
});
