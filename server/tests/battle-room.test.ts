import {
  BATTLE_ROOM_NAME,
  CLIENT_MESSAGE,
  createEmptySnapshot,
  newBattleId,
  newEntityId,
  SERVER_MESSAGE,
  type BattleSnapshot,
} from "@battle/shared";
import { matchMaker, Server } from "@colyseus/core";
import { boot, type ColyseusTestServer } from "@colyseus/testing";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BattleRoom } from "../src/infrastructure/colyseus/BattleRoom.js";
import type { BattleState } from "../src/infrastructure/colyseus/BattleState.js";
import { InMemoryBattleRepository } from "./support/InMemoryBattleRepository.js";

/**
 * Comportamento da Room: restauração do snapshot, separação entre commit e
 * transitório, e unicidade da sala por batalha.
 *
 * Roda com repositório em memória — sem Docker. É o que a regra de dependência
 * das camadas compra.
 */

const PORTA = 2987;
const DEBOUNCE_FOLGA_MS = 900;

let colyseus: ColyseusTestServer;
let repository: InMemoryBattleRepository;

async function semearBatalha(snapshot: BattleSnapshot = createEmptySnapshot()): Promise<string> {
  const battleId = newBattleId();
  await repository.create({ battleId, title: "Cenário de teste", snapshot });
  return battleId;
}

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function esperarPor(
  predicado: () => boolean,
  descricao: string,
  timeoutMs = 5_000,
): Promise<void> {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    // O predicado pode lançar: `client.state` só existe depois do primeiro
    // patch decodificado, então acessar `client.state.ships` antes disso é
    // TypeError, não "condição falsa".
    try {
      if (predicado()) return;
    } catch {
      // ainda não há estado; segue tentando
    }
    await esperar(20);
  }
  throw new Error(`tempo limite esperando: ${descricao}`);
}

beforeAll(async () => {
  repository = new InMemoryBattleRepository();
  BattleRoom.useRepository(repository);

  const server = new Server({
    transport: new WebSocketTransport(),
    greet: false,
    gracefullyShutdown: false,
  });

  // `filterBy` é o que torna a sala localizável por battleId e serializa a
  // criação concorrente. Ver docs/adr/0003-uma-room-por-batalha.md.
  server.define(BATTLE_ROOM_NAME, BattleRoom).filterBy(["battleId"]);

  colyseus = await boot(server, PORTA);
});

afterAll(async () => {
  await colyseus.shutdown();
});

afterEach(async () => {
  await colyseus.cleanup();
});

describe("restauração do snapshot", () => {
  it("carrega navios e rotas salvos antes de aceitar comandos", async () => {
    const shipId = newEntityId();
    const battleId = await semearBatalha({
      ...createEmptySnapshot(),
      ships: [
        {
          id: shipId,
          kind: "battleship",
          name: "Minas Gerais",
          owner: "red",
          position: { x: 7, y: 11 },
          rotation: 90,
          length: 4,
        },
      ],
      routes: [
        {
          id: newEntityId(),
          shipId,
          waypoints: [{ id: newEntityId(), position: { x: 8, y: 12 } }],
        },
      ],
    });

    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });

    expect(room.state.ready).toBe(true);
    expect(room.state.battleId).toBe(battleId);
    expect(room.state.ships.size).toBe(1);
    expect(room.state.ships.get(shipId)?.name).toBe("Minas Gerais");
    expect(room.state.ships.get(shipId)?.x).toBe(7);
    expect(room.state.routes.size).toBe(1);
  });

  it("sincroniza o cenário restaurado até o cliente", async () => {
    const battleId = await semearBatalha({
      ...createEmptySnapshot(),
      ships: [
        {
          id: newEntityId(),
          kind: "submarine",
          name: "Tamoio",
          owner: "blue",
          position: { x: 3, y: 4 },
          rotation: 0,
          length: 3,
        },
      ],
    });

    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    await esperarPor(() => client.state.ships.size === 1, "navio restaurado chega ao cliente");
    expect([...client.state.ships.values()][0]?.name).toBe("Tamoio");
  });

  it("publica o battleId na metadata para diagnóstico", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom(BATTLE_ROOM_NAME, { battleId });

    expect(colyseus.getRoomById(room.roomId).metadata).toMatchObject({ battleId });
  });

  it("recusa criar sala para batalha inexistente", async () => {
    await expect(
      colyseus.createRoom(BATTLE_ROOM_NAME, { battleId: newBattleId() }),
    ).rejects.toThrow();
  });

  it("recusa criar sala com battleId malformado", async () => {
    await expect(
      colyseus.createRoom(BATTLE_ROOM_NAME, { battleId: "nao-e-ulid" }),
    ).rejects.toThrow();
  });
});

describe("commit versus transitório (RF-08, RF-09)", () => {
  it("commit de criação persiste e sincroniza", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);
    const gravacoesAntes = repository.saveCount;

    client.send(CLIENT_MESSAGE.shipCreate, {
      kind: "destroyer",
      owner: "blue",
      position: { x: 2, y: 2 },
      rotation: 0,
    });

    await esperarPor(() => client.state.ships.size === 1, "navio criado chega ao cliente");
    await esperar(DEBOUNCE_FOLGA_MS);

    expect(repository.saveCount).toBe(gravacoesAntes + 1);
    expect(repository.peek(battleId)?.snapshot.ships).toHaveLength(1);
  });

  it("preview sincroniza mas NÃO persiste", async () => {
    const shipId = newEntityId();
    const battleId = await semearBatalha({
      ...createEmptySnapshot(),
      ships: [
        {
          id: shipId,
          kind: "cruiser",
          name: "Barroso",
          owner: "blue",
          position: { x: 1, y: 1 },
          rotation: 0,
          length: 3,
        },
      ],
    });

    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);
    const gravacoesAntes = repository.saveCount;

    // Simula o arraste: muitos previews, nenhum commit.
    for (let passo = 1; passo <= 15; passo += 1) {
      client.send(CLIENT_MESSAGE.shipMovePreview, {
        shipId,
        position: { x: 1 + passo, y: 1 },
        rotation: 0,
      });
      await esperar(15);
    }

    await esperarPor(() => client.state.previews.size === 1, "preview chega ao cliente");
    await esperar(DEBOUNCE_FOLGA_MS);

    // O núcleo do RF-09: preview é colaborativo mas não durável.
    expect(repository.saveCount).toBe(gravacoesAntes);
    expect(repository.peek(battleId)?.snapshot.ships[0]?.position).toEqual({ x: 1, y: 1 });
    expect(client.state.previews.get(shipId)?.x).toBe(16);
  });

  it("commit após o arraste grava uma vez e limpa o preview (CT-08)", async () => {
    const shipId = newEntityId();
    const battleId = await semearBatalha({
      ...createEmptySnapshot(),
      ships: [
        {
          id: shipId,
          kind: "cruiser",
          name: "Barroso",
          owner: "blue",
          position: { x: 1, y: 1 },
          rotation: 0,
          length: 3,
        },
      ],
    });

    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);
    const gravacoesAntes = repository.saveCount;

    for (let passo = 1; passo <= 10; passo += 1) {
      client.send(CLIENT_MESSAGE.shipMovePreview, {
        shipId,
        position: { x: 1 + passo, y: 1 },
        rotation: 0,
      });
      await esperar(10);
    }

    client.send(CLIENT_MESSAGE.shipMoveCommit, {
      shipId,
      position: { x: 11, y: 1 },
      rotation: 90,
    });

    await esperarPor(
      () => client.state.ships.get(shipId)?.x === 11,
      "posição final chega ao cliente",
    );
    await esperar(DEBOUNCE_FOLGA_MS);

    expect(repository.saveCount).toBe(gravacoesAntes + 1);
    expect(repository.peek(battleId)?.snapshot.ships[0]?.position).toEqual({ x: 11, y: 1 });
    // O preview cumpriu o papel e sai do estado.
    expect(client.state.previews.size).toBe(0);
  });

  it("previews nunca aparecem no snapshot gravado", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    client.send(CLIENT_MESSAGE.shipCreate, {
      kind: "destroyer",
      owner: "blue",
      position: { x: 2, y: 2 },
      rotation: 0,
    });
    await esperarPor(() => client.state.ships.size === 1, "navio criado");
    await esperar(DEBOUNCE_FOLGA_MS);

    const gravado = JSON.stringify(repository.peek(battleId)?.snapshot);
    for (const campo of ["preview", "participant", "cursor", "selected", "session"]) {
      expect(gravado.toLowerCase()).not.toContain(campo);
    }
  });
});

describe("validação de comandos (RNF-07)", () => {
  it("recusa payload malformado sem alterar o estado", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    const recusas: unknown[] = [];
    client.onMessage(SERVER_MESSAGE.commandRejected, (payload) => recusas.push(payload));

    // Rotação fora de [0, 360) e identificador que não é ULID.
    client.send(CLIENT_MESSAGE.shipCreate, {
      kind: "destroyer",
      owner: "blue",
      position: { x: 2, y: 2 },
      rotation: 999,
    });
    client.send(CLIENT_MESSAGE.shipDelete, { shipId: "ship-1" });

    await esperarPor(() => recusas.length >= 2, "duas recusas recebidas");
    expect(client.state.ships.size).toBe(0);
  });

  it("recusa comando para navio inexistente", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    const recusas: Array<{ code: string }> = [];
    client.onMessage(SERVER_MESSAGE.commandRejected, (payload) =>
      recusas.push(payload as { code: string }),
    );

    client.send(CLIENT_MESSAGE.shipMoveCommit, {
      shipId: newEntityId(),
      position: { x: 1, y: 1 },
      rotation: 0,
    });

    await esperarPor(() => recusas.length >= 1, "recusa recebida");
    expect(recusas[0]?.code).toBe("unknown_ship");
  });
});

describe("uma Room autoritativa por batalha (CT-07)", () => {
  it("duas entradas concorrentes reutilizam a mesma sala", async () => {
    const battleId = await semearBatalha();

    // Sem sala ativa: as duas chamadas correm para criar.
    const [primeira, segunda] = await Promise.all([
      matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId }),
      matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId }),
    ]);

    expect(primeira.room.roomId).toBe(segunda.room.roomId);

    const salas = await matchMaker.query({ name: BATTLE_ROOM_NAME });
    expect(salas.filter((sala) => sala.battleId === battleId)).toHaveLength(1);
  });

  it("batalhas distintas recebem salas distintas (RF-11)", async () => {
    const primeiraBatalha = await semearBatalha();
    const segundaBatalha = await semearBatalha();

    const a = await matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId: primeiraBatalha });
    const b = await matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId: segundaBatalha });

    expect(a.room.roomId).not.toBe(segundaBatalha);
    expect(a.room.roomId).not.toBe(b.room.roomId);
  });
});

describe("participantes", () => {
  it("registra e remove participante conectado", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room, { battleId, nickname: "tiago" });

    await esperarPor(() => client.state.participants.size === 1, "participante registrado");
    expect([...client.state.participants.values()][0]?.nickname).toBe("tiago");
  });
});

describe("gravação final no descarte (PRD 12.3)", () => {
  it("grava alteração pendente antes de descartar a sala", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    client.send(CLIENT_MESSAGE.shipCreate, {
      kind: "carrier",
      owner: "red",
      position: { x: 4, y: 4 },
      rotation: 0,
    });
    await esperarPor(() => client.state.ships.size === 1, "navio criado");

    // Descarta ANTES de a janela de debounce fechar: sem a gravação final, a
    // alteração seria perdida.
    await room.disconnect();

    expect(repository.peek(battleId)?.snapshot.ships).toHaveLength(1);
  });
});

describe("execução do playback", () => {
  /** Cenário com um navio e uma rota longa o bastante para observar o avanço. */
  async function comRota(): Promise<string> {
    const shipId = newEntityId();
    return semearBatalha({
      ...createEmptySnapshot(),
      ships: [
        {
          id: shipId,
          kind: "destroyer",
          name: "Tamandaré",
          owner: "blue",
          position: { x: 0, y: 0 },
          rotation: 0,
          length: 2,
        },
      ],
      routes: [
        {
          id: newEntityId(),
          shipId,
          waypoints: [{ id: newEntityId(), position: { x: 18, y: 0 } }],
        },
      ],
    });
  }

  it("recusa play sem rota", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    const recusas: Array<{ code: string }> = [];
    client.onMessage(SERVER_MESSAGE.commandRejected, (payload) =>
      recusas.push(payload as { code: string }),
    );

    client.send(CLIENT_MESSAGE.playbackPlay, {});

    await esperarPor(() => recusas.length >= 1, "recusa de play recebida");
    expect(recusas[0]?.code).toBe("playback_locked");
  });

  it("avança o tempo decorrido e o publica para o cliente", async () => {
    const battleId = await comRota();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    await esperarPor(() => client.state.playbackDurationMs > 0, "duração calculada");
    expect(client.state.playbackElapsedMs).toBe(0);

    client.send(CLIENT_MESSAGE.playbackPlay, {});
    await esperarPor(() => client.state.playbackMode === "playing", "execução iniciada");

    // O servidor conta o tempo; o cliente só recebe o decorrido pronto.
    await esperarPor(() => client.state.playbackElapsedMs > 200, "tempo avançou");

    client.send(CLIENT_MESSAGE.playbackPause, {});
    await esperarPor(() => client.state.playbackMode === "paused", "execução pausada");

    const congelado = client.state.playbackElapsedMs;
    await esperar(500);
    // Pausado significa parado: o laço de simulação foi encerrado.
    expect(client.state.playbackElapsedMs).toBe(congelado);
  });

  it("conclui a execução e persiste o modo finished", async () => {
    const battleId = await comRota();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    await esperarPor(() => client.state.playbackDurationMs > 0, "duração calculada");
    // Velocidade alta encurta a travessia sem alterar a geometria.
    client.send(CLIENT_MESSAGE.playbackSpeed, { speed: 16 });
    client.send(CLIENT_MESSAGE.playbackPlay, {});

    await esperarPor(() => client.state.playbackMode === "finished", "execução concluída", 15_000);

    expect(client.state.playbackElapsedMs).toBe(client.state.playbackDurationMs);

    await esperar(DEBOUNCE_FOLGA_MS);
    expect(repository.peek(battleId)?.snapshot.playback?.mode).toBe("finished");
  });

  it("reset devolve o cenário ao início", async () => {
    const battleId = await comRota();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });
    const client = await colyseus.connectTo(room);

    await esperarPor(() => client.state.playbackDurationMs > 0, "duração calculada");
    client.send(CLIENT_MESSAGE.playbackPlay, {});
    await esperarPor(() => client.state.playbackElapsedMs > 200, "tempo avançou");

    client.send(CLIENT_MESSAGE.playbackReset, {});
    await esperarPor(() => client.state.playbackMode === "editing", "voltou para edição");

    expect(client.state.playbackElapsedMs).toBe(0);
    // A posição persistida do navio nunca foi alterada pela execução: ela é
    // derivada da rota e do tempo, então o Reset basta.
    const navio = [...client.state.ships.values()][0];
    expect(navio?.x).toBe(0);
    expect(navio?.y).toBe(0);
  });
});

describe("cobertura do protocolo", () => {
  /**
   * Impede a omissão que já aconteceu: `playback.speed` estava declarado em
   * `CLIENT_MESSAGE` com schema de validação, mas sem handler na Room — o
   * comando era aceito pelo contrato e silenciosamente ignorado em execução.
   */
  it("a Room registra handler para toda mensagem declarada", async () => {
    const battleId = await semearBatalha();
    const room = await colyseus.createRoom<BattleState>(BATTLE_ROOM_NAME, { battleId });

    const registrados = Object.keys(
      (room as unknown as { onMessageHandlers: Record<string, unknown> }).onMessageHandlers,
    );

    const declarados = Object.values(CLIENT_MESSAGE);
    const ausentes = declarados.filter((nome) => !registrados.includes(nome));

    expect(ausentes, `mensagens sem handler: ${ausentes.join(", ")}`).toEqual([]);
  });
});
