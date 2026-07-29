# Spec 02 — Snapshot e persistência

- **Origem:** PRD §8, §12, §25
- **Código:** `packages/shared/src/snapshot.ts`, `server/src/infrastructure/postgres/`
- **Decisões:** [ADR 0001](../adr/0001-persistencia-postgres-snapshot.md), [ADR 0004](../adr/0004-versao-otimista-e-debounce.md)

## Modelo persistente

```sql
CREATE TABLE battles (
    battle_id   VARCHAR(32)  PRIMARY KEY,
    title       VARCHAR(120) NOT NULL,
    status      VARCHAR(20)  NOT NULL DEFAULT 'draft',
    version     BIGINT       NOT NULL DEFAULT 0,
    snapshot    JSONB        NOT NULL,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
```

Acrescentado ao PRD §8.1: `CHECK` de `status` e de `version >= 0`, e índice em `created_at DESC` para a listagem. Migração em `server/src/infrastructure/postgres/migrations/0001_create_battles.sql`.

## Forma do snapshot

```ts
interface BattleSnapshot {
  schemaVersion: number;
  board: { width: number; height: number };
  ships: PersistedShip[];
  routes: PersistedRoute[];
  caps: PersistedCap[];              // schemaVersion 2
  annotations: PersistedAnnotation[]; // schemaVersion 2
  playback: PersistedPlayback | null;
}
```

Campos detalhados na [Spec 01](01-dominio-tabuleiro.md). O schema zod é a definição normativa: `battleSnapshotSchema`.

Invariantes verificadas na validação, não apenas documentadas:

- rota não pode apontar para navio inexistente;
- total de waypoints da batalha não passa de 1.000;
- dimensões do tabuleiro dentro dos limites;
- letra de CAP é única na batalha.

## Versionamento do formato

### Histórico

| Versão | Mudança |
|---|---|
| 1 | tabuleiro, navios, rotas e playback |
| 2 | acrescenta `caps` e `annotations` ([Spec 08](08-caps-e-conquista.md)) |

O passo v1→v2 acrescenta as duas listas vazias. Um cenário antigo simplesmente não tem CAP nem rótulo, e assumir listas vazias preserva o que já estava lá — há teste de contrato abrindo um snapshot v1 real.

Ao mudar a forma do snapshot:

1. incremente `SCHEMA_VERSION`;
2. acrescente um passo em `migrateSnapshot()`, em ordem;
3. **não** remova o tratamento das versões anteriores — existem batalhas gravadas nelas.

`migrateSnapshot()` lança quando o `schemaVersion` lido é maior que o suportado: um snapshot escrito por um servidor mais novo não pode ser interpretado por um mais velho, e falhar alto é melhor que corromper em silêncio.

## Quando persistir

Imediatamente após eventos críticos (PRD §12.1), sujeitos ao debounce:

criação e exclusão de navio · commit de posição · criação, edição e exclusão de waypoint · play · pause · reset · alteração estrutural do tabuleiro · descarte da `Room`.

Nunca: preview de arraste, cursor, seleção.

A fonte de verdade dessa separação é `isPersistingMessage()` em `packages/shared/src/protocol.ts`, com teste de contrato associado.

## Debounce

`PERSISTENCE_DEBOUNCE_MS = 500`. Comportamento esperado de um arraste (CT-08):

1. dezenas de `ship.move.preview` — nenhuma gravação;
2. um `ship.move.commit` ao soltar;
3. `dirty = true`;
4. uma gravação em até 500 ms, com a posição final;
5. commits novos dentro da janela reiniciam o timer e são agregados.

## Salvamento final

No descarte da `Room`, nesta ordem (PRD §12.3):

1. bloquear novos comandos;
2. cancelar o timer de debounce;
3. persistir imediatamente se `dirty`;
4. confirmar sucesso ou registrar erro crítico;
5. permitir o descarte.

Sem fila durável de retry — limitação assumida.

## Controle otimista de versão

```sql
UPDATE battles
   SET snapshot = $1, status = $2, version = version + 1, updated_at = NOW()
 WHERE battle_id = $3 AND version = $4
RETURNING version;
```

Zero linhas afetadas é conflito. Nesta arquitetura **não deveria acontecer**: é sinal de que duas `Room` autoritativas coexistiram. Tratar como erro grave e logar com `battleId`, `roomId`, versão esperada e versão encontrada.

## Fonte de verdade

| Situação | Autoridade |
|---|---|
| `Room` ativa | `BattleRoom.state` |
| sem `Room` ativa | snapshot no PostgreSQL |

A API não edita o snapshot enquanto a `Room` está ativa.

## Falha do banco (CT-09)

1. o comando é aplicado ao estado em memória e difundido normalmente;
2. a gravação falha e é logada com `battleId`, `roomId`, versão e operação (RF-12);
3. `dirty` permanece `true`;
4. o cliente recebe `persistence.status` com o erro, para exibir o indicador;
5. a próxima tentativa — por novo commit ou pelo salvamento final — reaproveita o snapshot acumulado.

Sem garantia de entrega exatamente uma vez.
