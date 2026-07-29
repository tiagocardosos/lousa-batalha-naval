import http from "node:http";
import { BATTLE_ROOM_NAME } from "@battle/shared";
import { matchMaker, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import express from "express";
import { BattleRoomCoordinator } from "./infrastructure/colyseus/BattleRoomCoordinator.js";
import { BattleService } from "./application/BattleService.js";
import { config } from "./config.js";
import { BattleRoom } from "./infrastructure/colyseus/BattleRoom.js";
import { createBattleRoutes } from "./infrastructure/http/battleRoutes.js";
import { healthRouter } from "./infrastructure/http/health.js";
import { PostgresBattleRepository } from "./infrastructure/postgres/PostgresBattleRepository.js";
import { closePool } from "./infrastructure/postgres/pool.js";
import { runMigrations, waitForDatabase } from "./infrastructure/postgres/migrate.js";
import { logger } from "./logger.js";

/**
 * Bootstrap do servidor de tempo real e da API.
 *
 * Ordem obrigatória:
 *
 * 1. banco alcançável e migrações aplicadas ANTES de aceitar tráfego (PRD 19.3);
 * 2. `http.createServer(app)` com o express já montado;
 * 3. `WebSocketTransport` sobre esse mesmo servidor HTTP;
 * 4. `new Server({ transport })`.
 *
 * O passo 4 tem que vir depois do 2: `Server.attachMatchMakingRoutes()` remove
 * os listeners de `request` existentes e os reinstala como fallback para URLs
 * que não contenham `/matchmake`. Criar o Colyseus antes de montar o express
 * faria as rotas `/api/*` deixarem de responder.
 */
async function bootstrap(): Promise<void> {
  await waitForDatabase();
  await runMigrations();

  const repository = new PostgresBattleRepository();
  const battles = new BattleService(repository);
  const coordinator = new BattleRoomCoordinator(battles);

  BattleRoom.useRepository(repository);

  const app = express();

  // Limite de payload (RNF-07). Um snapshot completo nunca trafega por HTTP:
  // a API move identidade e metadados, o cenário vai pela Room (PRD 14.2).
  app.use(express.json({ limit: "64kb" }));

  app.use("/api", healthRouter);
  app.use("/api", createBattleRoutes(battles, coordinator));

  app.use((req, res) => {
    res.status(404).json({
      error: { code: "battle_not_found", message: `rota inexistente: ${req.method} ${req.path}` },
    });
  });

  const httpServer = http.createServer(app);

  const gameServer = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
    greet: false,
  });

  /**
   * `filterBy(['battleId'])` é o que garante uma Room autoritativa por batalha:
   * o matchmaker passa a localizar a sala pelo campo e serializa a criação
   * concorrente por chave derivada dele (CT-07). Ver
   * docs/adr/0003-uma-room-por-batalha.md.
   */
  gameServer.define(BATTLE_ROOM_NAME, BattleRoom).filterBy(["battleId"]);

  gameServer.onShutdown(async () => {
    logger.info("server.shutdown.closing_pool");
    await closePool();
  });

  await gameServer.listen(config.PORT);

  logger.info("server.listening", {
    // Identifica a réplica em ambientes com mais de uma (ADR 0008).
    processId: matchMaker.processId,
    port: config.PORT,
    nodeEnv: config.NODE_ENV,
    roomIdleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    persistenceDebounceMs: config.PERSISTENCE_DEBOUNCE_MS,
    reconnectionTimeoutSeconds: config.RECONNECTION_TIMEOUT_SECONDS,
  });
}

try {
  await bootstrap();
} catch (error) {
  logger.error("server.bootstrap_failed", { error });
  await closePool().catch(() => {
    // Já estamos em caminho de falha; o erro original é o que importa.
  });
  process.exit(1);
}
