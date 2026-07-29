import type { ClientMessageName, ClientPayload, ServerPayload } from "@battle/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BattleConnection } from "./BattleConnection.js";
import { CONNECTION_STATE, type ConnectionState } from "./connectionState.js";
import type { BattleView } from "./types.js";

/**
 * Liga a conexão da batalha ao ciclo de vida do React.
 *
 * A conexão vive numa ref, não no estado: recriá-la a cada render derrubaria e
 * refaria a sala a cada patch recebido.
 */

export interface UseBattleResult {
  view: BattleView | null;
  connectionState: ConnectionState;
  detail: string | null;
  persistence: ServerPayload<"persistence.status"> | null;
  notice: ServerPayload<"notice"> | null;
  lastRejection: ServerPayload<"command.rejected"> | null;
  sessionId: string | null;
  send<TName extends ClientMessageName>(name: TName, payload: ClientPayload<TName>): void;
  retry(): void;
  dismissNotice(): void;
}

export function useBattle(battleId: string, nickname?: string): UseBattleResult {
  const connectionRef = useRef<BattleConnection | null>(null);

  const [view, setView] = useState<BattleView | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>(
    CONNECTION_STATE.validatingBattle,
  );
  const [detail, setDetail] = useState<string | null>(null);
  const [persistence, setPersistence] = useState<ServerPayload<"persistence.status"> | null>(null);
  const [notice, setNotice] = useState<ServerPayload<"notice"> | null>(null);
  const [lastRejection, setLastRejection] = useState<ServerPayload<"command.rejected"> | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);

  useEffect(() => {
    const connection = new BattleConnection(battleId, {
      onState: (proxima) => {
        setView(proxima);
        setSessionId(connection.sessionId);
      },
      onConnectionState: (estado, motivo) => {
        setConnectionState(estado);
        setDetail(motivo ?? null);
      },
      onPersistence: setPersistence,
      onNotice: setNotice,
      onRejected: setLastRejection,
    });

    connectionRef.current = connection;
    void connection.connect(nickname);

    return () => {
      connectionRef.current = null;
      connection.dispose();
    };
  }, [battleId, nickname]);

  const send = useCallback(
    <TName extends ClientMessageName>(name: TName, payload: ClientPayload<TName>) => {
      connectionRef.current?.send(name, payload);
    },
    [],
  );

  const retry = useCallback(() => {
    void connectionRef.current?.retry();
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  return useMemo(
    () => ({
      view,
      connectionState,
      detail,
      persistence,
      notice,
      lastRejection,
      sessionId,
      send,
      retry,
      dismissNotice,
    }),
    [
      view,
      connectionState,
      detail,
      persistence,
      notice,
      lastRejection,
      sessionId,
      send,
      retry,
      dismissNotice,
    ],
  );
}
