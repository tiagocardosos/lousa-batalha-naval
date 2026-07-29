# Lousa de Batalha Naval — PoC com persistência

Cenário naval colaborativo em tempo real. A hipótese sob teste: **um cenário colaborativo pode sobreviver a F5, ao descarte da sala e ao reinício do servidor**, usando Colyseus para sincronização ativa e PostgreSQL para snapshots versionados, sem Redis nem event sourcing.

PRD: `PRD_PoC_Lousa_Batalha_Naval_Colyseus_Persistencia.md`.

## Invariantes

Violar qualquer uma destas quebra a hipótese da PoC. Se um requisito parecer exigir isso, pare e questione em vez de contornar.

1. **`battleId` é a identidade; `roomId` é efêmero.** `roomId` nunca vai para a URL nem é gravado como identidade no banco. Toda reentrada parte do `battleId`. ([ADR 0002](docs/adr/0002-battleid-vs-roomid.md))
2. **A recuperação não pode depender só do token de reconexão.** Se a reconexão falhar, o cliente reentra por `battleId`. ([Spec 06](docs/specs/06-estados-do-frontend.md))
3. **Uma `Room` autoritativa por batalha**, garantida por `filterBy(['battleId'])` mais o lock do matchmaker. **Não escrever mutex em memória.** ([ADR 0003](docs/adr/0003-uma-room-por-batalha.md))
4. **Preview não persiste.** Cursor, seleção, zoom, viewport e soft lock só existem no estado da sala. Só commit altera o snapshot durável. ([ADR 0004](docs/adr/0004-versao-otimista-e-debounce.md))
5. **A sala carrega o snapshot antes de aceitar comandos.** Se a carga falhar, a criação falha — uma sala vazia não pode sobrescrever um cenário salvo.
6. **Playback restaurado de `playing` volta como `paused`**, com aviso. Não recalcular animação pelo tempo decorrido.
7. **Posição durante a travessia e domínio de CAP são derivados, nunca persistidos.** O snapshot guarda rota, tempo e o estado inicial; o resto é calculado por função pura. ([ADR 0006](docs/adr/0006-conquista-derivada.md))
8. **A velocidade do playback só converte relógio real em tempo de cenário.** Nunca aparece na geometria — aplicá-la duas vezes fez a 8x correr 64x. ([ADR 0007](docs/adr/0007-eixo-de-tempo-do-playback.md))
9. **Nunca confiar em dado do cliente.** Todo payload é validado por zod antes de tocar o estado; todo `battleId` tem o formato conferido antes de tocar o banco.
10. **O snapshot completo não trafega por HTTP.** A API move identidade e metadados; o cenário vai pela sala.

## Não adicionar

Fora de escopo por decisão registrada (PRD §6.2). Se algo aqui parecer necessário, é conversa com o usuário, não decisão de implementação:

Redis · Kafka/NATS/RabbitMQ · múltiplas instâncias Colyseus · alta disponibilidade · failover · histórico completo de operações · replay temporal · edição offline · CRDT · autenticação · permissões · anexos · backup automatizado · observabilidade distribuída · Kubernetes · ORM.

`ioredis` está fora da árvore de dependências de propósito — é critério de aceite (§22). Não instalar o meta-pacote `colyseus`, que o traz por peer dependency.

## Arquitetura

```
packages/shared/    contrato: snapshot, protocolo, API, ids — usado por server e frontend
server/
  domain/           regras puras: sem Colyseus, sem pg, sem I/O
  application/      ports (BattleRepository), services, scheduler, coordinator
  infrastructure/   postgres/ · colyseus/ · http/ — implementam os ports
frontend/           React, tabuleiro em SVG, rota /battles/:battleId
infra/nginx.conf    borda: /api → server · /colyseus → WS · /* → frontend
```

**Regra de dependência:** `domain` não importa nada de `application` nem de `infrastructure`; `application` conhece apenas `domain`. É o que mantém as regras de snapshot e tabuleiro testáveis sem Docker e sem banco.

Toda definição de dado compartilhada entre servidor e cliente vive em `packages/shared` — os tipos são inferidos dos schemas zod para que validação e tipagem não possam divergir.

## Comandos

```bash
npm install
npm run typecheck              # shared + server + frontend
npm test                       # vitest nos workspaces
npm run build

docker compose up --build -d   # ambiente completo em localhost:8080
npm run verify:hypothesis      # valida a hipótese contra o ambiente no ar
npm run up:scale               # experimento de 3 réplicas, FORA da PoC (ADR 0008)
npm run verify:sharding        # verifica o sharding por battleId
docker compose logs -f realtime-server
docker compose down            # PRESERVA as batalhas
docker compose down -v         # APAGA as batalhas (remove o volume)

npm run migrate --workspace @battle/server   # migrações isoladas
```

Verificação rápida: `curl -s localhost:8080/api/health`

## Onde olhar

| Preciso de… | Vá para |
|---|---|
| o que fazer agora | [docs/backlog.md](docs/backlog.md) — T-01 a T-23 |
| requisito → spec → task → teste | [docs/rastreabilidade.md](docs/rastreabilidade.md) |
| por que foi decidido assim | [docs/adr/](docs/adr/) |
| detalhe de comportamento | [docs/specs/](docs/specs/) |
| verificar a topologia de várias réplicas | [docs/runbook-escala.md](docs/runbook-escala.md) |

## Skills

Carregue antes de mexer na área correspondente — cada uma existe porque codifica algo que se erra por padrão:

| Skill | Quando |
|---|---|
| `/poc-task` | executar uma task do backlog |
| `/colyseus-room` | **obrigatória** antes de tocar `server/src/infrastructure/colyseus/**` |
| `/battle-snapshot` | mexer em snapshot, mapper, persistência ou `schemaVersion` |
| `/ct-scenarios` | rodar os cenários de aceite CT-01 a CT-10 |

Agents: `poc-verifier` (executa os cenários no Docker e devolve veredito) e `scope-guard` (audita um diff contra o escopo e os requisitos).

## Convenções

- Documentação em **pt-BR**; código, identificadores e mensagens de commit em **inglês**.
- Versões de dependência **fixas, sem `^`**. A linha 0.16 do Colyseus é um pino deliberado: não existe cliente 0.17 publicado ([ADR 0005](docs/adr/0005-stack-versoes-e-ids.md)).
- Comentário explica **por quê**, não o quê. Se o código precisa de comentário para dizer o que faz, reescreva o código.
- Ao concluir uma task, atualize [docs/rastreabilidade.md](docs/rastreabilidade.md) e o estado em [docs/backlog.md](docs/backlog.md).

## Candidato futuro de harness

Um hook `PostToolUse` rodando `npm run typecheck` após editar `.ts` daria retorno mais rápido que o ciclo manual. Não configurado ainda para evitar ruído enquanto o repositório tem poucas features.
