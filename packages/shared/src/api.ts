import { z } from "zod";
import { battleIdSchema } from "./ids.js";
import { BATTLE_LIMITS, battleStatusSchema, boardSchema } from "./snapshot.js";

/**
 * Contrato da API HTTP mínima (PRD 14 e 15).
 *
 * O snapshot completo não trafega por estes endpoints: quem sincroniza o
 * cenário é a Room (PRD 14.2). A API entrega identidade, metadados e a reserva
 * de assento.
 */

export const createBattleRequestSchema = z.object({
  title: z.string().min(1).max(BATTLE_LIMITS.maxTitleLength).optional(),
  board: boardSchema.optional(),
});
export type CreateBattleRequest = z.infer<typeof createBattleRequestSchema>;

export const createBattleResponseSchema = z.object({
  battleId: battleIdSchema,
  url: z.string(),
  version: z.number().int().nonnegative(),
});
export type CreateBattleResponse = z.infer<typeof createBattleResponseSchema>;

/** PRD 14.2. */
export const battleMetadataSchema = z.object({
  battleId: battleIdSchema,
  title: z.string(),
  status: battleStatusSchema,
  version: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BattleMetadata = z.infer<typeof battleMetadataSchema>;

/** PRD 14.3. */
export const listBattlesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListBattlesQuery = z.infer<typeof listBattlesQuerySchema>;

export const listBattlesResponseSchema = z.object({
  battles: z.array(battleMetadataSchema),
});
export type ListBattlesResponse = z.infer<typeof listBattlesResponseSchema>;

export const joinBattleRequestSchema = z.object({
  nickname: z.string().min(1).max(40).optional(),
});
export type JoinBattleRequest = z.infer<typeof joinBattleRequestSchema>;

/**
 * Resposta de `POST /api/battles/:battleId/join` (PRD 15).
 *
 * O coordenador localiza ou cria a Room autoritativa e devolve a reserva de
 * assento pronta para `client.consumeSeatReservation()`. O frontend nunca
 * descobre Room por conta própria.
 *
 * `reservation` é opaca de propósito: a forma pertence ao Colyseus e não deve
 * ser inspecionada nem reconstruída por este projeto.
 */
export const joinBattleResponseSchema = z.object({
  battleId: battleIdSchema,
  reservation: z.unknown(),
});
export type JoinBattleResponse = z.infer<typeof joinBattleResponseSchema>;

export const API_ERROR_CODE = {
  invalidBattleId: "invalid_battle_id",
  battleNotFound: "battle_not_found",
  invalidPayload: "invalid_payload",
  versionConflict: "version_conflict",
  internalError: "internal_error",
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODE)[keyof typeof API_ERROR_CODE];

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.enum(Object.values(API_ERROR_CODE) as [ApiErrorCode, ...ApiErrorCode[]]),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const healthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  database: z.enum(["up", "down"]),
  schemaVersion: z.number().int().positive(),
  uptimeSeconds: z.number().nonnegative(),
  /**
   * Identificador do processo Colyseus que respondeu.
   *
   * Existe para observabilidade: com mais de uma réplica é a forma direta de
   * saber quantas estão de pé e qual atendeu a requisição. Ver
   * docs/runbook-escala.md.
   */
  processId: z.string(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** Caminho canônico da batalha no frontend (PRD 7.5). Nunca inclui `roomId`. */
export function battlePath(battleId: string): string {
  return `/battles/${battleId}`;
}
