import {
  BATTLE_LIMITS,
  createEmptySnapshot,
  newEntityId,
  battleSnapshotSchema,
  type BattleSnapshot,
} from "@battle/shared";
import { describe, expect, it } from "vitest";
import * as domain from "../src/domain/battle.js";

/**
 * Regras do cenário, testadas sem Colyseus, sem PostgreSQL e sem Docker.
 *
 * É o retorno prático da regra de dependência: o domínio é puro, então cada
 * regra é verificável isoladamente e em milissegundos.
 */

function comNavio(): { snapshot: BattleSnapshot; shipId: string } {
  const criado = domain.createShip(createEmptySnapshot(), {
    kind: "destroyer",
    owner: "blue",
    position: { x: 5, y: 5 },
    rotation: 0,
  });

  if (!criado.ok) {
    throw new Error("falha ao preparar o cenário do teste");
  }

  return { snapshot: criado.snapshot, shipId: criado.snapshot.ships[0]!.id };
}

describe("criação de navio", () => {
  it("adiciona navio com id gerado no servidor e comprimento pelo tipo", () => {
    const { snapshot, shipId } = comNavio();

    expect(snapshot.ships).toHaveLength(1);
    expect(shipId).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(snapshot.ships[0]!.length).toBe(2);
    expect(snapshot.ships[0]!.name).toBe("Destroier");
  });

  it("não muta o snapshot recebido", () => {
    const original = createEmptySnapshot();
    domain.createShip(original, {
      kind: "cruiser",
      owner: "red",
      position: { x: 1, y: 1 },
      rotation: 0,
    });

    expect(original.ships).toHaveLength(0);
  });

  it("recusa posição fora do tabuleiro", () => {
    const resultado = domain.createShip(createEmptySnapshot(), {
      kind: "cruiser",
      owner: "red",
      position: { x: 999, y: 1 },
      rotation: 0,
    });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.rejection.code).toBe("out_of_board");
    }
  });

  it("recusa acima do limite de navios", () => {
    let snapshot = createEmptySnapshot();
    for (let i = 0; i < BATTLE_LIMITS.maxShips; i += 1) {
      const passo = domain.createShip(snapshot, {
        kind: "destroyer",
        owner: "neutral",
        position: { x: 1, y: 1 },
        rotation: 0,
      });
      if (!passo.ok) {
        throw new Error(`falhou antes do limite, no navio ${i}`);
      }
      snapshot = passo.snapshot;
    }

    const excedente = domain.createShip(snapshot, {
      kind: "destroyer",
      owner: "neutral",
      position: { x: 1, y: 1 },
      rotation: 0,
    });

    expect(excedente.ok).toBe(false);
    if (!excedente.ok) {
      expect(excedente.rejection.code).toBe("limit_exceeded");
    }
  });
});

describe("commit de movimento", () => {
  it("altera posição e rotação", () => {
    const { snapshot, shipId } = comNavio();

    const movido = domain.commitShipMove(snapshot, {
      shipId,
      position: { x: 9, y: 12 },
      rotation: 90,
    });

    expect(movido.ok).toBe(true);
    if (movido.ok) {
      expect(movido.snapshot.ships[0]!.position).toEqual({ x: 9, y: 12 });
      expect(movido.snapshot.ships[0]!.rotation).toBe(90);
    }
  });

  it("recusa navio inexistente", () => {
    const { snapshot } = comNavio();

    const resultado = domain.commitShipMove(snapshot, {
      shipId: newEntityId(),
      position: { x: 1, y: 1 },
      rotation: 0,
    });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.rejection.code).toBe("unknown_ship");
    }
  });
});

describe("exclusão de navio", () => {
  it("remove a rota junto, para não deixar rota órfã", () => {
    const { snapshot, shipId } = comNavio();

    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    expect(comRota.ok).toBe(true);
    if (!comRota.ok) return;
    expect(comRota.snapshot.routes).toHaveLength(1);

    const excluido = domain.deleteShip(comRota.snapshot, { shipId });
    expect(excluido.ok).toBe(true);
    if (!excluido.ok) return;

    expect(excluido.snapshot.ships).toHaveLength(0);
    expect(excluido.snapshot.routes).toHaveLength(0);
    // A invariante de integridade referencial do snapshot continua válida.
    expect(() => battleSnapshotSchema.parse(excluido.snapshot)).not.toThrow();
  });
});

describe("rotas", () => {
  it("cria a rota no primeiro waypoint e acumula nos seguintes", () => {
    const { snapshot, shipId } = comNavio();

    const primeiro = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!primeiro.ok) throw new Error("falhou no primeiro waypoint");

    const segundo = domain.addWaypoint(primeiro.snapshot, { shipId, position: { x: 7, y: 8 } });
    if (!segundo.ok) throw new Error("falhou no segundo waypoint");

    expect(segundo.snapshot.routes).toHaveLength(1);
    expect(segundo.snapshot.routes[0]!.waypoints).toHaveLength(2);
    expect(domain.totalWaypoints(segundo.snapshot)).toBe(2);
  });

  it("recusa waypoint para navio inexistente", () => {
    const { snapshot } = comNavio();
    const resultado = domain.addWaypoint(snapshot, {
      shipId: newEntityId(),
      position: { x: 1, y: 1 },
    });

    expect(resultado.ok).toBe(false);
  });
});

describe("playback", () => {
  it("recusa play sem rotas", () => {
    const { snapshot } = comNavio();
    const resultado = domain.startPlayback(snapshot, Date.now());

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.rejection.code).toBe("playback_locked");
    }
  });

  it("play e pause acumulam tempo decorrido", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");

    const iniciado = domain.startPlayback(comRota.snapshot, 1_000);
    if (!iniciado.ok) throw new Error("falhou ao iniciar");
    expect(iniciado.snapshot.playback?.mode).toBe("playing");

    const pausado = domain.pausePlayback(iniciado.snapshot, 3_500);
    if (!pausado.ok) throw new Error("falhou ao pausar");

    expect(pausado.snapshot.playback?.mode).toBe("paused");
    expect(pausado.snapshot.playback?.pausedElapsedMs).toBe(2_500);
    expect(pausado.snapshot.playback?.startedAtServerMs).toBeUndefined();
  });

  it("restaura como pausado quando estava em execução (PRD 13.2)", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");
    const emExecucao = domain.startPlayback(comRota.snapshot, 1_000);
    if (!emExecucao.ok) throw new Error("falhou ao iniciar");

    const restaurado = domain.pauseIfWasPlaying(emExecucao.snapshot);

    expect(restaurado.wasPlaying).toBe(true);
    expect(restaurado.snapshot.playback?.mode).toBe("paused");
    // Não se tenta recalcular a animação pelo tempo de indisponibilidade.
    expect(restaurado.snapshot.playback?.startedAtServerMs).toBeUndefined();
  });

  it("não altera cenário que estava em edição", () => {
    const { snapshot } = comNavio();
    const restaurado = domain.pauseIfWasPlaying(snapshot);

    expect(restaurado.wasPlaying).toBe(false);
    expect(restaurado.snapshot).toBe(snapshot);
  });

  it("adicionar waypoint invalida animação em curso", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");
    const emExecucao = domain.startPlayback(comRota.snapshot, 1_000);
    if (!emExecucao.ok) throw new Error("falhou ao iniciar");

    const versaoAntes = emExecucao.snapshot.playback!.routesVersion;
    const outro = domain.addWaypoint(emExecucao.snapshot, { shipId, position: { x: 8, y: 8 } });
    if (!outro.ok) throw new Error("falhou ao adicionar waypoint");

    expect(outro.snapshot.playback!.routesVersion).toBe(versaoAntes + 1);
  });
});

describe("status derivado", () => {
  it("colapsa edição e ausência de playback em draft", () => {
    expect(domain.deriveStatus(createEmptySnapshot())).toBe("draft");
    expect(domain.deriveStatus(comNavio().snapshot)).toBe("draft");
  });

  it("reflete o modo do playback quando há execução", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!comRota.ok) throw new Error("falhou");
    const emExecucao = domain.startPlayback(comRota.snapshot, 1_000);
    if (!emExecucao.ok) throw new Error("falhou");

    expect(domain.deriveStatus(emExecucao.snapshot)).toBe("playing");
  });
});

describe("edição de waypoints", () => {
  function comRota() {
    const { snapshot, shipId } = comNavio();
    const criada = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!criada.ok) throw new Error("falhou ao criar rota");
    const segunda = domain.addWaypoint(criada.snapshot, { shipId, position: { x: 8, y: 9 } });
    if (!segunda.ok) throw new Error("falhou no segundo waypoint");
    return { snapshot: segunda.snapshot, shipId };
  }

  it("move um waypoint existente", () => {
    const { snapshot, shipId } = comRota();
    const waypointId = snapshot.routes[0]!.waypoints[1]!.id;

    const movido = domain.updateWaypoint(snapshot, {
      shipId,
      waypointId,
      position: { x: 12, y: 13 },
    });

    expect(movido.ok).toBe(true);
    if (!movido.ok) return;
    expect(movido.snapshot.routes[0]!.waypoints[1]!.position).toEqual({ x: 12, y: 13 });
    // O primeiro waypoint fica intacto.
    expect(movido.snapshot.routes[0]!.waypoints[0]!.position).toEqual({ x: 6, y: 6 });
  });

  it("recusa waypoint inexistente", () => {
    const { snapshot, shipId } = comRota();
    const resultado = domain.updateWaypoint(snapshot, {
      shipId,
      waypointId: newEntityId(),
      position: { x: 1, y: 1 },
    });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.rejection.code).toBe("unknown_waypoint");
  });

  it("exclui um waypoint mantendo a rota", () => {
    const { snapshot, shipId } = comRota();
    const waypointId = snapshot.routes[0]!.waypoints[0]!.id;

    const excluido = domain.deleteWaypoint(snapshot, { shipId, waypointId });

    expect(excluido.ok).toBe(true);
    if (!excluido.ok) return;
    expect(excluido.snapshot.routes).toHaveLength(1);
    expect(excluido.snapshot.routes[0]!.waypoints).toHaveLength(1);
  });

  it("remove a rota ao excluir o último waypoint", () => {
    const { snapshot, shipId } = comNavio();
    const criada = domain.addWaypoint(snapshot, { shipId, position: { x: 6, y: 6 } });
    if (!criada.ok) throw new Error("falhou ao criar rota");

    const excluido = domain.deleteWaypoint(criada.snapshot, {
      shipId,
      waypointId: criada.snapshot.routes[0]!.waypoints[0]!.id,
    });

    expect(excluido.ok).toBe(true);
    if (!excluido.ok) return;
    // Rota sem waypoint não tem significado.
    expect(excluido.snapshot.routes).toHaveLength(0);
    expect(() => battleSnapshotSchema.parse(excluido.snapshot)).not.toThrow();
  });
});

describe("redimensionamento do tabuleiro", () => {
  it("aceita crescer", () => {
    const { snapshot } = comNavio();
    const resultado = domain.resizeBoard(snapshot, { width: 40, height: 40 });

    expect(resultado.ok).toBe(true);
    if (resultado.ok) expect(resultado.snapshot.board).toEqual({ width: 40, height: 40 });
  });

  it("recusa encolher deixando navio fora do tabuleiro", () => {
    const { snapshot } = comNavio(); // navio em 5,5
    const resultado = domain.resizeBoard(snapshot, { width: 4, height: 4 });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.rejection.code).toBe("out_of_board");
      expect(resultado.rejection.message).toMatch(/navio/);
    }
  });

  it("recusa encolher deixando waypoint fora do tabuleiro", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 18, y: 18 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");

    const resultado = domain.resizeBoard(comRota.snapshot, { width: 10, height: 10 });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.rejection.message).toMatch(/waypoint/);
  });
});

describe("velocidade da execução", () => {
  it("consolida o tempo percorrido ao mudar de velocidade em andamento", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 15, y: 5 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");
    const iniciado = domain.startPlayback(comRota.snapshot, 1_000);
    if (!iniciado.ok) throw new Error("falhou ao iniciar");

    // 2 s depois, a 1x: 2000 ms percorridos.
    const acelerado = domain.setPlaybackSpeed(iniciado.snapshot, { speed: 4 }, 3_000);

    expect(acelerado.ok).toBe(true);
    if (!acelerado.ok) return;
    expect(acelerado.snapshot.playback?.speed).toBe(4);
    // O já navegado não é recalculado na velocidade nova.
    expect(acelerado.snapshot.playback?.pausedElapsedMs).toBe(2_000);
    expect(acelerado.snapshot.playback?.startedAtServerMs).toBe(3_000);
  });
});

describe("conclusão da execução", () => {
  it("marca finished e fixa o decorrido na duração total", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 15, y: 5 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");
    const iniciado = domain.startPlayback(comRota.snapshot, 1_000);
    if (!iniciado.ok) throw new Error("falhou ao iniciar");

    const duracao = domain.playbackDurationMs(iniciado.snapshot);
    expect(duracao).toBeGreaterThan(0);

    const concluida = domain.finishPlayback(iniciado.snapshot);
    expect(concluida.ok).toBe(true);
    if (!concluida.ok) return;

    expect(concluida.snapshot.playback?.mode).toBe("finished");
    expect(concluida.snapshot.playback?.pausedElapsedMs).toBe(Math.round(duracao));
    expect(domain.deriveStatus(concluida.snapshot)).toBe("finished");
  });

  it("play após finished recomeça do zero", () => {
    const { snapshot, shipId } = comNavio();
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 15, y: 5 } });
    if (!comRota.ok) throw new Error("falhou");
    const iniciado = domain.startPlayback(comRota.snapshot, 1_000);
    if (!iniciado.ok) throw new Error("falhou");
    const concluida = domain.finishPlayback(iniciado.snapshot);
    if (!concluida.ok) throw new Error("falhou");

    const denovo = domain.startPlayback(concluida.snapshot, 9_000);
    expect(denovo.ok).toBe(true);
    if (!denovo.ok) return;

    // Continuar de onde parou deixaria os navios parados no destino.
    expect(denovo.snapshot.playback?.pausedElapsedMs).toBe(0);
  });
});

describe("áreas de conquista (CAP)", () => {
  it("cria com a próxima letra livre e valores padrão", () => {
    const criado = domain.createCap(createEmptySnapshot(), { position: { x: 10, y: 10 } });

    expect(criado.ok).toBe(true);
    if (!criado.ok) return;
    const cap = criado.snapshot.caps[0]!;
    expect(cap.label).toBe("A");
    expect(cap.radius).toBe(BATTLE_LIMITS.defaultCapRadius);
    expect(cap.owner).toBe("neutral");
    expect(cap.captureSeconds).toBe(BATTLE_LIMITS.defaultCaptureSeconds);
  });

  it("atribui letras em sequência", () => {
    let snapshot = createEmptySnapshot();
    for (const esperada of ["A", "B", "C"]) {
      const passo = domain.createCap(snapshot, { position: { x: 5, y: 5 } });
      if (!passo.ok) throw new Error("falhou ao criar CAP");
      snapshot = passo.snapshot;
      expect(snapshot.caps.at(-1)!.label).toBe(esperada);
    }
  });

  it("reaproveita a letra de um CAP excluído", () => {
    let snapshot = createEmptySnapshot();
    for (let i = 0; i < 3; i += 1) {
      const passo = domain.createCap(snapshot, { position: { x: 5, y: 5 } });
      if (!passo.ok) throw new Error("falhou");
      snapshot = passo.snapshot;
    }

    const excluido = domain.deleteCap(snapshot, { capId: snapshot.caps[1]!.id }); // o B
    if (!excluido.ok) throw new Error("falhou ao excluir");

    const novo = domain.createCap(excluido.snapshot, { position: { x: 7, y: 7 } });
    if (!novo.ok) throw new Error("falhou ao recriar");

    expect(novo.snapshot.caps.at(-1)!.label).toBe("B");
  });

  it("recusa acima do limite de CAPs", () => {
    let snapshot = createEmptySnapshot();
    for (let i = 0; i < BATTLE_LIMITS.maxCaps; i += 1) {
      const passo = domain.createCap(snapshot, { position: { x: 5, y: 5 } });
      if (!passo.ok) throw new Error(`falhou no CAP ${i}`);
      snapshot = passo.snapshot;
    }

    const excedente = domain.createCap(snapshot, { position: { x: 5, y: 5 } });
    expect(excedente.ok).toBe(false);
    if (!excedente.ok) expect(excedente.rejection.code).toBe("limit_exceeded");
  });

  it("recusa posição fora do tabuleiro", () => {
    const resultado = domain.createCap(createEmptySnapshot(), { position: { x: 999, y: 1 } });
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.rejection.code).toBe("out_of_board");
  });

  it("move o CAP por commit", () => {
    const criado = domain.createCap(createEmptySnapshot(), { position: { x: 5, y: 5 } });
    if (!criado.ok) throw new Error("falhou");
    const capId = criado.snapshot.caps[0]!.id;

    const movido = domain.commitCapMove(criado.snapshot, { capId, position: { x: 12, y: 8 } });
    expect(movido.ok).toBe(true);
    if (movido.ok) expect(movido.snapshot.caps[0]!.position).toEqual({ x: 12, y: 8 });
  });

  it("ajusta raio, dono e tempo de conquista", () => {
    const criado = domain.createCap(createEmptySnapshot(), { position: { x: 5, y: 5 } });
    if (!criado.ok) throw new Error("falhou");
    const capId = criado.snapshot.caps[0]!.id;

    const atualizado = domain.updateCap(criado.snapshot, {
      capId,
      radius: 3.5,
      owner: "red",
      captureSeconds: 30,
    });

    expect(atualizado.ok).toBe(true);
    if (!atualizado.ok) return;
    const cap = atualizado.snapshot.caps[0]!;
    expect(cap.radius).toBe(3.5);
    expect(cap.owner).toBe("red");
    expect(cap.captureSeconds).toBe(30);
    // O que não foi enviado permanece.
    expect(cap.label).toBe("A");
  });

  it("recusa renomear para uma letra já em uso", () => {
    let snapshot = createEmptySnapshot();
    for (let i = 0; i < 2; i += 1) {
      const passo = domain.createCap(snapshot, { position: { x: 5, y: 5 } });
      if (!passo.ok) throw new Error("falhou");
      snapshot = passo.snapshot;
    }

    const conflito = domain.updateCap(snapshot, { capId: snapshot.caps[1]!.id, label: "A" });

    expect(conflito.ok).toBe(false);
    if (!conflito.ok) expect(conflito.rejection.code).toBe("label_unavailable");
  });

  it("aceita renomear para a própria letra, sem falso conflito", () => {
    const criado = domain.createCap(createEmptySnapshot(), { position: { x: 5, y: 5 } });
    if (!criado.ok) throw new Error("falhou");

    const mesma = domain.updateCap(criado.snapshot, {
      capId: criado.snapshot.caps[0]!.id,
      label: "A",
    });

    expect(mesma.ok).toBe(true);
  });

  it("recusa comandos para CAP inexistente", () => {
    const snapshot = createEmptySnapshot();
    const inexistente = newEntityId();

    for (const resultado of [
      domain.commitCapMove(snapshot, { capId: inexistente, position: { x: 1, y: 1 } }),
      domain.updateCap(snapshot, { capId: inexistente, radius: 2 }),
      domain.deleteCap(snapshot, { capId: inexistente }),
    ]) {
      expect(resultado.ok).toBe(false);
      if (!resultado.ok) expect(resultado.rejection.code).toBe("unknown_cap");
    }
  });
});

describe("anotações", () => {
  it("cria com tom padrão", () => {
    const criada = domain.createAnnotation(createEmptySnapshot(), {
      position: { x: 4, y: 4 },
      text: "DPM CAs",
    });

    expect(criada.ok).toBe(true);
    if (!criada.ok) return;
    expect(criada.snapshot.annotations[0]!.text).toBe("DPM CAs");
    expect(criada.snapshot.annotations[0]!.tone).toBe("neutral");
  });

  it("move, edita texto e exclui", () => {
    const criada = domain.createAnnotation(createEmptySnapshot(), {
      position: { x: 4, y: 4 },
      text: "DD",
    });
    if (!criada.ok) throw new Error("falhou");
    const annotationId = criada.snapshot.annotations[0]!.id;

    const movida = domain.commitAnnotationMove(criada.snapshot, {
      annotationId,
      position: { x: 9, y: 2 },
    });
    if (!movida.ok) throw new Error("falhou ao mover");
    expect(movida.snapshot.annotations[0]!.position).toEqual({ x: 9, y: 2 });

    const editada = domain.updateAnnotation(movida.snapshot, {
      annotationId,
      text: "RADAR CAs",
      tone: "warning",
    });
    if (!editada.ok) throw new Error("falhou ao editar");
    expect(editada.snapshot.annotations[0]!.text).toBe("RADAR CAs");
    expect(editada.snapshot.annotations[0]!.tone).toBe("warning");

    const excluida = domain.deleteAnnotation(editada.snapshot, { annotationId });
    if (!excluida.ok) throw new Error("falhou ao excluir");
    expect(excluida.snapshot.annotations).toHaveLength(0);
  });

  it("recusa acima do limite", () => {
    let snapshot = createEmptySnapshot();
    for (let i = 0; i < BATTLE_LIMITS.maxAnnotations; i += 1) {
      const passo = domain.createAnnotation(snapshot, { position: { x: 1, y: 1 }, text: `n${i}` });
      if (!passo.ok) throw new Error(`falhou na anotação ${i}`);
      snapshot = passo.snapshot;
    }

    const excedente = domain.createAnnotation(snapshot, { position: { x: 1, y: 1 }, text: "extra" });
    expect(excedente.ok).toBe(false);
    if (!excedente.ok) expect(excedente.rejection.code).toBe("limit_exceeded");
  });

  it("recusa comandos para anotação inexistente", () => {
    const resultado = domain.updateAnnotation(createEmptySnapshot(), {
      annotationId: newEntityId(),
      text: "x",
    });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.rejection.code).toBe("unknown_annotation");
  });
});

describe("redimensionar considera CAPs e anotações", () => {
  it("recusa encolher deixando CAP fora do tabuleiro", () => {
    const criado = domain.createCap(createEmptySnapshot(), { position: { x: 18, y: 18 } });
    if (!criado.ok) throw new Error("falhou");

    const resultado = domain.resizeBoard(criado.snapshot, { width: 10, height: 10 });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.rejection.message).toMatch(/CAP/);
  });

  it("recusa encolher deixando anotação fora do tabuleiro", () => {
    const criada = domain.createAnnotation(createEmptySnapshot(), {
      position: { x: 19, y: 19 },
      text: "canto",
    });
    if (!criada.ok) throw new Error("falhou");

    const resultado = domain.resizeBoard(criada.snapshot, { width: 10, height: 10 });

    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.rejection.message).toMatch(/anota/);
  });
});

describe("duração da execução", () => {
  function comRotaLonga() {
    const { snapshot, shipId } = comNavio(); // navio em 5,5
    const comRota = domain.addWaypoint(snapshot, { shipId, position: { x: 5, y: 17 } });
    if (!comRota.ok) throw new Error("falhou ao criar rota");
    return { snapshot: comRota.snapshot, shipId };
  }

  it("não depende da velocidade do playback", () => {
    const { snapshot } = comRotaLonga();

    const aUm = domain.playbackDurationMs(snapshot);

    const acelerado = domain.setPlaybackSpeed(snapshot, { speed: 8 }, 0);
    if (!acelerado.ok) throw new Error("falhou ao acelerar");

    // A duração é propriedade do cenário. A velocidade só muda quanto relógio
    // real se gasta assistindo — aplicá-la aqui a contaria duas vezes, e a 8x a
    // execução correria 64 vezes mais rápido.
    expect(domain.playbackDurationMs(acelerado.snapshot)).toBeCloseTo(aUm, 5);
  });

  it("acrescenta tempo para a conquista resolver quando um navio para no CAP", () => {
    const { snapshot, shipId } = comRotaLonga();

    const semCap = domain.playbackDurationMs(snapshot);

    // CAP no ponto final da rota: o navio chega e permanece.
    const comCap = domain.createCap(snapshot, {
      position: { x: 5, y: 17 },
      radius: 2,
      captureSeconds: 40,
    });
    if (!comCap.ok) throw new Error("falhou ao criar CAP");

    const comConquista = domain.playbackDurationMs(comCap.snapshot);

    // Sem essa cauda a execução terminaria na chegada, e como a travessia leva
    // segundos contra os 40 s da conquista, nenhum CAP seria conquistado.
    expect(comConquista).toBeCloseTo(semCap + 40_000, 5);
    void shipId;
  });

  it("não acrescenta cauda quando nenhum navio termina dentro de um CAP", () => {
    const { snapshot } = comRotaLonga();
    const semCap = domain.playbackDurationMs(snapshot);

    // CAP longe do fim da rota: seria tempo morto assistindo cenário parado.
    const comCap = domain.createCap(snapshot, {
      position: { x: 18, y: 2 },
      radius: 1,
      captureSeconds: 60,
    });
    if (!comCap.ok) throw new Error("falhou");

    expect(domain.playbackDurationMs(comCap.snapshot)).toBeCloseTo(semCap, 5);
  });

  it("cauda vale também para navio já parado dentro do CAP", () => {
    const { snapshot, shipId } = comRotaLonga();

    // Um segundo navio, sem rota, dentro de um CAP.
    const outro = domain.createShip(snapshot, {
      kind: "cruiser",
      owner: "red",
      position: { x: 15, y: 15 },
      rotation: 0,
    });
    if (!outro.ok) throw new Error("falhou");

    const comCap = domain.createCap(outro.snapshot, {
      position: { x: 15, y: 15 },
      radius: 2,
      captureSeconds: 25,
    });
    if (!comCap.ok) throw new Error("falhou");

    const travessia = domain.playbackDurationMs(snapshot);
    expect(domain.playbackDurationMs(comCap.snapshot)).toBeCloseTo(travessia + 25_000, 5);
    void shipId;
  });
});
