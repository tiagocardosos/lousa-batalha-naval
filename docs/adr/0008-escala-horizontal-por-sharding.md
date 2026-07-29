# ADR 0008 — Escala horizontal por sharding de `battleId`, sem Redis

- **Status:** experimento validado — **não é a topologia da PoC**
- **Data:** 29/07/2026
- **Origem:** pergunta sobre balanceamento de carga; o PRD §6.2 exclui múltiplas instâncias e o §27 lista Redis como caminho futuro

## A restrição que define o problema

No Colyseus 0.16 o WebSocket **tem que aterrissar no processo dono da Room**:

```js
// @colyseus/ws-transport — onConnection
const processAndRoomId = parsedURL.pathname.match(/\/[a-zA-Z0-9_\-]+\/([a-zA-Z0-9_\-]+)$/);
const room = matchMaker.getLocalRoomById(roomId);   // local, sem encaminhamento
```

Não há repasse de socket entre processos. Todo desenho de escala tem de responder a isso primeiro.

## O instinto errado

Sticky session amarra um **cliente** a um processo. O que precisa ser amarrado é uma **Room** a um processo. O segundo participante de uma batalha tem de cair onde ela já vive, independentemente de onde a primeira requisição dele bateu — afinidade por cookie ou IP entrega o processo errado.

## Decisão

Sharding por `battleId` com hash consistente na borda. Cada réplica é dona exclusiva de um subconjunto das batalhas, e **"uma Room autoritativa por batalha" passa a ser garantia da topologia** — sem Redis, sem registro compartilhado, sem lock distribuído.

Duas mudanças bastaram:

**No cliente**, o `battleId` entra no pathname:

```ts
new Client(`ws://${location.host}/colyseus/b/${battleId}`)
```

Funciona nas duas topologias porque o transporte extrai `processId` e `roomId` dos **dois últimos** segmentos, e o matchmaking casa a rota por substring `/matchmake`. Segmentos anteriores são ignorados pelos dois — verificado no código instalado.

**Na borda**, hash consistente sobre os dois caminhos que precisam de afinidade:

- `/colyseus/b/{battleId}/…` — WebSocket e matchmaking;
- `POST /api/battles/{battleId}/join` — é ele que **cria** a Room.

O resto de `/api/` é sem estado, só toca o PostgreSQL, e vai para qualquer réplica.

Configuração em `infra/nginx.shard.conf`. NGINX puro, módulo `upstream` do core: **nenhuma tecnologia nova**.

## O que o experimento demonstrou

`npm run verify:sharding`, com 3 réplicas e 9 batalhas — 7/7:

| Verificação | Resultado |
|---|---|
| distribuição entre réplicas | 3 / 4 / 2 batalhas |
| entradas concorrentes na mesma batalha | mesma réplica, mesmo `roomId` (CT-07 sob balanceamento) |
| colaboração dentro do shard | navio criado por um cliente aparece nos outros |
| conflitos de versão | **zero** |
| réplica derrubada | 9 de 9 batalhas seguem acessíveis |
| batalhas do shard caído | 3 migraram e recarregaram do PostgreSQL |

**O experimento se autoverifica.** Roteamento errado produz duas Rooms para a mesma batalha, o `UPDATE` otimista falha e `snapshot.version_conflict` é logado como erro com versão esperada e encontrada. Não é preciso inspecionar nada para saber se o sharding está correto — o log diz.

## Rebalanceamento sai de graça

O custo natural do sharding é que mudar o número de réplicas move o dono de algumas batalhas. Mas a PoC já trata "Room descartada → recarrega do PostgreSQL" como caminho normal, então **rebalanceamento, deploy rolling e queda de réplica são sobreviventes por construção**.

Foi o que o experimento mostrou ao derrubar uma réplica: o `hash consistent` do NGINX marcou o servidor como falho e redistribuiu; as batalhas reabriram em outro processo, do banco. Degradação graciosa sem uma linha de código para isso.

É o retorno concreto dos ADRs [0001](0001-persistencia-postgres-snapshot.md) e [0002](0002-battleid-vs-roomid.md) numa escala que eles nem miravam.

## Por que não Redis

`RedisPresence` + `RedisDriver` resolvem outro problema: fazer **qualquer** processo atender **qualquer** batalha. Isso exige registro compartilhado, e o roteamento do WebSocket continua sendo problema seu — resolvido com `publicAddress` por réplica, o que expõe cada nó ao navegador, ou com proxy de upstream dinâmico.

O sharding troca essa flexibilidade por simplicidade: menos um serviço, menos um modo de falha, e a correção vem da topologia em vez de coordenação.

Quando Redis passaria a valer: se for preciso que uma batalha migre **sem** perder a Room em memória, ou se o rebalanceamento por mudança de réplicas se tornar frequente o bastante para incomodar.

## Escopo

Isto **não** entrou na PoC. `docker-compose.yml` e `infra/nginx.conf` seguem com uma instância, que é o que o PRD especifica e o que os CT-01 a CT-10 validam. O experimento vive em `docker-compose.scale.yml` e `infra/nginx.shard.conf`, e a única mudança em código de produção foi o pathname do cliente — inócua com uma instância, e verificada: `verify:hypothesis` segue 14/14 e o navegador conecta normalmente.

Promover para a topologia principal exigiria revisar o §6.2 e reexecutar os CT contra três réplicas.

## Como verificar em operação

Comandos conferidos em [runbook-escala.md](../runbook-escala.md). O `/api/health` passou a devolver `processId`, o que torna trivial contar réplicas vivas — e o log de acesso do NGINX registra `shard=` e `upstream=` por requisição.

## Armadilhas encontradas ao montar

Três custaram tempo e ficam registradas:

- `log_format` só é permitido no contexto `http`, não dentro de `server`;
- um regex de `location` com `{26}` precisa vir entre quotes, senão o NGINX lê as chaves como delimitadores de bloco;
- logo após o `up`, o NGINX pode ter marcado réplicas como falhas passivamente por tentar alcançá-las enquanto subiam. Na janela do `fail_timeout` o tráfego se concentra numa réplica e parece defeito de balanceamento. Custou uma investigação inteira.

E uma de desenho: desabilitar o `realtime-server` no overlay por `profiles` não funciona, porque o Compose **mescla** `depends_on` — o nginx continuaria dependendo de um serviço que não sobe. O overlay reaproveita o `realtime-server` como um dos três shards.

## Fora do alcance do experimento

Partição de rede, latência entre datacenters, alta disponibilidade do PostgreSQL, e o ponto em que o pool de conexões justificaria PgBouncer.

## A parte incômoda

Ninguém mediu se uma instância é insuficiente. Colyseus num nó sustenta milhares de conexões, e uma ferramenta de análise tem punhados de colaboradores por batalha — o teto provavelmente está longe.

O valor deste ADR é ter o caminho **pronto e demonstrado** em vez de teórico, mantendo o custo de espera em zero. As duas propriedades que o viabilizam — nenhum mutex local ([ADR 0003](0003-uma-room-por-batalha.md)) e `battleId` como identidade — já existiam antes desta pergunta.
