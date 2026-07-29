import { BATTLE_ROOM_NAME } from "@battle/shared";
import { matchMaker } from "@colyseus/core";
import { logger, timed } from "../../logger.js";
import type { BattleService } from "../../application/BattleService.js";

/**
 * Coordena a entrada na batalha (PRD 15).
 *
 * O que este coordenador faz, e que o matchmaker não faria sozinho:
 *
 * 1. valida o formato do `battleId` (RNF-07);
 * 2. confirma que a batalha existe — sem isso, um ULID inventado criaria uma
 *    Room vazia que depois gravaria por cima de nada;
 * 3. devolve a reserva de assento para o cliente consumir.
 *
 * Vive em `infrastructure` e não em `application` porque é um adaptador do
 * matchmaker do Colyseus: importa `@colyseus/core`, e a camada de aplicação não
 * pode conhecer transporte. O que sobra de regra de negócio — "a batalha precisa
 * existir antes de a sala nascer" — vem do `BattleService`.
 *
 * O que ele **não** faz, de propósito: mutex. `matchMaker.joinOrCreate` já
 * serializa a criação concorrente por chave derivada de `filterBy(['battleId'])`,
 * e um mutex local seria redundante além de bloquear a evolução para múltiplos
 * processos. Ver docs/adr/0003-uma-room-por-batalha.md.
 */
export class BattleRoomCoordinator {
  constructor(private readonly battles: BattleService) {}

  async reserveSeat(input: { battleId: string; nickname?: string }): Promise<unknown> {
    const { battleId, nickname } = input;

    await this.battles.assertExists(battleId);

    const reservation = await timed(logger, "room.seat_reserved", { battleId }, async () =>
      matchMaker.joinOrCreate(BATTLE_ROOM_NAME, { battleId, nickname }),
    );

    return reservation;
  }
}
