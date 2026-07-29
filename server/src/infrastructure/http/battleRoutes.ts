import {
  API_ERROR_CODE,
  createBattleRequestSchema,
  joinBattleRequestSchema,
  listBattlesQuerySchema,
  type ApiError,
  type ApiErrorCode,
  type JoinBattleResponse,
  type ListBattlesResponse,
} from "@battle/shared";
import { Router, type Response } from "express";
import type { BattleRoomCoordinator } from "../../infrastructure/colyseus/BattleRoomCoordinator.js";
import {
  BattleNotFoundError,
  InvalidBattleIdError,
  type BattleService,
} from "../../application/BattleService.js";
import { logger } from "../../logger.js";

/**
 * Rotas HTTP da batalha (PRD 14 e 15).
 *
 * O snapshot completo não trafega por aqui: estas rotas movem identidade,
 * metadados e a reserva de assento. O cenário é sincronizado pela Room.
 */

function fail(res: Response, status: number, code: ApiErrorCode, message: string): void {
  const body: ApiError = { error: { code, message } };
  res.status(status).json(body);
}

/** Traduz os erros de domínio da aplicação em resposta HTTP, num lugar só. */
function handleError(res: Response, error: unknown, context: Record<string, unknown>): void {
  if (error instanceof InvalidBattleIdError) {
    fail(res, 400, API_ERROR_CODE.invalidBattleId, error.message);
    return;
  }

  if (error instanceof BattleNotFoundError) {
    fail(res, 404, API_ERROR_CODE.battleNotFound, error.message);
    return;
  }

  logger.error("http.unhandled_error", { ...context, error });
  fail(res, 500, API_ERROR_CODE.internalError, "erro interno");
}

export function createBattleRoutes(
  battles: BattleService,
  coordinator: BattleRoomCoordinator,
): Router {
  const router = Router();

  router.post("/battles", async (req, res) => {
    const parsed = createBattleRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      fail(res, 400, API_ERROR_CODE.invalidPayload, parsed.error.issues[0]?.message ?? "payload inválido");
      return;
    }

    try {
      const created = await battles.create(parsed.data);
      res.status(201).json(created);
    } catch (error) {
      handleError(res, error, { operation: "createBattle" });
    }
  });

  router.get("/battles", async (req, res) => {
    const parsed = listBattlesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      fail(res, 400, API_ERROR_CODE.invalidPayload, "parâmetro limit inválido");
      return;
    }

    try {
      const body: ListBattlesResponse = { battles: await battles.list(parsed.data.limit) };
      res.json(body);
    } catch (error) {
      handleError(res, error, { operation: "listBattles" });
    }
  });

  router.get("/battles/:battleId", async (req, res) => {
    const battleId = req.params.battleId;
    try {
      res.json(await battles.getMetadata(battleId));
    } catch (error) {
      handleError(res, error, { operation: "getBattle", battleId });
    }
  });

  /**
   * Entrada coordenada (PRD 15). O frontend nunca descobre Room por conta
   * própria: sem esta rota, um `battleId` inexistente criaria uma sala vazia.
   */
  router.post("/battles/:battleId/join", async (req, res) => {
    const battleId = req.params.battleId;

    const parsed = joinBattleRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      fail(res, 400, API_ERROR_CODE.invalidPayload, "apelido inválido");
      return;
    }

    try {
      const reservation = await coordinator.reserveSeat({
        battleId,
        nickname: parsed.data.nickname,
      });

      const body: JoinBattleResponse = { battleId, reservation };
      res.json(body);
    } catch (error) {
      handleError(res, error, { operation: "joinBattle", battleId });
    }
  });

  return router;
}
