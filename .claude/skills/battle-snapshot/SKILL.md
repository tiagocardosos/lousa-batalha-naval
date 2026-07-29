---
name: battle-snapshot
description: Regras do snapshot durável da batalha — o que persiste e o que nunca persiste, mapeamento bidirecional, quando incrementar schemaVersion, debounce, versão otimista e gravação final. Carregue antes de editar packages/shared/src/snapshot.ts, o SnapshotMapper, o PersistenceScheduler, o repositório ou qualquer migração.
---

# Snapshot durável

O snapshot é o contrato de durabilidade da PoC. Errar aqui perde trabalho do usuário de forma silenciosa, que é exatamente o defeito que esta evolução existe para corrigir.

Definição normativa: `packages/shared/src/snapshot.ts`. Detalhes em [Spec 02](../../../docs/specs/02-snapshot-e-persistencia.md).

## A separação que importa

| Persiste | Nunca persiste |
|---|---|
| dimensões do tabuleiro | cursor de cada participante |
| navios: posição lógica, rotação, proprietário, tipo | seleção atual |
| rotas e waypoints | zoom e viewport |
| CAPs: posição, raio, letra, dono **inicial** | dono corrente do CAP durante a execução |
| rótulos de texto livre | progresso de captura e disputa |
| modo e velocidade de playback | posição do navio durante a travessia |
| `schemaVersion` e `version` | preview de arraste · soft lock |
| | conexão, latência, desconectados |
| | token de reconexão |

**Estado derivado é o caso mais fácil de errar.** Posição durante a travessia e domínio de CAP parecem dados, mas são cálculo: rota mais tempo. Persisti-los criaria duas fontes para o mesmo fato. Ver [ADR 0006](../../../docs/adr/0006-conquista-derivada.md).

Isto é RF-08 e RF-09, e está codificado como dado em `protocol.ts`:

```ts
TRANSIENT_MESSAGES        // preview, cursor, seleção
isPersistingMessage(nome) // tudo o mais
```

Ao adicionar um comando, decida explicitamente em qual grupo ele entra. Há teste de contrato afirmando que preview não persiste e que `ship.move.commit` persiste — se você mudar o grupo de um comando, esse teste deve mudar junto, de propósito.

**Um comando transitório nunca pode chamar o agendador de persistência.** É a violação mais fácil de cometer sem perceber, porque nada quebra: só aparece como gravação a 60 Hz durante um arraste.

## Mapeamento é de mão única

`SnapshotMapper` projeta `BattleSnapshot` → `BattleState` (Schema do Colyseus). **Não existe o caminho de volta, e isso é decisão.**

A Room guarda o snapshot como **autoridade única** e usa o estado apenas como projeção para o fio. A persistência grava o snapshot direto.

A alternativa — reprojetar o estado em snapshot na hora de gravar — exigiria que o estado carregasse todo campo durável, inclusive `startedAtServerMs` e `pausedElapsedMs`, que nenhum cliente precisa receber. Duas autoridades para o mesmo dado é como se perde um campo em silêncio ao evoluir o modelo: a projeção esquece de copiá-lo e a próxima gravação o apaga.

Ao acrescentar um comando: aplique no snapshot pelo domínio, e depois sincronize o estado com o helper correspondente (`syncShip`, `syncCap`, `syncAnnotation`, `syncRoutesForShip`). Nunca mute o estado sem passar pelo snapshot.

Campos transitórios do estado — participantes, previews, seleção — não têm contrapartida no snapshot e nunca são lidos pelo mapper (RF-09).

## Evoluir o formato

Ao mudar a **forma** do snapshot:

1. incremente `SCHEMA_VERSION`;
2. acrescente um passo em `migrateSnapshot()`, em ordem;
3. **não** remova o tratamento de versões anteriores — existem batalhas gravadas nelas.

`migrateSnapshot()` lança quando o `schemaVersion` lido é maior que o suportado: um snapshot escrito por servidor mais novo não pode ser interpretado por um mais velho, e falhar alto é melhor que corromper em silêncio.

Mudança apenas de conteúdo, sem mudar a forma, não requer bump.

Já feito uma vez: a versão 2 acrescentou `caps` e `annotations`, e o passo v1→v2 os inicializa vazios. Use-o como modelo.

## Quando gravar

Imediatamente após evento crítico, sujeito ao debounce de `PERSISTENCE_DEBOUNCE_MS` (500 ms):

criar/excluir navio · commit de posição · criar/editar/excluir waypoint · play · pause · reset · alteração estrutural do tabuleiro · descarte da sala.

Comportamento esperado num arraste (CT-08): muitos previews sem gravação nenhuma, um commit ao soltar, uma gravação em até 500 ms com a posição final.

## Gravação final

No `onDispose`, nesta ordem:

1. bloquear novos comandos;
2. cancelar o timer de debounce;
3. gravar imediatamente se `dirty`;
4. confirmar sucesso ou registrar erro crítico;
5. permitir o descarte.

Sem fila durável de retry — limitação assumida (PRD §12.3). `onDispose` pode ser `async` e o Colyseus o aguarda: é o último momento em que a gravação é possível.

## Versão otimista

```sql
UPDATE battles
   SET snapshot = $1, status = $2, version = version + 1, updated_at = NOW()
 WHERE battle_id = $3 AND version = $4
RETURNING version;
```

Zero linhas afetadas é **conflito**, e nesta arquitetura não deveria acontecer: significa que duas salas autoritativas coexistiram para a mesma batalha. Trate como erro grave, logue com `battleId`, `roomId`, versão esperada e versão encontrada, e **não** tente resolver sobrescrevendo — o conflito é um sintoma de bug de coordenação, não uma condição de corrida a acomodar.

O repositório precisa distinguir "conflito de versão" de "batalha não encontrada": ambos retornam zero linhas, e confundi-los esconde o bug.

## Falha do banco (CT-09)

1. o comando é aplicado em memória e difundido normalmente;
2. a gravação falha e é logada com `battleId`, `roomId`, versão e operação (RF-12);
3. `dirty` permanece `true`;
4. o cliente recebe `persistence.status` com o erro, para exibir o indicador;
5. a próxima tentativa reaproveita o snapshot acumulado.

Nunca descarte a marcação de sujo por causa de uma falha de gravação — seria perder a alteração de verdade.

## Limites

`BATTLE_LIMITS` em `snapshot.ts`: 100 navios, 1.000 waypoints por batalha, 200 por rota, 8 CAPs, 40 rótulos, raio de CAP de 0,5 a 6. Ficam ali, junto do schema que os valida, e **não** em variável de ambiente: um limite em dois lugares divergirá.
