import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { config } from "../../config.js";
import { logger } from "../../logger.js";

/**
 * Pool único de conexões do processo.
 *
 * A PoC roda uma instância só (PRD 6.2 exclui múltiplos processos Colyseus),
 * então um pool pequeno basta e mantém o comportamento previsível quando o
 * PostgreSQL fica indisponível (CT-09).
 */
export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on("error", (error) => {
  // Erro em conexão ociosa: não derruba o processo. A Room permanece com o
  // estado em memória e a próxima persistência falha de forma explícita.
  logger.error("postgres.idle_client_error", { error });
});

export async function query<T extends QueryResultRow>(
  sql: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  const result = await pool.query<T>(sql, params as unknown[]);
  return result.rows;
}

/** Executa um bloco dentro de uma transação, com rollback em qualquer erro. */
export async function withTransaction<T>(
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      // Rollback pode falhar se a conexão caiu; o erro original é o relevante.
    });
    throw error;
  } finally {
    client.release();
  }
}

/** Sonda usada pelo health check (RNF-06) para distinguir `up` de `down`. */
export async function isDatabaseReachable(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch (error) {
    logger.warn("postgres.unreachable", { error });
    return false;
  }
}

export async function closePool(): Promise<void> {
  await pool.end();
}
