import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "../../logger.js";
import { closePool, pool, withTransaction } from "./pool.js";

/**
 * Runner de migração idempotente (PRD 19.3).
 *
 * Escolha deliberada de não usar ORM nem ferramenta de migração: existe uma
 * tabela, e o PRD 12.4 especifica o `UPDATE` otimista em SQL literal. Um runner
 * de ~80 linhas mantém o SQL inspecionável e sem camada de tradução.
 *
 * Garantias:
 * - roda antes de o servidor aceitar tráfego (PRD 19.3);
 * - cada arquivo é aplicado no máximo uma vez, registrado em `schema_migrations`;
 * - cada migração roda dentro de uma transação, junto do seu registro, então uma
 *   falha no meio não deixa a migração "meio aplicada";
 * - um advisory lock serializa runners concorrentes, cobrindo o caso de dois
 *   contêineres subindo ao mesmo tempo.
 */

/** Constante arbitrária e estável; só precisa ser exclusiva deste projeto. */
const MIGRATION_LOCK_ID = 4_242_424_242;

const migrationsDir = path.join(import.meta.dirname, "migrations");

async function ensureMigrationsTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        TEXT        PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function appliedMigrations(): Promise<Set<string>> {
  const result = await pool.query<{ name: string }>("SELECT name FROM schema_migrations");
  return new Set(result.rows.map((row) => row.name));
}

async function pendingMigrations(): Promise<string[]> {
  const entries = await readdir(migrationsDir);
  const all = entries.filter((name) => name.endsWith(".sql")).sort();
  const applied = await appliedMigrations();
  return all.filter((name) => !applied.has(name));
}

export async function runMigrations(): Promise<void> {
  await ensureMigrationsTable();

  // Serializa runners concorrentes. O lock é liberado ao devolver a conexão.
  const lockClient = await pool.connect();
  try {
    await lockClient.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    const pending = await pendingMigrations();
    if (pending.length === 0) {
      logger.info("migrations.up_to_date");
      return;
    }

    for (const name of pending) {
      const sql = await readFile(path.join(migrationsDir, name), "utf8");
      const startedAt = performance.now();

      await withTransaction(async (client) => {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      });

      logger.info("migrations.applied", {
        name,
        durationMs: Math.round(performance.now() - startedAt),
      });
    }

    logger.info("migrations.complete", { applied: pending.length });
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]).catch(() => {
      // Se a conexão caiu, o lock morre com ela.
    });
    lockClient.release();
  }
}

/**
 * Espera o PostgreSQL aceitar conexões.
 *
 * O Compose já usa `depends_on: service_healthy` (PRD 19.2), mas o retry cobre
 * o reinício isolado do banco (CT-09) e a execução fora do Compose.
 */
export async function waitForDatabase(attempts = 15, delayMs = 1_000): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (error) {
      if (attempt === attempts) {
        throw new Error(`PostgreSQL indisponível após ${attempts} tentativas`, { cause: error });
      }
      logger.warn("postgres.waiting", { attempt, attempts });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** Permite `npm run migrate` como passo isolado, sem subir o servidor. */
const isEntrypoint = process.argv[1] !== undefined && import.meta.filename === path.resolve(process.argv[1]);

if (isEntrypoint) {
  try {
    await waitForDatabase();
    await runMigrations();
  } catch (error) {
    logger.error("migrations.failed", { error });
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
