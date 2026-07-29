import { SCHEMA_VERSION, type HealthResponse } from "@battle/shared";
import { matchMaker } from "@colyseus/core";
import { Router } from "express";
import { isDatabaseReachable } from "../postgres/pool.js";

/**
 * Health check consumido pelo `healthcheck` do Compose (PRD 6.1).
 *
 * Reporta `degraded` com HTTP 503 quando o PostgreSQL está inalcançável: o
 * processo continua servindo as Rooms em memória, mas não pode prometer
 * durabilidade, e essa distinção é o que o CT-09 exercita.
 */
export const healthRouter = Router();

const startedAt = Date.now();

healthRouter.get("/health", async (_req, res) => {
  const databaseUp = await isDatabaseReachable();

  const body: HealthResponse = {
    status: databaseUp ? "ok" : "degraded",
    database: databaseUp ? "up" : "down",
    schemaVersion: SCHEMA_VERSION,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    // Atribuído pelo matchMaker durante `Server.listen()`, então já existe
    // quando a primeira requisição chega.
    processId: matchMaker.processId ?? "desconhecido",
  };

  res.status(databaseUp ? 200 : 503).json(body);
});
