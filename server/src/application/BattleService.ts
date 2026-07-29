import {
  battlePath,
  createEmptySnapshot,
  isValidBattleId,
  newBattleId,
  type BattleMetadata,
  type Board,
  type CreateBattleResponse,
} from "@battle/shared";
import { logger, timed } from "../logger.js";
import type { BattleRepository, BattleSummary } from "./BattleRepository.js";

/**
 * Casos de uso da batalha, independentes de transporte.
 *
 * A validação de formato do `battleId` acontece aqui, antes de qualquer acesso
 * ao banco (RNF-07): um identificador malformado não pode nem consultar.
 */

export class InvalidBattleIdError extends Error {
  constructor(readonly battleId: string) {
    super(`battleId inválido: ${battleId}`);
    this.name = "InvalidBattleIdError";
  }
}

export class BattleNotFoundError extends Error {
  constructor(readonly battleId: string) {
    super(`batalha não encontrada: ${battleId}`);
    this.name = "BattleNotFoundError";
  }
}

const DEFAULT_TITLE = "Batalha sem título";

function toMetadata(summary: BattleSummary): BattleMetadata {
  return {
    battleId: summary.battleId,
    title: summary.title,
    status: summary.status,
    version: summary.version,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  };
}

export class BattleService {
  constructor(private readonly repository: BattleRepository) {}

  async create(input: { title?: string; board?: Board }): Promise<CreateBattleResponse> {
    const battleId = newBattleId();

    // Snapshot inicial vazio, gravado na criação (PRD 10.1, passo 4). Nenhuma
    // Room é criada aqui: a sala nasce na primeira entrada.
    const record = await timed(logger, "battle.created", { battleId }, () =>
      this.repository.create({
        battleId,
        title: input.title?.trim() || DEFAULT_TITLE,
        snapshot: createEmptySnapshot(input.board),
      }),
    );

    return {
      battleId: record.battleId,
      url: battlePath(record.battleId),
      version: record.version,
    };
  }

  async getMetadata(battleId: string): Promise<BattleMetadata> {
    this.assertValidId(battleId);

    const summary = await this.repository.findSummary(battleId);
    if (!summary) {
      throw new BattleNotFoundError(battleId);
    }

    return toMetadata(summary);
  }

  async list(limit: number): Promise<BattleMetadata[]> {
    const summaries = await this.repository.list(limit);
    return summaries.map(toMetadata);
  }

  /** Confirma existência sem carregar o snapshot. Usado pelo coordenador. */
  async assertExists(battleId: string): Promise<void> {
    this.assertValidId(battleId);

    const summary = await this.repository.findSummary(battleId);
    if (!summary) {
      throw new BattleNotFoundError(battleId);
    }
  }

  private assertValidId(battleId: string): void {
    if (!isValidBattleId(battleId)) {
      throw new InvalidBattleIdError(battleId);
    }
  }
}
