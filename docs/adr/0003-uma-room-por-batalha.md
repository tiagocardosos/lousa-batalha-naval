# ADR 0003 — Uma `Room` autoritativa por batalha, via `filterBy`

- **Status:** aceito — **corrige a estratégia do PRD §11.2**
- **Data:** 29/07/2026
- **Origem:** PRD §11, §15, CT-07

## Contexto

Duas `Room` simultâneas para o mesmo `battleId` produziriam duas fontes autoritativas divergentes, e a última a persistir sobrescreveria a outra. O PRD §11.2 propôs: manter um mapa `battleId -> roomId`, consultar as salas ativas por metadata, e serializar a criação com um mutex em memória.

Ao inspecionar o código instalado do Colyseus 0.16, duas premissas dessa proposta não se sustentam.

**A consulta por metadata não funciona.** `matchMaker.query()` delega ao driver, e o `LocalDriver` filtra com igualdade estrita rasa:

```js
// @colyseus/core/build/matchmaker/driver/local/Query.js
if (conditions.hasOwnProperty(field) && room[field] !== conditions[field]) return false;
```

Um `query({ metadata: { battleId } })` compara **identidade de objeto** e nunca casa. Coerentemente, `INVALID_OPTION_KEYS` inclui `metadata`, sinalizando que metadata não é campo de filtro.

**O mutex já existe no framework.** `matchMaker.joinOrCreate()` deriva uma chave de concorrência das opções de filtro e serializa a criação sob ela:

```js
const filterOptions = handler.getFilterOptions(clientOptions);
const concurrencyKey = getLockId(filterOptions);      // "battleId:01JX7..."
await concurrentJoinOrCreateRoomLock(handler, concurrencyKey, async (roomId) => { /* ... */ });
```

E `handleCreateRoom` grava as opções de filtro como campos **de topo** no cache da sala, que é onde a igualdade rasa funciona:

```js
const additionalListingData = handler.getFilterOptions(clientOptions);
room.listing = driver.createInstance({ name: roomName, processId, ...additionalListingData });
```

## Decisão

Registrar a sala com `filterBy(['battleId'])` e entrar sempre por `joinOrCreate`:

```ts
gameServer.define(BATTLE_ROOM_NAME, BattleRoom).filterBy(["battleId"]);
```

O coordenador (`POST /api/battles/:battleId/join`) faz o que o framework não faz:

1. valida o formato do `battleId` (RNF-07);
2. confirma que a batalha existe no PostgreSQL — assim um ULID inventado não cria `Room`;
3. chama `matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId, nickname })`;
4. devolve a reserva de assento para o cliente consumir.

**Não implementar mutex em memória.** Seria redundante com `concurrentJoinOrCreateRoomLock` e, pior, daria a impressão falsa de que a coordenação é nossa quando na verdade é do framework.

`setMetadata({ battleId, status })` continua sendo chamado, mas apenas para diagnóstico e para o monitor do Colyseus — nunca como mecanismo de busca.

## Consequências

- CT-07 (duas entradas simultâneas em batalha inativa) é satisfeito pelo lock do próprio matchmaker.
- A coordenação passa a funcionar sem alteração quando houver `RedisPresence`, porque o lock é publicado via presence — o caminho de evolução do PRD §27 fica aberto em vez de bloqueado por um mutex local.
- O frontend nunca chama `joinOrCreate` diretamente: sem passar pelo coordenador, uma batalha inexistente criaria uma `Room` vazia.

## Alternativas rejeitadas

**Mutex em memória mais consulta por metadata (PRD §11.2).** Não funciona como descrito, pela igualdade rasa do `LocalDriver`.

**Filtrar em código a lista de todas as salas.** `matchMaker.query({ name })` seguido de `.filter(r => r.metadata?.battleId === id)` funcionaria, mas reimplementa o `filterBy` sem o lock de criação, reintroduzindo a corrida do CT-07.

**Nome de sala por batalha** (`define("battle_" + battleId)`). Exigiria registrar tipos de sala em runtime e vazaria identidade para o namespace de matchmaking.

## Verificação

Ver `docs/specs/05-ciclo-de-vida-da-room.md` e a task T-07 em `docs/backlog.md`.
