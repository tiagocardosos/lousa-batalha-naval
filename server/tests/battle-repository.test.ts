import { createEmptySnapshot, newBattleId, newEntityId } from "@battle/shared";
import { afterAll, describe, expect, it } from "vitest";
import { PostgresBattleRepository } from "../src/infrastructure/postgres/PostgresBattleRepository.js";
import { closePool, pool, query } from "../src/infrastructure/postgres/pool.js";
import { runMigrations } from "../src/infrastructure/postgres/migrate.js";

/**
 * Testes de integração do repositório, contra PostgreSQL de verdade.
 *
 * Auto-pulam quando o banco não está alcançável, para que `npm test` continue
 * útil sem `docker compose up`. Para rodá-los:
 *
 *     docker compose up -d postgres
 */

const bancoDisponivel = await (async (): Promise<boolean> => {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
})();

if (!bancoDisponivel) {
  // eslint-disable-next-line no-console
  console.warn(
    "[battle-repository] PostgreSQL inalcançável — testes de integração pulados. Rode `docker compose up -d postgres`.",
  );
}

afterAll(async () => {
  if (bancoDisponivel) {
    await closePool();
  }
});

describe.skipIf(!bancoDisponivel)("PostgresBattleRepository", () => {
  const repository = new PostgresBattleRepository();

  it("aplica as migrações de forma idempotente", async () => {
    await runMigrations();
    await runMigrations();

    const tabelas = await query<{ count: string }>(
      "SELECT count(*)::text AS count FROM information_schema.tables WHERE table_name = 'battles'",
    );
    expect(tabelas[0]?.count).toBe("1");
  });

  it("cria e recupera a batalha com o snapshot íntegro", async () => {
    const battleId = newBattleId();
    const shipId = newEntityId();

    const criada = await repository.create({
      battleId,
      title: "Cenário Atlântico",
      snapshot: {
        ...createEmptySnapshot(),
        ships: [
          {
            id: shipId,
            kind: "battleship",
            name: "São Paulo",
            owner: "blue",
            position: { x: 3.5, y: 7.25 },
            rotation: 270,
            length: 4,
          },
        ],
      },
    });

    expect(criada.version).toBe(0);
    expect(criada.status).toBe("draft");

    const lida = await repository.findById(battleId);
    expect(lida?.snapshot.ships).toHaveLength(1);
    // Coordenadas fracionárias precisam sobreviver ao JSONB.
    expect(lida?.snapshot.ships[0]?.position).toEqual({ x: 3.5, y: 7.25 });
    expect(lida?.snapshot.ships[0]?.rotation).toBe(270);
  });

  it("devolve null para batalha inexistente", async () => {
    expect(await repository.findById(newBattleId())).toBeNull();
    expect(await repository.findSummary(newBattleId())).toBeNull();
  });

  it("incrementa a versão a cada gravação aceita (RF-10)", async () => {
    const battleId = newBattleId();
    await repository.create({ battleId, title: "Versionada", snapshot: createEmptySnapshot() });

    const versoes: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const resultado = await repository.saveSnapshot({
        battleId,
        snapshot: createEmptySnapshot(),
        status: "draft",
        expectedVersion: i,
      });
      if (resultado.outcome !== "saved") {
        throw new Error(`gravação ${i} não foi aceita: ${resultado.outcome}`);
      }
      versoes.push(resultado.version);
    }

    expect(versoes).toEqual([1, 2, 3]);
  });

  it("detecta conflito de versão sem gravar (PRD 12.4)", async () => {
    const battleId = newBattleId();
    await repository.create({ battleId, title: "Conflito", snapshot: createEmptySnapshot() });

    await repository.saveSnapshot({
      battleId,
      snapshot: createEmptySnapshot(),
      status: "draft",
      expectedVersion: 0,
    });

    const defasada = await repository.saveSnapshot({
      battleId,
      snapshot: createEmptySnapshot(),
      status: "draft",
      expectedVersion: 0,
    });

    expect(defasada.outcome).toBe("conflict");
    if (defasada.outcome === "conflict") {
      expect(defasada.foundVersion).toBe(1);
    }
  });

  it("distingue conflito de batalha inexistente", async () => {
    // Ambos produzem zero linhas no UPDATE; confundi-los esconderia uma falha
    // de coordenação atrás de um 'não encontrado' inofensivo.
    const ausente = await repository.saveSnapshot({
      battleId: newBattleId(),
      snapshot: createEmptySnapshot(),
      status: "draft",
      expectedVersion: 0,
    });

    expect(ausente.outcome).toBe("notFound");
  });

  it("lista em ordem decrescente de criação", async () => {
    const primeiro = newBattleId();
    await repository.create({ battleId: primeiro, title: "Antiga", snapshot: createEmptySnapshot() });
    const segundo = newBattleId();
    await repository.create({ battleId: segundo, title: "Recente", snapshot: createEmptySnapshot() });

    const lista = await repository.list(50);
    const posicaoPrimeiro = lista.findIndex((item) => item.battleId === primeiro);
    const posicaoSegundo = lista.findIndex((item) => item.battleId === segundo);

    expect(posicaoSegundo).toBeGreaterThanOrEqual(0);
    expect(posicaoSegundo).toBeLessThan(posicaoPrimeiro);
  });

  it("respeita o limite da listagem", async () => {
    const lista = await repository.list(1);
    expect(lista).toHaveLength(1);
  });
});
