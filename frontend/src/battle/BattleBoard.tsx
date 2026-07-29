import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { BattleView, ShipView } from "./types.js";

/**
 * Tabuleiro em SVG.
 *
 * O arraste é implementado com eventos de ponteiro justamente para reproduzir a
 * semântica que a persistência exige: cada movimento emite um **preview**
 * transitório, e só ao soltar vai um **commit**. É o comportamento que o CT-08
 * verifica, e a razão de o snapshot não ser gravado 60 vezes por segundo.
 */

const OWNER_FILL: Record<string, string> = {
  blue: "#4aa8d8",
  red: "#f4746a",
  neutral: "#90a4b7",
};

export type BoardMode = "select" | "place" | "waypoint";

interface Props {
  view: BattleView;
  mode: BoardMode;
  selectedShipId: string | null;
  editable: boolean;
  onSelect(shipId: string | null): void;
  onPlace(position: { x: number; y: number }): void;
  onAddWaypoint(shipId: string, position: { x: number; y: number }): void;
  onPreview(shipId: string, position: { x: number; y: number }): void;
  onCommit(shipId: string, position: { x: number; y: number }): void;
}

interface DragState {
  shipId: string;
  pointerId: number;
  x: number;
  y: number;
}

export function BattleBoard({
  view,
  mode,
  selectedShipId,
  editable,
  onSelect,
  onPlace,
  onAddWaypoint,
  onPreview,
  onCommit,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const lastPreviewRef = useRef(0);

  const { width, height } = view.board;

  /** Converte coordenada de tela em coordenada lógica do tabuleiro. */
  function toBoard(event: { clientX: number; clientY: number }): { x: number; y: number } {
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

  function handleBoardClick(event: ReactPointerEvent<SVGRectElement>): void {
    if (!editable || dragRef.current) {
      return;
    }

    const position = toBoard(event);

    if (mode === "place") {
      onPlace(position);
      return;
    }

    if (mode === "waypoint" && selectedShipId) {
      onAddWaypoint(selectedShipId, position);
      return;
    }

    onSelect(null);
  }

  function handleShipPointerDown(event: ReactPointerEvent<SVGGElement>, ship: ShipView): void {
    event.stopPropagation();
    onSelect(ship.id);

    if (!editable || mode !== "select") {
      return;
    }

    dragRef.current = { shipId: ship.id, pointerId: event.pointerId, x: ship.x, y: ship.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: ReactPointerEvent<SVGGElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const position = toBoard(event);
    drag.x = position.x;
    drag.y = position.y;

    // Limita a taxa de previews: acima disso é banda gasta sem ganho visual, e o
    // servidor os difunde para todos os participantes.
    const agora = performance.now();
    if (agora - lastPreviewRef.current < 40) {
      return;
    }
    lastPreviewRef.current = agora;

    onPreview(drag.shipId, position);
  }

  function handlePointerUp(event: ReactPointerEvent<SVGGElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;

    // Um único commit encerra o arraste: é ele que torna a posição durável.
    onCommit(drag.shipId, { x: drag.x, y: drag.y });
  }

  const previewByShip = new Map(view.previews.map((preview) => [preview.shipId, preview]));

  return (
    <svg
      ref={svgRef}
      className="board"
      viewBox={`0 0 ${width} ${height}`}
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
        onPointerDown={handleBoardClick}
      />

      <g stroke="#1e2f3d" strokeWidth={0.03}>
        {Array.from({ length: width - 1 }, (_, index) => (
          <line key={`v${index}`} x1={index + 1} y1={0} x2={index + 1} y2={height} />
        ))}
        {Array.from({ length: height - 1 }, (_, index) => (
          <line key={`h${index}`} x1={0} y1={index + 1} x2={width} y2={index + 1} />
        ))}
      </g>

      {/* Rotas por baixo dos navios, para não esconderem o alvo do arraste. */}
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
            />
            {route.waypoints.map((waypoint) => (
              <circle key={waypoint.id} cx={waypoint.x} cy={waypoint.y} r={0.16} fill="#d29922" />
            ))}
          </g>
        );
      })}

      {view.ships.map((ship) => {
        const preview = previewByShip.get(ship.id);
        const selecionado = ship.id === selectedShipId;

        return (
          <g key={ship.id}>
            {/* Contorno tracejado na posição em negociação: existe só enquanto o
                arraste durar e nunca é gravado. */}
            {preview ? (
              <rect
                x={preview.x - ship.length / 2}
                y={preview.y - 0.4}
                width={ship.length}
                height={0.8}
                transform={`rotate(${preview.rotation} ${preview.x} ${preview.y})`}
                fill="none"
                stroke={OWNER_FILL[ship.owner] ?? OWNER_FILL.neutral}
                strokeWidth={0.08}
                strokeDasharray="0.25 0.2"
                opacity={0.9}
              />
            ) : null}

            <g
              className="ship"
              onPointerDown={(event) => handleShipPointerDown(event, ship)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              <rect
                x={ship.x - ship.length / 2}
                y={ship.y - 0.4}
                width={ship.length}
                height={0.8}
                rx={0.25}
                transform={`rotate(${ship.rotation} ${ship.x} ${ship.y})`}
                fill={OWNER_FILL[ship.owner] ?? OWNER_FILL.neutral}
                stroke={selecionado ? "#e6edf3" : "transparent"}
                strokeWidth={0.1}
                opacity={preview ? 0.35 : 1}
              />
            </g>
          </g>
        );
      })}
    </svg>
  );
}
