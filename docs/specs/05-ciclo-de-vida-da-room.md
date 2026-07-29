# Spec 05 — Ciclo de vida da `Room`

- **Origem:** PRD §10, §11, §12.3
- **Decisões:** [ADR 0002](../adr/0002-battleid-vs-roomid.md), [ADR 0003](../adr/0003-uma-room-por-batalha.md)

## Registro

```ts
gameServer.define(BATTLE_ROOM_NAME, BattleRoom).filterBy(["battleId"]);
```

O `filterBy` é o que torna a sala localizável por `battleId` e o que serializa criações concorrentes. Sem ele, cada entrada criaria uma sala nova.

## Criar batalha (PRD §10.1)

1. cliente chama `POST /api/battles`;
2. servidor gera `battleId` e grava snapshot inicial vazio;
3. cliente navega para `/battles/{battleId}`;
4. cliente chama `POST /api/battles/{battleId}/join`;
5. coordenador valida, confirma existência e chama `joinOrCreate`;
6. `BattleRoom.onCreate()` carrega o snapshot;
7. cliente consome a reserva e recebe o estado sincronizado.

## Abrir batalha existente (PRD §10.2)

1. cliente abre `/battles/{battleId}`;
2. `GET /api/battles/{battleId}` valida existência;
3. `POST /api/battles/{battleId}/join`;
4. matchmaker encontra a sala com aquele `battleId` ou cria uma;
5. se criou, `onCreate()` carrega o snapshot do PostgreSQL;
6. estado sincronizado chega ao cliente.

## `onCreate`

Ordem obrigatória:

1. validar o formato do `battleId` recebido nas opções;
2. carregar o registro do PostgreSQL;
3. reconstruir `BattleState` a partir do snapshot, via `SnapshotMapper`;
4. se o playback estava em `playing`, forçar `paused` e enfileirar o aviso `playback.paused_after_restore`;
5. `await this.setMetadata({ battleId, status })` — assíncrono, e esquecer o `await` deixa a metadata ausente para consultas imediatas;
6. registrar os handlers de mensagem;
7. só então aceitar comandos.

**Nenhum comando pode ser aplicado antes de o snapshot ser carregado** (PRD §5.2: "carregar o snapshot antes de aceitar edições"). Se a carga falhar, a criação da sala falha — melhor que uma sala vazia sobrescrever um cenário salvo.

## Reconexão e F5 (PRD §10.3)

1. o navegador perde a conexão;
2. o cliente tenta `client.reconnect(token)` enquanto a sala existe;
3. no servidor, `onLeave(client, consented)` chama `allowReconnection(client, RECONNECTION_TIMEOUT_SECONDS)`;
4. se o token expirou ou a sala não existe mais, o cliente cai em `REJOINING_BY_BATTLE_ID` e refaz `POST /join`;
5. o coordenador localiza ou recria a sala;
6. o estado chega novamente.

> A recuperação funcional não pode depender exclusivamente do token de reconexão.

`RECONNECTION_TIMEOUT_SECONDS = 20`.

## Todos saem (PRD §10.4)

1. o último participante sai;
2. a sala permanece viva por `ROOM_IDLE_TTL_SECONDS = 60`;
3. se ninguém retorna, o servidor força a persistência final;
4. a sala é descartada;
5. o registro no PostgreSQL permanece;
6. um acesso posterior cria uma sala nova para o mesmo `battleId`.

Implementação: `autoDispose = false` mais um temporizador próprio, porque o descarte automático do Colyseus não dá a janela de tolerância nem o ponto de gravação final.

## `onDispose`

Sequência do PRD §12.3 — ver [Spec 02](02-snapshot-e-persistencia.md). O `onDispose` é `async` e o Colyseus o aguarda; é o último momento em que a gravação é possível.

Também existe `Room.onBeforeShutdown()`, chamado quando o processo está encerrando de forma graciosa. Útil para bloquear comandos cedo, mas a gravação continua sendo no `onDispose`.

## Reinício do contêiner (PRD §10.5)

Salas e conexões em memória são perdidas; o volume do PostgreSQL não. Ao reabrir a URL, uma sala nova carrega o snapshot salvo. Nenhum código especial: é consequência de `battleId` ser a identidade.

`devMode` do Colyseus, que restaura salas na memória após reinício, **não** é usado — mascararia justamente o comportamento que a PoC precisa demonstrar.

## Roteamento do WebSocket

Dois detalhes do Colyseus 0.16 que explicam por que o prefixo `/colyseus` pode ser preservado no proxy:

- o transporte extrai `processId` e `roomId` dos **dois últimos segmentos** do path, com o regex `/\/[a-zA-Z0-9_\-]+\/([a-zA-Z0-9_\-]+)$/`, então segmentos antes disso são ignorados;
- as rotas de matchmaking são reconhecidas por `req.url.indexOf('/matchmake') !== -1`, uma busca por substring, então `/colyseus/matchmake/...` casa.

Além disso, `Server.attachMatchMakingRoutes()` remove os listeners de `request` do servidor HTTP e os reinstala como fallback. Consequência: o express precisa estar montado **antes** de `new Server()`, ou as rotas `/api/*` param de responder. Ver `server/src/index.ts`.
