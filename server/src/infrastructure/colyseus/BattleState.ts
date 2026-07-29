import { ArraySchema, MapSchema, Schema, type } from "@colyseus/schema";

/**
 * Estado sincronizado da Room.
 *
 * Contém **duas categorias de dado que nunca devem se misturar**:
 *
 * - durável: tabuleiro, navios, rotas, playback. Tem contrapartida no snapshot.
 * - transitório: participantes, previews, seleção. Existe só aqui, é descartado
 *   com a sala e nunca é lido pelo mapper na direção do snapshot (RF-09).
 *
 * ATENÇÃO: os campos usam decorators `@type`, que instalam accessors no
 * prototype. Se a toolchain emitir os campos com semântica de `defineProperty`,
 * a sincronização para de funcionar **sem erro nenhum**. Ver
 * docs/adr/0005-stack-versoes-e-ids.md antes de mexer em tsconfig ou vitest.
 *
 * Coordenadas são planas (`x`/`y`) em vez de um `Schema` de posição aninhado:
 * menos classes no fio e menos alocação por patch, ao custo de o mapper fazer a
 * conversão.
 */

// ---------------------------------------------------------------------------
// Durável
// ---------------------------------------------------------------------------

export class ShipState extends Schema {
  @type("string") id = "";
  @type("string") kind = "destroyer";
  @type("string") name = "";
  @type("string") owner = "neutral";
  @type("number") x = 0;
  @type("number") y = 0;
  @type("number") rotation = 0;
  @type("number") length = 1;
}

export class WaypointState extends Schema {
  @type("string") id = "";
  @type("number") x = 0;
  @type("number") y = 0;
}

export class RouteState extends Schema {
  @type("string") id = "";
  @type("string") shipId = "";
  @type([WaypointState]) waypoints = new ArraySchema<WaypointState>();
}

/**
 * Área de conquista.
 *
 * Note que **só o estado inicial** vive aqui: `owner` é o dono no instante zero.
 * O dono corrente durante a execução é derivado no cliente a partir da rota mais
 * o tempo decorrido, sem trafegar nada. Ver
 * docs/adr/0006-conquista-derivada.md.
 */
export class CapState extends Schema {
  @type("string") id = "";
  @type("string") label = "A";
  @type("number") x = 0;
  @type("number") y = 0;
  @type("number") radius = 2;
  @type("string") owner = "neutral";
  @type("number") captureSeconds = 60;
}

/** Rótulo de texto livre no tabuleiro. */
export class AnnotationState extends Schema {
  @type("string") id = "";
  @type("string") text = "";
  @type("number") x = 0;
  @type("number") y = 0;
  @type("string") tone = "neutral";
}

// ---------------------------------------------------------------------------
// Transitório — sem contrapartida no snapshot
// ---------------------------------------------------------------------------

export class ParticipantState extends Schema {
  @type("string") sessionId = "";
  @type("string") nickname = "";
  @type("boolean") connected = true;
  /** Seleção atual. Local de cada participante, difundida para presença. */
  @type("string") selectedShipId = "";
}

/** Posição intermediária de um arraste em curso. Nunca persiste. */
export class PreviewState extends Schema {
  @type("string") shipId = "";
  @type("string") bySessionId = "";
  @type("number") x = 0;
  @type("number") y = 0;
  @type("number") rotation = 0;
}

/**
 * Arraste em curso de um CAP ou anotação.
 *
 * Separado de `PreviewState` porque não tem proa e a chave é o id do elemento,
 * qualquer que seja o tipo. Igualmente transitório.
 */
export class ElementPreviewState extends Schema {
  @type("string") elementId = "";
  @type("string") bySessionId = "";
  @type("number") x = 0;
  @type("number") y = 0;
}

// ---------------------------------------------------------------------------
// Raiz
// ---------------------------------------------------------------------------

export class BattleState extends Schema {
  /** Identidade durável. `roomId` não aparece no estado de propósito. */
  @type("string") battleId = "";
  @type("string") title = "";
  @type("string") status = "draft";

  @type("number") boardWidth = 20;
  @type("number") boardHeight = 20;

  @type("string") playbackMode = "editing";
  @type("number") playbackSpeed = 1;
  @type("number") routesVersion = 0;

  /**
   * Tempo decorrido de execução, avançado pelo servidor durante o playback.
   *
   * O cliente deriva a posição dos navios daqui em vez de comparar relógios: o
   * `startedAtServerMs` do snapshot está na escala do servidor, e um navegador
   * com relógio adiantado desenharia os navios à frente. Enviar o decorrido
   * pronto elimina a questão.
   */
  @type("number") playbackElapsedMs = 0;
  /** Duração total da travessia mais longa, para a barra de progresso. */
  @type("number") playbackDurationMs = 0;

  /**
   * Última versão gravada com sucesso. Permite ao cliente distinguir
   * "sincronizado" de "salvo", que são coisas diferentes nesta arquitetura.
   */
  @type("number") persistedVersion = 0;
  /** `true` enquanto o snapshot em memória estiver à frente do banco. */
  @type("boolean") dirty = false;

  /** `true` até o snapshot ser carregado; comandos são recusados antes disso. */
  @type("boolean") ready = false;

  @type({ map: ShipState }) ships = new MapSchema<ShipState>();
  @type({ map: RouteState }) routes = new MapSchema<RouteState>();
  @type({ map: CapState }) caps = new MapSchema<CapState>();
  @type({ map: AnnotationState }) annotations = new MapSchema<AnnotationState>();

  @type({ map: ParticipantState }) participants = new MapSchema<ParticipantState>();
  @type({ map: PreviewState }) previews = new MapSchema<PreviewState>();
  @type({ map: ElementPreviewState }) elementPreviews = new MapSchema<ElementPreviewState>();
}
