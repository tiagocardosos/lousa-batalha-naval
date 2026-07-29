import { createEmptySnapshot, newBattleId, type BattleSnapshot } from "@battle/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersistenceScheduler } from "../src/application/PersistenceScheduler.js";
import { logger } from "../src/logger.js";
import { InMemoryBattleRepository } from "./support/InMemoryBattleRepository.js";

/**
 * Comportamento do debounce e do controle de versão (PRD 12.2 e 12.4).
 *
 * Usa timers falsos: o valor real de `PERSISTENCE_DEBOUNCE_MS` não importa aqui,
 * o que importa é a agregação e o tratamento de falha.
 */

const DEBOUNCE_MS = 500;

async function montar() {
  const repository = new InMemoryBattleRepository();
  const battleId = newBattleId();
  await repository.create({ battleId, title: "Teste", snapshot: createEmptySnapshot() });

  let snapshot: BattleSnapshot = createEmptySnapshot();

  const scheduler = new PersistenceScheduler({
    battleId,
    repository,
    // Silencioso: o teste verifica comportamento, não saída de log.
    logger: logger.child({ suite: "persistence-scheduler" }),
    debounceMs: DEBOUNCE_MS,
    initialVersion: 0,
    readSnapshot: () => snapshot,
    readStatus: () => "draft",
    onStatusChange: () => {},
  });

  return {
    repository,
    battleId,
    scheduler,
    setSnapshot: (proximo: BattleSnapshot) => {
      snapshot = proximo;
    },
  };
}

describe("debounce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("agrega commits em sequência rápida numa única gravação (CT-08)", async () => {
    const { repository, scheduler } = await montar();

    // Simula o que acontece ao soltar o navio depois de vários passos: o preview
    // não chega aqui, mas commits próximos chegam.
    for (let i = 0; i < 20; i += 1) {
      scheduler.markDirty();
      await vi.advanceTimersByTimeAsync(10);
    }

    expect(repository.saveCount).toBe(0);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(repository.saveCount).toBe(1);
    expect(scheduler.status.dirty).toBe(false);
    expect(scheduler.status.lastSavedVersion).toBe(1);
  });

  it("grava duas vezes quando os commits estão separados pela janela", async () => {
    const { repository, scheduler } = await montar();

    scheduler.markDirty();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    scheduler.markDirty();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(repository.saveCount).toBe(2);
    expect(scheduler.status.lastSavedVersion).toBe(2);
  });

  it("não grava nada se nunca foi marcado como sujo", async () => {
    const { repository, scheduler } = await montar();

    await scheduler.flush("teste");

    expect(repository.saveCount).toBe(0);
    expect(scheduler.status.lastSavedVersion).toBe(0);
  });
});

describe("versão", () => {
  it("cresce monotonicamente a cada gravação aceita (RF-10)", async () => {
    const { scheduler } = await montar();
    const versoes: number[] = [];

    for (let i = 0; i < 5; i += 1) {
      scheduler.markDirty();
      await scheduler.flush("teste");
      versoes.push(scheduler.status.lastSavedVersion);
    }

    expect(versoes).toEqual([1, 2, 3, 4, 5]);
  });

  it("detecta conflito e mantém o snapshot sujo", async () => {
    const { repository, battleId, scheduler } = await montar();

    // Outro escritor avança a versão por fora: é o sintoma de duas Rooms
    // autoritativas para a mesma batalha.
    await repository.saveSnapshot({
      battleId,
      snapshot: createEmptySnapshot(),
      status: "draft",
      expectedVersion: 0,
    });

    scheduler.markDirty();
    await scheduler.flush("teste");

    expect(scheduler.status.dirty).toBe(true);
    expect(scheduler.status.error).toMatch(/conflito de versão/);
  });
});

describe("falha de gravação (CT-09)", () => {
  it("mantém sujo e reaproveita a alteração na tentativa seguinte", async () => {
    const { repository, scheduler } = await montar();

    repository.failNextSaveWith = new Error("connection refused");

    scheduler.markDirty();
    await scheduler.flush("primeira tentativa");

    expect(repository.saveCount).toBe(0);
    // Perder a marcação aqui perderia a alteração de verdade.
    expect(scheduler.status.dirty).toBe(true);
    expect(scheduler.status.error).toMatch(/connection refused/);

    await scheduler.flush("segunda tentativa");

    expect(repository.saveCount).toBe(1);
    expect(scheduler.status.dirty).toBe(false);
    expect(scheduler.status.error).toBeNull();
  });
});

describe("gravação final", () => {
  it("grava o pendente e para de aceitar novas marcações (PRD 12.3)", async () => {
    const { repository, scheduler } = await montar();

    scheduler.markDirty();
    await scheduler.closeAndFlush("room.dispose");

    expect(repository.saveCount).toBe(1);

    // Após o fechamento, comandos já estão bloqueados: aceitar uma marcação que
    // nunca será gravada daria falsa impressão de salvamento.
    scheduler.markDirty();
    expect(scheduler.status.dirty).toBe(false);
  });

  it("grava o snapshot corrente, não o do momento do agendamento", async () => {
    const { repository, battleId, scheduler, setSnapshot } = await montar();

    scheduler.markDirty();

    const comNavio: BattleSnapshot = {
      ...createEmptySnapshot(),
      ships: [
        {
          id: "01JX7QAZ51K7E8PZVJHFKB3T4M",
          kind: "destroyer",
          name: "Tardio",
          owner: "blue",
          position: { x: 2, y: 3 },
          rotation: 0,
          length: 2,
        },
      ],
    };
    setSnapshot(comNavio);

    await scheduler.closeAndFlush("room.dispose");

    expect(repository.peek(battleId)?.snapshot.ships).toHaveLength(1);
  });
});
