import {
  CLIENT_MESSAGE,
  clientPayloadSchemas,
  isPersistingMessage,
  isValidBattleId,
  NOTICE_CODE,
  REJECTION_CODE,
  SERVER_MESSAGE,
  type BattleSnapshot,
  type ClientMessageName,
  type ClientPayload,
  type ServerPayload,
} from "@battle/shared";
import { Client, Room } from "@colyseus/core";
import type { BattleRepository } from "../../application/BattleRepository.js";
import {
  PersistenceScheduler,
  type PersistenceStatus,
} from "../../application/PersistenceScheduler.js";
import { config } from "../../config.js";
import * as domain from "../../domain/battle.js";
import { logger, type Logger } from "../../logger.js";
import {
  BattleState,
  ElementPreviewState,
  ParticipantState,
  PreviewState,
} from "./BattleState.js";
import {
  applySnapshot,
  removeAnnotation,
  removeCap,
  removeShip,
  syncAnnotation,
  syncCap,
  syncPlayback,
  syncRoutesForShip,
  syncShip,
} from "./SnapshotMapper.js";

interface CreateOptions {
  battleId: string;
  nickname?: string;
}

/**
 * Passo do laço de simulação durante a execução.
 *
 * 100 ms é suficiente: o cliente interpola entre tiques, então a fluidez vem da
 * animação local e não da taxa de rede. Um passo menor só aumentaria o tráfego.
 */
const SIMULATION_TICK_MS = 100;

/**
 * Room autoritativa de uma batalha.
 *
 * Registrada com `filterBy(['battleId'])`, o que a torna localizável pelo
 * matchmaker e faz a criação concorrente ser serializada pelo próprio Colyseus.
 * Ver docs/adr/0003-uma-room-por-batalha.md.
 *
 * O snapshot em memória é a autoridade; `this.state` é a projeção sincronizada.
 * Todo comando passa pelo domínio puro, e só depois o estado é atualizado.
 */
export class BattleRoom extends Room<BattleState> {
  /** Uma sala por batalha; o limite existe apenas para conter abuso na PoC. */
  override maxClients = 30;

  /**
   * O descarte é controlado por temporizador próprio: o automático do Colyseus
   * não oferece a janela de tolerância do PRD 10.4 nem um ponto de gravação.
   */
  override autoDispose = false;

  private snapshot!: BattleSnapshot;
  private scheduler!: PersistenceScheduler;
  private log: Logger = logger;
  private idleTimer: NodeJS.Timeout | null = null;
  private closing = false;
  /** Distingue "pausada pelo usuário" de "pausada pela restauração" (PRD 13.2). */
  private restoredFromPlaying = false;

  /**
   * O Colyseus instancia a Room por conta própria (`new handler.klass()`), então
   * não há injeção por construtor. O repositório é fornecido uma vez no
   * bootstrap.
   */
  private static repository: BattleRepository | null = null;

  static useRepository(repository: BattleRepository): void {
    BattleRoom.repository = repository;
  }

  private static requireRepository(): BattleRepository {
    if (!BattleRoom.repository) {
      throw new Error("BattleRoom.useRepository() não foi chamado no bootstrap");
    }
    return BattleRoom.repository;
  }

  override async onCreate(options: CreateOptions): Promise<void> {
    const battleId = options?.battleId ?? "";

    // Passo 1: nunca confiar no que chega nas opções (RNF-07).
    if (!isValidBattleId(battleId)) {
      throw new Error(`battleId inválido ao criar a sala: ${battleId}`);
    }

    this.log = logger.child({ battleId, roomId: this.roomId });
    this.state = new BattleState();
    this.state.battleId = battleId;

    // Passo 2: carregar o registro. Falhar aqui aborta a criação de propósito —
    // uma sala vazia gravaria por cima de um cenário salvo.
    const startedAt = performance.now();
    const record = await BattleRoom.requireRepository().findById(battleId);
    if (!record) {
      throw new Error(`batalha inexistente ao criar a sala: ${battleId}`);
    }

    // Passo 3: restaurar, forçando pausa se estava em execução (PRD 13.2).
    const { snapshot, wasPlaying } = domain.pauseIfWasPlaying(record.snapshot);
    this.snapshot = snapshot;
    this.restoredFromPlaying = wasPlaying;

    this.state.title = record.title;
    this.state.status = record.status;
    this.state.persistedVersion = record.version;
    applySnapshot(this.state, this.snapshot);

    // Uma batalha restaurada volta pausada (PRD 13.2), então o laço de simulação
    // não é iniciado — mas o decorrido precisa estar no estado, senão os navios
    // apareceriam no início da rota em vez de onde a execução parou.
    this.refreshPlaybackDerived();

    this.log.info("snapshot.loaded", {
      version: record.version,
      durationMs: Math.round(performance.now() - startedAt),
      ships: this.snapshot.ships.length,
      waypoints: domain.totalWaypoints(this.snapshot),
      bytes: JSON.stringify(this.snapshot).length,
      wasPlaying,
    });

    this.scheduler = new PersistenceScheduler({
      battleId,
      repository: BattleRoom.requireRepository(),
      logger: this.log,
      debounceMs: config.PERSISTENCE_DEBOUNCE_MS,
      initialVersion: record.version,
      readSnapshot: () => this.snapshot,
      readStatus: () => domain.deriveStatus(this.snapshot),
      onStatusChange: (status) => this.publishPersistenceStatus(status),
    });

    // Passo 4: metadata para diagnóstico. É `async`; sem await, uma consulta
    // imediata não a veria. Nunca é o mecanismo de busca da sala.
    await this.setMetadata({ battleId, status: record.status });

    // Passo 5: handlers só agora.
    this.registerHandlers();

    // Passo 6: liberado para comandos.
    this.state.ready = true;

    if (wasPlaying) {
      // A pausa forçada já vale para quem entrar depois; o aviso é reenviado no
      // onJoin, porque neste ponto ainda não há ninguém conectado.
      this.scheduler.markDirty();
    }

    this.log.info("room.created", { version: record.version });
  }

  override onJoin(client: Client, options?: CreateOptions): void {
    const participant = new ParticipantState();
    participant.sessionId = client.sessionId;
    participant.nickname = options?.nickname?.trim() || `participante-${client.sessionId.slice(0, 4)}`;
    participant.connected = true;
    this.state.participants.set(client.sessionId, participant);

    this.cancelIdleTimer();

    this.log.info("client.joined", {
      sessionId: client.sessionId,
      participants: this.state.participants.size,
    });

    client.send(SERVER_MESSAGE.persistenceStatus, this.scheduler.status);

    // Só quem entra numa sala que restaurou uma execução interrompida vê o
    // aviso. Uma pausa feita pelo usuário não é assunto de quem chega depois.
    if (this.restoredFromPlaying) {
      const aviso: ServerPayload<"notice"> = {
        code: NOTICE_CODE.playbackPausedAfterRestore,
        message: "A execução foi pausada após a restauração do cenário",
        playbackMode: "paused",
      };
      client.send(SERVER_MESSAGE.notice, aviso);
    }
  }

  override async onLeave(client: Client, consented?: boolean): Promise<void> {
    const participant = this.state.participants.get(client.sessionId);
    if (participant) {
      participant.connected = false;
    }
    this.clearPreviewsOf(client.sessionId);

    this.log.info("client.left", { sessionId: client.sessionId, consented });

    if (!consented) {
      try {
        // Janela de reconexão: cobre o F5 rápido enquanto a sala vive (PRD 10.3).
        await this.allowReconnection(client, config.RECONNECTION_TIMEOUT_SECONDS);
        const retornou = this.state.participants.get(client.sessionId);
        if (retornou) {
          retornou.connected = true;
        }
        this.log.info("client.reconnected", { sessionId: client.sessionId });
        this.cancelIdleTimer();
        return;
      } catch {
        // Token expirou. O cliente cai no fallback por battleId (RF-05).
        this.log.info("client.reconnection_expired", { sessionId: client.sessionId });
      }
    }

    this.state.participants.delete(client.sessionId);
    this.scheduleIdleDisposeIfEmpty();
  }

  override async onDispose(): Promise<void> {
    // Sequência do PRD 12.3: bloquear, cancelar debounce, gravar, liberar.
    this.closing = true;
    this.cancelIdleTimer();

    const startedAt = performance.now();
    const eraSujo = this.scheduler?.status.dirty ?? false;

    await this.scheduler?.closeAndFlush("room.dispose");

    this.log.info("room.disposed", {
      dirty: eraSujo,
      version: this.scheduler?.status.lastSavedVersion,
      durationMs: Math.round(performance.now() - startedAt),
    });
  }

  // -------------------------------------------------------------------------
  // Comandos
  // -------------------------------------------------------------------------

  private registerHandlers(): void {
    this.handle(CLIENT_MESSAGE.shipCreate, (_client, payload) => {
      const result = domain.createShip(this.snapshot, payload);
      if (result.ok) {
        const criado = result.snapshot.ships.at(-1);
        this.snapshot = result.snapshot;
        if (criado) {
          syncShip(this.state, criado);
        }
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.shipDelete, (_client, payload) => {
      const result = domain.deleteShip(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        removeShip(this.state, payload.shipId);
        this.state.previews.delete(payload.shipId);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.shipMoveCommit, (_client, payload) => {
      const result = domain.commitShipMove(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        const movido = domain.findShip(result.snapshot, payload.shipId);
        if (movido) {
          syncShip(this.state, movido);
        }
        // O preview cumpriu o papel: a posição agora é durável.
        this.state.previews.delete(payload.shipId);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.waypointAdd, (_client, payload) => {
      const result = domain.addWaypoint(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncRoutesForShip(this.state, payload.shipId, result.snapshot);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.waypointUpdate, (_client, payload) => {
      const result = domain.updateWaypoint(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncRoutesForShip(this.state, payload.shipId, result.snapshot);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.waypointDelete, (_client, payload) => {
      const result = domain.deleteWaypoint(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncRoutesForShip(this.state, payload.shipId, result.snapshot);
      }
      return result;
    });

    // --- áreas de conquista ---

    this.handle(CLIENT_MESSAGE.capCreate, (_client, payload) => {
      const result = domain.createCap(this.snapshot, payload);
      if (result.ok) {
        const criado = result.snapshot.caps.at(-1);
        this.snapshot = result.snapshot;
        if (criado) {
          syncCap(this.state, criado);
        }
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.capMoveCommit, (_client, payload) => {
      const result = domain.commitCapMove(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        const movido = domain.findCap(result.snapshot, payload.capId);
        if (movido) {
          syncCap(this.state, movido);
        }
        this.state.elementPreviews.delete(payload.capId);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.capUpdate, (_client, payload) => {
      const result = domain.updateCap(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        const atualizado = domain.findCap(result.snapshot, payload.capId);
        if (atualizado) {
          syncCap(this.state, atualizado);
        }
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.capDelete, (_client, payload) => {
      const result = domain.deleteCap(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        removeCap(this.state, payload.capId);
      }
      return result;
    });

    // --- anotações ---

    this.handle(CLIENT_MESSAGE.annotationCreate, (_client, payload) => {
      const result = domain.createAnnotation(this.snapshot, payload);
      if (result.ok) {
        const criada = result.snapshot.annotations.at(-1);
        this.snapshot = result.snapshot;
        if (criada) {
          syncAnnotation(this.state, criada);
        }
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.annotationMoveCommit, (_client, payload) => {
      const result = domain.commitAnnotationMove(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        const movida = domain.findAnnotation(result.snapshot, payload.annotationId);
        if (movida) {
          syncAnnotation(this.state, movida);
        }
        this.state.elementPreviews.delete(payload.annotationId);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.annotationUpdate, (_client, payload) => {
      const result = domain.updateAnnotation(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        const atualizada = domain.findAnnotation(result.snapshot, payload.annotationId);
        if (atualizada) {
          syncAnnotation(this.state, atualizada);
        }
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.annotationDelete, (_client, payload) => {
      const result = domain.deleteAnnotation(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        removeAnnotation(this.state, payload.annotationId);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.boardResize, (_client, payload) => {
      const result = domain.resizeBoard(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        this.state.boardWidth = result.snapshot.board.width;
        this.state.boardHeight = result.snapshot.board.height;
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.routeClear, (_client, payload) => {
      const result = domain.clearRoute(this.snapshot, payload);
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncRoutesForShip(this.state, payload.shipId, result.snapshot);
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.playbackPlay, () => {
      const result = domain.startPlayback(this.snapshot, Date.now());
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncPlayback(this.state, result.snapshot);
        this.startSimulation();
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.playbackPause, () => {
      const result = domain.pausePlayback(this.snapshot, Date.now());
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncPlayback(this.state, result.snapshot);
        this.stopSimulation();
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.playbackReset, () => {
      const result = domain.resetPlayback(this.snapshot);
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncPlayback(this.state, result.snapshot);
        this.stopSimulation();
      }
      return result;
    });

    this.handle(CLIENT_MESSAGE.playbackSpeed, (_client, payload) => {
      const result = domain.setPlaybackSpeed(this.snapshot, payload, Date.now());
      if (result.ok) {
        this.snapshot = result.snapshot;
        syncPlayback(this.state, result.snapshot);
        // Velocidade nova encurta ou alonga a travessia; reiniciar o laço
        // recalcula a duração e o ponto de conclusão.
        if (this.state.playbackMode === "playing") {
          this.startSimulation();
        }
      }
      return result;
    });

    // --- transitórios: difundidos e descartados, nunca marcam sujo (RF-09) ---

    this.handle(CLIENT_MESSAGE.shipMovePreview, (client, payload) => {
      if (!this.state.ships.has(payload.shipId)) {
        return {
          ok: false as const,
          rejection: {
            code: REJECTION_CODE.unknownShip,
            message: `navio inexistente: ${payload.shipId}`,
          },
        };
      }

      const preview = this.state.previews.get(payload.shipId) ?? new PreviewState();
      preview.shipId = payload.shipId;
      preview.bySessionId = client.sessionId;
      preview.x = payload.position.x;
      preview.y = payload.position.y;
      preview.rotation = payload.rotation;
      this.state.previews.set(payload.shipId, preview);

      return { ok: true as const, snapshot: this.snapshot };
    });

    this.handle(CLIENT_MESSAGE.capMovePreview, (client, payload) =>
      this.previewElement(client, payload.capId, payload.position, () =>
        this.state.caps.has(payload.capId),
      ),
    );

    this.handle(CLIENT_MESSAGE.annotationMovePreview, (client, payload) =>
      this.previewElement(client, payload.annotationId, payload.position, () =>
        this.state.annotations.has(payload.annotationId),
      ),
    );

    this.handle(CLIENT_MESSAGE.selectionChange, (client, payload) => {
      const participant = this.state.participants.get(client.sessionId);
      if (participant) {
        participant.selectedShipId = payload.shipId ?? "";
      }
      return { ok: true as const, snapshot: this.snapshot };
    });

    this.handle(CLIENT_MESSAGE.cursorMove, () => ({
      ok: true as const,
      snapshot: this.snapshot,
    }));
  }

  /**
   * Arraste transitório de um CAP ou anotação.
   *
   * Difundido para os outros participantes e descartado; nunca marca o snapshot
   * como sujo. Mesma regra do preview de navio (RF-09).
   */
  private previewElement(
    client: Client,
    elementId: string,
    position: { x: number; y: number },
    exists: () => boolean,
  ): domain.CommandResult {
    if (!exists()) {
      return {
        ok: false as const,
        rejection: {
          code: REJECTION_CODE.unknownCap,
          message: `elemento inexistente: ${elementId}`,
        },
      };
    }

    const preview = this.state.elementPreviews.get(elementId) ?? new ElementPreviewState();
    preview.elementId = elementId;
    preview.bySessionId = client.sessionId;
    preview.x = position.x;
    preview.y = position.y;
    this.state.elementPreviews.set(elementId, preview);

    return { ok: true as const, snapshot: this.snapshot };
  }

  /**
   * Registra um handler com validação e persistência uniformes.
   *
   * Concentrar isso num lugar é o que garante três invariantes de uma vez:
   * nenhum payload entra sem passar por zod (RNF-07), nenhum comando é aceito
   * antes de o snapshot estar carregado, e apenas comandos persistentes marcam o
   * snapshot como sujo (RF-08).
   */
  private handle<TName extends ClientMessageName>(
    name: TName,
    apply: (client: Client, payload: ClientPayload<TName>) => domain.CommandResult,
  ): void {
    this.onMessage(name, (client, raw: unknown) => {
      if (!this.state.ready || this.closing) {
        this.reject(client, name, REJECTION_CODE.roomClosing, "a sala não está aceitando comandos");
        return;
      }

      const parsed = clientPayloadSchemas[name].safeParse(raw);
      if (!parsed.success) {
        this.reject(client, name, REJECTION_CODE.invalidPayload, parsed.error.issues[0]?.message ?? "payload inválido");
        return;
      }

      const result = apply(client, parsed.data as ClientPayload<TName>);

      if (!result.ok) {
        this.reject(client, name, result.rejection.code, result.rejection.message);
        return;
      }

      if (isPersistingMessage(name)) {
        this.state.status = domain.deriveStatus(this.snapshot);
        // Navios e rotas mudam a duração da travessia; manter os derivados em dia
        // num lugar só evita que cada handler tenha de lembrar disso.
        this.refreshPlaybackDerived();
        this.scheduler.markDirty();
      }
    });
  }

  private reject(
    client: Client,
    command: string,
    code: string,
    message: string,
  ): void {
    const payload: ServerPayload<"command.rejected"> = { command, code, message };
    client.send(SERVER_MESSAGE.commandRejected, payload);
    this.log.warn("command.rejected", { sessionId: client.sessionId, command, code, message });
  }

  // -------------------------------------------------------------------------
  // Execução
  // -------------------------------------------------------------------------

  /**
   * Avança o tempo de execução no estado sincronizado.
   *
   * O servidor é quem conta o tempo; o cliente apenas interpola posições a
   * partir de `playbackElapsedMs`. Isso mantém todos os participantes vendo a
   * mesma coisa e dispensa acerto de relógio no navegador.
   *
   * O tique **não** marca o snapshot como sujo: a posição durante a travessia é
   * derivada da rota e do tempo, não um dado durável (RF-08). Só a conclusão da
   * execução, que muda o modo, é persistida.
   */
  private startSimulation(): void {
    this.state.playbackDurationMs = Math.round(domain.playbackDurationMs(this.snapshot));

    this.setSimulationInterval(() => {
      const decorrido = domain.elapsedPlaybackMs(this.snapshot, Date.now());
      this.state.playbackElapsedMs = Math.round(decorrido);

      const duracao = this.state.playbackDurationMs;
      if (duracao > 0 && decorrido >= duracao) {
        const concluida = domain.finishPlayback(this.snapshot);
        if (concluida.ok) {
          this.snapshot = concluida.snapshot;
          syncPlayback(this.state, concluida.snapshot);
          this.state.playbackElapsedMs = duracao;
          this.state.status = domain.deriveStatus(this.snapshot);
          this.scheduler.markDirty();
          this.log.info("playback.finished", { durationMs: duracao });
        }
        this.stopSimulation();
      }
    }, SIMULATION_TICK_MS);
  }

  private stopSimulation(): void {
    this.setSimulationInterval(undefined);
    this.refreshPlaybackDerived();
  }

  /**
   * Recalcula os campos derivados do playback.
   *
   * Chamado após qualquer mudança em navios ou rotas: alterar o traçado altera a
   * duração da travessia, e uma barra de progresso com duração velha mostraria a
   * execução terminando cedo ou tarde.
   */
  private refreshPlaybackDerived(): void {
    this.state.playbackElapsedMs = Math.round(
      domain.elapsedPlaybackMs(this.snapshot, Date.now()),
    );
    this.state.playbackDurationMs = Math.round(domain.playbackDurationMs(this.snapshot));
  }

  // -------------------------------------------------------------------------
  // Persistência e ociosidade
  // -------------------------------------------------------------------------

  private publishPersistenceStatus(status: PersistenceStatus): void {
    this.state.dirty = status.dirty;
    this.state.persistedVersion = status.lastSavedVersion;
    this.broadcast(SERVER_MESSAGE.persistenceStatus, status);
  }

  /**
   * Janela de tolerância antes do descarte (PRD 10.4): o cenário fica disponível
   * para quem voltar logo, e a gravação final acontece no `onDispose`.
   */
  private scheduleIdleDisposeIfEmpty(): void {
    if (this.state.participants.size > 0 || this.idleTimer) {
      return;
    }

    this.log.info("room.idle_started", { ttlSeconds: config.ROOM_IDLE_TTL_SECONDS });

    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.state.participants.size === 0) {
        this.log.info("room.idle_expired");
        void this.disconnect();
      }
    }, config.ROOM_IDLE_TTL_SECONDS * 1_000);
  }

  private cancelIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /**
   * Limpa os arrastes em curso de um participante que saiu.
   *
   * Sem isso, um contorno tracejado ficaria congelado no tabuleiro dos outros
   * indefinidamente — um preview só faz sentido enquanto quem o iniciou está lá.
   */
  private clearPreviewsOf(sessionId: string): void {
    const navios: string[] = [];
    this.state.previews.forEach((preview, key) => {
      if (preview.bySessionId === sessionId) {
        navios.push(key);
      }
    });
    for (const key of navios) {
      this.state.previews.delete(key);
    }

    const elementos: string[] = [];
    this.state.elementPreviews.forEach((preview, key) => {
      if (preview.bySessionId === sessionId) {
        elementos.push(key);
      }
    });
    for (const key of elementos) {
      this.state.elementPreviews.delete(key);
    }
  }
}
