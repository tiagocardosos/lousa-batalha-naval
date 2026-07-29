import { describe, expect, it } from "vitest";
import {
  BATTLE_LIMITS,
  battleSnapshotSchema,
  CLIENT_MESSAGE,
  clientPayloadSchemas,
  createEmptySnapshot,
  isPersistingMessage,
  isValidBattleId,
  migrateSnapshot,
  newBattleId,
  newEntityId,
  nextCapLabel,
  SCHEMA_VERSION,
  type BattleSnapshot,
  type PersistedCap,
} from "../src/index.js";

/**
 * Testes do contrato durável.
 *
 * Estas invariantes valem para servidor e frontend ao mesmo tempo, e várias
 * delas são requisitos do PRD escritos de forma executável — em especial
 * RF-08 e RF-09, que separam commit de estado transitório.
 */

describe("battleId", () => {
  it("gera ULID que passa na própria validação", () => {
    for (let i = 0; i < 50; i += 1) {
      expect(isValidBattleId(newBattleId())).toBe(true);
    }
  });

  it("cabe em VARCHAR(32), como exige o modelo persistente", () => {
    expect(newBattleId()).toHaveLength(26);
  });

  it("rejeita formatos que não são ULID (RNF-07)", () => {
    const invalidos = [
      "",
      "abc",
      newBattleId().toLowerCase(),
      `${newBattleId()}X`,
      newBattleId().slice(0, 25),
      // UUID canônico: 36 caracteres, não caberia na coluna.
      "0191b6c2-9a2f-7c3d-8e4f-5a6b7c8d9e0f",
      // Crockford base32 exclui I, L, O e U.
      `I${newBattleId().slice(1)}`,
      `${newBattleId().slice(0, 25)}U`,
    ];

    for (const valor of invalidos) {
      expect(isValidBattleId(valor), `deveria rejeitar: ${valor}`).toBe(false);
    }
  });
});

describe("snapshot inicial", () => {
  it("é válido e nasce sem playback", () => {
    const snapshot = createEmptySnapshot();

    expect(() => battleSnapshotSchema.parse(snapshot)).not.toThrow();
    expect(snapshot.schemaVersion).toBe(SCHEMA_VERSION);
    expect(snapshot.ships).toHaveLength(0);
    expect(snapshot.routes).toHaveLength(0);
    // Uma batalha em `draft` nunca esteve em execução.
    expect(snapshot.playback).toBeNull();
  });
});

describe("migração de snapshot", () => {
  it("aceita a versão corrente sem alterá-la", () => {
    const snapshot = createEmptySnapshot();
    expect(migrateSnapshot(snapshot)).toEqual(snapshot);
  });

  it("recusa snapshot gravado por um servidor mais novo", () => {
    const doFuturo = { ...createEmptySnapshot(), schemaVersion: SCHEMA_VERSION + 1 };

    // Falhar alto é intencional: interpretar um formato desconhecido corromperia
    // o cenário de forma silenciosa.
    expect(() => migrateSnapshot(doFuturo)).toThrow(/mais novo/);
  });

  it("recusa payload sem schemaVersion", () => {
    expect(() => migrateSnapshot({ ships: [] })).toThrow(/schemaVersion/);
  });
});

describe("integridade referencial do snapshot", () => {
  function snapshotComNavioERota(): BattleSnapshot {
    const shipId = newEntityId();
    return {
      ...createEmptySnapshot(),
      ships: [
        {
          id: shipId,
          kind: "destroyer",
          name: "Tamandaré",
          owner: "blue",
          position: { x: 3, y: 4 },
          rotation: 90,
          length: 2,
        },
      ],
      routes: [
        {
          id: newEntityId(),
          shipId,
          waypoints: [{ id: newEntityId(), position: { x: 5, y: 6 } }],
        },
      ],
    };
  }

  it("aceita rota que aponta para navio existente", () => {
    expect(() => battleSnapshotSchema.parse(snapshotComNavioERota())).not.toThrow();
  });

  it("rejeita rota órfã", () => {
    const snapshot = snapshotComNavioERota();
    snapshot.routes[0]!.shipId = newEntityId();

    expect(() => battleSnapshotSchema.parse(snapshot)).toThrow(/navio inexistente/);
  });

  it("rejeita cenário acima do limite de waypoints (PRD 24)", () => {
    const snapshot = snapshotComNavioERota();
    const shipId = snapshot.ships[0]!.id;
    const excesso = BATTLE_LIMITS.maxWaypointsPerBattle + 1;

    // Distribuído em várias rotas: o limite é por batalha, não por rota.
    const porRota = BATTLE_LIMITS.maxWaypointsPerRoute;
    snapshot.routes = [];
    for (let restante = excesso; restante > 0; restante -= porRota) {
      snapshot.routes.push({
        id: newEntityId(),
        shipId,
        waypoints: Array.from({ length: Math.min(porRota, restante) }, () => ({
          id: newEntityId(),
          position: { x: 1, y: 1 },
        })),
      });
    }

    expect(() => battleSnapshotSchema.parse(snapshot)).toThrow(/waypoints/);
  });
});

describe("protocolo: commit versus estado transitório (RF-08, RF-09)", () => {
  it("não persiste preview, cursor nem seleção", () => {
    expect(isPersistingMessage(CLIENT_MESSAGE.shipMovePreview)).toBe(false);
    expect(isPersistingMessage(CLIENT_MESSAGE.cursorMove)).toBe(false);
    expect(isPersistingMessage(CLIENT_MESSAGE.selectionChange)).toBe(false);
  });

  it("persiste commits e alterações estruturais (PRD 12.1)", () => {
    const persistentes = [
      CLIENT_MESSAGE.shipMoveCommit,
      CLIENT_MESSAGE.shipCreate,
      CLIENT_MESSAGE.shipDelete,
      CLIENT_MESSAGE.waypointAdd,
      CLIENT_MESSAGE.waypointUpdate,
      CLIENT_MESSAGE.waypointDelete,
      CLIENT_MESSAGE.routeClear,
      CLIENT_MESSAGE.boardResize,
      CLIENT_MESSAGE.playbackPlay,
      CLIENT_MESSAGE.playbackPause,
      CLIENT_MESSAGE.playbackReset,
      CLIENT_MESSAGE.playbackSpeed,
    ] as const;

    for (const nome of persistentes) {
      expect(isPersistingMessage(nome), `${nome} deveria persistir`).toBe(true);
    }
  });

  it("toda mensagem de cliente tem schema de validação", () => {
    // Impede que uma mensagem nova entre em produção sem validação (RNF-07).
    for (const nome of Object.values(CLIENT_MESSAGE)) {
      expect(clientPayloadSchemas[nome], `sem schema para ${nome}`).toBeDefined();
    }
  });

  it("valida payloads mal formados de movimento", () => {
    const schema = clientPayloadSchemas[CLIENT_MESSAGE.shipMoveCommit];

    expect(schema.safeParse({ shipId: newEntityId(), position: { x: 1, y: 2 }, rotation: 0 }).success).toBe(true);
    // Rotação fora de [0, 360).
    expect(schema.safeParse({ shipId: newEntityId(), position: { x: 1, y: 2 }, rotation: 360 }).success).toBe(false);
    // shipId que não é ULID: nunca confiar em identificador do cliente.
    expect(schema.safeParse({ shipId: "ship-1", position: { x: 1, y: 2 }, rotation: 0 }).success).toBe(false);
    // Posição não finita.
    expect(schema.safeParse({ shipId: newEntityId(), position: { x: Infinity, y: 0 }, rotation: 0 }).success).toBe(false);
  });
});

describe("migração v1 para v2 (CAPs e anotações)", () => {
  /** Snapshot exatamente como as batalhas gravadas antes da versão 2. */
  function snapshotV1(): Record<string, unknown> {
    return {
      schemaVersion: 1,
      board: { width: 20, height: 20 },
      ships: [
        {
          id: newEntityId(),
          kind: "battleship",
          name: "São Paulo",
          owner: "blue",
          position: { x: 4, y: 6 },
          rotation: 90,
          length: 4,
        },
      ],
      routes: [],
      playback: null,
    };
  }

  it("abre um snapshot v1 e acrescenta as listas novas vazias", () => {
    const migrado = migrateSnapshot(snapshotV1());

    expect(migrado.schemaVersion).toBe(2);
    expect(migrado.caps).toEqual([]);
    expect(migrado.annotations).toEqual([]);
    // O que já existia continua intacto — é o ponto da migração.
    expect(migrado.ships).toHaveLength(1);
    expect(migrado.ships[0]!.name).toBe("São Paulo");
    expect(migrado.ships[0]!.position).toEqual({ x: 4, y: 6 });
  });

  it("preserva rotas e playback de um cenário v1 em execução", () => {
    const base = snapshotV1();
    const shipId = (base.ships as Array<{ id: string }>)[0]!.id;
    const v1 = {
      ...base,
      routes: [
        { id: newEntityId(), shipId, waypoints: [{ id: newEntityId(), position: { x: 9, y: 9 } }] },
      ],
      playback: { mode: "paused", speed: 2, routesVersion: 3, pausedElapsedMs: 4_000 },
    };

    const migrado = migrateSnapshot(v1);

    expect(migrado.routes).toHaveLength(1);
    expect(migrado.playback?.mode).toBe("paused");
    expect(migrado.playback?.pausedElapsedMs).toBe(4_000);
    expect(migrado.caps).toEqual([]);
  });

  it("não mexe num snapshot que já está na versão corrente", () => {
    const atual = createEmptySnapshot();
    expect(migrateSnapshot(atual)).toEqual(atual);
  });
});

describe("CAPs no contrato", () => {
  function comCap(overrides: Partial<PersistedCap> = {}): BattleSnapshot {
    return {
      ...createEmptySnapshot(),
      caps: [
        {
          id: newEntityId(),
          label: "A",
          position: { x: 10, y: 10 },
          radius: 2,
          owner: "neutral",
          captureSeconds: 60,
          ...overrides,
        },
      ],
    };
  }

  it("aceita um CAP válido", () => {
    expect(() => battleSnapshotSchema.parse(comCap())).not.toThrow();
  });

  it("rejeita rótulo que não é uma única letra maiúscula", () => {
    for (const label of ["a", "AB", "1", "", "Á"]) {
      expect(
        battleSnapshotSchema.safeParse(comCap({ label })).success,
        `deveria rejeitar rótulo ${JSON.stringify(label)}`,
      ).toBe(false);
    }
  });

  it("rejeita rótulos repetidos, que tornariam o diagrama ambíguo", () => {
    const snapshot = comCap();
    snapshot.caps.push({ ...snapshot.caps[0]!, id: newEntityId() });

    expect(() => battleSnapshotSchema.parse(snapshot)).toThrow(/rótulo de CAP repetido/);
  });

  it("rejeita raio fora dos limites", () => {
    expect(battleSnapshotSchema.safeParse(comCap({ radius: 0.1 })).success).toBe(false);
    expect(battleSnapshotSchema.safeParse(comCap({ radius: 99 })).success).toBe(false);
  });

  it("rejeita acima do limite de CAPs", () => {
    const snapshot = createEmptySnapshot();
    for (let i = 0; i <= BATTLE_LIMITS.maxCaps; i += 1) {
      snapshot.caps.push({
        id: newEntityId(),
        label: String.fromCharCode(65 + i),
        position: { x: 1, y: 1 },
        radius: 2,
        owner: "neutral",
        captureSeconds: 60,
      });
    }

    expect(battleSnapshotSchema.safeParse(snapshot).success).toBe(false);
  });

  it("atribui a próxima letra livre, reaproveitando as liberadas", () => {
    const comAeC: PersistedCap[] = ["A", "C", "D"].map((label) => ({
      id: newEntityId(),
      label,
      position: { x: 1, y: 1 },
      radius: 2,
      owner: "neutral" as const,
      captureSeconds: 60,
    }));

    // B foi excluído: a próxima criação deve ocupá-lo, não continuar em E.
    expect(nextCapLabel(comAeC)).toBe("B");
    expect(nextCapLabel([])).toBe("A");
  });

  it("devolve nulo quando o alfabeto acabou", () => {
    const todas: PersistedCap[] = Array.from({ length: 26 }, (_, i) => ({
      id: newEntityId(),
      label: String.fromCharCode(65 + i),
      position: { x: 1, y: 1 },
      radius: 2,
      owner: "neutral" as const,
      captureSeconds: 60,
    }));

    expect(nextCapLabel(todas)).toBeNull();
  });
});

describe("anotações no contrato", () => {
  it("aceita texto dentro do limite e rejeita fora", () => {
    const base = createEmptySnapshot();
    const anotacao = { id: newEntityId(), position: { x: 5, y: 5 }, tone: "neutral" as const };

    expect(
      battleSnapshotSchema.safeParse({
        ...base,
        annotations: [{ ...anotacao, text: "DPM CAs" }],
      }).success,
    ).toBe(true);

    expect(
      battleSnapshotSchema.safeParse({ ...base, annotations: [{ ...anotacao, text: "" }] }).success,
    ).toBe(false);

    expect(
      battleSnapshotSchema.safeParse({
        ...base,
        annotations: [{ ...anotacao, text: "x".repeat(BATTLE_LIMITS.maxAnnotationLength + 1) }],
      }).success,
    ).toBe(false);
  });
});
