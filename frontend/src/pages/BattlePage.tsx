import {
  BATTLE_LIMITS,
  captureStateAt,
  CLIENT_MESSAGE,
  isValidBattleId,
  type CaptureState,
  type CaptureTimeline,
  type Position,
  type ShipKind,
  type ShipOwner,
} from "@battle/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { BattleBoard, type Selection } from "../battle/BattleBoard.js";
import {
  CONNECTION_MESSAGE,
  CONNECTION_STATE,
  isEditable,
  isRetriable,
} from "../battle/connectionState.js";
import { useBattle } from "../battle/useBattle.js";
import { useCaptureTimeline } from "../battle/useCaptureTimeline.js";
import { usePlaybackClock } from "../battle/usePlaybackClock.js";
import type { BattleView } from "../battle/types.js";

/**
 * Rota `/battles/:battleId` (RF-02).
 *
 * A interface é enxuta de propósito: o objetivo é montar e analisar cenários,
 * não ser uma ferramenta de desenho.
 */

const KINDS: ShipKind[] = ["carrier", "battleship", "cruiser", "submarine", "destroyer"];
const OWNERS: ShipOwner[] = ["blue", "red", "neutral"];
const OWNER_LABEL: Record<ShipOwner, string> = {
  blue: "azul",
  red: "vermelho",
  neutral: "neutro",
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

/** Tipo de elemento cuja criação está pendente, para selecioná-lo ao aparecer. */
type PendingCreate = Selection["kind"] | null;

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
  const captureTimeline = useCaptureTimeline(view);

  const [kind, setKind] = useState<ShipKind>("destroyer");
  const [owner, setOwner] = useState<ShipOwner>("blue");
  const [selection, setSelection] = useState<Selection | null>(null);
  const pendingCreate = useRef<PendingCreate>(null);
  const knownIds = useRef<Set<string>>(new Set());

  const editable = isEditable(connectionState);
  const conectado = connectionState === CONNECTION_STATE.connected;

  /**
   * Seleciona o elemento recém-criado.
   *
   * O identificador é gerado no servidor, então o cliente só descobre qual é
   * quando ele chega pelo estado sincronizado. Comparar com os ids já vistos é o
   * que permite pegar exatamente o novo.
   */
  useEffect(() => {
    if (!view) {
      return;
    }

    const idsAtuais = new Set<string>([
      ...view.ships.map((s) => s.id),
      ...view.caps.map((c) => c.id),
      ...view.annotations.map((a) => a.id),
    ]);

    const pendente = pendingCreate.current;
    if (pendente) {
      const colecao =
        pendente === "ship" ? view.ships : pendente === "cap" ? view.caps : view.annotations;
      const novo = colecao.find((item) => !knownIds.current.has(item.id));
      if (novo) {
        pendingCreate.current = null;
        setSelection({ kind: pendente, id: novo.id });
      }
    }

    knownIds.current = idsAtuais;
  }, [view]);

  /** Mantém a presença coerente: só navio interessa aos outros participantes. */
  const selecionar = useCallback(
    (proxima: Selection | null) => {
      setSelection(proxima);
      send(CLIENT_MESSAGE.selectionChange, {
        shipId: proxima?.kind === "ship" ? proxima.id : null,
      });
    },
    [send],
  );

  const excluirSelecionado = useCallback(() => {
    if (!selection || !editable) {
      return;
    }
    if (selection.kind === "ship") {
      send(CLIENT_MESSAGE.shipDelete, { shipId: selection.id });
    } else if (selection.kind === "cap") {
      send(CLIENT_MESSAGE.capDelete, { capId: selection.id });
    } else {
      send(CLIENT_MESSAGE.annotationDelete, { annotationId: selection.id });
    }
    selecionar(null);
  }, [selection, editable, send, selecionar]);

  // Esc encerra a rota ou desseleciona; Delete remove o elemento.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const alvo = event.target as HTMLElement | null;
      // Não sequestrar teclas enquanto o usuário digita num campo.
      if (alvo && (alvo.tagName === "INPUT" || alvo.tagName === "TEXTAREA")) {
        return;
      }

      if (event.key === "Escape") {
        selecionar(null);
      } else if (event.key === "Delete" || event.key === "Backspace") {
        excluirSelecionado();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selecionar, excluirSelecionado]);

  /** Posição de nascimento de CAP e anotação, espalhada para não empilhar. */
  function posicaoNova(indice: number): Position {
    if (!view) {
      return { x: 0, y: 0 };
    }
    const desvio = ((indice % 3) - 1) * 2.5;
    return {
      x: Math.min(view.board.width, Math.max(0, view.board.width / 2 + desvio)),
      y: Math.min(view.board.height, Math.max(0, view.board.height / 2 + desvio)),
    };
  }

  const navioSelecionado =
    selection?.kind === "ship" ? view?.ships.find((ship) => ship.id === selection.id) : undefined;
  const capSelecionado =
    selection?.kind === "cap" ? view?.caps.find((cap) => cap.id === selection.id) : undefined;
  const anotacaoSelecionada =
    selection?.kind === "annotation"
      ? view?.annotations.find((annotation) => annotation.id === selection.id)
      : undefined;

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
            <span
              className={
                persistence.error
                  ? "dot dot--error"
                  : persistence.dirty
                    ? "dot dot--warn"
                    : "dot dot--ok"
              }
            />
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
          <div className="board-wrap">
            <BattleBoard
              view={view}
              selection={selection}
              editable={editable}
              playbackElapsedMs={playbackElapsedMs}
              captureTimeline={captureTimeline}
              onSelect={selecionar}
              onCreateShip={(position) => {
                pendingCreate.current = "ship";
                send(CLIENT_MESSAGE.shipCreate, { kind, owner, position, rotation: 0 });
              }}
              onAddWaypoint={(shipId, position) =>
                send(CLIENT_MESSAGE.waypointAdd, { shipId, position })
              }
              onPreview={(alvo, position) => {
                if (alvo.kind === "ship") {
                  send(CLIENT_MESSAGE.shipMovePreview, {
                    shipId: alvo.id,
                    position,
                    rotation: view.ships.find((ship) => ship.id === alvo.id)?.rotation ?? 0,
                  });
                } else if (alvo.kind === "cap") {
                  send(CLIENT_MESSAGE.capMovePreview, { capId: alvo.id, position });
                } else {
                  send(CLIENT_MESSAGE.annotationMovePreview, {
                    annotationId: alvo.id,
                    position,
                  });
                }
              }}
              onCommit={(alvo, position) => {
                if (alvo.kind === "ship") {
                  send(CLIENT_MESSAGE.shipMoveCommit, {
                    shipId: alvo.id,
                    position,
                    rotation: view.ships.find((ship) => ship.id === alvo.id)?.rotation ?? 0,
                  });
                } else if (alvo.kind === "cap") {
                  send(CLIENT_MESSAGE.capMoveCommit, { capId: alvo.id, position });
                } else {
                  send(CLIENT_MESSAGE.annotationMoveCommit, {
                    annotationId: alvo.id,
                    position,
                  });
                }
              }}
            />

            <BoardChip
              selection={selection}
              shipName={navioSelecionado?.name}
              capLabel={capSelecionado?.label}
              executando={view.playbackMode !== "editing"}
            />
          </div>

          <aside className="panel">
            <h2>Novo elemento</h2>
            <div className="stack">
              <div className="row">
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as ShipKind)}
                  aria-label="tipo de navio"
                >
                  {KINDS.map((candidato) => (
                    <option key={candidato} value={candidato}>
                      {candidato}
                    </option>
                  ))}
                </select>
                <select
                  value={owner}
                  onChange={(e) => setOwner(e.target.value as ShipOwner)}
                  aria-label="time do navio"
                >
                  {OWNERS.map((candidato) => (
                    <option key={candidato} value={candidato}>
                      {OWNER_LABEL[candidato]}
                    </option>
                  ))}
                </select>
              </div>
              <p className="hint" style={{ margin: 0 }}>
                Duplo clique na água cria o navio. Com um navio selecionado, cada clique acrescenta
                um ponto de rota — <kbd>Esc</kbd> encerra.
              </p>
              <div className="row">
                <button
                  type="button"
                  disabled={!editable || view.caps.length >= BATTLE_LIMITS.maxCaps}
                  onClick={() => {
                    pendingCreate.current = "cap";
                    send(CLIENT_MESSAGE.capCreate, { position: posicaoNova(view.caps.length) });
                  }}
                >
                  Adicionar CAP
                </button>
                <button
                  type="button"
                  disabled={!editable || view.annotations.length >= BATTLE_LIMITS.maxAnnotations}
                  onClick={() => {
                    pendingCreate.current = "annotation";
                    send(CLIENT_MESSAGE.annotationCreate, {
                      position: posicaoNova(view.annotations.length),
                      text: "Rótulo",
                    });
                  }}
                >
                  Adicionar rótulo
                </button>
              </div>
            </div>

            {navioSelecionado ? (
              <>
                <h2>Navio</h2>
                <div className="stack">
                  <dl className="facts">
                    <dt>Nome</dt>
                    <dd>{navioSelecionado.name}</dd>
                    <dt>Posição</dt>
                    <dd className="mono">
                      {navioSelecionado.x}, {navioSelecionado.y}
                    </dd>
                    <dt>Proa</dt>
                    <dd className="mono">{navioSelecionado.rotation}°</dd>
                  </dl>
                  <div className="row">
                    <button
                      type="button"
                      disabled={!editable}
                      onClick={() =>
                        send(CLIENT_MESSAGE.shipMoveCommit, {
                          shipId: navioSelecionado.id,
                          position: { x: navioSelecionado.x, y: navioSelecionado.y },
                          rotation: (navioSelecionado.rotation + 45) % 360,
                        })
                      }
                    >
                      Girar 45°
                    </button>
                    <button
                      type="button"
                      disabled={!editable}
                      onClick={() =>
                        send(CLIENT_MESSAGE.routeClear, { shipId: navioSelecionado.id })
                      }
                    >
                      Limpar rota
                    </button>
                    <button type="button" disabled={!editable} onClick={excluirSelecionado}>
                      Excluir
                    </button>
                  </div>
                </div>
              </>
            ) : null}

            {capSelecionado ? (
              <>
                <h2>CAP {capSelecionado.label}</h2>
                <div className="stack">
                  <label className="field">
                    Raio
                    <input
                      type="range"
                      min={BATTLE_LIMITS.minCapRadius}
                      max={BATTLE_LIMITS.maxCapRadius}
                      step={0.5}
                      value={capSelecionado.radius}
                      disabled={!editable}
                      onChange={(e) =>
                        send(CLIENT_MESSAGE.capUpdate, {
                          capId: capSelecionado.id,
                          radius: Number(e.target.value),
                        })
                      }
                    />
                    <span className="mono">{capSelecionado.radius}</span>
                  </label>

                  <label className="field">
                    Dono inicial
                    <select
                      value={capSelecionado.owner}
                      disabled={!editable}
                      onChange={(e) =>
                        send(CLIENT_MESSAGE.capUpdate, {
                          capId: capSelecionado.id,
                          owner: e.target.value as ShipOwner,
                        })
                      }
                    >
                      {OWNERS.map((candidato) => (
                        <option key={candidato} value={candidato}>
                          {OWNER_LABEL[candidato]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="field">
                    Conquista (s)
                    <input
                      type="number"
                      min={1}
                      max={BATTLE_LIMITS.maxCaptureSeconds}
                      value={capSelecionado.captureSeconds}
                      disabled={!editable}
                      onChange={(e) => {
                        const segundos = Number(e.target.value);
                        if (Number.isInteger(segundos) && segundos > 0) {
                          send(CLIENT_MESSAGE.capUpdate, {
                            capId: capSelecionado.id,
                            captureSeconds: segundos,
                          });
                        }
                      }}
                    />
                  </label>

                  <button type="button" disabled={!editable} onClick={excluirSelecionado}>
                    Excluir CAP
                  </button>
                </div>
              </>
            ) : null}

            {anotacaoSelecionada ? (
              <>
                <h2>Rótulo</h2>
                <div className="stack">
                  <input
                    type="text"
                    value={anotacaoSelecionada.text}
                    maxLength={BATTLE_LIMITS.maxAnnotationLength}
                    disabled={!editable}
                    aria-label="texto do rótulo"
                    onChange={(e) => {
                      if (e.target.value.length > 0) {
                        send(CLIENT_MESSAGE.annotationUpdate, {
                          annotationId: anotacaoSelecionada.id,
                          text: e.target.value,
                        });
                      }
                    }}
                  />
                  <label className="field">
                    Ênfase
                    <select
                      value={anotacaoSelecionada.tone}
                      disabled={!editable}
                      onChange={(e) =>
                        send(CLIENT_MESSAGE.annotationUpdate, {
                          annotationId: anotacaoSelecionada.id,
                          tone: e.target.value as "neutral" | "blue" | "red" | "warning",
                        })
                      }
                    >
                      <option value="neutral">neutro</option>
                      <option value="blue">azul</option>
                      <option value="red">vermelho</option>
                      <option value="warning">destaque</option>
                    </select>
                  </label>
                  <button type="button" disabled={!editable} onClick={excluirSelecionado}>
                    Excluir rótulo
                  </button>
                </div>
              </>
            ) : null}

            <PlaybackPanel
              view={view}
              editable={editable}
              playbackElapsedMs={playbackElapsedMs}
              send={send}
            />

            <CapsPanel
              view={view}
              captureTimeline={captureTimeline}
              playbackElapsedMs={playbackElapsedMs}
              onSelect={selecionar}
            />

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

/** Chip de contexto sobre o tabuleiro: diz o que o próximo clique vai fazer. */
function BoardChip({
  selection,
  shipName,
  capLabel,
  executando,
}: {
  selection: Selection | null;
  shipName?: string;
  capLabel?: string;
  executando: boolean;
}) {
  if (executando) {
    return <div className="board-chip">Execução em andamento — edição pausada</div>;
  }

  if (selection?.kind === "ship") {
    return (
      <div className="board-chip">
        Rota de {shipName ?? "navio"} — clique para marcar pontos, <kbd>Esc</kbd> para concluir
      </div>
    );
  }

  if (selection?.kind === "cap") {
    return <div className="board-chip">CAP {capLabel} — arraste para posicionar</div>;
  }

  if (selection?.kind === "annotation") {
    return <div className="board-chip">Rótulo — arraste para posicionar</div>;
  }

  return <div className="board-chip board-chip--muted">Duplo clique na água cria um navio</div>;
}

function PlaybackPanel({
  view,
  editable,
  playbackElapsedMs,
  send,
}: {
  view: BattleView;
  editable: boolean;
  playbackElapsedMs: number;
  send: ReturnType<typeof useBattle>["send"];
}) {
  const semRotas = view.routes.length === 0;

  return (
    <>
      <h2>Execução</h2>
      <div className="row">
        <button
          type="button"
          disabled={!editable || view.playbackMode === "playing" || semRotas}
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

      {semRotas ? (
        <p className="hint">
          Um navio precisa de rota para navegar. Selecione o navio e clique no tabuleiro para marcar
          os pontos.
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
            </span>{" "}
            · <span className="mono">{view.playbackSpeed}x</span>
          </p>
          <div className="row">
            {[1, 2, 4, 8].map((velocidade) => (
              <button
                key={velocidade}
                type="button"
                disabled={!editable || view.playbackSpeed === velocidade}
                onClick={() => send(CLIENT_MESSAGE.playbackSpeed, { speed: velocidade })}
              >
                {velocidade}x
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

/** Situação de cada CAP: dono inicial na edição, dono corrente na execução. */
function CapsPanel({
  view,
  captureTimeline,
  playbackElapsedMs,
  onSelect,
}: {
  view: BattleView;
  captureTimeline: CaptureTimeline;
  playbackElapsedMs: number;
  onSelect(selection: Selection): void;
}) {
  if (view.caps.length === 0) {
    return null;
  }

  const executando = view.playbackMode !== "editing";

  return (
    <>
      <h2>Áreas ({view.caps.length})</h2>
      <ul className="caps">
        {view.caps.map((cap) => {
          const estado = executando
            ? captureStateFor(captureTimeline, cap, playbackElapsedMs)
            : { owner: cap.owner, progress: 0, contested: false };

          return (
            <li key={cap.id}>
              <button type="button" className="cap-row" onClick={() => onSelect({ kind: "cap", id: cap.id })}>
                <span className={`cap-badge cap-badge--${estado.owner}`}>{cap.label}</span>
                <span className="cap-row__owner">{OWNER_LABEL[estado.owner]}</span>
                {estado.contested ? (
                  <span className="cap-row__tag">disputado</span>
                ) : estado.progress > 0 ? (
                  <span className="cap-row__tag">{Math.round(estado.progress * 100)}%</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * Consulta a conquista de um CAP num instante.
 *
 * A visão do cliente guarda coordenadas planas; `captureStateAt` trabalha com a
 * forma persistida, e precisa dela também para saber o dono configurado quando
 * não existe linha do tempo.
 */
function captureStateFor(
  timeline: CaptureTimeline,
  cap: BattleView["caps"][number],
  elapsedMs: number,
): CaptureState {
  return captureStateAt(
    timeline,
    {
      id: cap.id,
      label: cap.label,
      position: { x: cap.x, y: cap.y },
      radius: cap.radius,
      owner: cap.owner,
      captureSeconds: cap.captureSeconds,
    },
    elapsedMs,
  );
}
