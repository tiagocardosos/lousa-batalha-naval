# Spec 06 — Estados do frontend

- **Origem:** PRD §16
- **Código:** `frontend/src/battle/connectionState.ts`

A máquina está declarada como dado — estados, mensagens e transições permitidas — para que a recuperação da batalha (RF-04, RF-05) seja testável sem renderizar componente.

## Estados

| Estado | Significado | Mensagem |
|---|---|---|
| `VALIDATING_BATTLE` | confirmando que o `battleId` da URL existe | "Verificando a batalha…" |
| `BATTLE_NOT_FOUND` | formato inválido ou batalha inexistente | "Batalha não encontrada" |
| `CREATING_OR_FINDING_ROOM` | coordenador localizando ou criando a sala | "Preparando a sala…" |
| `CONNECTING` | consumindo a reserva de assento | "Conectando à batalha…" |
| `CONNECTED` | sincronizado; é o único estado editável | "Conectado" |
| `RECONNECTING` | tentando retomar a mesma sala pelo token | "Reconectando…" |
| `REJOINING_BY_BATTLE_ID` | fallback: reentrada pelo `battleId` | "Reentrando na batalha…" |
| `RESTORING_SNAPSHOT` | sala nova carregando o cenário do banco | "A sala foi recriada; restaurando o cenário…" |
| `DISCONNECTED` | sem conexão, sem tentativa em curso | "Desconectado" |
| `ERROR` | falha não recuperável automaticamente | "Não foi possível recuperar a batalha" |

## Transições

```
VALIDATING_BATTLE        → CREATING_OR_FINDING_ROOM | BATTLE_NOT_FOUND | ERROR
CREATING_OR_FINDING_ROOM → CONNECTING | BATTLE_NOT_FOUND | ERROR
CONNECTING               → RESTORING_SNAPSHOT | CONNECTED | DISCONNECTED | ERROR
RESTORING_SNAPSHOT       → CONNECTED | ERROR
CONNECTED                → RECONNECTING | DISCONNECTED
RECONNECTING             → CONNECTED | REJOINING_BY_BATTLE_ID | DISCONNECTED
REJOINING_BY_BATTLE_ID   → CREATING_OR_FINDING_ROOM | CONNECTING | BATTLE_NOT_FOUND | ERROR
DISCONNECTED             → REJOINING_BY_BATTLE_ID | VALIDATING_BATTLE
BATTLE_NOT_FOUND         → VALIDATING_BATTLE
ERROR                    → VALIDATING_BATTLE
```

A transição que sustenta o RF-05 é `RECONNECTING → REJOINING_BY_BATTLE_ID`. Sem ela, um token expirado deixaria a batalha inacessível mesmo com o cenário salvo.

## Regras de interface

- **Somente `CONNECTED` aceita edição.** `isEditable()` decide; a lousa fica em leitura nos demais estados, para que um comando não seja emitido contra uma sala que já não existe.
- `ERROR`, `DISCONNECTED` e `BATTLE_NOT_FOUND` são retentáveis (`isRetriable()`) e devem oferecer ação explícita de nova tentativa.
- O indicador de salvamento vem de `persistence.status`, independente deste estado: é possível estar `CONNECTED` com erro de persistência, e o usuário precisa ver isso (PRD §25).

## Validação antes da rede

`BattlePage` verifica o formato do `battleId` com `isValidBattleId()` **antes** de qualquer requisição. Um ULID malformado vai direto para `BATTLE_NOT_FOUND`: não faz sentido pedir ao servidor para procurar algo que não pode existir, e evita criar `Room` por identificador inventado (RNF-07).

## Persistência local

O token de reconexão pode ficar em memória ou em `sessionStorage`, mas **nunca** é a fonte de recuperação: o `battleId` da URL é. Ao restaurar uma aba, o fluxo começa em `VALIDATING_BATTLE` a partir da URL, e o token é só um atalho quando ainda válido.
