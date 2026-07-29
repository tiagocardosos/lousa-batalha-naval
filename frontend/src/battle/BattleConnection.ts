import {
  SERVER_MESSAGE,
  type ClientMessageName,
  type ClientPayload,
  type ServerPayload,
} from "@battle/shared";
import { Client, type Room } from "colyseus.js";
import { fetchBattle, joinBattle } from "../api/battles.js";
import { ApiRequestError } from "../api/client.js";
import { CONNECTION_STATE, type ConnectionState } from "./connectionState.js";
import { toBattleView, type BattleView, type RawBattleState } from "./types.js";

/**
 * Conexão com a batalha, incluindo recuperação.
 *
 * A regra que dá forma a esta classe: **a recuperação não pode depender apenas
 * do token de reconexão**. Quando o token falha ou a sala deixou de existir, o
 * cliente reentra pelo `battleId` da URL (RF-05). Ver
 * docs/specs/06-estados-do-frontend.md.
 */

export interface BattleHandlers {
  onState(view: BattleView): void;
  onConnectionState(state: ConnectionState, detail?: string): void;
  onPersistence(status: ServerPayload<"persistence.status">): void;
  onNotice(notice: ServerPayload<"notice">): void;
  onRejected(rejection: ServerPayload<"command.rejected">): void;
}

/**
 * O pathname importa: define tanto o caminho do WebSocket quanto o do
 * matchmaking HTTP usado por `reconnect()`. Casa com o bloco `/colyseus/` do
 * NGINX (ver infra/nginx.conf).
 *
 * O `battleId` entra no caminho para permitir que a borda roteie por ele quando
 * houver mais de uma réplica do servidor: o WebSocket precisa aterrissar no
 * processo dono da Room, e o `battleId` é a única informação estável para
 * decidir isso. Ver docs/adr/0008-escala-horizontal-por-sharding.md.
 *
 * Funciona igual com uma instância só: o transporte extrai `processId` e
 * `roomId` dos dois últimos segmentos do caminho, e o matchmaking casa a rota
 * por substring `/matchmake`. Segmentos antes disso são ignorados pelos dois.
 */
function buildEndpoint(battleId: string): string {
  const protocolo = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocolo}://${window.location.host}/colyseus/b/${battleId}`;
}

export class BattleConnection {
  private readonly client: Client;
  private room: Room<RawBattleState> | null = null;
  private reconnectionToken: string | null = null;
  private disposed = false;
  private nickname: string | undefined;

  constructor(
    private readonly battleId: string,
    private readonly handlers: BattleHandlers,
  ) {
    // Criado no corpo do construtor, e não como inicializador de campo: o
    // endpoint depende de `battleId`, e a ordem entre propriedades de parâmetro
    // e inicializadores de campo é sutil o bastante para não se apoiar nela.
    this.client = new Client(buildEndpoint(battleId));
  }

  async connect(nickname?: string): Promise<void> {
    this.nickname = nickname;
    await this.joinByBattleId(CONNECTION_STATE.validatingBattle);
  }

  /**
   * Caminho completo de entrada: valida a batalha, pede a reserva ao coordenador
   * e consome o assento. É também o caminho do fallback.
   */
  private async joinByBattleId(estadoInicial: ConnectionState): Promise<void> {
    if (this.disposed) {
      return;
    }

    try {
      this.handlers.onConnectionState(estadoInicial);
      await fetchBattle(this.battleId);

      if (this.disposed) return;
      this.handlers.onConnectionState(CONNECTION_STATE.creatingOrFindingRoom);
      const { reservation } = await joinBattle(this.battleId, this.nickname);

      if (this.disposed) return;
      this.handlers.onConnectionState(CONNECTION_STATE.connecting);
      const room = await this.client.consumeSeatReservation<RawBattleState>(
        reservation as Parameters<typeof this.client.consumeSeatReservation>[0],
      );

      // A sala pode ter acabado de ser criada e carregado o snapshot do banco:
      // até o primeiro patch chegar, o cenário ainda está a caminho (RF-06).
      this.handlers.onConnectionState(CONNECTION_STATE.restoringSnapshot);
      this.attach(room);
    } catch (error) {
      if (this.disposed) return;

      if (error instanceof ApiRequestError && error.code === "battle_not_found") {
        this.handlers.onConnectionState(CONNECTION_STATE.battleNotFound);
        return;
      }

      this.handlers.onConnectionState(
        CONNECTION_STATE.error,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private attach(room: Room<RawBattleState>): void {
    this.room = room;
    this.reconnectionToken = room.reconnectionToken;

    let recebeuEstado = false;

    room.onStateChange((state) => {
      this.handlers.onState(toBattleView(state));

      if (!recebeuEstado) {
        recebeuEstado = true;
        this.handlers.onConnectionState(CONNECTION_STATE.connected);
      }
    });

    room.onMessage(SERVER_MESSAGE.persistenceStatus, (payload) => {
      this.handlers.onPersistence(payload as ServerPayload<"persistence.status">);
    });

    room.onMessage(SERVER_MESSAGE.notice, (payload) => {
      this.handlers.onNotice(payload as ServerPayload<"notice">);
    });

    room.onMessage(SERVER_MESSAGE.commandRejected, (payload) => {
      this.handlers.onRejected(payload as ServerPayload<"command.rejected">);
    });

    room.onError((code, message) => {
      this.handlers.onConnectionState(
        CONNECTION_STATE.error,
        `erro da sala ${code}: ${message ?? "sem detalhe"}`,
      );
    });

    room.onLeave((code) => {
      this.room = null;

      if (this.disposed) {
        return;
      }

      // 1000 é fechamento normal iniciado pelo cliente.
      const intencional = code === 1000;
      if (intencional) {
        this.handlers.onConnectionState(CONNECTION_STATE.disconnected);
        return;
      }

      void this.recover();
    });
  }

  /**
   * Reconecta pelo token e, se falhar, reentra pelo `battleId`.
   *
   * O segundo caminho é o que faz a batalha sobreviver ao descarte da sala e ao
   * reinício do servidor: nesses casos o token perdeu o sentido, mas o cenário
   * está no PostgreSQL.
   */
  private async recover(): Promise<void> {
    const token = this.reconnectionToken;

    if (token) {
      this.handlers.onConnectionState(CONNECTION_STATE.reconnecting);
      try {
        const room = await this.client.reconnect<RawBattleState>(token);
        if (this.disposed) {
          void room.leave();
          return;
        }
        this.attach(room);
        this.handlers.onConnectionState(CONNECTION_STATE.connected);
        return;
      } catch {
        // Token expirado ou sala inexistente: segue para o fallback.
        this.reconnectionToken = null;
      }
    }

    await this.joinByBattleId(CONNECTION_STATE.rejoiningByBattleId);
  }

  /** Nova tentativa manual, para os estados retentáveis. */
  async retry(): Promise<void> {
    this.reconnectionToken = null;
    await this.joinByBattleId(CONNECTION_STATE.validatingBattle);
  }

  send<TName extends ClientMessageName>(name: TName, payload: ClientPayload<TName>): void {
    this.room?.send(name, payload);
  }

  get sessionId(): string | null {
    return this.room?.sessionId ?? null;
  }

  dispose(): void {
    this.disposed = true;
    const room = this.room;
    this.room = null;
    void room?.leave();
  }
}
