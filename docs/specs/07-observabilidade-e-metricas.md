# Spec 07 — Observabilidade e métricas

- **Origem:** RNF-06, RF-12, PRD §23
- **Código:** `server/src/logger.ts`

## Formato do log

Uma linha JSON por evento, em `stdout` (`stderr` para `warn` e `error`), para que `docker compose logs` seja suficiente.

Campos do contrato (RNF-06):

| Campo | Sempre | Nota |
|---|---|---|
| `timestamp` | sim | ISO 8601 |
| `level` | sim | `debug`, `info`, `warn`, `error` |
| `event` | sim | nome pontuado e estável, ex. `persistence.saved` |
| `battleId` | quando aplicável | é o que correlaciona uma sessão de teste inteira |
| `roomId` | quando aplicável | diagnóstico, nunca identidade |
| `sessionId` | quando aplicável | |
| `version` | quando aplicável | versão do snapshot envolvida |
| `durationMs` | operações medidas | alimenta as métricas do §23 |
| `error` | em falhas | serializado com `name`, `message`, `stack`, `cause` |

Use `logger.child({ battleId, roomId })` na `BattleRoom` para não repetir os campos, e `timed()` para medir operações — ele loga tanto o sucesso quanto a falha com o mesmo formato.

## Eventos mínimos

| Evento | Momento | Campos além do padrão |
|---|---|---|
| `battle.created` | `POST /api/battles` | `battleId`, `durationMs` |
| `room.created` | `onCreate` concluído | `battleId`, `roomId`, `version`, `durationMs` |
| `snapshot.loaded` | snapshot aplicado ao estado | `version`, `durationMs`, `ships`, `waypoints`, `bytes` |
| `snapshot.persisted` | gravação aceita | `version`, `durationMs`, `bytes` |
| `snapshot.persist_failed` | gravação falhou (RF-12) | `version`, `operation`, `error` |
| `snapshot.version_conflict` | zero linhas no `UPDATE` | `expectedVersion`, `foundVersion` — **sempre `error`** |
| `room.disposed` | após a gravação final | `dirty`, `version`, `durationMs` |
| `client.rejoined_by_battle_id` | fallback do RF-05 | `sessionId` |
| `playback.paused_after_restore` | pausa forçada (PRD §13.2) | `version` |

## Métricas da PoC (§23)

Todas derivam dos logs acima, sem instrumentação extra. O agente `poc-verifier` as extrai ao rodar os cenários.

| Métrica | Fonte |
|---|---|
| tempo para criar batalha | `battle.created.durationMs` |
| tempo para localizar/criar `Room` | `room.created.durationMs` |
| tempo para carregar snapshot | `snapshot.loaded.durationMs` |
| tamanho médio do snapshot | `snapshot.persisted.bytes` |
| persistências por minuto | contagem de `snapshot.persisted` |
| duração de cada persistência | `snapshot.persisted.durationMs` |
| reentradas por fallback | contagem de `client.rejoined_by_battle_id` |
| conflitos de versão | contagem de `snapshot.version_conflict` |
| `Room` duplicadas detectadas | conflitos de versão (é o sintoma observável) |
| falhas de persistência | contagem de `snapshot.persist_failed` |
| tempo total de restauração após reinício | `server.listening` até o primeiro `snapshot.loaded` |

Exemplo de extração:

```bash
docker compose logs realtime-server --no-log-prefix \
  | grep -F '"event":"snapshot.persisted"' \
  | jq -s 'length as $n | {gravacoes: $n, duracao_media_ms: (map(.durationMs) | add / $n)}'
```

## Fora de escopo

Prometheus, tracing distribuído e agregação externa (PRD §6.2, §27). O que existe é log estruturado suficiente para responder às perguntas do §23 durante os testes.

## Health check

`GET /api/health` — ver [Spec 03](03-api-http.md). É o que o Compose observa; `503` significa PostgreSQL inalcançável, e o serviço fica `unhealthy` de propósito, porque sem banco não há durabilidade.
