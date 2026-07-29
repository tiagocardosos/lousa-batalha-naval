# Spec 04 — Protocolo de tempo real

- **Origem:** PRD §12.1, §12.2, §16, RNF-07
- **Código:** `packages/shared/src/protocol.ts`

O cenário chega ao cliente por **sincronização de Schema**, não por mensagem. Estas mensagens são apenas comandos (cliente → sala) e avisos (sala → cliente).

## Regra de validação

Toda mensagem recebida é validada pelo schema zod correspondente **antes** de tocar o estado. Nunca confiar em posição, rotação ou identificador enviado pelo cliente (RNF-07). Payload inválido responde `command.rejected` com código `invalid_payload` e não altera nada.

Há teste de contrato garantindo que toda mensagem declarada em `CLIENT_MESSAGE` tem schema, e um teste de Room garantindo que cada uma tem **handler registrado** — foi ele que revelou quatro comandos declarados e silenciosamente ignorados.

## Comandos do cliente

### Persistentes

Marcam `dirty = true` e agendam persistência.

| Mensagem | Payload |
|---|---|
| `ship.create` | `kind`, `name?`, `owner`, `position`, `rotation` |
| `ship.delete` | `shipId` |
| `ship.move.commit` | `shipId`, `position`, `rotation` |
| `route.waypoint.add` | `shipId`, `position`, `index?` |
| `route.waypoint.update` | `shipId`, `waypointId`, `position` |
| `route.waypoint.delete` | `shipId`, `waypointId` |
| `route.clear` | `shipId` |
| `board.resize` | `width`, `height` |
| `cap.create` | `position`, `radius?`, `owner?`, `captureSeconds?` |
| `cap.move.commit` | `capId`, `position` |
| `cap.update` | `capId`, `label?`, `radius?`, `owner?`, `captureSeconds?` |
| `cap.delete` | `capId` |
| `annotation.create` | `position`, `text`, `tone?` |
| `annotation.move.commit` | `annotationId`, `position` |
| `annotation.update` | `annotationId`, `text?`, `tone?` |
| `annotation.delete` | `annotationId` |
| `playback.play` | — |
| `playback.pause` | — |
| `playback.reset` | — |
| `playback.speed` | `speed` |

### Transitórios

Difundidos aos outros participantes e descartados. **Nunca** chamam o agendador de persistência (RF-08, RF-09).

| Mensagem | Payload |
|---|---|
| `ship.move.preview` | `shipId`, `position`, `rotation` |
| `cap.move.preview` | `capId`, `position` |
| `annotation.move.preview` | `annotationId`, `position` |
| `cursor.move` | `position` |
| `selection.change` | `shipId` ou `null` — CAP e rótulo enviam `null` |

A separação é dado, não convenção: `TRANSIENT_MESSAGES` e `isPersistingMessage()`, com teste de contrato. Ao adicionar comando, decidir explicitamente em qual grupo ele entra.

## Mensagens da sala

| Mensagem | Payload | Uso |
|---|---|---|
| `command.rejected` | `command`, `code`, `message` | comando recusado |
| `persistence.status` | `dirty`, `lastSavedVersion`, `lastSavedAt`, `error` | indicador de salvamento (PRD §25) |
| `notice` | `code`, `message`, `playbackMode?` | avisos, como a pausa após restauração |

Códigos de recusa: `invalid_payload`, `unknown_ship`, `unknown_waypoint`, `unknown_cap`, `unknown_annotation`, `label_unavailable`, `limit_exceeded`, `out_of_board`, `playback_locked`, `room_closing`.

Códigos de aviso: `playback.paused_after_restore` (PRD §13.2), `snapshot.restored`.

## Entrada

```ts
const room = await client.consumeSeatReservation(reservation);
```

O cliente **não** chama `joinOrCreate` diretamente: a reserva vem de `POST /api/battles/:battleId/join`. Ver [Spec 03](03-api-http.md) e [ADR 0003](../adr/0003-uma-room-por-batalha.md).

Nome de registro da sala: `battle_room` (`BATTLE_ROOM_NAME`).

## Endpoint do cliente Colyseus

O `pathname` passado ao `Client` define tanto o caminho do WebSocket quanto o do matchmaking HTTP:

```ts
const protocolo = location.protocol === "https:" ? "wss" : "ws";
const client = new Client(`${protocolo}://${location.host}/colyseus`);
```

Com isso:

- WebSocket vai para `/colyseus/{processId}/{roomId}?sessionId=…`;
- `client.reconnect()` faz `POST /colyseus/matchmake/reconnect/{roomId}`.

Ambos são roteados pelo bloco `/colyseus/` do NGINX com o prefixo preservado. O motivo pelo qual isso funciona está comentado em `infra/nginx.conf` e detalhado na [Spec 05](05-ciclo-de-vida-da-room.md).

## Isolamento

Uma mensagem de uma batalha nunca chega a participante de outra (RF-11). Isso é consequência estrutural de haver uma `Room` por `battleId` e de a difusão ser sempre no escopo da sala — nada de canais globais. CT-06 verifica.
