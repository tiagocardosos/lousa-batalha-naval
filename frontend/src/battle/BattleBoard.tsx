import {
  captureStateAt,
  poseAtElapsed,
  routePath,
  type AnnotationTone,
  type CaptureTimeline,
  type PersistedCap,
  type Position,
  type ShipOwner,
} from "@battle/shared";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { AnnotationView, BattleView, CapView, ShipView } from "./types.js";

/**
 * Tabuleiro em SVG.
 *
 * ## Interação
 *
 * Sem seletor de ferramenta: o gesto diz a intenção.
 *
 * ```
 * nada selecionado    clique na água ...... nada
 *                     duplo clique ........ cria navio
 *
 * navio selecionado   clique na água ...... adiciona waypoint
 *                     arrasta o navio ..... preview + commit
 *                     clique no navio ..... encerra a rota
 *
 * qualquer elemento   arrasta ............. preview + commit
 * ```
 *
 * Clique na água sem seleção ser um **no-op** é o que faz o duplo clique nunca
 * colidir com waypoint. A alternativa seria adiar o clique simples até fechar a
 * janela do duplo, e isso poria latência justo no gesto mais repetido.
 *
 * ## Persistência
 *
 * Todo arraste emite **preview** transitório durante o movimento e um único
 * **commit** ao soltar. É o que o CT-08 verifica e a razão de o snapshot não ser
 * gravado 60 vezes por segundo.
 */

const OWNER_FILL = {
  blue: "#4aa8d8",
  red: "#f4746a",
  neutral: "#90a4b7",
} as const satisfies Record<ShipOwner, string>;

const TONE_FILL = {
  neutral: "#e6edf3",
  blue: "#4aa8d8",
  red: "#f4746a",
  warning: "#d29922",
} as const satisfies Record<AnnotationTone, string>;

/** Cor do time. Chaves fechadas: não há caso de fallback a tratar. */
function ownerFill(owner: ShipOwner): string {
  return OWNER_FILL[owner];
}

export type SelectionKind = "ship" | "cap" | "annotation";

export interface Selection {
  kind: SelectionKind;
  id: string;
}

interface Props {
  view: BattleView;
  selection: Selection | null;
  editable: boolean;
  /** Tempo decorrido de execução, do relógio ancorado no servidor. */
  playbackElapsedMs: number;
  /** Linha do tempo da conquista, memoizada fora do componente. */
  captureTimeline: CaptureTimeline;
  onSelect(selection: Selection | null): void;
  onCreateShip(position: Position): void;
  onAddWaypoint(shipId: string, position: Position): void;
  onPreview(selection: Selection, position: Position): void;
  onCommit(selection: Selection, position: Position): void;
}

interface DragState {
  selection: Selection;
  pointerId: number;
  x: number;
  y: number;
  /** Distingue um clique de um arraste de verdade. */
  moved: boolean;
}

/** Rótulos das colunas e linhas, como na grade do jogo. */
function columnLabel(index: number): string {
  return String(index + 1);
}

function rowLabel(index: number): string {
  // Além de Z a numeração continua com AA, AB — improvável, mas não quebra.
  let restante = index;
  let rotulo = "";
  do {
    rotulo = String.fromCharCode(65 + (restante % 26)) + rotulo;
    restante = Math.floor(restante / 26) - 1;
  } while (restante >= 0);
  return rotulo;
}

export function BattleBoard({
  view,
  selection,
  editable,
  playbackElapsedMs,
  captureTimeline,
  onSelect,
  onCreateShip,
  onAddWaypoint,
  onPreview,
  onCommit,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const lastPreviewRef = useRef(0);

  const { width, height } = view.board;
  const executando = view.playbackMode !== "editing";

  /** Converte coordenada de tela em coordenada lógica do tabuleiro. */
  function toBoard(event: { clientX: number; clientY: number }): Position {
    const svg = svgRef.current;
    if (!svg) {
      return { x: 0, y: 0 };
    }
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * width;
    const y = ((event.clientY - rect.top) / rect.height) * height;
    return {
      x: Math.min(width, Math.max(0, Math.round(x * 10) / 10)),
      y: Math.min(height, Math.max(0, Math.round(y * 10) / 10)),
    };
  }

  // -------------------------------------------------------------------------
  // Água
  // -------------------------------------------------------------------------

  function handleWaterClick(event: ReactPointerEvent<SVGRectElement>): void {
    if (!editable || dragRef.current) {
      return;
    }

    // Com navio selecionado, clicar na água estende a rota dele.
    if (selection?.kind === "ship" && !executando) {
      onAddWaypoint(selection.id, toBoard(event));
      return;
    }

    // Sem navio selecionado o clique não faz nada de propósito: é essa lacuna
    // que deixa o duplo clique livre para criar navio.
    if (selection) {
      onSelect(null);
    }
  }

  function handleWaterDoubleClick(event: ReactPointerEvent<SVGRectElement>): void {
    if (!editable || executando || selection?.kind === "ship") {
      return;
    }
    onCreateShip(toBoard(event));
  }

  // -------------------------------------------------------------------------
  // Arraste genérico
  // -------------------------------------------------------------------------

  function beginDrag(
    event: ReactPointerEvent<SVGGElement>,
    alvo: Selection,
    origem: Position,
  ): void {
    event.stopPropagation();

    // Clicar no navio já selecionado encerra a rota — é o atalho para sair do
    // modo de traçado sem ir ao teclado.
    if (selection?.kind === alvo.kind && selection.id === alvo.id && alvo.kind === "ship") {
      onSelect(null);
      return;
    }

    onSelect(alvo);

    // Arrastar navio durante a execução seria ambíguo: a posição desenhada é
    // derivada da rota, então ele voltaria ao lugar no quadro seguinte.
    if (!editable || (alvo.kind === "ship" && executando)) {
      return;
    }

    dragRef.current = {
      selection: alvo,
      pointerId: event.pointerId,
      x: origem.x,
      y: origem.y,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleDragMove(event: ReactPointerEvent<SVGGElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const position = toBoard(event);
    drag.x = position.x;
    drag.y = position.y;
    drag.moved = true;

    // Limita a taxa de previews: acima disso é banda gasta sem ganho visual, e o
    // servidor os difunde para todos os participantes.
    const agora = performance.now();
    if (agora - lastPreviewRef.current < 40) {
      return;
    }
    lastPreviewRef.current = agora;

    onPreview(drag.selection, position);
  }

  function handleDragEnd(event: ReactPointerEvent<SVGGElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;

    // Sem movimento não houve arraste: foi um clique, e um commit aqui gravaria
    // o snapshot sem nenhuma alteração.
    if (drag.moved) {
      onCommit(drag.selection, { x: drag.x, y: drag.y });
    }
  }

  // -------------------------------------------------------------------------
  // Poses derivadas
  // -------------------------------------------------------------------------

  const previewByShip = new Map(view.previews.map((preview) => [preview.shipId, preview]));
  const previewByElement = new Map(
    view.elementPreviews.map((preview) => [preview.elementId, preview]),
  );
  const rotaPorNavio = new Map(view.routes.map((route) => [route.shipId, route]));

  /**
   * Pose desenhada do navio.
   *
   * Durante a execução a posição é derivada da rota e do tempo decorrido — não é
   * a posição persistida. É o que permite dar Reset e o navio voltar ao ponto de
   * partida sem precisar de histórico.
   */
  function poseDesenhada(ship: ShipView): { position: Position; rotation: number } {
    const rota = rotaPorNavio.get(ship.id);

    if (!executando || !rota || rota.waypoints.length === 0) {
      return { position: { x: ship.x, y: ship.y }, rotation: ship.rotation };
    }

    const caminho = routePath(
      { x: ship.x, y: ship.y },
      rota.waypoints.map((waypoint) => ({ x: waypoint.x, y: waypoint.y })),
    );
    const pose = poseAtElapsed(caminho, playbackElapsedMs);

    return { position: pose.position, rotation: pose.heading };
  }

  function estadoDoCap(cap: CapView) {
    const persistido: PersistedCap = {
      id: cap.id,
      label: cap.label,
      position: { x: cap.x, y: cap.y },
      radius: cap.radius,
      owner: cap.owner,
      captureSeconds: cap.captureSeconds,
    };
    return executando
      ? captureStateAt(captureTimeline, persistido, playbackElapsedMs)
      : { owner: cap.owner, progress: 0, claimedBy: null, contested: false };
  }

  const isSelected = (kind: SelectionKind, id: string): boolean =>
    selection?.kind === kind && selection.id === id;

  return (
    <svg
      ref={svgRef}
      className="board"
      viewBox={`-1.4 -1.4 ${width + 2.8} ${height + 2.8}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`Tabuleiro ${width} por ${height}`}
    >
      <rect
        x={0}
        y={0}
        width={width}
        height={height}
        fill="#0c1a24"
        onPointerDown={handleWaterClick}
        onDoubleClick={handleWaterDoubleClick}
      />

      <g stroke="#1e2f3d" strokeWidth={0.03}>
        {Array.from({ length: width - 1 }, (_, index) => (
          <line key={`v${index}`} x1={index + 1} y1={0} x2={index + 1} y2={height} />
        ))}
        {Array.from({ length: height - 1 }, (_, index) => (
          <line key={`h${index}`} x1={0} y1={index + 1} x2={width} y2={index + 1} />
        ))}
      </g>

      {/* Coordenadas nas bordas, como na grade do jogo. Derivadas das dimensões
          do tabuleiro: nada disso é persistido. */}
      <g className="board__coords" fill="#7d94a8" fontSize={0.6}>
        {Array.from({ length: width }, (_, index) => (
          <text key={`c${index}`} x={index + 0.5} y={height + 0.95} textAnchor="middle">
            {columnLabel(index)}
          </text>
        ))}
        {Array.from({ length: height }, (_, index) => (
          <text
            key={`r${index}`}
            x={width + 0.75}
            y={index + 0.5}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {rowLabel(index)}
          </text>
        ))}
      </g>

      {/* CAPs por baixo de tudo: são áreas, não objetos. */}
      {view.caps.map((cap) => {
        const estado = estadoDoCap(cap);
        const preview = previewByElement.get(cap.id);
        const cx = preview?.x ?? cap.x;
        const cy = preview?.y ?? cap.y;
        const cor = ownerFill(estado.owner);
        const corInvestida = estado.claimedBy ? ownerFill(estado.claimedBy) : cor;
        const perimetro = 2 * Math.PI * cap.radius;

        return (
          <g
            key={cap.id}
            className="cap"
            onPointerDown={(event) =>
              beginDrag(event, { kind: "cap", id: cap.id }, { x: cap.x, y: cap.y })
            }
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
          >
            <circle
              cx={cx}
              cy={cy}
              r={cap.radius}
              fill={cor}
              fillOpacity={estado.owner === "neutral" ? 0.12 : 0.22}
              stroke={isSelected("cap", cap.id) ? "#e6edf3" : cor}
              strokeWidth={isSelected("cap", cap.id) ? 0.09 : 0.05}
              strokeOpacity={0.85}
            />

            {/* Arco de progresso na cor de quem está capturando. */}
            {estado.progress > 0 ? (
              <circle
                cx={cx}
                cy={cy}
                r={cap.radius}
                fill="none"
                stroke={corInvestida}
                strokeWidth={0.16}
                strokeLinecap="round"
                strokeDasharray={`${perimetro * estado.progress} ${perimetro}`}
                transform={`rotate(-90 ${cx} ${cy})`}
              />
            ) : null}

            {/* Traço duplo indica disputa: ninguém avança. */}
            {estado.contested ? (
              <circle
                cx={cx}
                cy={cy}
                r={cap.radius * 0.82}
                fill="none"
                stroke="#d29922"
                strokeWidth={0.07}
                strokeDasharray="0.3 0.25"
              />
            ) : null}

            {/* Losango interno com a letra, como no minimapa do jogo. */}
            <rect
              x={cx - 0.55}
              y={cy - 0.55}
              width={1.1}
              height={1.1}
              transform={`rotate(45 ${cx} ${cy})`}
              fill="none"
              stroke={cor}
              strokeWidth={0.05}
              strokeOpacity={0.9}
            />
            <text
              x={cx}
              y={cy}
              textAnchor="middle"
              dominantBaseline="central"
              fill="#e6edf3"
              fontSize={0.8}
              fontWeight={700}
            >
              {cap.label}
            </text>
          </g>
        );
      })}

      {/* Rotas por baixo dos navios, para não esconderem o alvo do arraste. */}
      <defs>
        <marker
          id="route-arrow"
          viewBox="0 0 10 10"
          refX={8}
          refY={5}
          markerWidth={4}
          markerHeight={4}
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#d29922" />
        </marker>
      </defs>

      {view.routes.map((route) => {
        const ship = view.ships.find((current) => current.id === route.shipId);
        const pontos = [
          ...(ship ? [{ x: ship.x, y: ship.y }] : []),
          ...route.waypoints.map((waypoint) => ({ x: waypoint.x, y: waypoint.y })),
        ];

        return (
          <g key={route.id}>
            <polyline
              points={pontos.map((ponto) => `${ponto.x},${ponto.y}`).join(" ")}
              fill="none"
              stroke="#d29922"
              strokeWidth={0.08}
              strokeDasharray="0.3 0.2"
              markerEnd="url(#route-arrow)"
            />
            {route.waypoints.map((waypoint) => (
              <circle key={waypoint.id} cx={waypoint.x} cy={waypoint.y} r={0.16} fill="#d29922" />
            ))}
          </g>
        );
      })}

      {view.ships.map((ship) => {
        const preview = previewByShip.get(ship.id);
        const selecionado = isSelected("ship", ship.id);
        const pose = poseDesenhada(ship);
        const cor = ownerFill(ship.owner);

        return (
          <g key={ship.id}>
            {/* Fantasma na posição em negociação: existe só enquanto o arraste
                durar e nunca é gravado. */}
            {preview ? (
              <ShipMarker
                position={{ x: preview.x, y: preview.y }}
                rotation={preview.rotation}
                length={ship.length}
                fill="none"
                stroke={cor}
                dashed
              />
            ) : null}

            <g
              className="ship"
              onPointerDown={(event) =>
                beginDrag(event, { kind: "ship", id: ship.id }, { x: ship.x, y: ship.y })
              }
              onPointerMove={handleDragMove}
              onPointerUp={handleDragEnd}
              onPointerCancel={handleDragEnd}
            >
              <ShipMarker
                position={pose.position}
                rotation={pose.rotation}
                length={ship.length}
                fill={cor}
                stroke={selecionado ? "#e6edf3" : "transparent"}
                opacity={preview ? 0.35 : 1}
              />
            </g>
          </g>
        );
      })}

      {view.annotations.map((annotation) => {
        const preview = previewByElement.get(annotation.id);
        const x = preview?.x ?? annotation.x;
        const y = preview?.y ?? annotation.y;
        const selecionada = isSelected("annotation", annotation.id);
        const largura = Math.max(1.2, annotation.text.length * 0.42 + 0.5);

        return (
          <g
            key={annotation.id}
            className="annotation"
            onPointerDown={(event) =>
              beginDrag(
                event,
                { kind: "annotation", id: annotation.id },
                { x: annotation.x, y: annotation.y },
              )
            }
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
          >
            <rect
              x={x - largura / 2}
              y={y - 0.42}
              width={largura}
              height={0.84}
              rx={0.14}
              fill="#0f1720"
              fillOpacity={0.72}
              stroke={selecionada ? "#e6edf3" : "transparent"}
              strokeWidth={0.06}
            />
            <text
              x={x}
              y={y}
              textAnchor="middle"
              dominantBaseline="central"
              fill={TONE_FILL[annotation.tone]}
              fontSize={0.62}
              fontWeight={600}
            >
              {annotation.text}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Marcador do navio em galhardete, como no jogo: uma cunha com a ponta na proa.
 *
 * A forma é desenhada em torno da origem e depois transladada e rotacionada, o
 * que mantém a geometria legível e o giro correto em torno do centro do navio.
 */
function ShipMarker({
  position,
  rotation,
  length,
  fill,
  stroke,
  opacity = 1,
  dashed = false,
}: {
  position: Position;
  rotation: number;
  length: number;
  fill: string;
  stroke: string;
  opacity?: number;
  dashed?: boolean;
}) {
  const meio = length / 2;
  const largura = Math.max(0.45, length * 0.32);

  // Proa em (0, -meio) porque 0° aponta para o norte.
  const pontos = [
    `0,${-meio}`,
    `${largura},${meio * 0.55}`,
    `${largura * 0.45},${meio}`,
    `${-largura * 0.45},${meio}`,
    `${-largura},${meio * 0.55}`,
  ].join(" ");

  return (
    <polygon
      points={pontos}
      transform={`translate(${position.x} ${position.y}) rotate(${rotation})`}
      fill={fill}
      stroke={stroke}
      strokeWidth={0.09}
      strokeDasharray={dashed ? "0.25 0.2" : undefined}
      opacity={opacity}
    />
  );
}
