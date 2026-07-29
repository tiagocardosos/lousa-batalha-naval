# ADR 0001 — PostgreSQL com snapshot versionado como fonte durável

- **Status:** aceito
- **Data:** 29/07/2026
- **Origem:** PRD §2.1, §2.2, §12.5

## Contexto

Na primeira versão da PoC o cenário existia apenas na memória da `Room` do Colyseus. Isso perdia o trabalho em quatro situações distintas: F5 do navegador, saída de todos os participantes, descarte da `Room` e reinício do contêiner.

A pergunta arquitetural não era "como sincronizar melhor", e sim **onde mora a identidade durável da batalha**.

## Decisão

Separar as duas responsabilidades:

- **PostgreSQL** guarda o cenário como um snapshot JSONB versionado, e é a fonte durável;
- **Colyseus** é a fonte autoritativa *operacional* enquanto existir uma `Room` ativa.

A tabela é única (`battles`) e o snapshot é um documento inteiro, não um log de eventos.

## Consequências

- Uma batalha pode ser reaberta a partir do banco quando não há `Room` ativa (RF-06, RF-07).
- Existe uma janela entre a mutação em memória e a gravação. A PoC a reduz com commits críticos e debounce curto, e assume a limitação (PRD §25).
- A API HTTP **não** deve editar o snapshot enquanto a `Room` estiver ativa: haveria duas fontes de escrita para o mesmo dado.
- Trocar o formato do snapshot exige `schemaVersion` e um passo em `migrateSnapshot` (ver `packages/shared/src/snapshot.ts`).

## Alternativas rejeitadas

**Redis como fonte principal.** No ecossistema Colyseus, `RedisPresence` e `RedisDriver` resolvem presença distribuída, matchmaking e descoberta de salas — não persistência de estado de domínio. Redis com AOF/RDB poderia guardar snapshots, mas tornaria a decisão de durabilidade menos explícita, e a PoC não tem o problema que o Redis resolve (uma instância só).

**Event sourcing.** Daria histórico e replay, ambos fora de escopo (PRD §6.2), ao custo de projeções, versionamento de eventos e reconstrução de estado. Desproporcional para validar a hipótese.

**Snapshot em arquivo no volume.** Mais simples, mas sem consulta, sem múltiplas batalhas inspecionáveis e sem controle de concorrência.

## Nota de implementação

A escolha de não usar ORM segue daqui: com uma tabela e um `UPDATE` otimista escrito à mão (§12.4), o driver `pg` mais um runner de migração de ~80 linhas mantém o SQL literal e auditável. Ver `server/src/infrastructure/postgres/`.
