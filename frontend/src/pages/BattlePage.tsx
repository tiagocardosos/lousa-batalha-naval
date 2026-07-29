import { CLIENT_MESSAGE, isValidBattleId, type ShipKind, type ShipOwner } from "@battle/shared";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { BattleBoard, type BoardMode } from "../battle/BattleBoard.js";
import {
  CONNECTION_MESSAGE,
  CONNECTION_STATE,
  isEditable,
  isRetriable,
} from "../battle/connectionState.js";
import { useBattle } from "../battle/useBattle.js";
import { usePlaybackClock } from "../battle/usePlaybackClock.js";

/**
 * Rota `/battles/:battleId` (RF-02).
 *
 * A interface é deliberadamente enxuta: o objetivo desta fatia é demonstrar que
 * o cenário sobrevive a F5, ao descarte da sala e ao reinício do servidor, não
 * ser uma ferramenta de desenho.
 */

const KINDS: ShipKind[] = ["carrier", "battleship", "cruiser", "submarine", "destroyer"];
const OWNERS: ShipOwner[] = ["blue", "red", "neutral"];

const MODE_LABEL: Record<BoardMode, string> = {
  select: "Selecionar e arrastar",
  place: "Adicionar navio",
  waypoint: "Adicionar waypoint",
};

export function BattlePage() {
  const { battleId = "" } = useParams<{ battleId: string }>();

  // Formato conferido antes de qualquer requisição (RNF-07): um ULID malformado
  // não pode nem tentar criar sala.
  if (!isValidBattleId(battleId)) {
    return (
      <main className="page">
        <h1>Batalha</h1>
        <p className="subtitle mono">{battleId}</p>
        <div className="card">
          <span className="status">
            <span className="dot dot--error" />
            <span className="error-text">{CONNECTION_MESSAGE[CONNECTION_STATE.battleNotFound]}</span>
          </span>
          <p className="hint">
            O identificador na URL não é um ULID de 26 caracteres, então não corresponde a nenhuma
            batalha.
          </p>
          <Link to="/">Voltar</Link>
        </div>
      </main>
    );
  }

  return <ConnectedBattle battleId={battleId} />;
}

function ConnectedBattle({ battleId }: { battleId: string }) {
  const {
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
  } = useBattle(battleId);

  const playbackElapsedMs = usePlaybackClock(view);

  const [mode, setMode] = useState<BoardMode>("place");
  const [kind, setKind] = useState<ShipKind>("destroyer");
  const [owner, setOwner] = useState<ShipOwner>("blue");
  const [selectedShipId, setSelectedShipId] = useState<string | null>(null);

  const editable = isEditable(connectionState);
  const conectado = connectionState === CONNECTION_STATE.connected;
  const selecionado = view?.ships.find((ship) => ship.id === selectedShipId) ?? null;

  return (
    <main className="page page--wide">
      <header className="battle-header">
        <div>
          <h1>{view?.title ?? "Batalha"}</h1>
          <p className="subtitle mono">{battleId}</p>
        </div>
        <Link to="/">Todas as batalhas</Link>
      </header>

      <div className="banner-row">
        <span className="status">
          <span className={conectado ? "dot dot--ok" : editable ? "dot" : "dot dot--warn"} />
          {CONNECTION_MESSAGE[connectionState]}
        </span>

        {persistence ? (
          <span className="status" title="Versão gravada no PostgreSQL">
            <span className={persistence.error ? "dot dot--error" : persistence.dirty ? "dot dot--warn" : "dot dot--ok"} />
            {persistence.error
              ? `erro ao salvar: ${persistence.error}`
              : persistence.dirty
                ? "salvando…"
                : `salvo · v${persistence.lastSavedVersion}`}
          </span>
        ) : null}

        {isRetriable(connectionState) ? (
          <button type="button" onClick={retry}>
            Tentar novamente
          </button>
        ) : null}
      </div>

      {detail ? <p className="error-text">{detail}</p> : null}

      {notice ? (
        <div className="card card--notice">
          <span>{notice.message}</span>
          <button type="button" onClick={dismissNotice}>
            Entendi
          </button>
        </div>
      ) : null}

      {view ? (
        <div className="battle-layout">
          <BattleBoard
            view={view}
            mode={mode}
            selectedShipId={selectedShipId}
            editable={editable}
            playbackElapsedMs={playbackElapsedMs}
            onSelect={(shipId) => {
              setSelectedShipId(shipId);
              send(CLIENT_MESSAGE.selectionChange, { shipId });
            }}
            onPlace={(position) =>
              send(CLIENT_MESSAGE.shipCreate, { kind, owner, position, rotation: 0 })
            }
            onAddWaypoint={(shipId, position) =>
              send(CLIENT_MESSAGE.waypointAdd, { shipId, position })
            }
            onPreview={(shipId, position) =>
              send(CLIENT_MESSAGE.shipMovePreview, {
                shipId,
                position,
                rotation: view.ships.find((ship) => ship.id === shipId)?.rotation ?? 0,
              })
            }
            onCommit={(shipId, position) =>
              send(CLIENT_MESSAGE.shipMoveCommit, {
                shipId,
                position,
                rotation: view.ships.find((ship) => ship.id === shipId)?.rotation ?? 0,
              })
            }
          />

          <aside className="panel">
            <h2>Ferramenta</h2>
            <div className="stack">
              {(Object.keys(MODE_LABEL) as BoardMode[]).map((candidato) => (
                <label key={candidato} className="radio">
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === candidato}
                    onChange={() => setMode(candidato)}
                    disabled={!editable}
                  />
                  {MODE_LABEL[candidato]}
                </label>
              ))}
            </div>

            {mode === "place" ? (
              <div className="stack">
                <select value={kind} onChange={(e) => setKind(e.target.value as ShipKind)}>
                  {KINDS.map((candidato) => (
                    <option key={candidato} value={candidato}>
                      {candidato}
                    </option>
                  ))}
                </select>
                <select value={owner} onChange={(e) => setOwner(e.target.value as ShipOwner)}>
                  {OWNERS.map((candidato) => (
                    <option key={candidato} value={candidato}>
                      {candidato}
                    </option>
                  ))}
                </select>
                <p className="hint">Clique no tabuleiro para posicionar.</p>
              </div>
            ) : null}

            {mode === "waypoint" ? (
              <p className="hint">
                {selecionado
                  ? "Clique no tabuleiro para acrescentar um waypoint à rota."
                  : "Selecione um navio primeiro."}
              </p>
            ) : null}

            {mode === "select" ? (
              <p className="hint">
                Arraste um navio: cada movimento envia um preview, e soltar envia o commit — só o
                commit é gravado.
              </p>
            ) : null}

            <h2>Navio selecionado</h2>
            {selecionado ? (
              <div className="stack">
                <dl className="facts">
                  <dt>Nome</dt>
                  <dd>{selecionado.name}</dd>
                  <dt>Posição</dt>
                  <dd className="mono">
                    {selecionado.x}, {selecionado.y}
                  </dd>
                  <dt>Proa</dt>
                  <dd className="mono">{selecionado.rotation}°</dd>
                </dl>
                <div className="row">
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() =>
                      send(CLIENT_MESSAGE.shipMoveCommit, {
                        shipId: selecionado.id,
                        position: { x: selecionado.x, y: selecionado.y },
                        rotation: (selecionado.rotation + 45) % 360,
                      })
                    }
                  >
                    Girar 45°
                  </button>
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() =>
                      send(CLIENT_MESSAGE.routeClear, { shipId: selecionado.id })
                    }
                  >
                    Limpar rota
                  </button>
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() => {
                      send(CLIENT_MESSAGE.shipDelete, { shipId: selecionado.id });
                      setSelectedShipId(null);
                    }}
                  >
                    Excluir
                  </button>
                </div>
              </div>
            ) : (
              <p className="hint">Nenhum.</p>
            )}

            <h2>Execução</h2>
            <div className="row">
              <button
                type="button"
                disabled={!editable || view.playbackMode === "playing" || view.routes.length === 0}
                onClick={() => send(CLIENT_MESSAGE.playbackPlay, {})}
              >
                Play
              </button>
              <button
                type="button"
                disabled={!editable || view.playbackMode !== "playing"}
                onClick={() => send(CLIENT_MESSAGE.playbackPause, {})}
              >
                Pause
              </button>
              <button
                type="button"
                disabled={!editable || view.playbackMode === "editing"}
                onClick={() => send(CLIENT_MESSAGE.playbackReset, {})}
              >
                Reset
              </button>
            </div>

            {view.routes.length === 0 ? (
              <p className="hint">
                Um navio precisa de rota para navegar. Escolha “Adicionar waypoint”, selecione um
                navio e clique no tabuleiro.
              </p>
            ) : (
              <>
                <div
                  className="progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(view.playbackDurationMs)}
                  aria-valuenow={Math.round(playbackElapsedMs)}
                >
                  <div
                    className="progress__fill"
                    style={{
                      width: `${
                        view.playbackDurationMs > 0
                          ? Math.min(100, (playbackElapsedMs / view.playbackDurationMs) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
                <p className="hint">
                  <span className="mono">{view.playbackMode}</span> ·{" "}
                  <span className="mono">
                    {(playbackElapsedMs / 1000).toFixed(1)}s /{" "}
                    {(view.playbackDurationMs / 1000).toFixed(1)}s
                  </span>
                </p>
              </>
            )}

            <h2>Participantes ({view.participants.length})</h2>
            <ul className="pending">
              {view.participants.map((participante) => (
                <li key={participante.sessionId}>
                  {participante.nickname}
                  {participante.sessionId === sessionId ? " (você)" : ""}
                  {participante.connected ? "" : " — desconectado"}
                </li>
              ))}
            </ul>

            <h2>Cenário</h2>
            <dl className="facts">
              <dt>Navios</dt>
              <dd className="mono">{view.ships.length}</dd>
              <dt>Rotas</dt>
              <dd className="mono">{view.routes.length}</dd>
              <dt>Previews ativos</dt>
              <dd className="mono">{view.previews.length}</dd>
            </dl>

            {lastRejection ? (
              <p className="error-text">
                Recusado: {lastRejection.command} — {lastRejection.message}
              </p>
            ) : null}
          </aside>
        </div>
      ) : (
        <div className="card">
          <span className="hint">{CONNECTION_MESSAGE[connectionState]}</span>
        </div>
      )}
    </main>
  );
}
