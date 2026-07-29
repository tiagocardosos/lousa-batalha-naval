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
  SCHEMA_VERSION,
  type BattleSnapshot,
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
