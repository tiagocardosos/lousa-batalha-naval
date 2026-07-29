---
name: ct-scenarios
description: Roteiro executável dos cenários de aceite CT-01 a CT-10 da PoC — comandos Docker, o que observar e critério de aprovação de cada um. Use ao validar uma task de persistência ou recuperação, ao rodar os testes de aceite, ou quando o usuário pedir "testar F5", "testar restart", "rodar os CT".
---

# Cenários de aceite CT-01 a CT-10

Fonte de verdade do ritual de validação (PRD §21). O agent `poc-verifier` executa isto e devolve veredito; use a skill direto quando quiser conduzir manualmente ou depurar um cenário específico.

## Comece pelo automatizado

```bash
docker compose up --build -d
npm run verify:hypothesis
```

`scripts/verify-hypothesis.mjs` já cobre **CT-04, CT-07 e CT-08** com um cliente Colyseus real, além de RF-01, RF-03, RF-06 a RF-11 e a restauração pausada do PRD 13.2. Rode-o primeiro: se ele falhar, os cenários manuais abaixo vão falhar também, e a saída dele é mais fácil de interpretar.

Restam manuais **CT-01, CT-02, CT-03, CT-05, CT-06 e CT-10**, por exigirem navegador ou espera longa.

## Preparação

```bash
docker compose ps                       # os 4 serviços precisam estar healthy
curl -s localhost:8080/api/health       # {"status":"ok","database":"up",...}
```

Aplicação em `http://localhost:8080`.

Atalhos úteis:

```bash
LOG() { docker compose logs realtime-server --no-log-prefix --since "${1:-60s}"; }
EV()  { LOG "${2:-60s}" | grep -F "\"event\":\"$1\""; }
SQL() { docker compose exec -T postgres psql -U battle_poc -d battle_poc -c "$1"; }
```

⚠ `docker compose down -v` apaga todas as batalhas. Nunca use durante uma bateria de testes.

---

## CT-01 — F5 com `Room` ativa

1. Criar batalha, adicionar navios e uma rota.
2. Abrir a mesma URL em duas abas.
3. F5 em uma aba.

**Aprovado se:** o cenário permanece completo, a colaboração continua na outra aba, e o log mostra reconexão sem `snapshot.loaded` — a sala não foi recriada.

## CT-02 — F5 após expirar a reconexão

1. Criar batalha e editar o cenário.
2. Fechar a aba e esperar mais de `RECONNECTION_TIMEOUT_SECONDS` (20 s).
3. Reabrir a URL.

**Aprovado se:** `EV client.rejoined_by_battle_id` aparece e o cenário volta íntegro. É o RF-05: a recuperação não dependeu do token.

## CT-03 — `Room` descartada por ociosidade

1. Criar batalha e editar o cenário.
2. Fechar **todos** os clientes.
3. Aguardar `ROOM_IDLE_TTL_SECONDS` (60 s) mais uma margem.
4. Reabrir a URL.

**Aprovado se:** `snapshot.persisted` aparece **antes** de `room.disposed`, e a reabertura produz `roomId` novo com `snapshot.loaded` trazendo o mesmo cenário.

```bash
EV room.disposed 180s
EV snapshot.loaded 180s
```

## CT-04 — Reinício do `realtime-server`

1. Criar batalha e editar o cenário.
2. `docker compose restart realtime-server`
3. Reabrir a URL.

**Aprovado se:** o cenário é restaurado, `migrations.up_to_date` confirma idempotência da migração, e o `version` no banco não regrediu.

## CT-05 — Reinício completo do Compose

```bash
SQL "SELECT battle_id, version FROM battles;"   # anote
docker compose down                             # SEM -v
docker compose up -d
SQL "SELECT battle_id, version FROM battles;"   # compare
```

**Aprovado se:** as batalhas e suas versões estão idênticas. Prova o RNF-04 (volume nomeado).

## CT-06 — Duas batalhas simultâneas

1. Criar batalhas A e B com conteúdos distintos.
2. Abrir as duas ao mesmo tempo, em abas separadas.
3. Editar A.

**Aprovado se:** nenhuma alteração de A aparece em B, e os `roomId` são diferentes. É o RF-11.

## CT-07 — Duas entradas concorrentes

Com a batalha **sem sala ativa**, disparar dois joins ao mesmo tempo:

```bash
ID=<battleId>
curl -s -X POST localhost:8080/api/battles/$ID/join -H 'Content-Type: application/json' -d '{}' & \
curl -s -X POST localhost:8080/api/battles/$ID/join -H 'Content-Type: application/json' -d '{}' & \
wait
```

**Aprovado se:** as duas respostas trazem o **mesmo** `roomId` e existe apenas um `room.created` no log. Garantido pelo lock do matchmaker ([ADR 0003](../../../docs/adr/0003-uma-room-por-batalha.md)).

## CT-08 — Arraste gera uma gravação

1. Arrastar um navio por vários pontos, sem soltar.
2. Soltar.

**Aprovado se:** durante o arraste, **zero** `snapshot.persisted`; depois de soltar, **exatamente um**, com a posição final no banco.

```bash
EV snapshot.persisted 30s | wc -l
SQL "SELECT snapshot->'ships' FROM battles WHERE battle_id = '<id>';"
```

## CT-09 — Falha temporária do PostgreSQL

1. Manter a sala ativa com clientes conectados.
2. `docker compose stop postgres`
3. Fazer uma alteração no cenário.
4. `docker compose start postgres`
5. Fazer outra alteração.

**Aprovado se:**

- a alteração do passo 3 aparece nas outras abas (o estado em memória segue autoritativo);
- `snapshot.persist_failed` é logado com `battleId`, `roomId`, versão e operação (RF-12);
- o cliente recebe `persistence.status` com erro;
- `/api/health` responde 503 com `database: "down"`;
- depois do passo 5, `snapshot.persisted` aparece e o banco contém **as duas** alterações — a marcação de sujo não foi descartada pela falha.

## CT-10 — Conquista de CAP no playback

Cenário além do PRD, cobre FN-02.

1. Criar batalha, posicionar um navio azul à esquerda e traçar rota até o centro.
2. "Adicionar CAP", arrastar o círculo para o **fim** da rota, ajustar conquista para 15 s.
3. Play.

**Aprovado se:** ao entrar na área o arco de progresso começa a encher, e após o tempo configurado o círculo passa à cor do time. O painel "Áreas" acompanha com percentual.

Disputa: acrescente um navio vermelho **dentro** da mesma área. Aprovado se o painel mostra `disputado` e o progresso não avança.

Ponto de atenção que já causou defeito: a duração da execução tem de incluir a **cauda de conquista**. Se a execução terminar no instante da chegada, nenhuma área é conquistada. Confira que `duração` no painel é maior que a travessia.

---

## Métricas a registrar (PRD §23)

Ao concluir a bateria, extraia dos logs — as fórmulas estão na [Spec 07](../../../docs/specs/07-observabilidade-e-metricas.md):

```bash
docker compose logs realtime-server --no-log-prefix \
  | grep -F '"event":"snapshot.persisted"' \
  | jq -s 'length as $n | {gravacoes: $n, duracao_media_ms: (map(.durationMs) | add / $n)}'
```

## Relato

Para cada cenário: aprovado ou reprovado, e **por quê**, com a evidência real (linha de log, saída de SQL). Um cenário que não pôde ser executado é "não executado", nunca "aprovado". Atualize a coluna de estado em `docs/rastreabilidade.md`.
