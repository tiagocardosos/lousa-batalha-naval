# ADR 0005 — Versões fixadas, formato de identificador e armadilhas de toolchain

- **Status:** aceito
- **Data:** 29/07/2026
- **Origem:** investigação de scaffolding; corrige o PRD §8.1

## 1. Linha 0.16 do Colyseus, fixada por versão exata

### Contexto

O `latest` do servidor é `colyseus@0.17.10`. Mas o cliente publicado mais recente é `colyseus.js@0.16.22`, que depende de `@colyseus/schema ^3.0.0`, enquanto o `latest` do schema já é 4.x. Não existe cliente 0.17 publicado. Confirmado no registro: `@colyseus/core@0.16.24` declara `peerDependencies: { "@colyseus/schema": "^3.0.0" }`, o mesmo intervalo do cliente.

### Decisão

Fixar a linha 0.16 inteira, com versões exatas e sem `^`:

| Pacote | Versão |
|---|---|
| `@colyseus/core` | 0.16.24 |
| `@colyseus/ws-transport` | 0.16.5 |
| `@colyseus/schema` | 3.0.76 |
| `colyseus.js` | 0.16.22 |
| `@colyseus/testing` | 0.16.3 |

Um smoke test (`server/tests/colyseus-wire.smoke.test.ts`) valida a compatibilidade de fio: sincronização de primitivo, inserção e remoção em `MapSchema` aninhado. Um upgrade que quebre o formato falha ali, em vez de virar "o estado não atualiza" em runtime.

### Não usar o pacote `colyseus`

O meta-pacote `colyseus` declara `peerDependencies` em `@colyseus/redis-driver`, `@colyseus/redis-presence`, `@colyseus/auth` e `@colyseus/uwebsockets-transport`. Instalá-lo trazia `ioredis` para dentro de `node_modules` — o que contraria o critério de aceite do PRD §22 ("não exista Redis como dependência obrigatória") — além de `grant → jwk-to-pem → elliptic`, responsável por duas vulnerabilidades de severidade alta.

Depender de `@colyseus/core` e `@colyseus/ws-transport` diretamente removeu 81 pacotes e as duas vulnerabilidades altas, e torna o critério §22 verificável com um comando.

### Vulnerabilidade aceita

`@colyseus/core@0.16.24` depende de `nanoid ^2.0.0`, atingido por um aviso de severidade **moderada** (GHSA-mwcw-c2x4-8c55: resultados previsíveis quando recebe valores não inteiros). A correção seria migrar para `@colyseus/core@0.17`, exatamente o que este ADR impede.

Aceita, com justificativa: o `nanoid` é usado pelo Colyseus para gerar `roomId`, sempre com tamanho inteiro fixo; nesta PoC o `roomId` não é fronteira de segurança (a identidade é o `battleId`, e não há autenticação — PRD §6.2). Reavaliar quando existir um cliente 0.17.

## 2. ULID como `battleId`

### Contexto

O PRD §8.1 define `battle_id VARCHAR(32)` e o §7.2 recomenda "UUID v7, UUID v4 ou Nano ID". Há uma inconsistência: um UUID canônico com hífens tem **36 caracteres** e não cabe em 32. O exemplo do próprio §7.2 (`01JX7QAZ51K7E8PZVJHFKB3T4M`) é um ULID de 26.

### Decisão

Adotar **ULID**, mantendo a coluna em `VARCHAR(32)`:

- 26 caracteres em Crockford base32, cabe com folga;
- ordenável por tempo de criação, o que atende o `ORDER BY` de `GET /api/battles` sem coluna extra;
- gerado no servidor, imutável, não sequencial de forma adivinhável.

A validação vive em `packages/shared/src/ids.ts` e é aplicada em toda entrada não confiável (RNF-07):

```
/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/
```

O primeiro caractere é limitado a `0-7` porque os 48 bits de timestamp não podem estourar. Crockford base32 exclui `I`, `L`, `O` e `U` para evitar ambiguidade de leitura — há teste de contrato verificando a rejeição desses casos.

## 3. Decorators de Schema e o transformador do Vitest

Armadilha custosa o suficiente para ficar registrada.

`@colyseus/schema` declara estado sincronizado com decorators legados (`@type`), que instalam accessors no **prototype**. Se os campos da classe forem emitidos com semântica de `defineProperty` — o padrão de `useDefineForClassFields` em ES2022+ — a propriedade própria **sombreia** o accessor, o encoder nunca observa as mudanças, e **o estado deixa de sincronizar sem erro nenhum**.

O build de produção usa `tsc`, que respeita `experimentalDecorators: true` e `useDefineForClassFields: false` do `server/tsconfig.json`. O Vitest 4 não: ele transforma com **oxc**, que ignora essas opções do tsconfig. Configurar `esbuild` em `vitest.config.ts` também não resolve — o Vite 8 apenas avisa que a opção foi ignorada e segue com oxc.

A configuração correta, em `server/vitest.config.ts`:

```ts
oxc: {
  decorator: { legacy: true },
  target: "es2021",                              // abaixo de ES2022, senão o oxc não reescreve os campos
  assumptions: { setPublicClassFields: true },   // equivalente a useDefineForClassFields: false
}
```

O `target` é indispensável: `setPublicClassFields` só tem efeito quando o oxc de fato reescreve os campos, o que não acontece quando eles são sintaxe nativa suportada pelo alvo.

## 4. Outras escolhas de versão

- **`react-router@8.3.0`**, importado diretamente (em v8 o `react-router-dom` foi absorvido). As versões 6.0.0–7.17.0 acumulam avisos de segurança; 7.18.x é atingida por um aviso de CSRF em modo RSC, que uma SPA não exercita, mas a 8.3.0 está acima de todos os intervalos e deixa o audit limpo.
- **`@xyflow/react@12.11.2`** — o pacote `reactflow` é a linha 11, legada.
- **Express 5.2.1**, sem `@colyseus/tools`, que traria `@pm2/io` e `dotenv` sem necessidade.
- **`pg` 8.22.0 sem ORM** — ver [ADR 0001](0001-persistencia-postgres-snapshot.md).

## Verificação

```bash
npm audit                       # apenas o aviso moderado do nanoid, documentado acima
npm test --workspace @battle/server   # smoke test do formato de fio
! ls node_modules/ioredis       # Redis fora da árvore (PRD §22)
```
