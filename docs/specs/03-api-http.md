# Spec 03 — API HTTP

- **Origem:** PRD §14, §15
- **Código:** `packages/shared/src/api.ts`, `server/src/infrastructure/http/`
- **Decisões:** [ADR 0003](../adr/0003-uma-room-por-batalha.md)

Todos os corpos de requisição e resposta têm schema zod em `packages/shared/src/api.ts`, usados pelo servidor para validar e pelo frontend para conferir a resposta.

## Princípio

O snapshot completo **não** trafega por esta API. Ela entrega identidade, metadados e reserva de assento; o cenário é sincronizado pela `Room` (PRD §14.2). Limite de payload: 64 KB no express, 256 KB no NGINX.

## `POST /api/battles`

Cria a batalha (PRD §10.1).

```json
{ "title": "Cenário Atlântico" }
```

`title` é opcional; ausente, usa um padrão. `board` é opcional e cai no padrão 20 × 20.

Resposta `201`:

```json
{
  "battleId": "01JX7QAZ51K7E8PZVJHFKB3T4M",
  "url": "/battles/01JX7QAZ51K7E8PZVJHFKB3T4M",
  "version": 0
}
```

Comportamento: o servidor gera o `battleId`, grava o snapshot inicial vazio com `status = 'draft'` e `version = 0`, e retorna. **Nenhuma `Room` é criada aqui** — a sala nasce na primeira entrada.

## `GET /api/battles/:battleId`

Metadados, sem snapshot (PRD §14.2).

Resposta `200`:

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

Erros: `400 invalid_battle_id` para formato inválido — verificado **antes** de tocar o banco; `404 battle_not_found`.

## `GET /api/battles?limit=20`

Listagem simples das batalhas recentes, ordenada por `created_at DESC`. `limit` de 1 a 100, padrão 20. Sem paginação, busca ou autorização.

## `POST /api/battles/:battleId/join`

O endpoint que coordena a entrada. É a recomendação do PRD §15 e evita delegar descoberta de `Room` ao frontend.

```json
{ "nickname": "tiago" }
```

Sequência:

1. validar o formato do `battleId` (RNF-07);
2. confirmar que a batalha existe no PostgreSQL — sem isso, um ULID inventado criaria uma `Room` vazia;
3. `matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId, nickname })`;
4. devolver a reserva de assento.

Resposta `200`:

```json
{
  "battleId": "01JX7QAZ51K7E8PZVJHFKB3T4M",
  "reservation": { "room": { "...": "opaco" }, "sessionId": "..." }
}
```

`reservation` é **opaca**: a forma pertence ao Colyseus e o cliente apenas repassa para `client.consumeSeatReservation()`. Não inspecionar nem reconstruir.

A unicidade da `Room` por batalha vem do `filterBy(['battleId'])` mais o lock de concorrência do matchmaker — ver [ADR 0003](../adr/0003-uma-room-por-batalha.md).

Erros: `400 invalid_battle_id`, `404 battle_not_found`, `500 internal_error`.

## `GET /api/health`

```json
{ "status": "ok", "database": "up", "schemaVersion": 1, "uptimeSeconds": 42 }
```

`200` quando o PostgreSQL responde; `503` com `status: "degraded"` e `database: "down"` quando não. O `503` é resposta esperada, não erro de transporte — é o cenário do CT-09, e é o que o healthcheck do Compose observa.

## `DELETE /api/battles/:battleId`

Fora do escopo inicial (PRD §14.4). Se implementado: somente quando não houver `Room` ativa para o `battleId`.

## Formato de erro

```json
{ "error": { "code": "battle_not_found", "message": "…" } }
```

Códigos em `API_ERROR_CODE`: `invalid_battle_id`, `battle_not_found`, `invalid_payload`, `version_conflict`, `internal_error`.
