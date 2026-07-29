/**
 * Máquina de estados da rota `/battles/:battleId` (PRD 16).
 *
 * Declarada como dado, não como `if` espalhado pelo componente: a recuperação
 * da batalha é o comportamento central da PoC (RF-04, RF-05) e precisa ser
 * inspecionável e testável sem renderizar nada.
 *
 * A ligação com a conexão real acontece em T-11/T-12; o que existe aqui é o
 * contrato de estados que essas tasks devem respeitar.
 */

export const CONNECTION_STATE = {
  /** Confirmando que o `battleId` da URL existe (PRD 10.2, passo 2). */
  validatingBattle: "VALIDATING_BATTLE",
  battleNotFound: "BATTLE_NOT_FOUND",
  /** O coordenador está localizando ou criando a Room autoritativa. */
  creatingOrFindingRoom: "CREATING_OR_FINDING_ROOM",
  connecting: "CONNECTING",
  connected: "CONNECTED",
  /** Tentativa de reconexão com token, enquanto a Room ainda existe. */
  reconnecting: "RECONNECTING",
  /** Fallback quando a reconexão falha: reentrada pelo `battleId` (RF-05). */
  rejoiningByBattleId: "REJOINING_BY_BATTLE_ID",
  /** Room nova carregando o snapshot do PostgreSQL (RF-06). */
  restoringSnapshot: "RESTORING_SNAPSHOT",
  disconnected: "DISCONNECTED",
  error: "ERROR",
} as const;

export type ConnectionState = (typeof CONNECTION_STATE)[keyof typeof CONNECTION_STATE];

/** Mensagens mínimas do PRD 16, na língua da interface. */
export const CONNECTION_MESSAGE: Record<ConnectionState, string> = {
  [CONNECTION_STATE.validatingBattle]: "Verificando a batalha…",
  [CONNECTION_STATE.battleNotFound]: "Batalha não encontrada",
  [CONNECTION_STATE.creatingOrFindingRoom]: "Preparando a sala…",
  [CONNECTION_STATE.connecting]: "Conectando à batalha…",
  [CONNECTION_STATE.connected]: "Conectado",
  [CONNECTION_STATE.reconnecting]: "Reconectando…",
  [CONNECTION_STATE.rejoiningByBattleId]: "Reentrando na batalha…",
  [CONNECTION_STATE.restoringSnapshot]: "A sala foi recriada; restaurando o cenário…",
  [CONNECTION_STATE.disconnected]: "Desconectado",
  [CONNECTION_STATE.error]: "Não foi possível recuperar a batalha",
};

/**
 * Transições permitidas, derivadas dos fluxos do PRD 10.2 e 10.3.
 *
 * A transição que sustenta o RF-05 é `RECONNECTING -> REJOINING_BY_BATTLE_ID`:
 * a recuperação não pode depender exclusivamente do token de reconexão.
 */
export const ALLOWED_TRANSITIONS: Record<ConnectionState, readonly ConnectionState[]> = {
  [CONNECTION_STATE.validatingBattle]: [
    CONNECTION_STATE.creatingOrFindingRoom,
    CONNECTION_STATE.battleNotFound,
    CONNECTION_STATE.error,
  ],
  [CONNECTION_STATE.creatingOrFindingRoom]: [
    CONNECTION_STATE.connecting,
    CONNECTION_STATE.battleNotFound,
    CONNECTION_STATE.error,
  ],
  [CONNECTION_STATE.connecting]: [
    CONNECTION_STATE.restoringSnapshot,
    CONNECTION_STATE.connected,
    CONNECTION_STATE.disconnected,
    CONNECTION_STATE.error,
  ],
  [CONNECTION_STATE.restoringSnapshot]: [CONNECTION_STATE.connected, CONNECTION_STATE.error],
  [CONNECTION_STATE.connected]: [CONNECTION_STATE.reconnecting, CONNECTION_STATE.disconnected],
  [CONNECTION_STATE.reconnecting]: [
    CONNECTION_STATE.connected,
    CONNECTION_STATE.rejoiningByBattleId,
    CONNECTION_STATE.disconnected,
  ],
  [CONNECTION_STATE.rejoiningByBattleId]: [
    CONNECTION_STATE.creatingOrFindingRoom,
    CONNECTION_STATE.connecting,
    CONNECTION_STATE.battleNotFound,
    CONNECTION_STATE.error,
  ],
  [CONNECTION_STATE.disconnected]: [
    CONNECTION_STATE.rejoiningByBattleId,
    CONNECTION_STATE.validatingBattle,
  ],
  [CONNECTION_STATE.battleNotFound]: [CONNECTION_STATE.validatingBattle],
  [CONNECTION_STATE.error]: [CONNECTION_STATE.validatingBattle],
};

export function canTransition(from: ConnectionState, to: ConnectionState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Estados em que a lousa aceita edição. Fora deles a interface fica somente leitura. */
export function isEditable(state: ConnectionState): boolean {
  return state === CONNECTION_STATE.connected;
}

/** Estados em que uma nova tentativa faz sentido, para expor um botão de repetir. */
export function isRetriable(state: ConnectionState): boolean {
  return (
    state === CONNECTION_STATE.error ||
    state === CONNECTION_STATE.disconnected ||
    state === CONNECTION_STATE.battleNotFound
  );
}
