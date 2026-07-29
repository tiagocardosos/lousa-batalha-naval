# Spec 00 — Glossário e identificadores

- **Origem:** PRD §7
- **Código:** `packages/shared/src/ids.ts`

## Termos

| Termo | Definição | Durável? |
|---|---|---|
| **Batalha** | O cenário: tabuleiro, navios, rotas e estado de playback. É a entidade de negócio. | sim |
| **`battleId`** | Identificador público e imutável da batalha. ULID de 26 caracteres, gerado no servidor. Aparece na URL e em todos os logs. | sim |
| **`Room`** | Instância do Colyseus que sincroniza uma batalha enquanto há participantes conectados. | não |
| **`roomId`** | Identificador técnico da `Room`, gerado pelo Colyseus. Muda quando a sala é recriada. | não |
| **`sessionId`** | Identifica uma conexão dentro da `Room`. Não identifica usuário nem batalha. | não |
| **Token de reconexão** | Credencial de curta duração para retomar a mesma `Room`. Formato `roomId:token`. | não |
| **Snapshot** | Representação serializável e versionada do cenário durável. | sim |
| **`version`** | Contador monotônico incrementado a cada persistência aceita. | sim |
| **`schemaVersion`** | Versão do *formato* do snapshot, não do conteúdo. | sim |
| **Commit** | Comando que altera o cenário durável e marca o snapshot como sujo. | — |
| **Preview** | Estado intermediário de arraste, difundido aos participantes e descartado. | não |

## Regra central

> `battleId` identifica o cenário persistente. `roomId` identifica apenas a `Room` atualmente responsável por sincronizá-lo.

Ver [ADR 0002](../adr/0002-battleid-vs-roomid.md).

## Formato do `battleId`

ULID, 26 caracteres, Crockford base32:

```
01JX7QAZ51K7E8PZVJHFKB3T4M
^                          
primeiro caractere limitado a 0-7 (teto do timestamp de 48 bits)
```

Validação obrigatória em toda entrada não confiável (RNF-07):

```
/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/
```

O alfabeto exclui `I`, `L`, `O` e `U`. Rationale completo em [ADR 0005](../adr/0005-stack-versoes-e-ids.md).

Identificadores de entidades internas do snapshot — navio, rota, waypoint — usam o mesmo formato, gerados por `newEntityId()`. Motivo: um único gerador e uma única validação para todo o projeto.

## URL

```
/battles/{battleId}
```

`roomId`, `sessionId` e token de reconexão **nunca** aparecem na URL. Um link colado num chat tem que continuar funcionando depois de o servidor reiniciar.
