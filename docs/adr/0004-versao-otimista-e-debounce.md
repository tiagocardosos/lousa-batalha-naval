# ADR 0004 — Versão otimista e persistência por debounce

- **Status:** aceito
- **Data:** 29/07/2026
- **Origem:** PRD §12, §13.2, §25, CT-08, CT-09

## Contexto

Arrastar um navio produz dezenas de eventos por segundo. Persistir cada um sobrecarregaria o banco sem nenhum ganho de durabilidade, porque só a posição final importa. Ao mesmo tempo, perder a última alteração porque ela ficou presa num timer seria inaceitável.

## Decisão

### Preview versus commit

O protocolo separa as duas categorias explicitamente, em `packages/shared/src/protocol.ts`:

- **transitório** — `ship.move.preview`, `cursor.move`, `selection.change`. Difundido aos participantes, nunca marca o snapshot como sujo.
- **commit** — todo o resto. Marca `dirty = true` e agenda persistência.

`TRANSIENT_MESSAGES` e `isPersistingMessage()` tornam isso verificável: há teste de contrato afirmando que preview não persiste e que `ship.move.commit` persiste (RF-08, RF-09).

### Debounce

`PERSISTENCE_DEBOUNCE_MS = 500`. Commits dentro da janela são agregados numa gravação só. O timer é reiniciado a cada novo commit.

### Salvamento final

No descarte da `Room` (PRD §12.3), na ordem:

1. bloquear novos comandos;
2. cancelar o timer de debounce;
3. persistir imediatamente se `dirty`;
4. registrar sucesso ou erro crítico;
5. permitir o descarte.

Sem fila durável de retry: se o salvamento final falhar, registra-se erro e a limitação fica documentada (PRD §12.3).

### Versão otimista

```sql
UPDATE battles
   SET snapshot = $1, status = $2, version = version + 1, updated_at = NOW()
 WHERE battle_id = $3 AND version = $4
RETURNING version;
```

Zero linhas afetadas significa conflito. Numa arquitetura de instância única com uma `Room` por batalha isso **não deveria ocorrer**; o mecanismo existe como detector de falha de coordenação, e um conflito é um bug, não um caso de uso. Deve ser logado com severidade alta.

### Playback após restauração

Uma batalha que estava em `playing` volta como `paused`, com aviso ao usuário (PRD §13.2). Não se tenta recalcular a animação a partir do tempo decorrido durante a indisponibilidade — a ambiguidade temporal não vale o que custaria.

## Consequências

- O indicador de salvamento no cliente vem de `persistence.status`, que carrega `dirty`, `lastSavedVersion` e o último erro.
- Um `kill -9` no meio da janela de debounce pode perder o último commit. É a limitação assumida do PRD §25.
- Com o PostgreSQL indisponível (CT-09), o estado em memória continua servindo, `dirty` permanece `true` e a próxima tentativa reaproveita o mesmo snapshot acumulado.

## Alternativas rejeitadas

**Persistir a cada mutação.** Sobrecarga sem ganho: previews não têm valor durável.

**Só debounce, sem persistência em eventos críticos.** Aumentaria a janela de perda para operações estruturais como criar ou excluir navio.

**Bloqueio pessimista no banco.** Não há concorrência real de escrita a resolver: uma `Room` por batalha, uma instância. Custo sem benefício.
