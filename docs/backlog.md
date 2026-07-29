# Backlog

Tasks mapeadas nas fases do PRD §26. Cada uma tem spec de referência, requisitos cobertos e verificação executável.

Para executar uma task, use a skill `/poc-task` — ela carrega o procedimento e a definição de pronto.

**Legenda de estado:** ☐ pendente · ◐ em andamento · ☑ concluída

---

## Fase 0 — Harness e scaffolding

### ☑ T-00 — Harness, specs e scaffolding

Documentação de condução, ADRs, specs, backlog, skills, agents e o esqueleto do repositório subindo verde.

- **Entregue:** `CLAUDE.md`, `docs/adr/*`, `docs/specs/*`, `.claude/{skills,agents,settings.json}`, workspaces, `packages/shared`, config/logger/pool/migrações/health do servidor, frontend com rota estável, NGINX, Compose.
- **Verificação:** `npm run typecheck && npm test && docker compose up --build -d` com 4 serviços `healthy` e `/api/health` em 200.

### ☑ T-VS — Fatia vertical fim a fim

Caminho completo funcionando: criar batalha pela API, entrar na Room coordenada, adicionar e arrastar navio, criar rota, **executar o playback com os navios navegando pela rota**, persistir com debounce, e o cenário sobreviver ao reinício do servidor.

Entregue de propósito com interface mínima (SVG e botões, sem React Flow): o objetivo era validar a hipótese antes de investir em acabamento.

- **Verificação:** `npm run verify:hypothesis` — 14 verificações automatizadas contra o ambiente Docker, cobrindo RF-01, RF-03, RF-06, RF-07, RF-08, RF-09, RF-10, RF-11, CT-04, CT-07, CT-08 e a restauração pausada do PRD 13.2.
- **Resultado registrado:** 14/14, e a interface confirmada em navegador (2 navios, 2 waypoints, `salvo · v4`, modo `paused`, aviso de restauração).
- **Playback:** o servidor conta o tempo num laço de simulação e publica `playbackElapsedMs`; o cliente interpola a posição ao longo da rota. Verificado em navegador: o navio avança monotonicamente de x=0 a x=10.84 em 7,2 s, com a barra de progresso acompanhando.

O que esta fatia deixou em aberto está anotado como **resta** nas tasks abaixo.

---

## Fase 1 — Entidade Battle

### ☑ T-01 — `PostgresBattleRepository`

Porta e adaptador de persistência da batalha.

- **Arquivos:** `server/src/application/BattleRepository.ts` (interface), `server/src/infrastructure/postgres/PostgresBattleRepository.ts`, `server/tests/battle-repository.test.ts`
- **Spec:** [02](specs/02-snapshot-e-persistencia.md) · **Cobre:** RF-10, RF-12
- **Escopo:** `create`, `findById`, `list`, `updateSnapshot` com o `UPDATE` otimista do §12.4 retornando conflito de forma distinguível de "não encontrado". A interface fica em `application/`; o domínio não conhece SQL.
- **Verificação:** testes de integração contra o PostgreSQL do Compose, incluindo um caso que força conflito de versão passando `version` desatualizada.

### ☑ T-02 — Rotas de batalha

- **Arquivos:** `server/src/infrastructure/http/battleRoutes.ts`, `server/src/application/BattleService.ts`
- **Spec:** [03](specs/03-api-http.md) · **Cobre:** RF-01, RF-03, RNF-07
- **Escopo:** `POST /api/battles`, `GET /api/battles/:battleId`, `GET /api/battles?limit=`. Validação de formato antes de tocar o banco.
- **Verificação:** `curl -X POST localhost:8080/api/battles` devolve ULID válido; `GET` de ULID inexistente devolve 404; `GET` de ULID malformado devolve 400 sem consultar o banco.

### ☑ T-03 — Criar e abrir batalha no frontend

- **Arquivos:** `frontend/src/api/battles.ts`, `frontend/src/pages/HomePage.tsx`, `frontend/src/pages/BattlePage.tsx`
- **Spec:** [03](specs/03-api-http.md), [06](specs/06-estados-do-frontend.md) · **Cobre:** RF-02, RF-03
- **Escopo:** formulário de criação com navegação para a URL retornada, listagem das batalhas recentes, e `BattlePage` validando existência via `GET`, com `VALIDATING_BATTLE` → `BATTLE_NOT_FOUND` funcionando de verdade.
- **Verificação:** criar duas batalhas, abrir ambas as URLs, F5 em cada uma, conferir isolamento dos títulos.

---

## Fase 2 — Room restaurável

### ☑ T-04 — Domínio do tabuleiro

- **Arquivos:** `server/src/domain/battle.ts`, `server/tests/domain.test.ts`
- **Spec:** [01](specs/01-dominio-tabuleiro.md) — **derivada, revisar antes de começar** · **Cobre:** RF-08, RF-09
- **Escopo:** funções puras que aplicam comandos a um snapshot e devolvem o snapshot novo ou uma recusa tipada. Sem Colyseus, sem `pg`, sem I/O. É a camada que faz as regras testáveis sem Docker.
- **Verificação:** testes unitários de cada comando, incluindo limites (100 navios, 1.000 waypoints), rota órfã e coordenada fora do tabuleiro.

- **Resta:** apenas a decisão sobre soft lock, que depende da revisão da Spec 01. Todos os comandos declarados no protocolo têm implementação e handler, garantido por teste de cobertura.

### ☑ T-05 — `BattleState` e `SnapshotMapper`

- **Arquivos:** `server/src/infrastructure/colyseus/BattleState.ts`, `SnapshotMapper.ts`
- **Spec:** [01](specs/01-dominio-tabuleiro.md), [02](specs/02-snapshot-e-persistencia.md) · **Cobre:** RF-09
- **Escopo:** classes `Schema` com `@type` e a projeção snapshot → estado. Estado transitório (participantes, seleção, preview) vive **só** no `BattleState` e não tem contrapartida no snapshot.
- **Atenção:** ler a skill `/colyseus-room` antes — a interação entre decorators e semântica de campos de classe é uma armadilha silenciosa.
- **Verificação:** teste afirmando que campos transitórios não aparecem no snapshot gravado. A projeção é de mão única de propósito: a Room guarda o snapshot como autoridade única, evitando que duas representações do mesmo dado divirjam.

### ☑ T-06 — `BattleRoom` restaurando o snapshot

- **Arquivos:** `server/src/infrastructure/colyseus/BattleRoom.ts`, `server/tests/battle-room.test.ts`
- **Spec:** [05](specs/05-ciclo-de-vida-da-room.md) · **Cobre:** RF-06, RF-07, RF-11
- **Escopo:** `onCreate` carregando o snapshot antes de aceitar comandos, `setMetadata`, handlers validados, `onJoin`/`onLeave` com `allowReconnection`. Registro com `filterBy(['battleId'])`.
- **Verificação:** `@colyseus/testing` — criar sala para batalha com cenário salvo e conferir que o cliente recebe navios e rotas; conferir que comando antes da carga é recusado.

### ☑ T-07 — Coordenador de entrada

- **Arquivos:** `server/src/infrastructure/colyseus/BattleRoomCoordinator.ts`, `server/src/infrastructure/http/battleRoutes.ts` (concorrência coberta em `server/tests/battle-room.test.ts`)
- **Spec:** [03](specs/03-api-http.md), [05](specs/05-ciclo-de-vida-da-room.md) · **ADR:** [0003](adr/0003-uma-room-por-batalha.md) · **Cobre:** CT-07
- **Escopo:** `POST /api/battles/:battleId/join` validando, confirmando existência, chamando `joinOrCreate` e devolvendo a reserva. **Não implementar mutex** — ver o ADR.
- **Verificação:** duas requisições simultâneas de join para batalha inativa produzem **um** `roomId`; join com ULID inexistente devolve 404 e não cria sala.

---

## Fase 3 — Persistência automática

### ☑ T-08 — `PersistenceScheduler`

- **Arquivos:** `server/src/application/PersistenceScheduler.ts`, `server/tests/persistence-scheduler.test.ts`
- **Spec:** [02](specs/02-snapshot-e-persistencia.md) · **ADR:** [0004](adr/0004-versao-otimista-e-debounce.md) · **Cobre:** RF-08, CT-08
- **Escopo:** dirty flag, debounce de 500 ms com agregação, `flush()` imediato, e `persistence.status` para o cliente. Preview nunca chega aqui.
- **Verificação:** teste com timers falsos — N commits em sequência rápida resultam em **uma** gravação; preview não agenda nada.

### ☑ T-09 — Versão otimista e conflito

- **Arquivos:** `PostgresBattleRepository.ts`, `PersistenceScheduler.ts`
- **Spec:** [02](specs/02-snapshot-e-persistencia.md) · **Cobre:** RF-10, RF-12
- **Escopo:** versão crescente a cada gravação aceita; conflito logado como erro grave com versão esperada e encontrada.
- **Verificação:** teste que grava com `version` defasada e confirma detecção; conferir crescimento monotônico após uma sequência de commits.

### ◐ T-10 — TTL de ociosidade e gravação final

- **Arquivos:** `BattleRoom.ts`, `PersistenceScheduler.ts`
- **Spec:** [05](specs/05-ciclo-de-vida-da-room.md) · **Cobre:** RF-06, CT-03, CT-09
- **Escopo:** `autoDispose = false`, temporizador de `ROOM_IDLE_TTL_SECONDS`, e a sequência do §12.3 no `onDispose`. Tratar falha de gravação final como erro crítico logado, sem fila de retry.
- **Verificação:** fechar todos os clientes, aguardar o TTL, confirmar `room.disposed` após `snapshot.persisted`, reabrir a URL e conferir o cenário.

---

## Fase 4 — Recuperação do cliente

- **Resta:** executar o CT-03 de fato (exige aguardar `ROOM_IDLE_TTL_SECONDS`). O mecanismo está implementado e a gravação final é verificada por teste da Room.

### ◐ T-11 — `BattleConnection`

- **Arquivos:** `frontend/src/battle/BattleConnection.ts`, `frontend/src/battle/useBattle.ts`, `frontend/src/battle/types.ts`
- **Spec:** [04](specs/04-protocolo-realtime.md), [06](specs/06-estados-do-frontend.md) · **Cobre:** RF-04, RF-05, CT-01, CT-02
- **Escopo:** `Client` apontando para `/colyseus`, consumo da reserva, reconexão por token e **fallback obrigatório** por `battleId` quando ela falhar.
- **Verificação:** CT-01 (F5 com sala ativa) e CT-02 (F5 após expirar a reconexão) — o segundo deve produzir `client.rejoined_by_battle_id` no log.

- **Resta:** verificar CT-01 e CT-02 no navegador. Reconexão por token e fallback por `battleId` estão implementados, mas não exercitados por queda real.

### ◐ T-12 — Estados visuais

- **Arquivos:** `frontend/src/pages/BattlePage.tsx`, `frontend/src/battle/`
- **Spec:** [06](specs/06-estados-do-frontend.md) · **Cobre:** RF-04, RF-05
- **Escopo:** ligar a máquina de `connectionState.ts` à conexão real, com as mensagens do PRD §16, somente leitura fora de `CONNECTED`, ação de nova tentativa nos estados retentáveis e indicador de salvamento.
- **Verificação:** derrubar o `realtime-server` com a aba aberta e observar `CONNECTED → RECONNECTING → REJOINING_BY_BATTLE_ID → CONNECTED`.

- **Resta:** verificar a sequência `CONNECTED → RECONNECTING → REJOINING_BY_BATTLE_ID → CONNECTED` com o servidor caindo sob uma aba aberta.

### ◐ T-13 — Lousa e playback

- **Arquivos:** `frontend/src/battle/BattleBoard.tsx` (SVG mínimo; `nodes/` nasce com o React Flow)
- **Spec:** [01](specs/01-dominio-tabuleiro.md) · **Cobre:** RF-08, RF-09
- **Escopo:** React Flow (`@xyflow/react` v12) com navios e rotas, preview durante o arraste e `ship.move.commit` ao soltar, controles de playback e o aviso de pausa após restauração.
- **Verificação:** CT-08 — arrastar por vários pontos gera **uma** gravação com a posição final.

---

## Fase 5 — Validação

- **Resta:** trocar o SVG mínimo por React Flow (`@xyflow/react` já é dependência). Preview, commit e a animação de playback já funcionam.

### ◐ T-14 — Observabilidade completa

- **Arquivos:** `server/src/logger.ts` e pontos de chamada
- **Spec:** [07](specs/07-observabilidade-e-metricas.md) · **Cobre:** RNF-06, RF-12
- **Escopo:** emitir todos os eventos mínimos da Spec 07 com os campos corretos.
- **Verificação:** rodar um cenário completo e extrair todas as métricas do §23 dos logs, sem instrumentação adicional.

- **Resta:** conferir a lista completa de eventos mínimos da Spec 07 e medir as métricas do §23 numa bateria real.

### ☐ T-15 — Execução dos cenários e README

- **Spec:** [07](specs/07-observabilidade-e-metricas.md) · **Cobre:** CT-01 a CT-09, critérios de aceite do §22
- **Escopo:** rodar CT-01 a CT-09 com `/poc-verifier`, registrar as métricas e completar o README com o aviso sobre `docker compose down -v`.
- **Verificação:** relatório com resultado de cada cenário e a matriz de rastreabilidade sem lacunas.


---

## Fase 6 — Cenário de análise

Funcionalidades **além do PRD**, pedidas a partir do material em `docs/prints_wows/`. Rastreadas como `FN-xx` em [rastreabilidade.md](rastreabilidade.md), não como RF.

### ☑ T-16 — CAPs e rótulos no contrato, `schemaVersion` 2

- **Arquivos:** `packages/shared/src/snapshot.ts`, `packages/shared/tests/contract.test.ts`
- **Spec:** [08](specs/08-caps-e-conquista.md) · **Cobre:** FN-01, FN-03
- **Verificado:** snapshot v1 real abre e recebe `caps`/`annotations` vazios, preservando navios, rotas e playback. Primeira evolução de formato do projeto.

### ☑ T-17 — Domínio de CAP e rótulo

- **Arquivos:** `server/src/domain/battle.ts`, `server/tests/domain.test.ts`
- **Spec:** [08](specs/08-caps-e-conquista.md) · **Cobre:** FN-01, FN-03
- **Verificado:** letra única e reaproveitada, limites de raio e quantidade, posição fora do tabuleiro, e `resizeBoard` recusando encolher com CAP ou rótulo de fora.

### ☑ T-18 — Simulação da conquista

- **Arquivos:** `packages/shared/src/capture.ts`, `packages/shared/tests/capture.test.ts`
- **Spec:** [08](specs/08-caps-e-conquista.md) · **ADR:** [0006](adr/0006-conquista-derivada.md) · **Cobre:** FN-02
- **Verificado:** conquista por permanência, disputa congelando, decaimento na saída, troca de domínio, e independência entre áreas.
- **Descoberto aqui:** sem a cauda de conquista nenhuma área seria conquistada, porque a execução terminava na chegada do último navio.

### ☑ T-19 — Estado sincronizado e handlers

- **Arquivos:** `server/src/infrastructure/colyseus/{BattleState,SnapshotMapper,BattleRoom}.ts`
- **Spec:** [04](specs/04-protocolo-realtime.md) · **Cobre:** FN-01, FN-03
- **Verificado:** teste de cobertura de protocolo; preview de CAP não grava, commit grava uma vez.

### ☑ T-20 — Interação contextual

- **Arquivos:** `frontend/src/battle/BattleBoard.tsx`, `frontend/src/pages/BattlePage.tsx`
- **Spec:** [09](specs/09-interacao-do-tabuleiro.md)
- **Escopo:** `BoardMode` removido; seleção unificada, arraste genérico, duplo clique cria navio, clique adiciona waypoint, Esc encerra, Delete exclui, chip de contexto.
- **Verificado no navegador:** chip presente e correto por contexto.

### ☑ T-21 — Render do cenário

- **Arquivos:** `frontend/src/battle/BattleBoard.tsx`, `frontend/src/styles.css`
- **Spec:** [08](specs/08-caps-e-conquista.md), [01](specs/01-dominio-tabuleiro.md) · **Cobre:** FN-02, FN-04, FN-05, FN-06
- **Verificado no navegador:** área progredindo de 5% a 53% até virar azul, outra permanecendo disputada; 40 rótulos de coordenada, galhardetes, seta na rota e rótulo livre presentes.

### ☑ T-24 — Experimento de escala horizontal

Fora da PoC, em overlay. Sharding por `battleId` na borda, sem Redis.

- **Arquivos:** `docker-compose.scale.yml`, `infra/nginx.shard.conf`, `scripts/verify-sharding.mjs`, uma linha em `frontend/src/battle/BattleConnection.ts`
- **ADR:** [0008](adr/0008-escala-horizontal-por-sharding.md)
- **Verificação:** `npm run up:scale && npm run verify:sharding` — 7/7 com 3 réplicas e 9 batalhas, incluindo queda de réplica com migração e recarga do banco.
- **Não promovido:** `docker-compose.yml` e os CT seguem na topologia de uma instância, como o PRD especifica. `verify:hypothesis` revalidado em 14/14 depois da mudança no cliente.

### ☐ T-23 — Background de mapa

- **Spec:** [10](specs/10-background-de-mapa.md) — **pronta, não implementada**
- **Escopo:** catálogo embutido, `schemaVersion` 3 com `background`, calibração por preview/commit, controles locais de opacidade.
- **Antes de começar:** confirmar a licença de uso das imagens de mapa.

---

## Ordem e dependências

```
T-01 → T-02 → T-03
  ↓
T-04 → T-05 → T-06 → T-07
                ↓
       T-08 → T-09 → T-10
                ↓
       T-11 → T-12 → T-13
                ↓
            T-14 → T-15
```

T-04 pode ser feita em paralelo com a Fase 1: é domínio puro e não depende de persistência. Mas exige a revisão da [Spec 01](specs/01-dominio-tabuleiro.md) antes.
