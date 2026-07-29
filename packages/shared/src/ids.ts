import { ulid } from "ulid";
import { z } from "zod";

/**
 * A PoC usa ULID como identificador publico (PRD 7.2).
 *
 * Motivos:
 * - 26 caracteres em Crockford base32, portanto cabe em `battle_id VARCHAR(32)` (PRD 8.1),
 *   ao contrario de um UUID canonico com hifens, que ocupa 36;
 * - ordenavel por tempo de criacao, o que atende o `ORDER BY` de `GET /api/battles`
 *   sem coluna extra;
 * - nao sequencial de forma adivinhavel e gerado no servidor.
 *
 * Detalhes registrados em docs/adr/0005-stack-versoes-e-ids.md.
 */

/**
 * Crockford base32 exclui I, L, O e U para evitar ambiguidade na leitura.
 * O primeiro caractere fica limitado a 0-7 porque os 48 bits de timestamp
 * nao podem estourar o intervalo representavel.
 */
export const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export const battleIdSchema = z
  .string()
  .regex(ULID_PATTERN, "battleId deve ser um ULID de 26 caracteres");

export const entityIdSchema = z
  .string()
  .regex(ULID_PATTERN, "id de entidade deve ser um ULID de 26 caracteres");

/** Identificador publico e imutavel de uma batalha. Sempre gerado no servidor. */
export function newBattleId(): string {
  return ulid();
}

/** Identificador de entidade interna do snapshot (navio, rota, waypoint). */
export function newEntityId(): string {
  return ulid();
}

/**
 * Guarda de formato para toda entrada nao confiavel (RNF-07).
 * Use antes de tocar o banco ou o matchmaker, nunca depois.
 */
export function isValidBattleId(value: unknown): value is string {
  return typeof value === "string" && ULID_PATTERN.test(value);
}
