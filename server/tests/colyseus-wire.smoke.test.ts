import { Room, Server } from "@colyseus/core";
import { MapSchema, Schema, type } from "@colyseus/schema";
import { boot, type ColyseusTestServer } from "@colyseus/testing";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Smoke test do pino de versões do Colyseus.
 *
 * Motivo de existir: `colyseus@0.17` é o `latest` do servidor, mas o cliente
 * publicado mais recente é `colyseus.js@0.16.22`, que depende de
 * `@colyseus/schema ^3`. O projeto fixa a linha 0.16 inteira para manter
 * servidor e cliente falando o mesmo formato de fio. Ver
 * docs/adr/0005-stack-versoes-e-ids.md.
 *
 * Também protege contra uma falha silenciosa da toolchain: se os campos de uma
 * classe `Schema` forem emitidos com semântica de `defineProperty`, a
 * propriedade própria sombreia o accessor instalado por `@type` e o estado
 * deixa de sincronizar sem erro algum. Ver a configuração `oxc` em
 * vitest.config.ts.
 *
 * O Schema aqui é descartável e não representa o domínio: `BattleState` é
 * definido em T-05. O que se valida é o transporte, não o modelo.
 */

class SmokeShip extends Schema {
  @type("string") id = "";
  @type("number") x = 0;
}

class SmokeState extends Schema {
  @type("number") tick = 0;
  @type({ map: SmokeShip }) ships = new MapSchema<SmokeShip>();
}

class SmokeRoom extends Room<SmokeState> {
  override onCreate(): void {
    this.state = new SmokeState();
  }
}

const SMOKE_PORT = 2989;

/**
 * Espera uma condição observável no cliente.
 *
 * Preferido a `waitForNextPatch()`: o patch do servidor e a decodificação no
 * cliente são eventos distintos, e esperar pelo "próximo" patch trava quando o
 * patch relevante já chegou.
 */
async function waitFor(
  predicate: () => boolean,
  description: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`tempo limite esperando: ${description}`);
}

describe("compatibilidade de fio entre servidor 0.16 e colyseus.js 0.16", () => {
  let colyseus: ColyseusTestServer;

  beforeAll(async () => {
    const server = new Server({
      transport: new WebSocketTransport(),
      greet: false,
      gracefullyShutdown: false,
    });
    server.define("smoke_room", SmokeRoom);
    colyseus = await boot(server, SMOKE_PORT);
  });

  afterAll(async () => {
    await colyseus.shutdown();
  });

  it("sincroniza primitivos e MapSchema aninhado até o cliente", async () => {
    const room = await colyseus.createRoom<SmokeState>("smoke_room");
    const client = await colyseus.connectTo(room);

    // Estado inicial decodificado: é o que uma reentrada por battleId entrega.
    await waitFor(() => client.state.tick === 0, "estado inicial decodificado");
    expect(client.state.ships.size).toBe(0);

    // Mutação de primitivo e inserção em MapSchema aninhado.
    room.state.tick = 7;
    const ship = new SmokeShip();
    ship.id = "smoke-1";
    ship.x = 42;
    room.state.ships.set("smoke-1", ship);

    await waitFor(
      () => client.state.tick === 7 && client.state.ships.get("smoke-1")?.x === 42,
      "primitivo e entrada de MapSchema propagados",
    );
    expect(client.state.ships.size).toBe(1);

    // Remoção também precisa propagar: é o caminho de `ship.delete`.
    room.state.ships.delete("smoke-1");

    await waitFor(() => client.state.ships.size === 0, "remoção propagada");
  });

  it("expõe metadata da sala, base do diagnóstico por battleId", async () => {
    const room = await colyseus.createRoom("smoke_room");

    // `setMetadata` é assíncrono: esquecer o await deixa a metadata ausente
    // para uma consulta imediata.
    await room.setMetadata({ battleId: "01JX7QAZ51K7E8PZVJHFKB3T4M" });

    const cached = colyseus.getRoomById(room.roomId);
    expect(cached.metadata).toMatchObject({ battleId: "01JX7QAZ51K7E8PZVJHFKB3T4M" });
  });
});
