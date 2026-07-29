import {
  battleMetadataSchema,
  createBattleResponseSchema,
  joinBattleResponseSchema,
  listBattlesResponseSchema,
  type BattleMetadata,
  type CreateBattleResponse,
  type JoinBattleResponse,
} from "@battle/shared";
import { request } from "./client.js";

/** Cliente das rotas de batalha (PRD 14 e 15). Respostas validadas pelo contrato. */

export function createBattle(input: { title?: string }): Promise<CreateBattleResponse> {
  return request({
    method: "POST",
    path: "/api/battles",
    body: input,
    schema: createBattleResponseSchema,
  });
}

export function fetchBattle(battleId: string): Promise<BattleMetadata> {
  return request({
    path: `/api/battles/${encodeURIComponent(battleId)}`,
    schema: battleMetadataSchema,
  });
}

export async function listBattles(limit = 20): Promise<BattleMetadata[]> {
  const response = await request({
    path: `/api/battles?limit=${limit}`,
    schema: listBattlesResponseSchema,
  });
  return response.battles;
}

/**
 * Pede ao coordenador a reserva de assento (PRD 15).
 *
 * O frontend nunca chama `joinOrCreate` por conta própria: é o servidor que
 * localiza ou cria a Room correta para o `battleId`.
 */
export function joinBattle(
  battleId: string,
  nickname?: string,
): Promise<JoinBattleResponse> {
  return request({
    method: "POST",
    path: `/api/battles/${encodeURIComponent(battleId)}/join`,
    body: nickname ? { nickname } : {},
    schema: joinBattleResponseSchema,
  });
}
