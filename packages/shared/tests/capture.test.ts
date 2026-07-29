import { describe, expect, it } from "vitest";
import {
  buildCaptureTimeline,
  captureStateAt,
  captureInputsKey,
  newEntityId,
  pathDurationMs,
  routePath,
  type PersistedCap,
  type PersistedRoute,
  type PersistedShip,
  type ShipOwner,
} from "../src/index.js";

/**
 * Conquista de CAP.
 *
 * Todas as regras são verificáveis sem Colyseus, sem banco e sem navegador,
 * porque a conquista é derivada por função pura da rota mais o tempo.
 */

function cap(overrides: Partial<PersistedCap> = {}): PersistedCap {
  return {
    id: newEntityId(),
    label: "A",
    position: { x: 10, y: 10 },
    radius: 2,
    owner: "neutral",
    captureSeconds: 60,
    ...overrides,
  };
}

function ship(owner: ShipOwner, position: { x: number; y: number }): PersistedShip {
  return {
    id: newEntityId(),
    kind: "destroyer",
    name: "Teste",
    owner,
    position,
    rotation: 0,
    length: 2,
  };
}

function rota(shipId: string, pontos: Array<{ x: number; y: number }>): PersistedRoute {
  return {
    id: newEntityId(),
    shipId,
    waypoints: pontos.map((position) => ({ id: newEntityId(), position })),
  };
}

const UM_MINUTO = 60_000;

describe("navio parado dentro da área", () => {
  it("conquista ao completar o tempo configurado", () => {
    const area = cap({ captureSeconds: 60 });
    const azul = ship("blue", { x: 10, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul],
      routes: [],
      durationMs: 90_000,
    });

    // Na metade do caminho: ainda neutro, mas com progresso visível.
    const meio = captureStateAt(timeline, area, 30_000);
    expect(meio.owner).toBe("neutral");
    expect(meio.claimedBy).toBe("blue");
    expect(meio.progress).toBeGreaterThan(0.45);
    expect(meio.progress).toBeLessThan(0.55);

    // Passado um minuto, a área é do time.
    const depois = captureStateAt(timeline, area, UM_MINUTO + 1_000);
    expect(depois.owner).toBe("blue");
    expect(depois.progress).toBe(0);
  });

  it("respeita um tempo de conquista diferente", () => {
    const area = cap({ captureSeconds: 10 });
    const azul = ship("blue", { x: 10, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul],
      routes: [],
      durationMs: 30_000,
    });

    expect(captureStateAt(timeline, area, 5_000).owner).toBe("neutral");
    expect(captureStateAt(timeline, area, 11_000).owner).toBe("blue");
  });

  it("não conquista quando está fora do raio", () => {
    const area = cap({ radius: 2 });
    const distante = ship("blue", { x: 15, y: 15 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [distante],
      routes: [],
      durationMs: 120_000,
    });

    const estado = captureStateAt(timeline, area, 119_000);
    expect(estado.owner).toBe("neutral");
    expect(estado.progress).toBe(0);
  });

  it("ignora navio neutro: marca o cenário mas não disputa", () => {
    const area = cap();
    const neutro = ship("neutral", { x: 10, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [neutro],
      routes: [],
      durationMs: 120_000,
    });

    expect(captureStateAt(timeline, area, 119_000).owner).toBe("neutral");
  });
});

describe("disputa", () => {
  it("congela o progresso quando times opostos ocupam a área", () => {
    const area = cap();
    const azul = ship("blue", { x: 10, y: 10 });
    const vermelho = ship("red", { x: 10.5, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul, vermelho],
      routes: [],
      durationMs: 180_000,
    });

    const estado = captureStateAt(timeline, area, 179_000);
    expect(estado.contested).toBe(true);
    expect(estado.progress).toBe(0);
    // Ninguém conquista enquanto a área está disputada.
    expect(estado.owner).toBe("neutral");
  });

  it("libera o avanço quando o oponente sai", () => {
    const area = cap({ captureSeconds: 20 });
    const azul = ship("blue", { x: 10, y: 10 });
    // O vermelho começa dentro e sai do raio por rota.
    const vermelho = ship("red", { x: 10, y: 10.5 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul, vermelho],
      routes: [rota(vermelho.id, [{ x: 19, y: 19 }])],
      durationMs: 60_000,
    });

    // No início há disputa.
    expect(captureStateAt(timeline, area, 200).contested).toBe(true);
    // Depois de o vermelho se afastar, o azul conquista.
    expect(captureStateAt(timeline, area, 55_000).owner).toBe("blue");
  });
});

describe("decaimento", () => {
  it("perde progresso quando o time sai antes de completar", () => {
    const area = cap({ radius: 2, captureSeconds: 20 });
    const azul = ship("blue", { x: 10, y: 10 });

    // O navio percorre 1,5 célula por segundo de cenário, então leva pouco mais
    // de um segundo para deixar um raio de 2 — tempo suficiente para acumular
    // progresso e depois perdê-lo.
    const caminho = routePath(azul.position, [{ x: 19, y: 10 }]);
    const travessia = pathDurationMs(caminho);

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul],
      routes: [rota(azul.id, [{ x: 19, y: 10 }])],
      durationMs: travessia,
    });

    // Ainda dentro da área: progresso subindo.
    const dentro = captureStateAt(timeline, area, 1_000);
    expect(dentro.progress).toBeGreaterThan(0);
    expect(dentro.claimedBy).toBe("blue");

    // Bem depois de ter saído, o progresso decaiu a zero e ninguém conquistou.
    const fora = captureStateAt(timeline, area, travessia);
    expect(fora.progress).toBe(0);
    expect(fora.owner).toBe("neutral");
    expect(fora.claimedBy).toBeNull();
  });
});

describe("troca de domínio", () => {
  it("time adversário reconquista uma área já dominada", () => {
    const area = cap({ owner: "blue", captureSeconds: 15 });
    const vermelho = ship("red", { x: 10, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [vermelho],
      routes: [],
      durationMs: 40_000,
    });

    expect(captureStateAt(timeline, area, 5_000).owner).toBe("blue");
    expect(captureStateAt(timeline, area, 16_000).owner).toBe("red");
  });

  it("time que já domina não acumula progresso", () => {
    const area = cap({ owner: "blue" });
    const azul = ship("blue", { x: 10, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul],
      routes: [],
      durationMs: 120_000,
    });

    const estado = captureStateAt(timeline, area, 100_000);
    expect(estado.owner).toBe("blue");
    expect(estado.progress).toBe(0);
    expect(estado.claimedBy).toBeNull();
  });

  it("investida trocada de time recomeça o progresso", () => {
    const area = cap({ captureSeconds: 30 });
    // O azul entra e sai; o vermelho entra depois.
    const azul = ship("blue", { x: 10, y: 10 });
    const vermelho = ship("red", { x: 19, y: 19 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul, vermelho],
      routes: [rota(azul.id, [{ x: 19, y: 1 }]), rota(vermelho.id, [{ x: 10, y: 10 }])],
      durationMs: 60_000,
    });

    // O progresso do azul não é herdado pelo vermelho.
    const meio = captureStateAt(timeline, area, 30_000);
    if (meio.claimedBy === "red") {
      expect(meio.progress).toBeLessThan(1);
    }
    // A área não pode virar azul: ele saiu antes de completar 30 s.
    expect(captureStateAt(timeline, area, 59_000).owner).not.toBe("blue");
  });
});

describe("conquista ao longo de uma rota", () => {
  it("navio que para dentro da área ao fim da rota conquista", () => {
    const area = cap({ position: { x: 18, y: 10 }, radius: 2, captureSeconds: 10 });
    const azul = ship("blue", { x: 1, y: 10 });

    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [azul],
      routes: [rota(azul.id, [{ x: 18, y: 10 }])],
      durationMs: 40_000,
    });

    // Chega e permanece: a rota termina no centro da área.
    expect(captureStateAt(timeline, area, 39_000).owner).toBe("blue");
  });
});

describe("consulta", () => {
  it("antes do início devolve o estado configurado", () => {
    const area = cap({ owner: "red" });
    const timeline = buildCaptureTimeline({
      caps: [area],
      ships: [ship("blue", { x: 10, y: 10 })],
      routes: [],
      durationMs: 120_000,
    });

    const estado = captureStateAt(timeline, area, 0);
    expect(estado.owner).toBe("red");
    expect(estado.progress).toBe(0);
  });

  it("sem CAPs não produz linha do tempo", () => {
    const timeline = buildCaptureTimeline({
      caps: [],
      ships: [ship("blue", { x: 1, y: 1 })],
      routes: [],
      durationMs: 10_000,
    });

    expect(timeline.size).toBe(0);
  });

  it("CAP sem linha do tempo cai no estado configurado", () => {
    const area = cap({ owner: "blue" });
    const estado = captureStateAt(new Map(), area, 50_000);

    expect(estado.owner).toBe("blue");
  });

  it("cada CAP é simulado de forma independente", () => {
    const primeira = cap({ label: "A", position: { x: 5, y: 5 }, captureSeconds: 10 });
    const segunda = cap({ label: "B", position: { x: 15, y: 15 }, captureSeconds: 10 });

    const timeline = buildCaptureTimeline({
      caps: [primeira, segunda],
      ships: [ship("blue", { x: 5, y: 5 }), ship("red", { x: 15, y: 15 })],
      routes: [],
      durationMs: 30_000,
    });

    expect(captureStateAt(timeline, primeira, 20_000).owner).toBe("blue");
    expect(captureStateAt(timeline, segunda, 20_000).owner).toBe("red");
  });
});

describe("chave de memoização", () => {
  it("muda quando o CAP se move", () => {
    const base = {
      caps: [cap({ position: { x: 1, y: 1 } })],
      ships: [],
      routes: [],
      durationMs: 1_000,
    };
    const movido = { ...base, caps: [{ ...base.caps[0]!, position: { x: 2, y: 1 } }] };

    expect(captureInputsKey(base)).not.toBe(captureInputsKey(movido));
  });

  it("é estável para as mesmas entradas", () => {
    const entrada = {
      caps: [cap()],
      ships: [ship("blue", { x: 3, y: 3 })],
      routes: [],
      durationMs: 5_000,
    };

    expect(captureInputsKey(entrada)).toBe(captureInputsKey({ ...entrada }));
  });
});
