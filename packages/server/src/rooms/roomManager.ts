import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import type {
  AuthUser,
  ChainSetting,
  ClientWsMessage,
  DuelBoardState,
  DuelPrompt,
  FormatId,
  GameMode,
  MatchMode,
  RoomDetailState,
  RoomPlayerInfo,
  RoomStage,
  RoomSummary,
  RpsChoice,
  ServerWsMessage,
} from '@yugi/shared';
import { championService, getWeeklyKeyAndNextReset } from '../cards/championService.js';
import { formatRegistry, parseYdkContent } from '../cards/formatRegistry.js';
import { ROOT_DIR } from '../config/paths.js';
import { platformDb, STARTER_GOAT_DECK_RAW } from '../db/platformDb.js';
import { AuthoritativeDuelInstance } from '../engine/duelInstance.js';
import { BotPlayer } from '../engine/botPlayer.js';
import {
  analyzeDuelLogWithLlmAsync,
  buildAndSaveCompactDuelLog,
  chooseLlmResponse,
  clearLlmPlan,
  isLlmBotEnabled,
  isLlmDelegatedPrompt,
  recordAiFallbackTrace,
  recordHeuristicActionCompact,
  recordLlmInvalidResponse,
} from '../engine/llmBotDecider.js';
import { isWindbotAvailable, WindbotController } from '../engine/windbotBridge.js';
import { logError } from '../utils/errorLogger.js';

interface InternalPlayerSlot {
  userId: number;
  nickname: string;
  seat: 0 | 1;
  isBot?: boolean;
  botAi?: BotPlayer;
  windbot?: WindbotController | null;
  ready: boolean;
  connected: boolean;
  deckName?: string;
  originalDeck?: { main: number[]; extra: number[]; side: number[] };
  currentDeck?: { main: number[]; extra: number[]; side: number[] };
  matchWins: number;
  rpsChoice?: RpsChoice;
  sideSubmitted: boolean;
  chainSetting: ChainSetting;
  chainOverride?: ChainSetting | null;
  timeRemainingSec: number;
}

interface InternalRoom {
  id: string;
  name: string;
  hostUserId: number;
  format: FormatId;
  gameMode: GameMode;
  isMatchmaking?: boolean;
  wagerEscrowed?: boolean;
  wagerSettled?: boolean;
  wagerNetDeltaBySeat?: [number, number];
  wagerPotAwardedBySeat?: [number, number];
  mode: MatchMode;
  password?: string;
  stage: RoomStage;
  duelNumber: number;
  lastTurnCount?: number;
  players: [InternalPlayerSlot | null, InternalPlayerSlot | null];
  spectators: Map<number, string>; // userId -> nickname
  orderChooserSeat: 0 | 1;
  winnerSeat: 0 | 1 | null;
  winReason?: string;
  duel: AuthoritativeDuelInstance | null;
  lastFinalBoards?: { p0: DuelBoardState; p1: DuelBoardState; spec: DuelBoardState };
  botTimer?: ReturnType<typeof setTimeout> | null;
  hasHadHuman: boolean;
  emptyHumanTimer?: ReturnType<typeof setTimeout> | null;
  matchmakingCloseTimer?: ReturnType<typeof setTimeout> | null;
  createdAt: string;
}

interface ConnectedClient {
  ws: WebSocket;
  user: AuthUser;
  roomId: string | null;
}

interface MatchmakingTicket {
  userId: number;
  client: ConnectedClient;
  deckName: string;
  deck: { main: number[]; extra: number[]; side: number[] };
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TURN_TIME_SEC = 240;

function multisetKey(cards: number[]): string {
  return [...cards].sort((a, b) => a - b).join(',');
}

function collectYdkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectYdkFiles(full));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.ydk')) results.push(full);
  }
  return results;
}

const CHAMPION_STARTER_BOT_DUELS = 10;

function pickChampionBotDeck(humanUserId?: number): { name: string; main: number[]; extra: number[]; side: number[] } {
  const duelsPlayed = humanUserId ? (platformDb.getChampionProfile(humanUserId)?.duelsPlayed ?? 0) : 0;
  if (duelsPlayed < CHAMPION_STARTER_BOT_DUELS) {
    return championService.getRandomStarterDeckForBot() ?? loadRandomBotDeck('goat');
  }
  return loadRandomBotDeck('goat');
}

function loadRandomBotDeck(format: FormatId): { name: string; main: number[]; extra: number[]; side: number[] } {
  const decksRoot = path.join(ROOT_DIR, 'decks');
  const formatDir = path.join(decksRoot, format);
  const files = collectYdkFiles(fs.existsSync(formatDir) ? formatDir : decksRoot);

  const candidates: Array<{ name: string; main: number[]; extra: number[]; side: number[] }> = [];
  for (const file of files) {
    try {
      const parsed = parseYdkContent(fs.readFileSync(file, 'utf8'));
      const val = formatRegistry.validateAndNormalizeDeck(format, parsed);
      if (val.valid) {
        candidates.push({
          name: path.basename(file, '.ydk'),
          main: val.normalizedDeck.main,
          extra: val.normalizedDeck.extra,
          side: val.normalizedDeck.side,
        });
      }
    } catch {
      // Skip invalid file
    }
  }

  if (candidates.length > 0) {
    return candidates[crypto.randomInt(0, candidates.length)];
  }

  const fallback = formatRegistry.validateAndNormalizeDeck(format, STARTER_GOAT_DECK_RAW);
  return {
    name: STARTER_GOAT_DECK_RAW.name,
    main: fallback.normalizedDeck.main,
    extra: fallback.normalizedDeck.extra,
    side: fallback.normalizedDeck.side,
  };
}

export class RoomManager {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly clients = new Set<ConnectedClient>();
  private readonly matchmakingQueue = new Map<number, MatchmakingTicket>();
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  public matchmakingTimeoutMs = 10_000;

  startTimerLoop(): void {
    if (this.tickInterval) return;
    this.tickInterval = setInterval(() => {
      for (const room of this.rooms.values()) {
        if (room.stage !== 'dueling' || !room.duel || room.duel.ended) continue;
        const prompt = room.duel.currentPrompt;
        if (!prompt) continue;
        const activePlayer = room.players[prompt.player];
        if (!activePlayer) continue;
        activePlayer.timeRemainingSec = Math.max(0, activePlayer.timeRemainingSec - 1);
        const p0Sec = room.players[0]?.timeRemainingSec ?? DEFAULT_TURN_TIME_SEC;
        const p1Sec = room.players[1]?.timeRemainingSec ?? DEFAULT_TURN_TIME_SEC;
        this.broadcastToRoom(room, {
          type: 'timer_sync',
          times: [p0Sec, p1Sec],
          awaitingSeat: prompt.player,
        });
        if (activePlayer.timeRemainingSec === 0) {
          const otherSeat = (prompt.player === 0 ? 1 : 0) as 0 | 1;
          this.handleDuelEnded(room, otherSeat, 'timeout');
        }
      }
    }, 1000);
  }

  stopTimerLoop(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    for (const ticket of this.matchmakingQueue.values()) {
      clearTimeout(ticket.timer);
    }
    this.matchmakingQueue.clear();
    for (const room of this.rooms.values()) {
      this.clearRoomTimers(room);
    }
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  getMatchmakingQueueCount(): number {
    return this.matchmakingQueue.size;
  }

  private cancelMatchmakingForUser(userId: number, notifyClient = false): void {
    const ticket = this.matchmakingQueue.get(userId);
    if (!ticket) return;
    clearTimeout(ticket.timer);
    this.matchmakingQueue.delete(userId);
    if (notifyClient) {
      this.send(ticket.client.ws, { type: 'matchmaking_status', searching: false });
    }
  }

  private sendDuelPointsToUser(userId: number, duelPoints: number): void {
    for (const c of this.clients) {
      if (c.user.id === userId) {
        this.send(c.ws, { type: 'duel_points_sync', duelPoints });
      }
    }
  }

  private settleMatchmakingWager(room: InternalRoom, winner: 0 | 1 | 'draw' | null): void {
    if (!room.isMatchmaking || room.wagerSettled) return;
    room.wagerSettled = true;

    const potBySeat: [number, number] = [0, 0];
    const netBySeat: [number, number] = [0, 0];

    for (const s of [0, 1] as const) {
      const wins = room.players[s]?.matchWins ?? 0;
      if (wins > 0) {
        potBySeat[s] = wins;
        netBySeat[s] = wins;
      }
    }

    // If a player won by opponent forfeit/disconnect before any duel finished, grant 1 PD
    if ((winner === 0 || winner === 1) && potBySeat[winner] === 0) {
      potBySeat[winner] = 1;
      netBySeat[winner] = 1;
    }

    room.wagerPotAwardedBySeat = potBySeat;
    room.wagerNetDeltaBySeat = netBySeat;

    for (const s of [0, 1] as const) {
      const award = potBySeat[s];
      const p = room.players[s];
      if (award > 0 && p && !p.isBot) {
        try {
          const nextPts = platformDb.adjustChampionDuelPoints(p.userId, award);
          this.sendDuelPointsToUser(p.userId, nextPts);
        } catch (err) {
          logError('matchmaking-payout', err, { roomId: room.id, userId: p.userId, award });
        }
      }
    }
  }

  private launchMatchmakingRoom(ticketA: MatchmakingTicket, opponent: MatchmakingTicket | 'bot'): void {
    this.send(ticketA.client.ws, { type: 'matchmaking_status', searching: false });
    if (opponent !== 'bot') {
      this.send(opponent.client.ws, { type: 'matchmaking_status', searching: false });
    }

    const id = crypto.randomBytes(3).toString('hex').toUpperCase();
    const slot0: InternalPlayerSlot = {
      userId: ticketA.userId,
      nickname: ticketA.client.user.nickname,
      seat: 0,
      ready: true,
      connected: true,
      deckName: ticketA.deckName,
      originalDeck: structuredClone(ticketA.deck),
      currentDeck: structuredClone(ticketA.deck),
      matchWins: 0,
      sideSubmitted: false,
      chainSetting: 'auto',
      timeRemainingSec: DEFAULT_TURN_TIME_SEC,
    };

    let slot1: InternalPlayerSlot;
    if (opponent === 'bot') {
      const botDeck = pickChampionBotDeck(ticketA.userId);
      slot1 = {
        userId: -2,
        nickname: 'BOT Campeón',
        seat: 1,
        isBot: true,
        botAi: new BotPlayer(),
        ready: true,
        connected: true,
        deckName: botDeck.name,
        originalDeck: structuredClone({ main: botDeck.main, extra: botDeck.extra, side: botDeck.side }),
        currentDeck: structuredClone({ main: botDeck.main, extra: botDeck.extra, side: botDeck.side }),
        matchWins: 0,
        sideSubmitted: false,
        chainSetting: 'auto',
        timeRemainingSec: DEFAULT_TURN_TIME_SEC,
      };
    } else {
      slot1 = {
        userId: opponent.userId,
        nickname: opponent.client.user.nickname,
        seat: 1,
        ready: true,
        connected: true,
        deckName: opponent.deckName,
        originalDeck: structuredClone(opponent.deck),
        currentDeck: structuredClone(opponent.deck),
        matchWins: 0,
        sideSubmitted: false,
        chainSetting: 'auto',
        timeRemainingSec: DEFAULT_TURN_TIME_SEC,
      };
    }

    const room: InternalRoom = {
      id,
      name: `Matchmaking • ${slot0.nickname} vs ${slot1.nickname}`,
      hostUserId: ticketA.userId,
      format: 'goat',
      gameMode: 'champion',
      isMatchmaking: true,
      wagerEscrowed: false,
      wagerSettled: false,
      wagerNetDeltaBySeat: [0, 0],
      wagerPotAwardedBySeat: [0, 0],
      mode: 'match',
      stage: 'rps',
      duelNumber: 1,
      players: [slot0, slot1],
      spectators: new Map(),
      orderChooserSeat: 0,
      winnerSeat: null,
      duel: null,
      hasHadHuman: true,
      createdAt: new Date().toISOString(),
    };

    this.rooms.set(id, room);
    ticketA.client.roomId = id;
    if (opponent !== 'bot') {
      opponent.client.roomId = id;
    }

    this.autoSubmitBotRps(room);
    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
  }

  private hasSeatedHuman(room: InternalRoom): boolean {
    return room.players.some((p) => p !== null && !p.isBot);
  }

  private hasConnectedHuman(room: InternalRoom): boolean {
    return room.players.some((p) => p !== null && !p.isBot && p.connected) || room.spectators.size > 0;
  }

  private hasAnyHuman(room: InternalRoom): boolean {
    return this.hasSeatedHuman(room) || room.spectators.size > 0;
  }

  private clearRoomTimers(room: InternalRoom): void {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    if (room.emptyHumanTimer) {
      clearTimeout(room.emptyHumanTimer);
      room.emptyHumanTimer = null;
    }
    if (room.matchmakingCloseTimer) {
      clearTimeout(room.matchmakingCloseTimer);
      room.matchmakingCloseTimer = null;
    }
  }

  private destroyRoom(room: InternalRoom): void {
    if (room.isMatchmaking && !room.wagerSettled) {
      // Only award an un-settled matchmaking abandonment win to a connected human;
      // never gift a disconnect win to a bot.
      const connectedHumanSeat =
        room.players[0] && !room.players[0].isBot && room.players[0].connected
          ? 0
          : room.players[1] && !room.players[1].isBot && room.players[1].connected
            ? 1
            : 'draw';
      this.settleMatchmakingWager(room, connectedHumanSeat);
    }
    this.clearRoomTimers(room);
    this.disposeRoomWindbots(room);
    if (room.duel) {
      room.duel.destroy();
      room.duel = null;
    }
    this.rooms.delete(room.id);
    for (const c of this.clients) {
      if (c.roomId === room.id) {
        c.roomId = null;
        this.send(c.ws, { type: 'room_closed' });
      }
    }
    this.broadcastLobbyRooms();
  }

  private resetFinishedRoomToWaiting(room: InternalRoom): void {
    if (room.stage !== 'finished') return;
    room.stage = 'waiting';
    room.winnerSeat = null;
    room.winReason = undefined;
    room.lastFinalBoards = undefined;
    for (const p of room.players) {
      if (p) {
        p.matchWins = 0;
        p.rpsChoice = undefined;
        p.sideSubmitted = false;
      }
    }
  }

  private evaluateRoomLifecycle(room: InternalRoom, opts: { allowReconnectGrace?: boolean } = {}): boolean {
    if (!this.rooms.has(room.id)) return true;

    if (this.hasConnectedHuman(room)) {
      if (room.emptyHumanTimer) {
        clearTimeout(room.emptyHumanTimer);
        room.emptyHumanTimer = null;
      }
      if (room.stage === 'finished' && !this.hasSeatedHuman(room) && !room.spectators.has(room.hostUserId)) {
        this.destroyRoom(room);
        return true;
      }
      return false;
    }

    if (!room.hasHadHuman) {
      if (!room.emptyHumanTimer) {
        room.emptyHumanTimer = setTimeout(() => {
          room.emptyHumanTimer = null;
          if (!this.rooms.has(room.id)) return;
          if (!this.hasConnectedHuman(room)) {
            this.destroyRoom(room);
          }
        }, 30_000);
      }
      return false;
    }

    if (!opts.allowReconnectGrace || !this.hasAnyHuman(room)) {
      this.destroyRoom(room);
      return true;
    }

    if (!room.emptyHumanTimer) {
      const activeMatchStage =
        room.stage === 'dueling' ||
        room.stage === 'siding' ||
        room.stage === 'rps' ||
        room.stage === 'choose_order';
      const graceMs = activeMatchStage ? 120_000 : 10_000;
      room.emptyHumanTimer = setTimeout(() => {
        room.emptyHumanTimer = null;
        if (!this.rooms.has(room.id)) return;
        if (!this.hasConnectedHuman(room)) {
          this.destroyRoom(room);
        }
      }, graceMs);
    }
    this.broadcastLobbyRooms();
    return false;
  }

  private canManageRoomSetup(room: InternalRoom, userId: number): boolean {
    return userId === room.hostUserId || room.players.some((p) => p?.userId === userId);
  }

  listRoomSummaries(): RoomSummary[] {
    return Array.from(this.rooms.values())
      .filter((r) => r.stage !== 'finished' && (!r.hasHadHuman || this.hasConnectedHuman(r)))
      .map((r) => ({
      id: r.id,
      name: r.name,
      format: r.format,
      gameMode: r.gameMode,
      isMatchmaking: r.isMatchmaking,
      mode: r.mode,
      hasPassword: Boolean(r.password),
      stage: r.stage,
      players: r.players
        .filter((p): p is InternalPlayerSlot => p !== null)
        .map((p) => ({ nickname: p.nickname, seat: p.seat })),
      spectatorCount: r.spectators.size,
      createdAt: r.createdAt,
    }));
  }

  createRoom(
    host: AuthUser,
    params: { name?: string; format?: FormatId; mode?: MatchMode; password?: string; gameMode?: GameMode }
  ): RoomSummary {
    const gameMode: GameMode = params.gameMode === 'champion' ? 'champion' : 'standard';
    if (gameMode === 'champion' && !platformDb.getChampionProfile(host.id)) {
      throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
    }
    const id = crypto.randomBytes(3).toString('hex').toUpperCase();
    const format: FormatId = gameMode === 'champion' ? 'goat' : params.format || 'goat';
    formatRegistry.getFormat(format); // Validate format exists

    const room: InternalRoom = {
      id,
      name:
        (params.name ?? '').trim() ||
        (gameMode === 'champion' ? `Campeón ${host.nickname}` : `Sala ${host.nickname}`),
      hostUserId: host.id,
      format,
      gameMode,
      mode: params.mode || 'match',
      password: params.password?.trim() || undefined,
      stage: 'waiting',
      duelNumber: 0,
      players: [null, null],
      spectators: new Map(),
      orderChooserSeat: 0,
      winnerSeat: null,
      duel: null,
      hasHadHuman: false,
      createdAt: new Date().toISOString(),
    };

    this.rooms.set(id, room);
    this.evaluateRoomLifecycle(room);
    this.broadcastLobbyRooms();
    return this.listRoomSummaries().find((s) => s.id === id)!;
  }

  attachClient(ws: WebSocket, user: AuthUser): void {
    const client: ConnectedClient = { ws, user, roomId: null };
    this.clients.add(client);

    // Send initial lobby list
    this.send(ws, { type: 'lobby_rooms', rooms: this.listRoomSummaries() });

    // Auto-rejoin if user was already seated in an active room (seamless F5 reconnect!)
    for (const room of this.rooms.values()) {
      const existingPlayer = room.players.find((p) => p?.userId === user.id);
      if (existingPlayer) {
        existingPlayer.connected = true;
        room.hasHadHuman = true;
        if (room.emptyHumanTimer) {
          clearTimeout(room.emptyHumanTimer);
          room.emptyHumanTimer = null;
        }
        client.roomId = room.id;
        this.broadcastRoomState(room);
        this.broadcastLobbyRooms();
        break;
      }
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as ClientWsMessage;
        this.handleClientMessage(client, msg);
      } catch (err) {
        logError('ws-message', err, { userId: client.user.id, nickname: client.user.nickname, roomId: client.roomId });
        this.send(ws, {
          type: 'error',
          message: err instanceof Error ? err.message : 'Mensaje inválido.',
        });
      }
    });

    ws.on('close', () => {
      this.cancelMatchmakingForUser(user.id);
      this.clients.delete(client);
      if (client.roomId) {
        const room = this.rooms.get(client.roomId);
        if (room) {
          this.handleDisconnectFromRoom(room, user.id);
        }
      }
    });
  }

  private send(ws: WebSocket, msg: ServerWsMessage): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcastLobbyRooms(): void {
    const payload: ServerWsMessage = { type: 'lobby_rooms', rooms: this.listRoomSummaries() };
    for (const c of this.clients) {
      this.send(c.ws, payload);
    }
  }

  private broadcastToRoom(room: InternalRoom, msg: ServerWsMessage): void {
    for (const c of this.clients) {
      if (c.roomId === room.id) {
        this.send(c.ws, msg);
      }
    }
  }

  private broadcastRoomState(room: InternalRoom): void {
    for (const c of this.clients) {
      if (c.roomId !== room.id) continue;
      const seatIdx = room.players.findIndex((p) => p?.userId === c.user.id);
      const mySeat: 0 | 1 | 'spectator' = seatIdx === 0 ? 0 : seatIdx === 1 ? 1 : 'spectator';
      const detail = this.buildRoomDetailForViewer(room, mySeat);
      this.send(c.ws, { type: 'room_state', room: detail });
    }
  }

  private buildRoomDetailForViewer(room: InternalRoom, viewer: 0 | 1 | 'spectator'): RoomDetailState {
    const mapPlayer = (p: InternalPlayerSlot | null): RoomPlayerInfo | null => {
      if (!p) return null;
      return {
        userId: p.userId,
        nickname: p.nickname,
        seat: p.seat,
        isBot: p.isBot,
        ready: p.ready,
        connected: p.connected,
        deckName: p.seat === viewer ? p.deckName : undefined,
        matchWins: p.matchWins,
        sideSubmitted: p.sideSubmitted,
        rpsSubmitted: Boolean(p.rpsChoice),
        chainSetting: p.chainSetting,
        timeRemainingSec: p.timeRemainingSec,
      };
    };

    const myPlayer = viewer !== 'spectator' ? room.players[viewer] : null;
    const rawPrompt = room.duel?.currentPrompt ?? null;

    return {
      id: room.id,
      name: room.name,
      hostUserId: room.hostUserId,
      format: room.format,
      gameMode: room.gameMode,
      isMatchmaking: room.isMatchmaking,
      wagerPoints: room.isMatchmaking ? 1 : undefined,
      wagerOutcome:
        room.isMatchmaking && room.wagerSettled && (viewer === 0 || viewer === 1)
          ? {
              potAwarded: room.wagerPotAwardedBySeat?.[viewer] ?? 0,
              myNetDelta: room.wagerNetDeltaBySeat?.[viewer] ?? 0,
              duelPointsAfter:
                myPlayer && !myPlayer.isBot
                  ? platformDb.getChampionProfile(myPlayer.userId)?.duelPoints
                  : undefined,
            }
          : undefined,
      mode: room.mode,
      hasPassword: Boolean(room.password),
      stage: room.stage,
      duelNumber: room.duelNumber,
      players: [mapPlayer(room.players[0]), mapPlayer(room.players[1])],
      spectators: Array.from(room.spectators.values()),
      orderChooserSeat: room.orderChooserSeat,
      winnerSeat: room.winnerSeat,
      winReason: room.winReason,
      mySeat: viewer,
      myCurrentDeck: myPlayer?.currentDeck,
      board: room.duel
        ? room.duel.buildBoardViewForViewer(viewer)
        : room.lastFinalBoards
          ? viewer === 0
            ? room.lastFinalBoards.p0
            : viewer === 1
              ? room.lastFinalBoards.p1
              : room.lastFinalBoards.spec
          : undefined,
      pendingPrompt: rawPrompt && rawPrompt.player === viewer ? rawPrompt : null,
      awaitingSeat: rawPrompt ? rawPrompt.player : null,
    };
  }

  private handleClientMessage(client: ConnectedClient, msg: ClientWsMessage): void {
    switch (msg.type) {
      case 'join_room': {
        this.cancelMatchmakingForUser(client.user.id, true);
        const room = this.rooms.get(msg.roomId.toUpperCase());
        if (!room) {
          this.send(client.ws, { type: 'error', message: 'La sala no existe o ya cerró.' });
          return;
        }
        if (msg.expectedGameMode && msg.expectedGameMode !== room.gameMode) {
          this.send(client.ws, {
            type: 'error',
            message:
              room.gameMode === 'champion'
                ? 'Esta sala pertenece al modo "Camino del Campeón". Entra desde Camino del Campeón para unirte.'
                : 'Esta sala pertenece al Modo Libre. Sal de Camino del Campeón para unirte.',
          });
          return;
        }
        if (room.gameMode === 'champion' && !msg.asSpectator && !platformDb.getChampionProfile(client.user.id)) {
          this.send(client.ws, {
            type: 'error',
            message: 'Debes elegir primero tu mazo inicial en Camino del Campeón para enfrentar jugadores de este modo.',
          });
          return;
        }
        // Check if already seated
        const existing = room.players.find((p) => p?.userId === client.user.id);
        if (existing) {
          existing.connected = true;
          room.hasHadHuman = true;
          if (room.emptyHumanTimer) {
            clearTimeout(room.emptyHumanTimer);
            room.emptyHumanTimer = null;
          }
          client.roomId = room.id;
          this.broadcastRoomState(room);
          this.broadcastLobbyRooms();
          return;
        }

        if (room.password && room.password !== (msg.password ?? '').trim()) {
          this.send(client.ws, { type: 'error', message: 'Contraseña de sala incorrecta.' });
          return;
        }

        if (client.roomId && client.roomId !== room.id) {
          const prev = this.rooms.get(client.roomId);
          if (prev) this.removeUserFromRoom(prev, client.user.id);
        }

        if (!msg.asSpectator && room.stage === 'waiting' && (!room.players[0] || !room.players[1])) {
          const seat: 0 | 1 = !room.players[0] ? 0 : 1;
          room.players[seat] = {
            userId: client.user.id,
            nickname: client.user.nickname,
            seat,
            ready: false,
            connected: true,
            matchWins: 0,
            sideSubmitted: false,
            chainSetting: 'auto',
            timeRemainingSec: DEFAULT_TURN_TIME_SEC,
          };
        } else {
          room.spectators.set(client.user.id, client.user.nickname);
        }

        room.hasHadHuman = true;
        if (room.emptyHumanTimer) {
          clearTimeout(room.emptyHumanTimer);
          room.emptyHumanTimer = null;
        }
        client.roomId = room.id;
        this.broadcastRoomState(room);
        this.broadcastLobbyRooms();
        break;
      }

      case 'leave_room': {
        if (!client.roomId) return;
        const room = this.rooms.get(client.roomId);
        client.roomId = null;
        if (room) {
          this.removeUserFromRoom(room, client.user.id);
        }
        this.send(client.ws, { type: 'lobby_rooms', rooms: this.listRoomSummaries() });
        break;
      }

      case 'set_spectator': {
        const room = this.getActiveRoom(client);
        if (!room || (room.stage !== 'waiting' && room.stage !== 'finished')) return;

        if (msg.asSpectator) {
          const seatIdx = room.players.findIndex((p) => p?.userId === client.user.id);
          if (seatIdx === 0 || seatIdx === 1) {
            room.players[seatIdx] = null;
            room.spectators.set(client.user.id, client.user.nickname);
            this.resetFinishedRoomToWaiting(room);
            this.broadcastRoomState(room);
            this.broadcastLobbyRooms();
          }
        } else {
          if (room.gameMode === 'champion' && !platformDb.getChampionProfile(client.user.id)) {
            this.send(client.ws, {
              type: 'error',
              message: 'Debes elegir primero tu mazo inicial en Camino del Campeón para ocupar asiento.',
            });
            return;
          }
          if (room.players.some((p) => p?.userId === client.user.id)) return;
          const seat: 0 | 1 | null =
            msg.seat !== undefined && !room.players[msg.seat]
              ? msg.seat
              : !room.players[0]
                ? 0
                : !room.players[1]
                  ? 1
                  : null;
          if (seat === null) {
            this.send(client.ws, { type: 'error', message: 'La sala ya tiene 2 jugadores.' });
            return;
          }
          room.spectators.delete(client.user.id);
          this.resetFinishedRoomToWaiting(room);
          room.players[seat] = {
            userId: client.user.id,
            nickname: client.user.nickname,
            seat,
            ready: false,
            connected: true,
            matchWins: 0,
            sideSubmitted: false,
            chainSetting: 'auto',
            timeRemainingSec: DEFAULT_TURN_TIME_SEC,
          };
          this.broadcastRoomState(room);
          this.broadcastLobbyRooms();
        }
        break;
      }

      case 'add_bot': {
        const room = this.getActiveRoom(client);
        if (!room || (room.stage !== 'waiting' && room.stage !== 'finished')) return;
        if (!this.canManageRoomSetup(room, client.user.id)) {
          this.send(client.ws, { type: 'error', message: 'Solo los jugadores o el creador de la sala pueden añadir bots.' });
          return;
        }
        const emptySeat: 0 | 1 | null =
          msg.seat !== undefined && !room.players[msg.seat]
            ? msg.seat
            : !room.players[0]
              ? 0
              : !room.players[1]
                ? 1
                : null;
        if (emptySeat === null) {
          this.send(client.ws, { type: 'error', message: 'La sala ya tiene 2 jugadores.' });
          return;
        }
        this.resetFinishedRoomToWaiting(room);
        const other = room.players[emptySeat === 0 ? 1 : 0];
        const botNickname = other?.isBot && other.nickname === 'BOT' ? 'BOT 2' : 'BOT';
        const humanUserId = other && !other.isBot ? other.userId : client.user.id;
        const botDeck =
          room.gameMode === 'champion'
            ? pickChampionBotDeck(humanUserId)
            : loadRandomBotDeck(room.format);
        room.players[emptySeat] = {
          userId: -(emptySeat + 1),
          nickname: botNickname,
          seat: emptySeat,
          isBot: true,
          botAi: new BotPlayer(),
          ready: true,
          connected: true,
          deckName: botDeck.name,
          originalDeck: structuredClone({ main: botDeck.main, extra: botDeck.extra, side: botDeck.side }),
          currentDeck: structuredClone({ main: botDeck.main, extra: botDeck.extra, side: botDeck.side }),
          matchWins: 0,
          sideSubmitted: false,
          chainSetting: 'auto',
          timeRemainingSec: DEFAULT_TURN_TIME_SEC,
        };
        this.broadcastRoomState(room);
        this.broadcastLobbyRooms();
        break;
      }

      case 'remove_bot': {
        const room = this.getActiveRoom(client);
        if (!room || (room.stage !== 'waiting' && room.stage !== 'finished')) return;
        if (!this.canManageRoomSetup(room, client.user.id)) return;
        if (room.players[msg.seat]?.isBot) {
          room.players[msg.seat]?.windbot?.dispose();
          room.players[msg.seat] = null;
          this.resetFinishedRoomToWaiting(room);
          this.broadcastRoomState(room);
          this.broadcastLobbyRooms();
        }
        break;
      }

      case 'select_deck': {
        const room = this.getActiveRoom(client);
        if (!room || (room.stage !== 'waiting' && room.stage !== 'finished')) return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player) return;

        const validation =
          room.gameMode === 'champion'
            ? championService.validateChampionDeck(client.user.id, msg.deck)
            : formatRegistry.validateAndNormalizeDeck(room.format, msg.deck);
        if (!validation.valid) {
          this.send(client.ws, {
            type: 'error',
            message:
              room.gameMode === 'champion'
                ? `Mazo inválido en Camino del Campeón: ${validation.errors[0]}`
                : `Mazo inválido para ${room.format.toUpperCase()}: ${validation.errors[0]}`,
          });
          return;
        }

        this.resetFinishedRoomToWaiting(room);
        player.deckName = msg.deck.name;
        player.originalDeck = structuredClone(validation.normalizedDeck);
        player.currentDeck = structuredClone(validation.normalizedDeck);
        player.ready = true;
        this.broadcastRoomState(room);
        break;
      }

      case 'set_ready': {
        const room = this.getActiveRoom(client);
        if (!room || (room.stage !== 'waiting' && room.stage !== 'finished')) return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player) return;
        if (msg.ready && !player.currentDeck) {
          this.send(client.ws, { type: 'error', message: 'Selecciona primero un mazo válido.' });
          return;
        }
        this.resetFinishedRoomToWaiting(room);
        player.ready = msg.ready;
        this.broadcastRoomState(room);
        break;
      }

      case 'start_match': {
        const room = this.getActiveRoom(client);
        if (!room || (room.stage !== 'waiting' && room.stage !== 'finished')) return;
        if (room.isMatchmaking) {
          this.send(client.ws, {
            type: 'error',
            message: 'Las partidas de Matchmaking son a duelo único. Sal al menú para buscar una nueva partida.',
          });
          return;
        }
        if (!this.canManageRoomSetup(room, client.user.id)) {
          this.send(client.ws, { type: 'error', message: 'Solo los jugadores o el creador de la sala pueden iniciar la partida.' });
          return;
        }
        const [p0, p1] = room.players;
        if (!p0 || !p1 || !p0.ready || !p1.ready || !p0.currentDeck || !p1.currentDeck) {
          this.send(client.ws, { type: 'error', message: 'Ambos jugadores deben elegir mazo y estar listos.' });
          return;
        }
        p0.matchWins = 0;
        p1.matchWins = 0;
        p0.rpsChoice = undefined;
        p1.rpsChoice = undefined;
        room.duelNumber = 1;
        room.winnerSeat = null;
        room.winReason = undefined;
        room.lastFinalBoards = undefined;
        room.stage = 'rps';
        this.autoSubmitBotRps(room);
        if (this.resolveRpsIfReady(room)) {
          break;
        }
        this.broadcastRoomState(room);
        this.broadcastLobbyRooms();
        break;
      }

      case 'rps_choice': {
        const room = this.getActiveRoom(client);
        if (!room || room.stage !== 'rps') return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player) return;
        player.rpsChoice = msg.choice;

        if (this.resolveRpsIfReady(room)) {
          break;
        }
        this.broadcastRoomState(room);
        break;
      }

      case 'choose_turn_order': {
        const room = this.getActiveRoom(client);
        if (!room || room.stage !== 'choose_order') return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player || player.seat !== room.orderChooserSeat) return;

        const firstSeat: 0 | 1 = msg.goFirst ? player.seat : ((player.seat === 0 ? 1 : 0) as 0 | 1);
        this.launchDuel(room, firstSeat);
        break;
      }

      case 'set_chain_setting': {
        const room = this.getActiveRoom(client);
        if (!room) return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player) return;
        player.chainSetting = msg.setting;
        this.broadcastRoomState(room);
        break;
      }

      case 'set_chain_override': {
        const room = this.getActiveRoom(client);
        if (!room) return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player) return;
        player.chainOverride = msg.setting;
        break;
      }

      case 'duel_response': {
        const room = this.getActiveRoom(client);
        if (!room || room.stage !== 'dueling' || !room.duel) return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player) return;

        const settings: [ChainSetting, ChainSetting] = [
          room.players[0]?.chainOverride ?? room.players[0]?.chainSetting ?? 'auto',
          room.players[1]?.chainOverride ?? room.players[1]?.chainSetting ?? 'auto',
        ];
        const res = room.duel.submitResponse(player.seat, msg.response, settings);
        if (!res.accepted) {
          logError('duel-response-rejected', res.error || 'Jugada rechazada.', {
            roomId: room.id,
            seat: player.seat,
            responseType: msg.response.type,
          });
          this.send(client.ws, { type: 'error', message: res.error || 'Jugada rechazada.' });
          this.broadcastRoomState(room);
          return;
        }

        // +5s per accepted play, capped at the default turn time
        player.timeRemainingSec = Math.min(DEFAULT_TURN_TIME_SEC, player.timeRemainingSec + 5);
        this.syncTurnTimerReset(room);

        if (room.duel.ended) {
          this.handleDuelEnded(room, room.duel.winnerSeat ?? 'draw', room.duel.winReason);
        } else {
          this.runBotDuelTurns(room);
          if (room.duel && room.duel.ended) {
            this.handleDuelEnded(room, room.duel.winnerSeat ?? 'draw', room.duel.winReason);
          } else {
            this.broadcastRoomState(room);
          }
        }
        break;
      }

      case 'surrender': {
        const room = this.getActiveRoom(client);
        if (!room || room.stage !== 'dueling' || !room.duel) return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player || player.isBot) return;
        const winnerSeat = (player.seat === 0 ? 1 : 0) as 0 | 1;
        room.duel.forceWin(winnerSeat, 'surrender');
        this.handleDuelEnded(room, winnerSeat, 'surrender');
        break;
      }

      case 'submit_side_deck': {
        const room = this.getActiveRoom(client);
        if (!room || room.stage !== 'siding') return;
        const player = room.players.find((p) => p?.userId === client.user.id);
        if (!player || !player.originalDeck) return;

        const orig = player.originalDeck;
        const cand = msg.deck;
        if (
          cand.main.length !== orig.main.length ||
          cand.extra.length !== orig.extra.length ||
          cand.side.length !== orig.side.length
        ) {
          this.send(client.ws, {
            type: 'error',
            message: `El Side Deck debe mantener exactamente ${orig.main.length} en Main, ${orig.extra.length} en Extra y ${orig.side.length} en Side.`,
          });
          return;
        }

        // Verify exact card pool preservation across Main + Extra + Side
        const origPool = multisetKey([...orig.main, ...orig.extra, ...orig.side]);
        const normalizedCand =
          room.gameMode === 'champion'
            ? championService.validateChampionDeck(client.user.id, cand)
            : formatRegistry.validateAndNormalizeDeck(room.format, cand);
        if (!normalizedCand.valid) {
          this.send(client.ws, { type: 'error', message: normalizedCand.errors[0] });
          return;
        }
        const candPool = multisetKey([
          ...normalizedCand.normalizedDeck.main,
          ...normalizedCand.normalizedDeck.extra,
          ...normalizedCand.normalizedDeck.side,
        ]);
        if (origPool !== candPool) {
          this.send(client.ws, {
            type: 'error',
            message: 'Solo puedes intercambiar cartas entre tu Main/Extra y tu Side Deck registrado.',
          });
          return;
        }

        player.currentDeck = structuredClone(normalizedCand.normalizedDeck);
        player.sideSubmitted = true;

        const [p0, p1] = room.players;
        if (p0?.sideSubmitted && p1?.sideSubmitted) {
          room.duelNumber += 1;
          room.stage = 'choose_order';
          if (room.players[room.orderChooserSeat]?.isBot) {
            this.launchDuel(room, crypto.randomInt(0, 2) as 0 | 1);
            return;
          }
        }
        this.broadcastRoomState(room);
        break;
      }

      case 'join_matchmaking': {
        if (client.roomId && this.rooms.has(client.roomId)) {
          this.send(client.ws, { type: 'error', message: 'Ya te encuentras dentro de una sala activa.' });
          return;
        }
        const profile = platformDb.getChampionProfile(client.user.id);
        if (!profile) {
          this.send(client.ws, {
            type: 'error',
            message: 'Primero debes elegir tu mazo inicial en Camino del Campeón.',
          });
          return;
        }

        const validation = championService.validateChampionDeck(client.user.id, msg.deck);
        if (!validation.valid) {
          this.send(client.ws, {
            type: 'error',
            message: `Mazo inválido para Matchmaking: ${validation.errors[0]}`,
          });
          return;
        }

        this.cancelMatchmakingForUser(client.user.id);

        // Check if another human player is already waiting in the queue
        let waitingOpponent: MatchmakingTicket | null = null;
        for (const [otherId, candidate] of this.matchmakingQueue.entries()) {
          if (otherId === client.user.id) continue;
          if (candidate.client.ws.readyState !== 1 || candidate.client.roomId) {
            clearTimeout(candidate.timer);
            this.matchmakingQueue.delete(otherId);
            continue;
          }
          waitingOpponent = candidate;
          break;
        }

        if (waitingOpponent) {
          clearTimeout(waitingOpponent.timer);
          this.matchmakingQueue.delete(waitingOpponent.userId);
          const myTicket: MatchmakingTicket = {
            userId: client.user.id,
            client,
            deckName: msg.deck.name || 'Mazo del Campeón',
            deck: structuredClone(validation.normalizedDeck),
            timer: setTimeout(() => {}, 0),
          };
          clearTimeout(myTicket.timer);
          this.launchMatchmakingRoom(waitingOpponent, myTicket);
          break;
        }

        const timeoutMs = this.matchmakingTimeoutMs;
        const timer = setTimeout(() => {
          const current = this.matchmakingQueue.get(client.user.id);
          if (!current) return;
          this.matchmakingQueue.delete(client.user.id);
          if (current.client.ws.readyState !== 1 || current.client.roomId) return;
          this.launchMatchmakingRoom(current, 'bot');
        }, timeoutMs);

        this.matchmakingQueue.set(client.user.id, {
          userId: client.user.id,
          client,
          deckName: msg.deck.name || 'Mazo del Campeón',
          deck: structuredClone(validation.normalizedDeck),
          timer,
        });

        this.send(client.ws, {
          type: 'matchmaking_status',
          searching: true,
          timeoutSec: Math.ceil(timeoutMs / 1000),
        });
        break;
      }

      case 'cancel_matchmaking': {
        this.cancelMatchmakingForUser(client.user.id, true);
        break;
      }

      case 'chat': {
        const room = this.getActiveRoom(client);
        if (!room) return;
        const text = msg.text.trim().slice(0, 300);
        if (!text) return;
        this.broadcastToRoom(room, {
          type: 'chat_message',
          sender: client.user.nickname,
          text,
          timestamp: Date.now(),
        });
        break;
      }
    }
  }

  private launchDuel(room: InternalRoom, firstPlayerSeat: 0 | 1): void {
    const [p0, p1] = room.players;
    if (!p0?.currentDeck || !p1?.currentDeck) return;

    if (room.duel) {
      if (room.botTimer) {
        clearTimeout(room.botTimer);
        room.botTimer = null;
      }
      room.duel.destroy();
      room.duel = null;
    }

    p0.timeRemainingSec = DEFAULT_TURN_TIME_SEC;
    p1.timeRemainingSec = DEFAULT_TURN_TIME_SEC;
    p0.sideSubmitted = false;
    p1.sideSubmitted = false;

    room.duel = new AuthoritativeDuelInstance({
      format: room.format,
      firstPlayerSeat,
      players: [
        { seat: 0, nickname: p0.nickname, deck: { main: p0.currentDeck.main, extra: p0.currentDeck.extra } },
        { seat: 1, nickname: p1.nickname, deck: { main: p1.currentDeck.main, extra: p1.currentDeck.extra } },
      ],
    });

    this.disposeRoomWindbots(room);
    if (isWindbotAvailable()) {
      const fmt = formatRegistry.getFormat(room.format);
      for (const seat of [0, 1] as const) {
        const p = room.players[seat];
        const opp = room.players[seat === 0 ? 1 : 0];
        if (!p?.isBot || !p.currentDeck || !opp) continue;
        room.duel.enableRawCapture(seat);
        p.windbot = new WindbotController({
          engineIndex: room.duel.getEngineIndexForSeat(seat),
          nickname: p.nickname,
          opponentNickname: opp.nickname,
          deck: { main: p.currentDeck.main, extra: p.currentDeck.extra },
          duelFlags: fmt.duelFlags,
          startingLP: fmt.startingLP,
          startingDrawCount: fmt.startingDrawCount,
          drawCountPerTurn: fmt.drawCountPerTurn,
          label: `${room.id}-d${room.duelNumber}-s${seat}`,
        });
      }
    }

    room.stage = 'dueling';
    room.winReason = undefined;
    room.lastFinalBoards = undefined;
    room.lastTurnCount = 0;
    room.duel.advance([p0.chainOverride ?? p0.chainSetting, p1.chainOverride ?? p1.chainSetting]);
    this.syncTurnTimerReset(room);
    this.runBotDuelTurns(room);
    if (room.duel && room.duel.ended) {
      this.handleDuelEnded(room, room.duel.winnerSeat ?? 'draw', room.duel.winReason);
      return;
    }
    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
  }

  private handleDuelEnded(room: InternalRoom, winner: 0 | 1 | 'draw', reason: string): void {
    const [p0, p1] = room.players;
    if (!p0 || !p1) return;

    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    this.disposeRoomWindbots(room);

    // Capture the final post-lethal board & visual events per viewer BEFORE destroying duel instance
    // so clients always animate the winning blow / final LP drop before showing Victoria/Derrota!
    if (room.duel) {
      room.lastFinalBoards = {
        p0: room.duel.buildBoardViewForViewer(0),
        p1: room.duel.buildBoardViewForViewer(1),
        spec: room.duel.buildBoardViewForViewer('spectator'),
      };
      if (p0.isBot || p1.isBot) {
        const duelId = `${room.id}_d${room.duelNumber}`;
        const winnerText =
          winner === 0 ? p0.nickname : winner === 1 ? p1.nickname : 'Empate';
        const compact = buildAndSaveCompactDuelLog({
          duelId,
          p0Name: p0.nickname,
          p0Deck: p0.deckName || 'Deck0',
          p1Name: p1.nickname,
          p1Deck: p1.deckName || 'Deck1',
          winnerText,
          finalBoard: room.lastFinalBoards.spec,
          llmLabelPrefix: `${room.id}-d${room.duelNumber}`,
        });
        analyzeDuelLogWithLlmAsync(duelId, compact);
      }
    }

    if (winner === 0) p0.matchWins += 1;
    else if (winner === 1) p1.matchWins += 1;

    if (room.gameMode === 'champion') {
      for (const p of [p0, p1]) {
        if (!p.isBot) {
          try {
            platformDb.incrementChampionDuelsPlayed(p.userId);
          } catch (err) {
            logError('champion-duels-played', err, { roomId: room.id, userId: p.userId });
          }
        }
      }
    }

    const targetWins = room.mode === 'match' ? 2 : 1;

    if (p0.matchWins >= targetWins || p1.matchWins >= targetWins) {
      const matchWinnerSeat: 0 | 1 = p0.matchWins >= targetWins ? 0 : 1;
      room.winnerSeat = matchWinnerSeat;
      room.winReason = reason;
      room.stage = 'finished';
      if (room.duel) {
        room.duel.destroy();
        room.duel = null;
      }
      this.settleMatchmakingWager(room, matchWinnerSeat);
      if (room.gameMode === 'champion') {
        const winnerSlot = room.players[matchWinnerSeat];
        if (winnerSlot && !winnerSlot.isBot) {
          try {
            platformDb.recordChampionWeeklyWin(winnerSlot.userId, getWeeklyKeyAndNextReset().weekKey);
          } catch (err) {
            logError('champion-weekly-win', err, { roomId: room.id, userId: winnerSlot.userId });
          }
        }
      }
      // Reset decks back to original pre-side configuration for potential rematch; humans return to Not Ready
      if (p0.originalDeck) p0.currentDeck = structuredClone(p0.originalDeck);
      if (p1.originalDeck) p1.currentDeck = structuredClone(p1.originalDeck);
      p0.ready = Boolean(p0.isBot);
      p1.ready = Boolean(p1.isBot);
    } else if (winner === 'draw' && room.isMatchmaking) {
      room.winnerSeat = null;
      room.winReason = reason;
      room.stage = 'finished';
      if (room.duel) {
        room.duel.destroy();
        room.duel = null;
      }
      this.settleMatchmakingWager(room, 'draw');
      p0.ready = Boolean(p0.isBot);
      p1.ready = Boolean(p1.isBot);
    } else {
      // Match continues -> transition to Side Decking! Loser chooses turn order next game.
      room.winReason = reason;
      room.orderChooserSeat = winner === 0 ? 1 : winner === 1 ? 0 : room.orderChooserSeat;
      p0.sideSubmitted = Boolean(p0.isBot);
      p1.sideSubmitted = Boolean(p1.isBot);
      if (room.duel) {
        room.duel.destroy();
        room.duel = null;
      }
      room.stage = 'siding';
      if (p0.sideSubmitted && p1.sideSubmitted) {
        room.botTimer = setTimeout(() => {
          room.botTimer = null;
          if (!this.rooms.has(room.id) || room.stage !== 'siding') return;
          room.duelNumber += 1;
          this.launchDuel(room, crypto.randomInt(0, 2) as 0 | 1);
        }, 5500);
      }
    }

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();

    if (room.isMatchmaking && room.stage === 'finished' && !room.matchmakingCloseTimer) {
      room.matchmakingCloseTimer = setTimeout(() => {
        room.matchmakingCloseTimer = null;
        if (this.rooms.has(room.id) && room.stage === 'finished') {
          this.destroyRoom(room);
        }
      }, 15_000);
      room.matchmakingCloseTimer.unref?.();
    }
  }

  private handleDisconnectFromRoom(room: InternalRoom, userId: number): void {
    if (room.spectators.has(userId)) {
      room.spectators.delete(userId);
      if (!this.evaluateRoomLifecycle(room, { allowReconnectGrace: this.hasSeatedHuman(room) })) {
        this.broadcastRoomState(room);
        this.broadcastLobbyRooms();
      }
      return;
    }
    const player = room.players.find((p) => p?.userId === userId);
    if (!player) return;

    if (room.stage === 'waiting' || room.stage === 'finished') {
      this.removeUserFromRoom(room, userId);
    } else {
      // Keep seat during active duel/siding so F5 / brief Wi-Fi drop can reconnect!
      player.connected = false;
      if (!this.evaluateRoomLifecycle(room, { allowReconnectGrace: true })) {
        this.broadcastRoomState(room);
      }
    }
  }

  private removeUserFromRoom(room: InternalRoom, userId: number): void {
    room.spectators.delete(userId);
    for (const seat of [0, 1] as const) {
      if (room.players[seat]?.userId === userId) {
        if (room.stage === 'dueling' || room.stage === 'siding' || room.stage === 'rps' || room.stage === 'choose_order') {
          const otherSeat = (seat === 0 ? 1 : 0) as 0 | 1;
          if (room.botTimer) {
            clearTimeout(room.botTimer);
            room.botTimer = null;
          }
          if (room.duel) {
            room.duel.destroy();
            room.duel = null;
          }
          room.winnerSeat = room.players[otherSeat] ? otherSeat : null;
          room.winReason = 'opponent_left';
          room.stage = 'finished';
          this.settleMatchmakingWager(room, room.winnerSeat);
        }
        room.players[seat] = null;
      }
    }

    if (!this.evaluateRoomLifecycle(room, { allowReconnectGrace: this.hasSeatedHuman(room) })) {
      this.broadcastRoomState(room);
      this.broadcastLobbyRooms();
    }
  }

  private resolveRpsIfReady(room: InternalRoom): boolean {
    const [p0, p1] = room.players;
    if (!p0?.rpsChoice || !p1?.rpsChoice) return false;

    if (p0.isBot && p1.isBot && p0.rpsChoice === p1.rpsChoice) {
      const others = (['rock', 'paper', 'scissors'] as RpsChoice[]).filter((c) => c !== p0.rpsChoice);
      p1.rpsChoice = others[crypto.randomInt(0, others.length)];
    }

    const c0 = p0.rpsChoice;
    const c1 = p1.rpsChoice;
    let winner: 0 | 1 | 'tie' = 'tie';
    if (c0 !== c1) {
      if (
        (c0 === 'rock' && c1 === 'scissors') ||
        (c0 === 'paper' && c1 === 'rock') ||
        (c0 === 'scissors' && c1 === 'paper')
      ) {
        winner = 0;
      } else {
        winner = 1;
      }
    }
    this.broadcastToRoom(room, { type: 'rps_result', p0: c0, p1: c1, winnerSeat: winner });
    if (winner === 'tie') {
      p0.rpsChoice = undefined;
      p1.rpsChoice = undefined;
      this.autoSubmitBotRps(room);
      return false;
    }

    room.orderChooserSeat = winner;
    room.stage = 'choose_order';
    if (room.players[winner]?.isBot) {
      this.launchDuel(room, crypto.randomInt(0, 2) as 0 | 1);
      return true;
    }
    return false;
  }

  private autoSubmitBotRps(room: InternalRoom): void {
    const choices: RpsChoice[] = ['rock', 'paper', 'scissors'];
    for (const p of room.players) {
      if (p?.isBot && !p.rpsChoice) {
        p.rpsChoice = choices[crypto.randomInt(0, 3)];
      }
    }
  }

  private disposeRoomWindbots(room: InternalRoom): void {
    for (const p of room.players) {
      if (p?.isBot) {
        clearLlmPlan(`${room.id}-d${room.duelNumber}-s${p.seat}`);
      }
      if (p?.windbot) {
        p.windbot.dispose();
        p.windbot = null;
      }
    }
  }

  private runBotDuelTurns(room: InternalRoom): void {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    if (!room.duel || room.duel.ended || !room.duel.currentPrompt) return;
    const duelRef = room.duel;
    const prompt = duelRef.currentPrompt;
    if (!prompt) return;
    const actor = room.players[prompt.player];
    if (!actor?.isBot || !actor.botAi) return;

    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      void this.executeBotTurnStep(room, duelRef, prompt);
    }, 1000);
  }

  private async executeBotTurnStep(
    room: InternalRoom,
    duelRef: AuthoritativeDuelInstance,
    scheduledPrompt: DuelPrompt
  ): Promise<void> {
    if (room.duel !== duelRef || duelRef.ended || duelRef.currentPrompt !== scheduledPrompt) return;
    const currentActor = room.players[scheduledPrompt.player];
    if (!currentActor?.isBot || !currentActor.botAi) return;

    const settings: [ChainSetting, ChainSetting] = [
      room.players[0]?.chainOverride ?? room.players[0]?.chainSetting ?? 'auto',
      room.players[1]?.chainOverride ?? room.players[1]?.chainSetting ?? 'auto',
    ];

    let handled = false;
    const boardForTurn = duelRef.buildBoardViewForViewer(scheduledPrompt.player);
    const llmLabel = `${room.id}-d${room.duelNumber}-s${scheduledPrompt.player}`;
    const triedLlm = boardForTurn.turnPlayer === scheduledPrompt.player && isLlmBotEnabled();

    // En el turno propio del bot, intentamos primero con el LLM local (LM Studio);
    // en el turno del rival (cadenas/respuestas), responde directamente WindBot.
    if (triedLlm) {
      try {
        const llmResp = await chooseLlmResponse(
          scheduledPrompt,
          boardForTurn,
          scheduledPrompt.player,
          llmLabel
        );
        if (room.duel !== duelRef || duelRef.ended || duelRef.currentPrompt !== scheduledPrompt) return;
        if (llmResp) {
          const llmRes = duelRef.submitResponse(scheduledPrompt.player, llmResp, settings);
          if (llmRes.accepted) {
            handled = true;
          } else {
            clearLlmPlan(llmLabel);
            recordLlmInvalidResponse({
              label: llmLabel,
              turn: boardForTurn.turnCount,
              promptType: scheduledPrompt.type,
              reason: 'ENGINE_REJECTED',
              detail: llmRes.error || 'Respuesta LLM rechazada por ocgcore',
              rawSnippet: JSON.stringify(llmResp),
            });
            logError('room-llm-rejected', llmRes.error || 'LLM response rejected, using WindBot/fallback', {
              roomId: room.id,
              promptType: scheduledPrompt.type,
              llmResp,
            });
          }
        }
      } catch (err) {
        logError('room-llm-error', err, { roomId: room.id, promptType: scheduledPrompt.type });
      }
    }

    if (!handled && currentActor.windbot && !currentActor.windbot.disabled) {
      try {
        const rawResp = await currentActor.windbot.chooseResponse(
          duelRef.createWindbotAccess(scheduledPrompt.player)
        );
        if (room.duel !== duelRef || duelRef.ended || duelRef.currentPrompt !== scheduledPrompt) return;
        if (rawResp) {
          const rawRes = duelRef.submitRawResponse(scheduledPrompt.player, rawResp, settings);
          if (rawRes.accepted) {
            handled = true;
            recordHeuristicActionCompact({
              label: llmLabel,
              turn: boardForTurn.turnCount,
              phase: boardForTurn.phase,
              engine: 'WB',
              prompt: scheduledPrompt,
              rawResp,
            });
            if (triedLlm) {
              recordAiFallbackTrace({
                label: llmLabel,
                turn: boardForTurn.turnCount,
                phase: boardForTurn.phase,
                promptType: scheduledPrompt.type,
                engine: 'WindBot',
                detail: isLlmDelegatedPrompt(scheduledPrompt.type)
                  ? 'Prompt delegado por diseño a WindBot (cadenas/declaraciones).'
                  : 'El LLM no entregó una jugada válida; WindBot resolvió la acción.',
              });
            }
          } else {
            logError('room-windbot-rejected', rawRes.error || 'WindBot response rejected, using fallback', {
              roomId: room.id,
              promptType: scheduledPrompt.type,
              retry: rawRes.retry,
            });
          }
        }
      } catch (err) {
        logError('room-windbot-error', err, { roomId: room.id, promptType: scheduledPrompt.type });
      }
    }

    if (!handled) {
      if (room.duel !== duelRef || duelRef.ended || duelRef.currentPrompt !== scheduledPrompt) return;
      const board = duelRef.buildBoardViewForViewer(scheduledPrompt.player);
      const resp = currentActor.botAi.chooseResponse(scheduledPrompt, board.turnCount, board);
      const res = duelRef.submitResponse(scheduledPrompt.player, resp, settings);
      if (!res.accepted) {
        logError('room-bot-rejected', res.error || 'Bot response rejected', {
          roomId: room.id,
          promptType: scheduledPrompt.type,
          resp,
        });
        return;
      }
      recordHeuristicActionCompact({
        label: llmLabel,
        turn: board.turnCount,
        phase: board.phase,
        engine: 'CL',
        prompt: scheduledPrompt,
        payload: resp,
      });
      if (triedLlm) {
        recordAiFallbackTrace({
          label: llmLabel,
          turn: board.turnCount,
          phase: board.phase,
          promptType: scheduledPrompt.type,
          engine: 'BotClásico',
          detail: `Ni LLM ni WindBot resolvieron la jugada; Bot clásico respondió ${JSON.stringify(resp)}.`,
        });
      }
    }

    if (room.duel !== duelRef) return;
    if (duelRef.ended) {
      this.handleDuelEnded(room, duelRef.winnerSeat ?? 'draw', duelRef.winReason);
    } else {
      this.syncTurnTimerReset(room);
      this.broadcastRoomState(room);
      this.runBotDuelTurns(room);
    }
  }

  private syncTurnTimerReset(room: InternalRoom): void {
    if (!room.duel) return;
    const curTurn = room.duel.getTurnCount();
    if (curTurn !== room.lastTurnCount) {
      room.lastTurnCount = curTurn;
      if (room.players[0]) room.players[0].timeRemainingSec = DEFAULT_TURN_TIME_SEC;
      if (room.players[1]) room.players[1].timeRemainingSec = DEFAULT_TURN_TIME_SEC;
    }
  }

  private getActiveRoom(client: ConnectedClient): InternalRoom | undefined {
    if (!client.roomId) return undefined;
    return this.rooms.get(client.roomId);
  }
}

export const roomManager = new RoomManager();
