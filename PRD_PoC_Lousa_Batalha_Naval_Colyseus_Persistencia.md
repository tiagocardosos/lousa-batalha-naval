# PRD — Evolução da PoC de Lousa de Batalha Naval com Persistência

| Campo | Valor |
|---|---|
| Tipo | Evolução de Prova de Conceito (PoC) |
| Status | Proposta para implementação |
| Versão do documento | 2.0 |
| Data | 29/07/2026 |
| Documento anterior | `PRD_PoC_Lousa_Batalha_Naval_Colyseus.md` |
| Stack principal | React, React Flow, TypeScript, Colyseus, PostgreSQL e Docker |
| Decisão principal | `battleId` persistente e independente do ciclo de vida da `Room` |

---

## 1. Resumo executivo

Esta evolução da PoC deve eliminar a principal limitação da primeira versão: o risco de perder o cenário da batalha quando o usuário atualiza a página, quando todos os participantes deixam a sala ou quando o processo/contêiner do Colyseus é reiniciado.

Cada cenário será tratado como uma **Batalha** persistente, identificada por um `battleId` estável e acessível por URL:

```text
https://localhost/battles/{battleId}
```

A `Room` do Colyseus continuará responsável pela colaboração em tempo real enquanto houver participantes conectados. Entretanto, a `Room` deixará de ser a identidade durável da batalha. O estado persistente ficará armazenado no PostgreSQL e poderá ser carregado novamente quando uma nova `Room` for criada para o mesmo `battleId`.

A PoC deve demonstrar os seguintes comportamentos:

1. Um usuário cria uma batalha e recebe um `battleId` compartilhável.
2. Vários usuários acessam a mesma URL e visualizam o mesmo cenário.
3. Um F5 reconecta ou reentra na batalha sem perder navios e rotas.
4. Se todos saírem e a `Room` for descartada, o cenário permanece salvo.
5. Se o contêiner do Colyseus reiniciar, a batalha pode ser reaberta pelo mesmo `battleId`.
6. É possível criar e acessar várias batalhas independentes.

A solução continuará deliberadamente limitada ao objetivo de PoC. Não haverá alta disponibilidade, event sourcing completo, histórico ilimitado, edição offline ou escalabilidade horizontal.

---

## 2. Decisão arquitetural

### 2.1 Decisão

Usar:

- **PostgreSQL** como fonte persistente do cenário;
- **Colyseus** como estado autoritativo ativo e mecanismo de sincronização em tempo real;
- **`battleId`** como identificador público e estável da batalha;
- **`roomId`** como identificador técnico e efêmero da instância ativa da sala;
- **snapshot versionado** da batalha para restauração;
- **persistência por debounce e eventos críticos**, evitando gravar em cada pixel do arraste.

### 2.2 Por que não usar somente Redis

Redis não será adotado como fonte principal da batalha nesta evolução.

No ecossistema Colyseus, `RedisPresence` e `RedisDriver` atendem principalmente:

- comunicação entre processos;
- presença distribuída;
- matchmaking;
- registro e descoberta de salas;
- escalabilidade horizontal.

Esses componentes não substituem automaticamente a persistência do estado de domínio de uma `Room`.

Redis poderia armazenar snapshots, especialmente com persistência AOF/RDB, mas isso criaria uma decisão de durabilidade menos explícita para a PoC. PostgreSQL oferece um modelo simples, inspecionável e adequado para armazenar múltiplas batalhas, metadados, versão e estado serializado.

### 2.3 Regra central

> `battleId` identifica o cenário persistente; `roomId` identifica apenas a Room atualmente responsável por sincronizá-lo.

Nunca depender exclusivamente do `roomId` para reabrir uma batalha.

---

## 3. Problema revisado

Na versão inicial, o estado existia somente em memória dentro de uma `Room` do Colyseus. Isso criava quatro situações diferentes:

| Situação | Sem persistência | Evolução proposta |
|---|---|---|
| F5 rápido com Room ativa | Pode reconectar | Reconecta ou reentra e recebe estado |
| Usuário fecha e volta depois | Depende da Room ainda existir | Reabre pelo `battleId` |
| Todos saem e Room é descartada | Cenário perdido | Cenário restaurado do PostgreSQL |
| Contêiner reinicia | Todas as Rooms são perdidas | Batalhas permanecem salvas |

A PoC evoluída deve validar tanto a sincronização em tempo real quanto a recuperação durável do cenário.

---

## 4. Hipótese da evolução

> É possível manter a simplicidade de uma PoC usando Colyseus para sincronização ativa e PostgreSQL para snapshots persistentes, permitindo que múltiplas batalhas sejam criadas e reabertas por `battleId`, sem introduzir Redis, Kafka, event sourcing ou infraestrutura distribuída.

---

## 5. Objetivos

### 5.1 Objetivo principal

Validar que uma batalha colaborativa pode sobreviver a F5, encerramento da `Room` e reinício do servidor, preservando o mesmo identificador e cenário.

### 5.2 Objetivos específicos

- criar uma entidade persistente `Battle`;
- gerar um `battleId` não sequencial e compartilhável;
- acessar a batalha pela URL `/battles/:battleId`;
- carregar o snapshot antes de aceitar edições;
- criar ou localizar uma `Room` ativa para o `battleId`;
- salvar navios, rotas, configurações e estado de playback relevante;
- evitar gravação excessiva durante o arraste;
- impedir que duas Rooms autoritativas sejam criadas para a mesma batalha;
- preservar o cenário quando a última conexão sair;
- restaurar a batalha após reinício dos contêineres;
- permitir várias batalhas isoladas no mesmo ambiente;
- continuar executando todo o ambiente via Docker Compose.

---

## 6. Escopo

### 6.1 Incluído

- criação de batalha persistente;
- `battleId` gerado no backend;
- URL compartilhável;
- tela simples de criação e abertura de batalha;
- listagem opcional das batalhas recentes da PoC;
- armazenamento de snapshot JSON no PostgreSQL;
- campo de versão otimista;
- restauração automática ao criar a `Room`;
- persistência automática após alterações confirmadas;
- persistência obrigatória antes de descartar a `Room`;
- endpoint de consulta do estado persistido;
- health checks dos contêineres;
- migração inicial do banco;
- testes de F5, descarte da sala e reinício de contêiner;
- logs com `battleId`, `roomId` e versão.

### 6.2 Fora do escopo

- Redis;
- Kafka, NATS ou RabbitMQ;
- múltiplas instâncias do Colyseus;
- alta disponibilidade;
- failover automático;
- histórico completo de todas as operações;
- replay temporal da batalha;
- recuperação para qualquer ponto anterior;
- edição offline;
- merge CRDT;
- autenticação corporativa;
- permissões complexas;
- criptografia específica de conteúdo;
- anexos, imagens ou arquivos por batalha;
- backup automatizado do PostgreSQL;
- retenção e expurgo de produção;
- observabilidade distribuída;
- Kubernetes.

---

## 7. Conceitos e identificadores

### 7.1 Battle

Entidade persistente que representa o cenário da batalha.

```typescript
interface BattleRecord {
  battleId: string;
  title: string;
  status: "draft" | "playing" | "paused" | "finished";
  version: number;
  snapshot: BattleSnapshot;
  createdAt: string;
  updatedAt: string;
}
```

### 7.2 battleId

Identificador público e estável.

Recomendação para a PoC:

- UUID v7, UUID v4 ou Nano ID criptograficamente seguro;
- não sequencial;
- imutável;
- criado pelo servidor;
- utilizado na URL e em todos os logs.

Exemplo:

```text
01JX7QAZ51K7E8PZVJHFKB3T4M
```

### 7.3 roomId

Identificador gerenciado pelo Colyseus para uma instância ativa da sala.

Características:

- efêmero;
- pode mudar depois que a sala é descartada;
- não deve ser salvo como identidade principal da batalha;
- pode ser registrado temporariamente para diagnóstico.

### 7.4 sessionId

Identifica uma conexão/participante dentro da Room. Não identifica usuário nem batalha de forma durável.

### 7.5 Regra de URL

```text
/battles/{battleId}
```

Parâmetros transitórios, como `roomId` ou token de reconexão, não devem ser a única informação presente na URL.

---

## 8. Modelo persistente

### 8.1 Tabela `battles`

```sql
CREATE TABLE battles (
    battle_id VARCHAR(32) PRIMARY KEY,
    title VARCHAR(120) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'draft',
    version BIGINT NOT NULL DEFAULT 0,
    snapshot JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 8.2 Snapshot

```typescript
interface BattleSnapshot {
  schemaVersion: number;
  board: {
    width: number;
    height: number;
  };
  ships: PersistedShip[];
  routes: PersistedRoute[];
  playback: PersistedPlayback | null;
}
```

### 8.3 Campos persistidos

Persistir:

- dimensões lógicas do tabuleiro;
- navios;
- posição lógica de cada navio;
- rotação;
- proprietário lógico, se utilizado;
- rotas e waypoints;
- modo da batalha;
- versão do estado;
- informações mínimas de playback;
- versão do formato do snapshot.

Não persistir:

- cursor do participante;
- seleção atual;
- zoom e viewport individual;
- preview de arraste;
- soft lock expirável;
- conexão e latência;
- lista de participantes desconectados;
- tokens de reconexão.

---

## 9. Arquitetura proposta

```text
┌──────────────────────────────────────────┐
│ Navegador                                │
│ React + React Flow                       │
│ URL: /battles/{battleId}                 │
└───────────────────┬──────────────────────┘
                    │ HTTP + Colyseus SDK
                    ▼
┌──────────────────────────────────────────┐
│ NGINX                                    │
│ /api/*        → API/Colyseus             │
│ /colyseus/*   → WebSocket Colyseus       │
│ /*            → Frontend                 │
└───────────────────┬──────────────────────┘
                    ▼
┌──────────────────────────────────────────┐
│ Servidor Colyseus / API                  │
│                                          │
│ BattleRepository                         │
│ BattleRoom                               │
│ BattleRoomCoordinator                    │
│ SnapshotMapper                           │
│ PersistenceScheduler                     │
└───────────────────┬──────────────────────┘
                    │ SQL
                    ▼
┌──────────────────────────────────────────┐
│ PostgreSQL                               │
│ battles                                  │
│ snapshot JSONB + version                 │
└──────────────────────────────────────────┘
```

---

## 10. Fluxos principais

### 10.1 Criar batalha

1. Usuário informa título opcional e apelido.
2. Frontend chama `POST /api/battles`.
3. Backend gera `battleId`.
4. Backend grava snapshot inicial vazio no PostgreSQL.
5. Backend retorna `battleId` e URL.
6. Frontend navega para `/battles/{battleId}`.
7. Cliente solicita entrada na batalha.
8. Coordenador cria a primeira `BattleRoom` associada ao `battleId`.
9. `BattleRoom.onCreate()` carrega o snapshot.
10. Cliente entra após a inicialização da Room.

### 10.2 Abrir batalha existente

1. Usuário abre `/battles/{battleId}`.
2. Frontend chama `GET /api/battles/{battleId}` para validar existência.
3. Frontend solicita entrada informando `battleId`.
4. Servidor procura uma Room ativa com metadata `battleId`.
5. Se existir, reserva assento nela.
6. Se não existir, cria uma nova Room para o mesmo `battleId`.
7. A nova Room carrega o snapshot do PostgreSQL.
8. Colyseus sincroniza o estado atual para o cliente.

### 10.3 Atualizar a página com F5

A experiência esperada:

1. O navegador perde a conexão atual.
2. O SDK tenta reconexão automática enquanto a Room ainda existe.
3. Se a reconexão for aceita, o usuário retorna à mesma Room.
4. Se o token não for mais válido ou a Room não existir, o cliente executa fallback de reentrada pelo `battleId`.
5. O coordenador localiza ou recria a Room.
6. O estado sincronizado é recebido novamente.

Regra:

> A recuperação funcional da batalha não pode depender exclusivamente do token de reconexão.

### 10.4 Todos saem da batalha

1. Último participante sai.
2. A Room permanece viva durante um período de tolerância configurável.
3. Se ninguém retornar, o servidor força uma persistência final.
4. A Room é descartada.
5. O registro no PostgreSQL permanece.
6. Um acesso posterior cria uma nova Room para o mesmo `battleId`.

Sugestão de tolerância da PoC:

```text
ROOM_IDLE_TTL_SECONDS=60
```

### 10.5 Reinício do contêiner

1. O processo Colyseus encerra.
2. Rooms e conexões em memória são perdidas.
3. PostgreSQL permanece em volume Docker.
4. Após reinício, usuário abre a mesma URL.
5. O servidor cria uma nova Room.
6. O snapshot salvo é carregado.
7. A batalha reaparece.

---

## 11. Relação Battle x Room

### 11.1 Metadata da Room

A Room deve publicar metadata mínima:

```typescript
this.setMetadata({
  battleId: options.battleId,
  status: "active"
});
```

### 11.2 Uma Room ativa por batalha

A PoC deve evitar duas Rooms simultâneas para o mesmo `battleId`.

Estratégia para instância única:

- manter um mapa local `battleId -> roomId`;
- antes de criar, consultar Rooms ativas pelo metadata;
- serializar a criação por `battleId` com mutex em memória;
- validar novamente após adquirir o mutex.

Como a PoC possui somente uma instância, um mutex em memória é suficiente.

### 11.3 Evolução futura

Em ambiente com múltiplos processos, o mutex local não seria suficiente. Nesse caso seriam avaliados:

- Redis Presence/Driver;
- lock distribuído;
- restrição ou coordenação persistente;
- roteamento para o processo proprietário da Room.

Esses itens permanecem fora desta PoC.

---

## 12. Estratégia de persistência

### 12.1 Quando persistir

Persistir imediatamente após eventos críticos:

- criação ou exclusão de navio;
- commit de posição do navio;
- criação, edição ou exclusão de waypoint;
- Play;
- Pause;
- Reset;
- alteração estrutural do tabuleiro;
- descarte da Room.

### 12.2 Debounce

Para ações que podem ocorrer em sequência rápida, usar debounce:

```text
PERSISTENCE_DEBOUNCE_MS=500
```

Exemplo:

- previews do arraste não são persistidos;
- ao soltar o navio, ocorre `ship.move.commit`;
- o estado é marcado como sujo;
- o snapshot é persistido em até 500 ms;
- novas alterações dentro da janela são agregadas.

### 12.3 Salvamento final

No descarte da Room:

1. bloquear novos comandos;
2. cancelar timer de debounce;
3. persistir imediatamente se `dirty = true`;
4. confirmar sucesso ou registrar erro crítico;
5. permitir descarte.

Para a PoC, se o salvamento final falhar, registrar erro e manter a limitação documentada. Não implementar fila durável de retry.

### 12.4 Controle otimista de versão

Atualização SQL recomendada:

```sql
UPDATE battles
SET snapshot = $1,
    status = $2,
    version = version + 1,
    updated_at = NOW()
WHERE battle_id = $3
  AND version = $4
RETURNING version;
```

Se nenhuma linha for atualizada, existe conflito de versão.

Na arquitetura de instância única e Room única por batalha, conflitos não deveriam ocorrer. O mecanismo serve para detectar falhas de coordenação.

### 12.5 Fonte de verdade

Durante uma Room ativa:

```text
BattleRoom.state = fonte autoritativa operacional
```

Fora de uma Room ativa:

```text
PostgreSQL snapshot = fonte persistente
```

A API não deve editar o snapshot diretamente enquanto a Room estiver ativa, exceto por operação administrativa explícita fora da PoC.

---

## 13. Playback e persistência

### 13.1 Estado persistido

```typescript
interface PersistedPlayback {
  mode: "editing" | "playing" | "paused" | "finished";
  startedAtServerMs?: number;
  pausedElapsedMs?: number;
  speed: number;
  routesVersion: number;
}
```

### 13.2 Comportamento após restauração

Para manter a PoC previsível:

- se a batalha estava em `editing`, restaurar normalmente;
- se estava em `paused`, restaurar pausada;
- se estava em `playing` e a Room foi reiniciada, restaurar como `paused`;
- exibir aviso: “A execução foi pausada após a restauração do cenário”.

Não tentar continuar automaticamente a animação com base no tempo transcorrido durante indisponibilidade. Essa decisão reduz ambiguidade e mantém o foco na persistência do cenário.

---

## 14. API HTTP mínima

### 14.1 Criar batalha

```http
POST /api/battles
Content-Type: application/json
```

```json
{
  "title": "Cenário Atlântico"
}
```

Resposta:

```json
{
  "battleId": "01JX7QAZ51K7E8PZVJHFKB3T4M",
  "url": "/battles/01JX7QAZ51K7E8PZVJHFKB3T4M",
  "version": 0
}
```

### 14.2 Obter metadata

```http
GET /api/battles/{battleId}
```

Resposta:

```json
{
  "battleId": "01JX7QAZ51K7E8PZVJHFKB3T4M",
  "title": "Cenário Atlântico",
  "status": "draft",
  "version": 12,
  "createdAt": "2026-07-29T14:00:00Z",
  "updatedAt": "2026-07-29T14:22:00Z"
}
```

O snapshot completo não precisa ser devolvido por este endpoint; ele será sincronizado pela Room.

### 14.3 Listar batalhas da PoC

Opcional:

```http
GET /api/battles?limit=20
```

Sem paginação avançada, busca ou autorização.

### 14.4 Excluir batalha

Fora do escopo inicial. Caso implementado, somente quando nenhuma Room estiver ativa.

---

## 15. Protocolo de entrada na Room

O cliente deve solicitar entrada usando `battleId`, e não `roomId` salvo permanentemente.

Exemplo conceitual:

```typescript
const room = await client.joinOrCreate("battle_room", {
  battleId,
  nickname
});
```

Entretanto, `joinOrCreate()` genérico pode selecionar uma Room incorreta se não houver filtro específico. A implementação deverá usar uma das estratégias:

1. endpoint backend que localiza/cria a Room correta e retorna uma seat reservation; ou
2. matchmaker server-side com busca por metadata `battleId`; ou
3. nome/filtro explícito de matchmaking por `battleId`.

Recomendação:

> Criar um endpoint `POST /api/battles/{battleId}/join` que coordena a Room e retorna a reserva de assento.

Isso evita delegar ao frontend a descoberta de Rooms.

---

## 16. Estados do frontend

A rota `/battles/:battleId` deve tratar:

- `VALIDATING_BATTLE`;
- `BATTLE_NOT_FOUND`;
- `CREATING_OR_FINDING_ROOM`;
- `CONNECTING`;
- `CONNECTED`;
- `RECONNECTING`;
- `REJOINING_BY_BATTLE_ID`;
- `RESTORING_SNAPSHOT`;
- `DISCONNECTED`;
- `ERROR`.

Mensagens mínimas:

- “Conectando à batalha…”;
- “Reconectando…”;
- “A sala foi recriada; restaurando o cenário…”;
- “Batalha não encontrada”;
- “Não foi possível recuperar a batalha”.

---

## 17. Requisitos funcionais

### RF-01 — Criar batalha

O sistema deve criar uma batalha persistente e retornar um `battleId`.

### RF-02 — URL estável

O sistema deve permitir reabrir a batalha usando `/battles/{battleId}`.

### RF-03 — Múltiplas batalhas

Diferentes `battleId` devem manter cenários completamente isolados.

### RF-04 — F5

Um F5 não deve eliminar navios, rotas ou configuração da batalha.

### RF-05 — Fallback de reentrada

Se a reconexão à Room falhar, o cliente deve reentrar pelo `battleId`.

### RF-06 — Room descartada

Uma batalha deve ser restaurada quando não existir Room ativa.

### RF-07 — Reinício do servidor

Após reiniciar o contêiner do Colyseus, a batalha deve ser carregada do PostgreSQL.

### RF-08 — Persistência de commits

Somente alterações confirmadas devem alterar o snapshot durável.

### RF-09 — Estado transitório

Cursores, seleção e preview não devem ser persistidos.

### RF-10 — Versão

Cada snapshot persistido deve possuir uma versão monotonicamente crescente.

### RF-11 — Isolamento

Eventos de uma batalha nunca devem ser enviados a participantes de outra batalha.

### RF-12 — Erro de persistência

Falhas de persistência devem ser registradas com `battleId`, `roomId`, versão e operação.

---

## 18. Requisitos não funcionais

### RNF-01 — PoC

A implementação deve privilegiar legibilidade, rastreabilidade e teste da hipótese, evitando otimizações de produto final.

### RNF-02 — Autohospedagem

Todos os componentes devem executar no ambiente Docker local ou servidor próprio.

### RNF-03 — Inicialização

O ambiente deve subir com:

```bash
docker compose up --build
```

### RNF-04 — Durabilidade do banco

O PostgreSQL deve usar volume nomeado Docker.

### RNF-05 — Tempo de restauração

Uma batalha com até 100 navios e 1.000 waypoints deve carregar em até 3 segundos no ambiente de teste local.

### RNF-06 — Observabilidade mínima

Logs JSON devem incluir:

- timestamp;
- nível;
- evento;
- `battleId`;
- `roomId`, quando aplicável;
- `sessionId`, quando aplicável;
- versão;
- duração da operação;
- erro.

### RNF-07 — Segurança mínima

Validar formato do `battleId`, limites de payload e tipos das mensagens. Não confiar em posições ou identificadores enviados pelo cliente.

---

## 19. Docker

### 19.1 Serviços

```text
frontend
realtime-server
postgres
nginx
```

### 19.2 Docker Compose conceitual

```yaml
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: battle_poc
      POSTGRES_USER: battle_poc
      POSTGRES_PASSWORD: battle_poc
    volumes:
      - battle_postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U battle_poc -d battle_poc"]
      interval: 5s
      timeout: 3s
      retries: 10

  realtime-server:
    build:
      context: ./server
    environment:
      NODE_ENV: production
      PORT: 2567
      DATABASE_URL: postgresql://battle_poc:battle_poc@postgres:5432/battle_poc
      ROOM_IDLE_TTL_SECONDS: 60
      PERSISTENCE_DEBOUNCE_MS: 500
    depends_on:
      postgres:
        condition: service_healthy
    expose:
      - "2567"

  frontend:
    build:
      context: ./frontend
    expose:
      - "80"

  nginx:
    image: nginx:1.27-alpine
    ports:
      - "8080:80"
    volumes:
      - ./infra/nginx.conf:/etc/nginx/conf.d/default.conf:ro
    depends_on:
      - frontend
      - realtime-server

volumes:
  battle_postgres_data:
```

### 19.3 Migrações

A PoC deve executar migração antes de aceitar tráfego. Opções aceitáveis:

- script Node idempotente;
- Drizzle migrations;
- Prisma migrations;
- Kysely migration runner.

Escolher apenas uma ferramenta. Não adicionar ORM complexo somente por esta tabela.

### 19.4 Teste de persistência Docker

```bash
docker compose up --build -d
# criar e editar uma batalha
docker compose restart realtime-server
# reabrir a mesma URL e validar o cenário
```

Teste adicional:

```bash
docker compose down
docker compose up -d
```

O cenário deve permanecer porque o volume do PostgreSQL não foi removido.

Comando destrutivo esperado:

```bash
docker compose down -v
```

Esse comando remove o volume e, portanto, apaga as batalhas da PoC. Isso deve ser documentado no README.

---

## 20. Estrutura sugerida do projeto

```text
battle-board-poc/
├── frontend/
│   ├── src/
│   │   ├── pages/
│   │   │   ├── HomePage.tsx
│   │   │   └── BattlePage.tsx
│   │   ├── battle/
│   │   │   ├── BattleBoard.tsx
│   │   │   ├── BattleConnection.ts
│   │   │   ├── BattleStore.ts
│   │   │   └── nodes/
│   │   └── api/
│   │       └── battles.ts
│   └── Dockerfile
├── server/
│   ├── src/
│   │   ├── rooms/
│   │   │   ├── BattleRoom.ts
│   │   │   └── BattleState.ts
│   │   ├── battles/
│   │   │   ├── BattleRepository.ts
│   │   │   ├── BattleRoomCoordinator.ts
│   │   │   ├── BattleSnapshotMapper.ts
│   │   │   └── PersistenceScheduler.ts
│   │   ├── http/
│   │   │   └── battleRoutes.ts
│   │   ├── database/
│   │   │   ├── connection.ts
│   │   │   └── migrations/
│   │   └── app.config.ts
│   ├── tests/
│   └── Dockerfile
├── infra/
│   └── nginx.conf
├── docker-compose.yml
├── .env.example
└── README.md
```

---

## 21. Cenários de teste obrigatórios

### CT-01 — F5 com Room ativa

1. Criar batalha.
2. Adicionar navios e rota.
3. Abrir em duas abas.
4. Executar F5 em uma aba.
5. Validar que o cenário permanece e a colaboração continua.

### CT-02 — F5 após expiração da reconexão

1. Criar batalha.
2. Editar cenário.
3. Desconectar o cliente além da janela de reconexão.
4. Reabrir a URL.
5. Validar reentrada pelo `battleId`.

### CT-03 — Room descartada

1. Criar batalha.
2. Editar cenário.
3. Fechar todos os clientes.
4. Aguardar `ROOM_IDLE_TTL_SECONDS`.
5. Reabrir a URL.
6. Validar nova Room e mesmo cenário.

### CT-04 — Reinício do Colyseus

1. Criar batalha.
2. Editar cenário.
3. Reiniciar somente `realtime-server`.
4. Reabrir a URL.
5. Validar cenário restaurado.

### CT-05 — Reinício completo do Compose

1. Criar batalha.
2. Executar `docker compose down`.
3. Executar `docker compose up -d`.
4. Reabrir a URL.
5. Validar persistência pelo volume.

### CT-06 — Duas batalhas

1. Criar batalhas A e B.
2. Adicionar conteúdos distintos.
3. Abrir simultaneamente.
4. Validar ausência de vazamento de estado ou eventos.

### CT-07 — Conflito de Room

1. Disparar duas solicitações simultâneas de entrada para uma batalha inativa.
2. Validar que somente uma Room autoritativa é criada.

### CT-08 — Persistência de commit

1. Arrastar navio por vários pontos.
2. Confirmar que previews não geram múltiplas gravações.
3. Soltar o navio.
4. Confirmar um snapshot com posição final.

### CT-09 — Falha temporária do PostgreSQL

1. Manter Room ativa.
2. Indisponibilizar PostgreSQL.
3. Executar uma alteração.
4. Validar erro explícito e marcação de estado sujo.
5. Restaurar o banco.
6. Validar nova tentativa em próxima alteração ou persistência final.

Não implementar garantia de entrega exatamente uma vez nesta PoC.

---

## 22. Critérios de aceite

A evolução será aprovada quando:

- [ ] a criação gerar um `battleId` estável;
- [ ] a batalha puder ser aberta pela URL `/battles/{battleId}`;
- [ ] duas ou mais batalhas coexistirem isoladamente;
- [ ] um F5 não eliminar o cenário;
- [ ] a falha da reconexão resultar em reentrada automática pelo `battleId`;
- [ ] a Room puder ser descartada e recriada com o mesmo cenário;
- [ ] o reinício do contêiner Colyseus não eliminar batalhas;
- [ ] o reinício do Compose sem `-v` não eliminar batalhas;
- [ ] o Play restaurado após reinício fique pausado;
- [ ] cursores e previews não sejam persistidos;
- [ ] snapshots possuam versão crescente;
- [ ] o ambiente suba com um único comando Docker Compose;
- [ ] os cenários CT-01 a CT-08 sejam executados com sucesso;
- [ ] não exista Redis ou Kafka como dependência obrigatória.

---

## 23. Métricas da PoC

Registrar durante os testes:

- tempo para criar batalha;
- tempo para localizar/criar Room;
- tempo para carregar snapshot;
- tamanho médio do snapshot JSONB;
- frequência de persistências por minuto;
- duração de cada persistência;
- quantidade de reentradas por fallback;
- quantidade de conflitos de versão;
- quantidade de Rooms duplicadas detectadas;
- falhas de persistência;
- tempo total de restauração após reinício.

---

## 24. Riscos e mitigação

| Risco | Impacto | Mitigação da PoC |
|---|---|---|
| Duas Rooms para o mesmo `battleId` | Divergência de estado | Coordenador e mutex em memória |
| Gravação a cada movimento | Sobrecarga | Preview transitório + commit + debounce |
| Snapshot incompatível após mudança de schema | Falha de restauração | `schemaVersion` e migração simples |
| Processo encerra antes do debounce | Última alteração pode ser perdida | Persistir commits críticos e salvar no descarte |
| Kill abrupto do contêiner | Pequena janela de perda | Debounce curto; aceitar limitação da PoC |
| PostgreSQL indisponível | Estado ativo não durável | Log crítico, `dirty=true` e retry limitado |
| `roomId` usado como ID permanente | Batalha inacessível após descarte | URL e API sempre baseadas em `battleId` |
| Retomar Play automaticamente | Divergência temporal | Restaurar como pausado |
| Snapshot muito grande | Carga lenta | Limites explícitos para navios e waypoints |

---

## 25. Limitações assumidas

Mesmo com esta evolução, a PoC não garante zero perda em qualquer falha. Existe uma pequena janela entre uma alteração em memória e sua persistência. Um encerramento abrupto exatamente nessa janela pode perder o último commit.

Para reduzir esse risco sem transformar a PoC em produto final:

- persistir commits estruturais imediatamente ou com debounce curto;
- persistir antes do descarte normal;
- não persistir previews;
- expor indicador de erro de salvamento;
- registrar a última versão salva.

Garantias mais fortes exigiriam event log durável, fila transacional, WAL de aplicação ou event sourcing, todos fora do escopo atual.

---

## 26. Fases de implementação

### Fase 1 — Entidade Battle

- tabela `battles`;
- repository;
- criação e consulta por `battleId`;
- URL estável.

### Fase 2 — Room restaurável

- `BattleRoomCoordinator`;
- metadata com `battleId`;
- carregamento do snapshot em `onCreate()`;
- uma Room por batalha.

### Fase 3 — Persistência automática

- `SnapshotMapper`;
- dirty flag;
- debounce;
- versão otimista;
- salvamento final.

### Fase 4 — Recuperação do cliente

- reconexão;
- fallback por `battleId`;
- estados visuais de recuperação;
- tratamento de Room inexistente.

### Fase 5 — Docker e validação

- PostgreSQL com volume;
- migrations;
- health checks;
- testes de restart;
- métricas da PoC.

---

## 27. Evolução posterior, não incluída

Somente após validar esta PoC, considerar:

1. Redis Presence/Driver para múltiplas instâncias Colyseus;
2. locks distribuídos por `battleId`;
3. event log para auditoria e replay;
4. autenticação e autorização;
5. autosave com fila durável;
6. snapshots históricos;
7. expiração de batalhas;
8. backup do PostgreSQL;
9. métricas Prometheus e tracing;
10. Kubernetes.

---

## 28. Referências técnicas consultadas

- Colyseus — Database & Persistence: https://docs.colyseus.io/database
- Colyseus — Reconnection: https://docs.colyseus.io/room/reconnection
- Colyseus — Rooms: https://docs.colyseus.io/room
- Colyseus — Match-maker API: https://docs.colyseus.io/matchmaker
- Colyseus — State Synchronization: https://docs.colyseus.io/state
- Colyseus — Scalability: https://docs.colyseus.io/scalability
- Colyseus — Driver: https://docs.colyseus.io/server/driver
- Colyseus — Presence: https://docs.colyseus.io/server/presence
- Colyseus — Transport: https://docs.colyseus.io/server/transport
- Colyseus — Unit Testing: https://docs.colyseus.io/tools/unit-testing

---

## 29. Decisão final da PoC

A melhoria proposta não será “adicionar Redis”. A evolução será:

```text
battleId persistente
        +
PostgreSQL com snapshot versionado
        +
Colyseus Room autoritativa enquanto ativa
        +
fallback de reentrada pelo battleId
        +
Docker volume para durabilidade
```

Essa solução resolve o F5, o descarte da Room, o reinício do contêiner e a existência de múltiplas batalhas sem introduzir a complexidade operacional de uma arquitetura distribuída.
