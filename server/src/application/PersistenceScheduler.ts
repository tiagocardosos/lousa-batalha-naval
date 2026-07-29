import type { BattleSnapshot, BattleStatus } from "@battle/shared";
import type { Logger } from "../logger.js";
import type { BattleRepository } from "./BattleRepository.js";

/**
 * Agenda a gravação do snapshot com debounce (PRD 12.2).
 *
 * Responsabilidade única: decidir *quando* gravar. Não conhece Colyseus nem
 * comandos — quem chama `markDirty` já decidiu que a alteração é durável.
 *
 * Invariante que o chamador deve respeitar: um comando transitório (preview,
 * cursor, seleção) **nunca** chama `markDirty`. Ver `isPersistingMessage` em
 * `@battle/shared`.
 */

export interface PersistenceStatus {
  dirty: boolean;
  lastSavedVersion: number;
  lastSavedAt: string | null;
  error: string | null;
}

interface Options {
  battleId: string;
  repository: BattleRepository;
  logger: Logger;
  debounceMs: number;
  initialVersion: number;
  /** Fornece o snapshot corrente no momento da gravação, não no do agendamento. */
  readSnapshot: () => BattleSnapshot;
  readStatus: () => BattleStatus;
  onStatusChange: (status: PersistenceStatus) => void;
}

export class PersistenceScheduler {
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  private saving: Promise<void> | null = null;
  private closed = false;

  private version: number;
  private lastSavedAt: string | null = null;
  private lastError: string | null = null;

  constructor(private readonly options: Options) {
    this.version = options.initialVersion;
  }

  get status(): PersistenceStatus {
    return {
      dirty: this.dirty,
      lastSavedVersion: this.version,
      lastSavedAt: this.lastSavedAt,
      error: this.lastError,
    };
  }

  /**
   * Marca o snapshot como sujo e (re)agenda a gravação.
   *
   * Commits dentro da janela são agregados numa gravação só: é o que faz um
   * arraste inteiro custar uma escrita (CT-08).
   */
  markDirty(): void {
    if (this.closed) {
      return;
    }

    this.dirty = true;
    this.options.onStatusChange(this.status);

    if (this.timer) {
      clearTimeout(this.timer);
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.persist("debounce");
    }, this.options.debounceMs);
  }

  /** Força a gravação imediata, se houver algo pendente. */
  async flush(reason: string): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.persist(reason);
  }

  /**
   * Gravação final antes do descarte da Room (PRD 12.3).
   *
   * Após esta chamada o agendador para de aceitar novas marcações: o chamador
   * já bloqueou os comandos, e aceitar uma alteração que nunca será gravada
   * seria pior que recusá-la.
   */
  async closeAndFlush(reason: string): Promise<void> {
    this.closed = true;
    await this.flush(reason);
  }

  private async persist(reason: string): Promise<void> {
    // Serializa gravações: duas em paralelo disputariam a mesma `expectedVersion`
    // e uma delas seria reportada como conflito sem haver conflito real.
    if (this.saving) {
      await this.saving;
    }

    if (!this.dirty) {
      return;
    }

    this.saving = this.persistOnce(reason).finally(() => {
      this.saving = null;
    });

    await this.saving;
  }

  private async persistOnce(reason: string): Promise<void> {
    const snapshot = this.options.readSnapshot();
    const status = this.options.readStatus();
    const expectedVersion = this.version;
    const startedAt = performance.now();

    // Limpo antes de gravar: um commit que chegue durante o await precisa
    // remarcar como sujo, senão sua alteração seria engolida por esta gravação.
    this.dirty = false;

    try {
      const result = await this.options.repository.saveSnapshot({
        battleId: this.options.battleId,
        snapshot,
        status,
        expectedVersion,
      });

      const durationMs = Math.round(performance.now() - startedAt);

      if (result.outcome === "saved") {
        this.version = result.version;
        this.lastSavedAt = new Date().toISOString();
        this.lastError = null;

        this.options.logger.info("snapshot.persisted", {
          version: result.version,
          durationMs,
          reason,
          bytes: JSON.stringify(snapshot).length,
          ships: snapshot.ships.length,
        });
      } else if (result.outcome === "conflict") {
        // Não deveria acontecer nesta arquitetura: significa que duas Rooms
        // autoritativas coexistiram. Não resolver sobrescrevendo.
        this.dirty = true;
        this.lastError = `conflito de versão: esperada ${expectedVersion}, encontrada ${result.foundVersion}`;

        this.options.logger.error("snapshot.version_conflict", {
          expectedVersion,
          foundVersion: result.foundVersion,
          durationMs,
          reason,
        });
      } else {
        this.dirty = true;
        this.lastError = "batalha não encontrada ao gravar";

        this.options.logger.error("snapshot.persist_failed", {
          version: expectedVersion,
          operation: "saveSnapshot",
          reason,
          error: new Error("batalha não encontrada"),
        });
      }
    } catch (error) {
      // Mantém sujo: a alteração continua viva em memória e a próxima
      // tentativa a reaproveita (CT-09).
      this.dirty = true;
      this.lastError = error instanceof Error ? error.message : String(error);

      this.options.logger.error("snapshot.persist_failed", {
        version: expectedVersion,
        operation: "saveSnapshot",
        reason,
        durationMs: Math.round(performance.now() - startedAt),
        error,
      });
    } finally {
      this.options.onStatusChange(this.status);
    }
  }
}
