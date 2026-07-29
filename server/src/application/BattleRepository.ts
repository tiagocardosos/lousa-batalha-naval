import type { BattleSnapshot, BattleStatus } from "@battle/shared";

/**
 * Port de persistência da batalha.
 *
 * Declarado aqui, na camada de aplicação, e implementado em `infrastructure`.
 * O motivo não é cerimônia: o agendador e o coordenador passam a ser testáveis
 * com uma implementação em memória, sem Docker, e trocar o backend de
 * persistência não toca nem domínio nem aplicação.
 */

export interface BattleRecordRow {
  battleId: string;
  title: string;
  status: BattleStatus;
  version: number;
  snapshot: BattleSnapshot;
  createdAt: string;
  updatedAt: string;
}

/** Metadados sem o snapshot, para a listagem e o `GET` (PRD 14.2). */
export type BattleSummary = Omit<BattleRecordRow, "snapshot">;

/**
 * Resultado de uma gravação com controle otimista.
 *
 * `conflict` e `notFound` são casos **distintos**: ambos produzem zero linhas
 * afetadas no `UPDATE`, e confundi-los esconderia uma falha de coordenação
 * (duas Rooms autoritativas) atrás de um "não encontrado" inofensivo.
 */
export type SaveResult =
  | { outcome: "saved"; version: number }
  | { outcome: "conflict"; foundVersion: number }
  | { outcome: "notFound" };

export interface BattleRepository {
  create(input: {
    battleId: string;
    title: string;
    snapshot: BattleSnapshot;
  }): Promise<BattleRecordRow>;

  findById(battleId: string): Promise<BattleRecordRow | null>;

  findSummary(battleId: string): Promise<BattleSummary | null>;

  list(limit: number): Promise<BattleSummary[]>;

  /**
   * Grava o snapshot se a versão em disco ainda for `expectedVersion`.
   * Ver PRD 12.4 e docs/adr/0004-versao-otimista-e-debounce.md.
   */
  saveSnapshot(input: {
    battleId: string;
    snapshot: BattleSnapshot;
    status: BattleStatus;
    expectedVersion: number;
  }): Promise<SaveResult>;
}
