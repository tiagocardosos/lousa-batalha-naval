import { migrateSnapshot, type BattleSnapshot, type BattleStatus } from "@battle/shared";
import type {
  BattleRecordRow,
  BattleRepository,
  BattleSummary,
  SaveResult,
} from "../../application/BattleRepository.js";
import { query } from "./pool.js";

/**
 * Implementação PostgreSQL do port `BattleRepository`.
 *
 * SQL literal, sem ORM: existe uma tabela e o `UPDATE` otimista do PRD 12.4
 * precisa ser exatamente o especificado. Ver
 * docs/adr/0001-persistencia-postgres-snapshot.md.
 */

interface BattleRow {
  battle_id: string;
  title: string;
  status: string;
  version: string | number;
  snapshot: unknown;
  created_at: Date;
  updated_at: Date;
}

type SummaryRow = Omit<BattleRow, "snapshot">;

/** `BIGINT` chega como string no driver `pg`, para não perder precisão. */
function toVersion(value: string | number): number {
  return typeof value === "number" ? value : Number.parseInt(value, 10);
}

function toSummary(row: SummaryRow): BattleSummary {
  return {
    battleId: row.battle_id,
    title: row.title,
    status: row.status as BattleStatus,
    version: toVersion(row.version),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toRecord(row: BattleRow): BattleRecordRow {
  return {
    ...toSummary(row),
    // Normaliza para a versão corrente do formato ao ler, nunca ao gravar:
    // assim uma batalha antiga é utilizável sem reescrever o banco.
    snapshot: migrateSnapshot(row.snapshot),
  };
}

const SUMMARY_COLUMNS = "battle_id, title, status, version, created_at, updated_at";

export class PostgresBattleRepository implements BattleRepository {
  async create(input: {
    battleId: string;
    title: string;
    snapshot: BattleSnapshot;
  }): Promise<BattleRecordRow> {
    const rows = await query<BattleRow>(
      `INSERT INTO battles (battle_id, title, snapshot)
       VALUES ($1, $2, $3::jsonb)
       RETURNING ${SUMMARY_COLUMNS}, snapshot`,
      [input.battleId, input.title, JSON.stringify(input.snapshot)],
    );

    const row = rows[0];
    if (!row) {
      throw new Error("INSERT de batalha não retornou linha");
    }

    return toRecord(row);
  }

  async findById(battleId: string): Promise<BattleRecordRow | null> {
    const rows = await query<BattleRow>(
      `SELECT ${SUMMARY_COLUMNS}, snapshot FROM battles WHERE battle_id = $1`,
      [battleId],
    );

    const row = rows[0];
    return row ? toRecord(row) : null;
  }

  async findSummary(battleId: string): Promise<BattleSummary | null> {
    const rows = await query<SummaryRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM battles WHERE battle_id = $1`,
      [battleId],
    );

    const row = rows[0];
    return row ? toSummary(row) : null;
  }

  async list(limit: number): Promise<BattleSummary[]> {
    const rows = await query<SummaryRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM battles ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );

    return rows.map(toSummary);
  }

  async saveSnapshot(input: {
    battleId: string;
    snapshot: BattleSnapshot;
    status: BattleStatus;
    expectedVersion: number;
  }): Promise<SaveResult> {
    const updated = await query<{ version: string | number }>(
      `UPDATE battles
          SET snapshot = $1::jsonb,
              status = $2,
              version = version + 1,
              updated_at = NOW()
        WHERE battle_id = $3
          AND version = $4
      RETURNING version`,
      [JSON.stringify(input.snapshot), input.status, input.battleId, input.expectedVersion],
    );

    const row = updated[0];
    if (row) {
      return { outcome: "saved", version: toVersion(row.version) };
    }

    // Zero linhas tem duas causas possíveis, e distingui-las importa: conflito
    // de versão é sintoma de falha de coordenação (duas Rooms autoritativas),
    // enquanto batalha ausente é outro problema inteiramente.
    const existing = await query<{ version: string | number }>(
      "SELECT version FROM battles WHERE battle_id = $1",
      [input.battleId],
    );

    const found = existing[0];
    if (!found) {
      return { outcome: "notFound" };
    }

    return { outcome: "conflict", foundVersion: toVersion(found.version) };
  }
}
