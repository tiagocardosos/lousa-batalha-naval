# Rastreabilidade

Toda linha do PRD que pode ser verificada aparece aqui ligada a uma spec, uma task e uma verificação. Uma linha sem task é uma lacuna; uma task sem linha é escopo não pedido.

Atualize esta matriz ao concluir cada task — é passo da definição de pronto na skill `/poc-task`.

**Estado:** ☑ implementado e verificado · ◐ implementado, verificação incompleta · ☐ pendente

A coluna "verificado por" nomeia o que produziu a evidência:

| Sigla | Significado |
|---|---|
| `unit` | `npm test` sem Docker (contrato, domínio, agendador) |
| `room` | `npm test` com `@colyseus/testing` |
| `db` | `npm test` com PostgreSQL do Compose |
| `e2e` | `npm run verify:hypothesis` contra o ambiente Docker |
| `nav` | navegador real (Chrome via CDP) |
| `manual` | precisa de interação humana |

---

## Requisitos funcionais

| # | Requisito | Spec | Task | Verificado por | Estado |
|---|---|---|---|---|---|
| RF-01 | Criar batalha persistente com `battleId` | [03](specs/03-api-http.md) | T-02 | `db`, `e2e` | ☑ |
| RF-02 | Reabrir por `/battles/{battleId}` | [00](specs/00-glossario-identificadores.md), [06](specs/06-estados-do-frontend.md) | T-03 | `nav` — página conecta e renderiza o cenário | ☑ |
| RF-03 | Batalhas isoladas entre si | [03](specs/03-api-http.md) | T-02, T-03 | `e2e` — segunda batalha vazia, `roomId` distinto | ☑ |
| RF-04 | F5 não elimina o cenário | [05](specs/05-ciclo-de-vida-da-room.md), [06](specs/06-estados-do-frontend.md) | T-11, T-12 | `manual` (CT-01) | ◐ |
| RF-05 | Fallback de reentrada por `battleId` | [06](specs/06-estados-do-frontend.md) | T-11 | `manual` (CT-02) | ◐ |
| RF-06 | Restaurar quando não há `Room` ativa | [05](specs/05-ciclo-de-vida-da-room.md) | T-06, T-10 | `room`, `e2e` — sala nova carrega o snapshot | ☑ |
| RF-07 | Sobreviver ao reinício do contêiner | [02](specs/02-snapshot-e-persistencia.md) | T-06 | `e2e` (CT-04) — 2 navios e rota restaurados | ☑ |
| RF-08 | Só commits alteram o snapshot durável | [04](specs/04-protocolo-realtime.md) | T-08 | `unit`, `room`, `e2e` (CT-08) | ☑ |
| RF-09 | Estado transitório não persiste | [01](specs/01-dominio-tabuleiro.md), [04](specs/04-protocolo-realtime.md) | T-05, T-08 | `unit`, `room`, `e2e` — 12 previews, zero gravações | ☑ |
| RF-10 | Versão monotônica por snapshot | [02](specs/02-snapshot-e-persistencia.md) | T-01, T-09 | `unit`, `db`, `e2e` | ☑ |
| RF-11 | Sem vazamento entre batalhas | [04](specs/04-protocolo-realtime.md) | T-06 | `room`, `e2e` | ☑ |
| RF-12 | Falhas de persistência logadas | [07](specs/07-observabilidade-e-metricas.md) | T-01, T-09, T-14 | `unit` — `persist_failed` e `version_conflict` com os campos do RNF-06 | ◐ CT-09 completo pendente |

## Requisitos não funcionais

| # | Requisito | Spec | Task | Verificado por | Estado |
|---|---|---|---|---|---|
| RNF-01 | Legibilidade sobre otimização | — | todas | revisão por `/scope-guard` | ☑ |
| RNF-02 | Tudo autohospedado em Docker | — | T-00 | `docker compose ps` com 4 serviços | ☑ |
| RNF-03 | Sobe com um comando | — | T-00 | `docker compose up --build -d` | ☑ |
| RNF-04 | PostgreSQL em volume nomeado | [02](specs/02-snapshot-e-persistencia.md) | T-00 | `manual` — `down` sem `-v` preserva os dados | ☑ |
| RNF-05 | 100 navios e 1.000 waypoints em até 3 s | [01](specs/01-dominio-tabuleiro.md) | T-06, T-15 | não medido em escala | ☐ |
| RNF-06 | Log JSON com os campos do contrato | [07](specs/07-observabilidade-e-metricas.md) | T-14 | inspeção dos logs do Compose | ◐ lista completa de eventos pendente |
| RNF-07 | Validar formato, limites e tipos | [00](specs/00-glossario-identificadores.md), [04](specs/04-protocolo-realtime.md) | T-02, T-06 | `unit`, `room`, `e2e` — 400 em ULID malformado, recusa de payload inválido | ☑ |

## Cenários de teste

| # | Cenário | Task | Verificado por | Estado |
|---|---|---|---|---|
| CT-01 | F5 com `Room` ativa | T-11 | `manual` | ☐ |
| CT-02 | F5 após expirar a reconexão | T-11 | `manual` | ☐ |
| CT-03 | `Room` descartada por ociosidade | T-10 | `manual` (aguardar 60 s) | ☐ mecanismo implementado |
| CT-04 | Reinício do `realtime-server` | T-06 | `e2e` | ☑ |
| CT-05 | Reinício completo do Compose | T-00 | `manual` | ☑ |
| CT-06 | Duas batalhas simultâneas | T-03 | `e2e` (servidor), `manual` (duas abas) | ◐ |
| CT-07 | Duas entradas concorrentes, uma `Room` | T-07 | `room`, ambiente real — mesmo `roomId`, um `room.created` | ☑ |
| CT-08 | Arraste gera uma gravação | T-08, T-13 | `room`, `e2e` | ☑ |
| CT-09 | Falha temporária do PostgreSQL | T-10 | `unit` (agendador), `manual` (503 do health) | ◐ |

Roteiro executável: skill `/ct-scenarios`. Verificação automatizada: `npm run verify:hypothesis`.

## Critérios de aceite do PRD §22

| Critério | Estado |
|---|---|
| criação gera `battleId` estável | ☑ |
| batalha abre por `/battles/{battleId}` | ☑ |
| duas ou mais batalhas coexistem isoladas | ☑ servidor · ◐ duas abas |
| F5 não elimina o cenário | ☐ CT-01 |
| falha de reconexão resulta em reentrada por `battleId` | ☐ CT-02 |
| `Room` pode ser descartada e recriada com o mesmo cenário | ☑ via reinício (CT-04) · ☐ por ociosidade (CT-03) |
| reinício do Colyseus não elimina batalhas | ☑ |
| reinício do Compose sem `-v` não elimina batalhas | ☑ |
| play restaurado fica pausado | ☑ `e2e` e `nav` |
| execução anima os navios pela rota | ☑ `nav` — avanço monotônico verificado |
| velocidade do playback é linear | ☑ cenário de 28 s a 8x levou 3,6 s reais |
| cursores e previews não são persistidos | ☑ |
| snapshots têm versão crescente | ☑ |
| ambiente sobe com um comando Docker Compose | ☑ |
| CT-01 a CT-08 executados com sucesso | ◐ CT-04, CT-05, CT-07 e CT-08 sim; CT-01, CT-02, CT-03 e CT-06 pendentes |
| **sem Redis ou Kafka como dependência obrigatória** | ☑ `ioredis` fora da árvore ([ADR 0005](adr/0005-stack-versoes-e-ids.md)) |


## Funcionalidades além do PRD

Pedidas depois, a partir do material em `docs/prints_wows/`. **Nenhuma tem RF correspondente** — o PRD não as pediu, e listá-las junto dos requisitos daria a impressão errada.

| # | Funcionalidade | Spec | Task | Verificado por | Estado |
|---|---|---|---|---|---|
| FN-01 | Áreas de conquista posicionáveis | [08](specs/08-caps-e-conquista.md) | T-16, T-17, T-19 | `unit`, `room`, `e2e` | ☑ |
| FN-02 | Conquista simulada no playback | [08](specs/08-caps-e-conquista.md) | T-18, T-21 | `unit`, `nav` — 5% → 53% → azul; disputa congelada | ☑ |
| FN-03 | Rótulos de texto livre | [08](specs/08-caps-e-conquista.md) | T-16, T-17, T-19 | `unit`, `nav` | ☑ |
| FN-04 | Coordenadas na grade | [01](specs/01-dominio-tabuleiro.md) | T-21 | `nav` — 40 rótulos num tabuleiro 20×20 | ☑ |
| FN-05 | Navio como galhardete | [01](specs/01-dominio-tabuleiro.md) | T-21 | `nav` | ☑ |
| FN-06 | Setas de sentido nas rotas | [01](specs/01-dominio-tabuleiro.md) | T-21 | `nav` | ☑ |
| FN-07 | Interação contextual sem seletor de modo | [09](specs/09-interacao-do-tabuleiro.md) | T-20 | `nav` | ☑ |
| FN-08 | Background de mapa | [10](specs/10-background-de-mapa.md) | T-23 | — | ☐ spec pronta |
| FN-09 | Escala horizontal por sharding | [ADR 0008](adr/0008-escala-horizontal-por-sharding.md) | T-24 | `npm run verify:sharding` — 7/7 com 3 réplicas | ☑ experimento, fora da PoC |
| FN-10 | `processId` no health e runbook de observação | [runbook](runbook-escala.md) | T-24 | comandos conferidos com 3 réplicas | ☑ |

## Correções de defeito

| Defeito | Onde apareceu | Correção |
|---|---|---|
| Velocidade do playback aplicada duas vezes: a 8x a execução corria 64x | ao calcular a cauda de conquista | [ADR 0007](adr/0007-eixo-de-tempo-do-playback.md); teste de domínio trava a independência da duração |
| Execução terminava antes de qualquer conquista completar | verificação no ambiente real | cauda de conquista em `playbackDurationMs` ([ADR 0006](adr/0006-conquista-derivada.md)) |
| Quatro comandos declarados no protocolo sem handler na Room | teste de cobertura de protocolo | handlers implementados; o teste impede reincidência |

## Lacunas conhecidas

1. **CT-01, CT-02, CT-03 e CT-06 exigem navegador ou espera longa.** A reconexão por token e o fallback por `battleId` estão implementados (`BattleConnection`), mas nenhuma queda real de conexão foi exercitada. É a maior lacuna de verificação restante.
2. **RNF-05 não foi medido em escala.** Nenhum cenário com 100 navios e 1.000 waypoints foi carregado.
3. **Spec 01 é derivada.** Os pontos `[inferido]` continuam pendentes de revisão — inclusive a velocidade base do playback e a ausência de regra de colisão. Só a decisão sobre soft lock ainda bloqueia código.

## Fora de escopo, monitorado

Itens do PRD §6.2 que o `/scope-guard` verifica não terem entrado: Redis, Kafka/NATS/RabbitMQ, múltiplas instâncias Colyseus, alta disponibilidade, failover, histórico completo, replay temporal, edição offline, CRDT, autenticação, permissões, anexos, backup automatizado, observabilidade distribuída, Kubernetes.
