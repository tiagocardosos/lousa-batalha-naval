import { config } from "./config.js";

/**
 * Log estruturado em JSON (RNF-06).
 *
 * Os campos do contrato são fixos de propósito: toda linha correlacionável
 * carrega `battleId`, e `roomId`/`sessionId`/`version` quando aplicáveis. É o
 * que torna possível reconstruir um cenário de teste (CT-01..CT-09) a partir de
 * `docker compose logs` sem instrumentação extra.
 *
 * Sem dependência de biblioteca: a PoC não precisa de transportes, redaction
 * nem sampling, e um logger de 60 linhas é auditável de uma olhada.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** Campos correlacionáveis do RNF-06. */
export interface LogFields {
  battleId?: string;
  roomId?: string;
  sessionId?: string;
  /** Versão do snapshot envolvida na operação. */
  version?: number;
  /** Duração da operação, para as métricas do PRD 23. */
  durationMs?: number;
  error?: unknown;
  [key: string]: unknown;
}

const threshold = LEVEL_WEIGHT[config.LOG_LEVEL];

function serializeError(error: unknown): unknown {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      ...(error.cause ? { cause: serializeError(error.cause) } : {}),
    };
  }
  return error;
}

function emit(level: LogLevel, event: string, fields: LogFields): void {
  if (LEVEL_WEIGHT[level] < threshold) {
    return;
  }

  const line: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...fields,
  };

  if ("error" in fields) {
    line.error = serializeError(fields.error);
  }

  const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify(line)}\n`);
}

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /**
   * Deriva um logger com campos fixos.
   * Use na BattleRoom para não repetir `battleId`/`roomId` em cada chamada.
   */
  child(bindings: LogFields): Logger;
}

function createLogger(bindings: LogFields): Logger {
  return {
    debug: (event, fields) => emit("debug", event, { ...bindings, ...fields }),
    info: (event, fields) => emit("info", event, { ...bindings, ...fields }),
    warn: (event, fields) => emit("warn", event, { ...bindings, ...fields }),
    error: (event, fields) => emit("error", event, { ...bindings, ...fields }),
    child: (extra) => createLogger({ ...bindings, ...extra }),
  };
}

export const logger: Logger = createLogger({});

/**
 * Mede a duração de uma operação e a registra em `durationMs` (PRD 23).
 * Loga tanto o sucesso quanto a falha, para que uma persistência que quebra
 * apareça com o mesmo formato de uma que funciona.
 */
export async function timed<T>(
  log: Logger,
  event: string,
  fields: LogFields,
  operation: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  try {
    const result = await operation();
    log.info(event, { ...fields, durationMs: Math.round(performance.now() - startedAt) });
    return result;
  } catch (error) {
    log.error(`${event}.failed`, {
      ...fields,
      durationMs: Math.round(performance.now() - startedAt),
      error,
    });
    throw error;
  }
}
