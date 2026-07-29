import type { BattleSnapshot, BattleStatus } from "@battle/shared";
import type {
  BattleRecordRow,
  BattleRepository,
  BattleSummary,
  SaveResult,
} from "../../src/application/BattleRepository.js";

/**
 * Implementação em memória do port de persistência, para testes.
 *
 * Existir é o retorno concreto de ter declarado `BattleRepository` na camada de
 * aplicação: o agendador e a Room ficam testáveis sem Docker e sem PostgreSQL.
 */
export class InMemoryBattleRepository implements BattleRepository {
  private readonly rows = new Map<string, BattleRecordRow>();

  /** Contadores para assertivas sobre quantas gravações de fato ocorreram. */
  saveCount = 0;
  /** Quando definido, a próxima gravação falha com este erro (cenário CT-09). */
  failNextSaveWith: Error | null = null;

  async create(input: {
    battleId: string;
    title: string;
    snapshot: BattleSnapshot;
  }): Promise<BattleRecordRow> {
    const agora = new Date().toISOString();
    const row: BattleRecordRow = {
      battleId: input.battleId,
      title: input.title,
      status: "draft",
      version: 0,
      snapshot: input.snapshot,
      createdAt: agora,
      updatedAt: agora,
    };
    this.rows.set(row.battleId, row);
    return row;
  }

  async findById(battleId: string): Promise<BattleRecordRow | null> {
    const row = this.rows.get(battleId);
    // Cópia profunda: o chamador não deve poder mutar o "banco" por referência.
    return row ? structuredClone(row) : null;
  }

  async findSummary(battleId: string): Promise<BattleSummary | null> {
    const row = this.rows.get(battleId);
    if (!row) {
      return null;
    }
    const { snapshot: _snapshot, ...summary } = row;
    return summary;
  }

  async list(limit: number): Promise<BattleSummary[]> {
    return [...this.rows.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(({ snapshot: _snapshot, ...summary }) => summary);
  }

  async saveSnapshot(input: {
    battleId: string;
    snapshot: BattleSnapshot;
    status: BattleStatus;
    expectedVersion: number;
  }): Promise<SaveResult> {
    if (this.failNextSaveWith) {
      const erro = this.failNextSaveWith;
      this.failNextSaveWith = null;
      throw erro;
    }

    const row = this.rows.get(input.battleId);
    if (!row) {
      return { outcome: "notFound" };
    }

    if (row.version !== input.expectedVersion) {
      return { outcome: "conflict", foundVersion: row.version };
    }

    this.saveCount += 1;
    row.snapshot = structuredClone(input.snapshot);
    row.status = input.status;
    row.version += 1;
    row.updatedAt = new Date().toISOString();

    return { outcome: "saved", version: row.version };
  }

  /** Acesso direto para assertivas, sem passar pela interface. */
  peek(battleId: string): BattleRecordRow | undefined {
    return this.rows.get(battleId);
  }
}
