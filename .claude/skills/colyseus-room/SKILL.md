---
name: colyseus-room
description: Convenções e armadilhas verificadas do Colyseus 0.16 neste projeto — Schema com decorators, matchmaking por battleId, ciclo de vida da Room, reconexão, roteamento de WebSocket e testes. Carregue OBRIGATORIAMENTE antes de criar ou editar qualquer coisa em server/src/infrastructure/colyseus/**, o coordenador de entrada, ou infra/nginx.conf.
---

# Colyseus 0.16 neste projeto

Tudo aqui foi verificado no código instalado, não lembrado de documentação. As versões estão fixadas em `@colyseus/core` 0.16.24, `@colyseus/schema` 3.0.76, `colyseus.js` 0.16.22 ([ADR 0005](../../../docs/adr/0005-stack-versoes-e-ids.md)).

Importe de `@colyseus/core` e `@colyseus/ws-transport`, **nunca** do meta-pacote `colyseus` — ele traz Redis por peer dependency e viola o critério de aceite §22.

## Armadilha nº 1: decorators e campos de classe

`@type` instala accessors no **prototype**. Se os campos da classe forem emitidos com semântica de `defineProperty`, a propriedade própria sombreia o accessor, o encoder nunca observa as mudanças e **o estado deixa de sincronizar sem erro nenhum**.

- Produção usa `tsc`, que respeita `experimentalDecorators: true` e `useDefineForClassFields: false` do `server/tsconfig.json`. Não altere essas opções.
- O Vitest 4 transforma com **oxc**, que ignora o tsconfig. A configuração correta já está em `server/vitest.config.ts`. Configurar `esbuild` não funciona: o Vite 8 avisa que ignorou e segue com oxc.

Sintoma: `client.state.campo === undefined` para sempre, enquanto `room.state.campo` no servidor tem o valor certo. Se isso aparecer, é este problema, não a rede.

## Armadilha nº 2: metadata não é filtro

`matchMaker.query()` filtra com **igualdade estrita rasa** (`room[field] !== conditions[field]`). Um `query({ metadata: { battleId } })` compara identidade de objeto e nunca casa. `INVALID_OPTION_KEYS` inclui `metadata`, confirmando.

Use `filterBy`, que grava o campo no topo do cache da sala:

```ts
gameServer.define(BATTLE_ROOM_NAME, BattleRoom).filterBy(["battleId"]);
await matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId, nickname });
```

`joinOrCreate` já serializa a criação concorrente por chave `battleId:<ulid>`, via `concurrentJoinOrCreateRoomLock`. **Não escreva mutex em memória** — ver [ADR 0003](../../../docs/adr/0003-uma-room-por-batalha.md).

`setMetadata({ battleId, status })` continua útil para diagnóstico e para o monitor, e é **assíncrono**: sem `await`, uma consulta imediata não vê a metadata.

## Armadilha nº 3: ordem do express e do Colyseus

`Server.attachMatchMakingRoutes()` remove os listeners de `request` do servidor HTTP e os reinstala como fallback. Portanto:

```ts
const app = express();          // 1. monte as rotas
app.use("/api", router);
const httpServer = http.createServer(app);   // 2. crie o servidor HTTP
const gameServer = new Server({              // 3. só então o Colyseus
  transport: new WebSocketTransport({ server: httpServer }),
});
await gameServer.listen(config.PORT);
```

Inverter faz `/api/*` parar de responder.

## Roteamento por trás do NGINX

O prefixo `/colyseus` é preservado no proxy, e funciona porque:

- o transporte extrai `processId` e `roomId` dos **dois últimos segmentos** do path (`/\/[a-zA-Z0-9_\-]+\/([a-zA-Z0-9_\-]+)$/`);
- as rotas de matchmaking casam por `req.url.indexOf('/matchmake') !== -1` — substring, não prefixo.

O cliente precisa incluir o pathname:

```ts
new Client(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/colyseus`);
```

`client.reconnect(token)` faz **HTTP** `POST /matchmake/reconnect/{roomId}` — não é só WebSocket. Se o matchmaking HTTP não estiver roteado, a reconexão do RF-04 falha silenciosamente.

## API que este projeto usa

| Chamada | Nota |
|---|---|
| `matchMaker.joinOrCreate(name, opts)` | caminho normal de entrada; devolve `SeatReservation` |
| `matchMaker.query(cond, sort?)` | só campos de topo do cache |
| `matchMaker.reserveSeatFor(room, opts)` | quando já se tem o cache da sala |
| `matchMaker.getLocalRoomById(roomId)` | instância viva no processo |
| `room.setMetadata(meta)` | **async** |
| `room.allowReconnection(client, seconds \| "manual")` | devolve `Deferred<Client>` |
| `room.onDispose()` | pode ser `async`; o Colyseus aguarda — é o último ponto de gravação |
| `room.onBeforeShutdown()` | encerramento gracioso do processo |
| `room.autoDispose` | `false` para controlar o TTL de ociosidade |
| `server.onShutdown(cb)` | limpeza de processo, como fechar o pool |

A reserva de assento é **opaca**: repasse-a ao cliente sem inspecionar. `consumeSeatReservation` espera `response.room.{name,roomId,processId}`, `response.sessionId` e opcionalmente `reconnectionToken` e `protocol`.

## Testes

```ts
const server = new Server({
  transport: new WebSocketTransport(),
  greet: false,
  gracefullyShutdown: false,   // senão o Vitest herda handlers de sinal
});
server.define("battle_room", BattleRoom).filterBy(["battleId"]);
const colyseus = await boot(server, PORTA);
```

`boot()` aceita uma instância de `Server`, o que evita depender da forma de config do `@colyseus/tools`.

**Não espere por `room.waitForNextPatch()` para assertar no cliente**: o patch do servidor e a decodificação no cliente são eventos distintos, e esperar pelo "próximo" trava quando o patch relevante já chegou. Use espera por condição observável — há um helper `waitFor` em `server/tests/colyseus-wire.smoke.test.ts`.

Use `fileParallelism: false`: salas tomam portas e testes paralelos colidem.

## Ordem obrigatória no `onCreate`

1. validar o `battleId` das opções;
2. carregar o registro do PostgreSQL;
3. reconstruir o estado pelo `SnapshotMapper`;
4. forçar `paused` se o playback estava em `playing`, e enfileirar o aviso;
5. `await this.setMetadata(...)`;
6. registrar handlers;
7. só então aceitar comandos.

Detalhes em [Spec 05](../../../docs/specs/05-ciclo-de-vida-da-room.md).

`devMode` não é usado: restaurar salas na memória após reinício mascararia exatamente o comportamento que a PoC precisa demonstrar.
