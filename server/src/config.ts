import { z } from "zod";

/**
 * Configuração do processo, validada na inicialização.
 *
 * Falhar aqui é intencional: um servidor sem `DATABASE_URL` não tem como
 * cumprir a durabilidade que é a hipótese da PoC, então não deve subir
 * parcialmente funcional.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(2567),
  DATABASE_URL: z.string().min(1, "DATABASE_URL é obrigatória"),

  /** Tolerância antes de descartar uma Room sem participantes (PRD 10.4). */
  ROOM_IDLE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(60),

  /** Janela de agregação das persistências de snapshot (PRD 12.2). */
  PERSISTENCE_DEBOUNCE_MS: z.coerce.number().int().nonnegative().default(500),

  /** Janela de reconexão aceita pela Room após uma queda (PRD 10.3). */
  RECONNECTION_TIMEOUT_SECONDS: z.coerce.number().int().nonnegative().default(20),

  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Config = Readonly<z.infer<typeof envSchema>>;

function load(): Config {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(raiz)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`configuração de ambiente inválida:\n${issues}`);
  }

  return Object.freeze(parsed.data);
}

export const config: Config = load();

export const isProduction = config.NODE_ENV === "production";
