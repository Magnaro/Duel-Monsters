import crypto from 'node:crypto';
import {
  CARD_TYPE,
  LOCATION,
  PHASE,
  POS,
  shouldAutoPassSelectChain,
  type ChainLinkView,
  type ChainSetting,
  type DuelBoardState,
  type DuelLogEntry,
  type DuelMoveKind,
  type DuelPrompt,
  type DuelResponsePayload,
  type DuelSummonKind,
  type DuelVisualEvent,
  type FieldCardView,
  type FormatId,
  type PlayerBoardView,
  type SelectableCardOption,
} from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { formatRegistry } from '../cards/formatRegistry.js';
import { logError } from '../utils/errorLogger.js';
import { DEFAULT_CARD_QUERY_FLAGS, OCG_DUEL_STATUS, ocgCore, OcgDuelHandle, QUERY_FLAGS } from './ocgcoreFfi.js';
import type { WindbotDuelAccess } from './windbotBridge.js';

const MSG = {
  RETRY: 1,
  HINT: 2,
  WAITING: 3,
  START: 4,
  WIN: 5,
  SELECT_BATTLECMD: 10,
  SELECT_IDLECMD: 11,
  SELECT_EFFECTYN: 12,
  SELECT_YESNO: 13,
  SELECT_OPTION: 14,
  SELECT_CARD: 15,
  SELECT_CHAIN: 16,
  SELECT_PLACE: 18,
  SELECT_POSITION: 19,
  SELECT_TRIBUTE: 20,
  SORT_CHAIN: 21,
  SELECT_COUNTER: 22,
  SELECT_SUM: 23,
  SELECT_DISFIELD: 24,
  SORT_CARD: 25,
  SELECT_UNSELECT_CARD: 26,
  CONFIRM_DECKTOP: 30,
  CONFIRM_CARDS: 31,
  SHUFFLE_DECK: 32,
  SHUFFLE_HAND: 33,
  SHUFFLE_SET_CARD: 36,
  REVERSE_DECK: 37,
  DECK_TOP: 38,
  NEW_TURN: 40,
  NEW_PHASE: 41,
  MOVE: 50,
  POS_CHANGE: 53,
  SET: 54,
  SWAP: 55,
  SUMMONING: 60,
  SPSUMMONING: 62,
  FLIPSUMMONING: 64,
  CHAINING: 70,
  CHAIN_SOLVED: 73,
  CHAIN_END: 74,
  CHAIN_NEGATED: 75,
  CHAIN_DISABLED: 76,
  BECOME_TARGET: 83,
  DRAW: 90,
  DAMAGE: 91,
  RECOVER: 92,
  EQUIP: 93,
  LPUPDATE: 94,
  PAY_LPCOST: 100,
  ADD_COUNTER: 101,
  REMOVE_COUNTER: 102,
  ATTACK: 110,
  BATTLE: 111,
  ATTACK_DISABLED: 112,
  DAMAGE_STEP_END: 114,
  TOSS_COIN: 130,
  TOSS_DICE: 131,
  ANNOUNCE_RACE: 140,
  ANNOUNCE_ATTRIB: 141,
  ANNOUNCE_CARD: 142,
  ANNOUNCE_NUMBER: 143,
} as const;

const STATUS_DISABLED = 0x0001;

interface QueriedRawCard {
  code: number;
  position: number;
  alias: number;
  type: number;
  level: number;
  rank: number;
  attribute: number;
  race: number;
  atk: number;
  def: number;
  baseAtk: number;
  baseDef: number;
  lscale: number;
  rscale: number;
  linkRating: number;
  counters: number;
  status: number;
  isPublic: boolean;
  overlays: number[];
}

function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

class BinaryReader {
  public offset = 0;
  constructor(private readonly buf: Buffer) {}

  get remaining(): number {
    return this.buf.length - this.offset;
  }

  u8(): number {
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  u16(): number {
    const v = this.buf.readUInt16LE(this.offset);
    this.offset += 2;
    return v;
  }

  i32(): number {
    const v = this.buf.readInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  u32(): number {
    const v = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  u64(): bigint {
    const v = this.buf.readBigUInt64LE(this.offset);
    this.offset += 8;
    return v;
  }

  locInfo(): { controller: 0 | 1; location: number; sequence: number; position: number } {
    const controller = (this.u8() & 1) as 0 | 1;
    const location = this.u8();
    const sequence = this.u32();
    const position = this.u32();
    return { controller, location, sequence, position };
  }
}

export interface DuelPlayerConfig {
  seat: 0 | 1;
  nickname: string;
  deck: { main: number[]; extra: number[] };
}

export class AuthoritativeDuelInstance {
  private readonly handle: OcgDuelHandle;
  private readonly engineToSeat: [0 | 1, 0 | 1];
  private readonly seatToEngine: [0 | 1, 0 | 1];
  private readonly nicknamesBySeat: [string, string];
  public readonly format: FormatId;

  private turnCount = 0;
  private turnSeat: 0 | 1;
  private phase: number = PHASE.DRAW;
  private lpBySeat: [number, number];
  private activeChains: ChainLinkView[] = [];
  private logs: DuelLogEntry[] = [];
  private nextLogId = 1;
  private lastSelectHintBySeat: [number, number] = [0, 0];
  private lastAttack: DuelBoardState['lastAttack'] = undefined;
  private lastActivation: DuelBoardState['lastActivation'] = undefined;
  private lastShuffle: DuelBoardState['lastShuffle'] = undefined;
  private lastMove: DuelBoardState['lastMove'] = undefined;
  private lastBossSummon: DuelBoardState['lastBossSummon'] = undefined;
  private lastDraw: DuelBoardState['lastDraw'] = undefined;
  private lastCoinDice: DuelBoardState['lastCoinDice'] = undefined;
  private lastReveal: DuelBoardState['lastReveal'] = undefined;
  private lastNegated: DuelBoardState['lastNegated'] = undefined;
  private lastPhaseAction: DuelBoardState['lastPhaseAction'] = undefined;
  private turnInitialDrawPending = false;
  private targetedCards: NonNullable<DuelBoardState['targetedCards']> = [];
  private visualEvents: DuelVisualEvent[] = [];
  private nextEventId = 1;
  private pendingTributeBySeat: [boolean, boolean] = [false, false];
  private deckReversed = false;
  private rawMessageCaptureBySeat: [boolean, boolean] = [false, false];
  private capturedRawMessagesBySeat: [Buffer[], Buffer[]] = [[], []];
  private sawRetryInBatch = false;

  public currentPrompt: DuelPrompt | null = null;
  private lastValidPrompt: DuelPrompt | null = null;
  public ended = false;
  public winnerSeat: 0 | 1 | 'draw' | null = null;
  public winReason = '';

  constructor(params: {
    format: FormatId;
    firstPlayerSeat: 0 | 1;
    players: [DuelPlayerConfig, DuelPlayerConfig];
  }) {
    this.format = params.format;
    const fmt = formatRegistry.getFormat(params.format);

    // Engine player 0 always goes first in ocgcore; map engine 0 -> firstPlayerSeat!
    const firstSeat = params.firstPlayerSeat;
    const secondSeat = (firstSeat === 0 ? 1 : 0) as 0 | 1;
    this.engineToSeat = [firstSeat, secondSeat];
    this.seatToEngine = firstSeat === 0 ? [0, 1] : [1, 0];
    this.turnSeat = firstSeat;
    this.nicknamesBySeat = [params.players[0].nickname, params.players[1].nickname];
    this.lpBySeat = [fmt.startingLP, fmt.startingLP];

    this.handle = ocgCore.createDuel({
      flags: fmt.duelFlags,
      team1: {
        startingLP: fmt.startingLP,
        startingDrawCount: fmt.startingDrawCount,
        drawCountPerTurn: fmt.drawCountPerTurn,
      },
      team2: {
        startingLP: fmt.startingLP,
        startingDrawCount: fmt.startingDrawCount,
        drawCountPerTurn: fmt.drawCountPerTurn,
      },
    });

    // Load shuffled Main & Extra decks for both engine teams
    for (const engineTeam of [0, 1] as const) {
      const seat = this.engineToSeat[engineTeam];
      const pCfg = params.players[seat];
      const shuffledMain = shuffleArray(pCfg.deck.main);
      for (let i = 0; i < shuffledMain.length; i++) {
        this.handle.addCard({
          team: engineTeam,
          code: shuffledMain[i],
          con: engineTeam,
          loc: LOCATION.DECK,
          seq: i,
          pos: POS.FACEDOWN_DEFENSE,
        });
      }
      for (let i = 0; i < pCfg.deck.extra.length; i++) {
        this.handle.addCard({
          team: engineTeam,
          code: pCfg.deck.extra[i],
          con: engineTeam,
          loc: LOCATION.EXTRA,
          seq: i,
          pos: POS.FACEDOWN_DEFENSE,
        });
      }
    }

    this.addLog('duel_started', { format: fmt.name });
    this.handle.start();
  }

  advance(chainSettingsBySeat: [ChainSetting, ChainSetting]): void {
    let safetyCounter = 0;
    while (!this.ended && safetyCounter++ < 500) {
      const { status, rawMessages } = this.handle.process();
      if (rawMessages.length > 0) {
        this.parseMessageBatch(rawMessages);
      }

      if (this.ended || status === OCG_DUEL_STATUS.END) {
        this.ended = true;
        this.currentPrompt = null;
        break;
      }

      if (status === OCG_DUEL_STATUS.CONTINUE) {
        continue;
      }

      // status === AWAITING
      if (this.currentPrompt) {
        const autoBuf = this.tryBuildAutoResponse(this.currentPrompt, chainSettingsBySeat);
        if (autoBuf) {
          this.lastValidPrompt = this.currentPrompt;
          this.currentPrompt = null;
          this.handle.setResponse(autoBuf);
          continue;
        }
      } else {
        logError('duel-awaiting-no-prompt', new Error('OCGCore returned AWAITING with null currentPrompt'), {
          turn: this.turnCount,
          phase: this.phase,
          rawBytes: rawMessages.length,
        });
      }
      break;
    }
    if (!this.ended && safetyCounter >= 500) {
      logError('duel-advance-safety-limit', new Error('AuthoritativeDuelInstance.advance hit 500-iteration safety limit'), {
        turn: this.turnCount,
        phase: this.phase,
      });
    }
  }

  submitResponse(
    seat: 0 | 1,
    payload: DuelResponsePayload,
    chainSettingsBySeat: [ChainSetting, ChainSetting]
  ): { accepted: boolean; error?: string } {
    if (this.ended || !this.currentPrompt) {
      return { accepted: false, error: 'No hay ninguna acción pendiente.' };
    }
    if (this.currentPrompt.player !== seat) {
      return { accepted: false, error: 'No es tu prioridad para responder.' };
    }

    let buf: Buffer;
    try {
      buf = this.encodeResponse(this.currentPrompt, payload);
    } catch (err) {
      return { accepted: false, error: err instanceof Error ? err.message : 'Respuesta inválida.' };
    }

    this.lastValidPrompt = this.currentPrompt;
    this.currentPrompt = null;
    this.handle.setResponse(buf);
    this.advance(chainSettingsBySeat);
    return { accepted: true };
  }

  enableRawCapture(seat: 0 | 1): void {
    this.rawMessageCaptureBySeat[seat] = true;
  }

  getEngineIndexForSeat(seat: 0 | 1): 0 | 1 {
    return this.seatToEngine[seat];
  }

  createWindbotAccess(seat: 0 | 1): WindbotDuelAccess {
    return {
      drainRawMessages: () => {
        const out = this.capturedRawMessagesBySeat[seat];
        this.capturedRawMessagesBySeat[seat] = [];
        return out;
      },
      queryLocationRaw: (engineTeam, location, flags) => this.handle.queryLocation(engineTeam, location, flags),
      queryCountRaw: (engineTeam, location) => this.handle.queryCount(engineTeam, location),
    };
  }

  submitRawResponse(
    seat: 0 | 1,
    buf: Buffer,
    chainSettingsBySeat: [ChainSetting, ChainSetting]
  ): { accepted: boolean; retry?: boolean; error?: string } {
    if (this.ended || !this.currentPrompt) {
      return { accepted: false, error: 'No hay ninguna acción pendiente.' };
    }
    if (this.currentPrompt.player !== seat) {
      return { accepted: false, error: 'No es tu prioridad para responder.' };
    }

    this.lastValidPrompt = this.currentPrompt;
    this.currentPrompt = null;
    this.sawRetryInBatch = false;
    this.handle.setResponse(buf);
    this.advance(chainSettingsBySeat);
    if (this.sawRetryInBatch) {
      return { accepted: false, retry: true, error: 'El motor rechazó la respuesta (MSG_RETRY).' };
    }
    return { accepted: true };
  }

  forceWin(winnerSeat: 0 | 1, reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.winnerSeat = winnerSeat;
    this.winReason = reason;
    this.currentPrompt = null;
    this.addLog('duel_ended', { winner: this.nicknamesBySeat[winnerSeat], reason });
  }

  destroy(): void {
    this.handle.destroy();
  }

  private mapEnginePlayer(enginePlayer: number): 0 | 1 {
    return this.engineToSeat[(enginePlayer & 1) as 0 | 1];
  }

  private mapSeatToEngine(seat: 0 | 1): 0 | 1 {
    return this.seatToEngine[seat];
  }

  private addLog(key: string, params?: Record<string, string | number>): void {
    this.logs.push({
      id: this.nextLogId++,
      timestamp: Date.now(),
      key,
      params,
    });
    if (this.logs.length > 100) {
      this.logs.splice(0, this.logs.length - 100);
    }
  }

  private pushVisualEvent(
    event: DuelVisualEvent extends infer U ? (U extends DuelVisualEvent ? Omit<U, 'id'> : never) : never
  ): void {
    this.visualEvents.push({ ...(event as object), id: this.nextEventId++ } as DuelVisualEvent);
    if (this.visualEvents.length > 80) {
      this.visualEvents.splice(0, this.visualEvents.length - 80);
    }
  }

  private popTrailingToFieldEvent(seat: 0 | 1, loc: number, seq: number): void {
    const last = this.visualEvents[this.visualEvents.length - 1];
    if (
      last &&
      last.type === 'move' &&
      last.moveKind === 'to_field' &&
      last.toSeat === seat &&
      last.toLoc === loc &&
      last.toSeq === seq
    ) {
      this.visualEvents.pop();
    }
  }

  private sanitizeEventForViewer(ev: DuelVisualEvent, viewer: 0 | 1 | 'spectator'): DuelVisualEvent {
    if (ev.type === 'move') {
      const isViewerOwned = viewer !== 'spectator' && (ev.fromSeat === viewer || ev.toSeat === viewer);
      const isPublicDest =
        ev.toLoc === LOCATION.GRAVE ||
        ((ev.toLoc === LOCATION.REMOVED || (ev.toLoc & LOCATION.ONFIELD) !== 0 || ev.toLoc === LOCATION.EXTRA) &&
          (ev.toPos & POS.FACEUP) !== 0);
      const isPublicOrig =
        ev.fromLoc === LOCATION.GRAVE ||
        (((ev.fromLoc & LOCATION.ONFIELD) !== 0 || ev.fromLoc === LOCATION.REMOVED || ev.fromLoc === LOCATION.EXTRA) &&
          (ev.fromPos & POS.FACEUP) !== 0);
      if (!isViewerOwned && !isPublicDest && !isPublicOrig) {
        return { ...ev, code: 0, visualId: 0, name: undefined };
      }
      return ev;
    }
    if (ev.type === 'summon') {
      if ((ev.pos & POS.FACEDOWN) !== 0 && viewer !== ev.seat) {
        return { ...ev, code: 0, visualId: 0, name: undefined, atk: 0 };
      }
      return ev;
    }
    if (ev.type === 'pos_change') {
      if ((ev.prevPos & POS.FACEUP) === 0 && (ev.newPos & POS.FACEUP) === 0 && viewer !== ev.seat) {
        return { ...ev, code: 0, visualId: 0 };
      }
      return ev;
    }
    if (ev.type === 'set_card') {
      if (viewer !== ev.seat) {
        return { ...ev, code: 0, visualId: 0 };
      }
      return ev;
    }
    if (ev.type === 'shuffle') {
      if (ev.codes && viewer !== ev.seat) {
        return { ...ev, codes: ev.codes.map(() => 0) };
      }
      return ev;
    }
    return ev;
  }

  getTurnCount(): number {
    return this.turnCount;
  }

  private getZoneCardPosition(engineController: number, location: number, sequence: number): number | undefined {
    if ((location & (LOCATION.MZONE | LOCATION.SZONE | LOCATION.HAND | LOCATION.EXTRA)) === 0) {
      return undefined;
    }
    const raw = this.parseLocationQuery(this.handle.queryLocation(engineController as 0 | 1, location));
    return raw[sequence]?.position;
  }

  private makeSelectableOption(
    index: number,
    code: number,
    engineController: number,
    location: number,
    sequence: number,
    position?: number,
    descBig?: bigint,
    viewerSeat?: 0 | 1,
    revealOpponentHand = false
  ): SelectableCardOption {
    const controller = this.mapEnginePlayer(engineController);
    const isRevealedHandCard = revealOpponentHand && location === LOCATION.HAND && code > 0;
    const isPrivateFaceDown =
      !isRevealedHandCard &&
      viewerSeat !== undefined &&
      controller !== viewerSeat &&
      position !== undefined &&
      (position & POS.FACEDOWN) !== 0 &&
      (location & (LOCATION.ONFIELD | LOCATION.HAND | LOCATION.DECK | LOCATION.EXTRA)) !== 0;

    if (isPrivateFaceDown) {
      return {
        index,
        code: 0,
        visualId: 0,
        controller,
        location,
        sequence,
        position,
      };
    }

    const card = cardDatabase.getCard(code);
    const descNum = descBig !== undefined ? Number(descBig) : undefined;
    return {
      index,
      code,
      visualId: cardDatabase.resolveVisualId(code),
      name: card?.name,
      controller,
      location,
      sequence,
      position,
      desc: descNum,
      effectHint: descBig !== undefined && descBig > 0n ? cardDatabase.resolveEffectHint(descBig) : undefined,
    };
  }

  private parseMessageBatch(batch: Buffer): void {
    let offset = 0;
    while (offset + 4 <= batch.length) {
      const msgLen = batch.readUInt32LE(offset);
      offset += 4;
      if (msgLen === 0 || offset + msgLen > batch.length) break;
      const slice = batch.subarray(offset, offset + msgLen);
      offset += msgLen;
      for (const s of [0, 1] as const) {
        if (this.rawMessageCaptureBySeat[s]) {
          this.capturedRawMessagesBySeat[s].push(Buffer.from(slice));
        }
      }
      try {
        this.parseSingleMessage(slice);
      } catch (err) {
        logError('duel-parse-message-error', err, { msgType: slice[0], msgLen });
      }
    }
  }

  private parseSingleMessage(msgBuf: Buffer): void {
    const r = new BinaryReader(msgBuf);
    const msgType = r.u8();

    switch (msgType) {
      case MSG.RETRY: {
        // Restore previous prompt so the player can retry cleanly without locking up the room
        this.sawRetryInBatch = true;
        this.currentPrompt = this.lastValidPrompt;
        break;
      }

      case MSG.HINT: {
        const hintType = r.u8();
        const player = this.mapEnginePlayer(r.u8());
        const data = Number(r.u64() & 0xffffffffn);
        if (hintType === 3) {
          this.lastSelectHintBySeat[player] = data;
        }
        break;
      }

      case MSG.START: {
        const _playertype = r.u8();
        const lp0 = r.u32();
        const lp1 = r.u32();
        this.lpBySeat[this.mapEnginePlayer(0)] = lp0;
        this.lpBySeat[this.mapEnginePlayer(1)] = lp1;
        break;
      }

      case MSG.WIN: {
        const winEnginePlayer = r.u8();
        const reasonCode = r.u8();
        this.ended = true;
        if (winEnginePlayer === 0 || winEnginePlayer === 1) {
          this.winnerSeat = this.mapEnginePlayer(winEnginePlayer);
          this.winReason = `reason_${reasonCode}`;
          this.addLog('duel_ended', {
            winner: this.nicknamesBySeat[this.winnerSeat],
            reason: this.winReason,
          });
        } else {
          this.winnerSeat = 'draw';
          this.winReason = `draw_${reasonCode}`;
          this.addLog('duel_draw');
        }
        // WIN_REASON_EXODIA = 0x10 (16)
        if (reasonCode === 0x10) {
          if (this.visualEvents[this.visualEvents.length - 1]?.type === 'reveal') {
            this.visualEvents.pop();
          }
          this.pushVisualEvent({
            type: 'exodia_win',
            winnerSeat: this.winnerSeat ?? 'draw',
            pieces: [8124921, 44519536, 70903634, 7902349, 33396948],
          });
        }
        break;
      }

      case MSG.NEW_TURN: {
        const enginePlayer = r.u8();
        this.turnSeat = this.mapEnginePlayer(enginePlayer);
        this.turnCount += 1;
        this.lastPhaseAction = undefined;
        this.targetedCards = [];
        this.turnInitialDrawPending = false;
        this.pendingTributeBySeat = [false, false];
        this.pushVisualEvent({
          type: 'turn_change',
          turnCount: this.turnCount,
          turnPlayer: this.turnSeat,
        });
        this.addLog('new_turn', {
          turn: this.turnCount,
          player: this.nicknamesBySeat[this.turnSeat],
        });
        break;
      }

      case MSG.NEW_PHASE: {
        this.phase = r.u16();
        this.activeChains = [];
        this.lastPhaseAction = undefined;
        this.targetedCards = [];
        this.turnInitialDrawPending = this.phase === PHASE.DRAW;
        this.pendingTributeBySeat = [false, false];
        if (this.lastAttack?.status === 'declared') {
          this.lastAttack = { ...this.lastAttack, status: 'cancelled', timestamp: Date.now() };
          this.pushVisualEvent({ type: 'attack_cancel' });
        }
        this.pushVisualEvent({ type: 'phase_change', phase: this.phase });
        this.addLog('new_phase', { phase: this.phase });
        break;
      }

      case MSG.DRAW: {
        const p = this.mapEnginePlayer(r.u8());
        const count = r.u32();
        if (this.turnCount >= 1) {
          if (this.turnInitialDrawPending && p === this.turnSeat) {
            this.turnInitialDrawPending = false;
          } else {
            this.lastPhaseAction = { seat: p, kind: 'draw' };
          }
          this.lastDraw = { seat: p, count, timestamp: Date.now() };
          this.pushVisualEvent({ type: 'draw', seat: p, count });
          this.addLog('player_draw', { player: this.nicknamesBySeat[p], count });
        }
        break;
      }

      case MSG.DAMAGE: {
        const p = this.mapEnginePlayer(r.u8());
        const amount = r.u32();
        this.lpBySeat[p] = Math.max(0, this.lpBySeat[p] - amount);
        if (amount > 0) {
          this.pushVisualEvent({
            type: 'lp_change',
            seat: p,
            delta: -amount,
            lpAfter: this.lpBySeat[p],
            reason: 'damage',
          });
        }
        this.addLog('lp_damage', { player: this.nicknamesBySeat[p], amount });
        break;
      }

      case MSG.RECOVER: {
        const p = this.mapEnginePlayer(r.u8());
        const amount = r.u32();
        this.lpBySeat[p] += amount;
        if (amount > 0) {
          this.pushVisualEvent({
            type: 'lp_change',
            seat: p,
            delta: amount,
            lpAfter: this.lpBySeat[p],
            reason: 'recover',
          });
        }
        this.addLog('lp_recover', { player: this.nicknamesBySeat[p], amount });
        break;
      }

      case MSG.PAY_LPCOST: {
        const p = this.mapEnginePlayer(r.u8());
        const amount = r.u32();
        this.lpBySeat[p] = Math.max(0, this.lpBySeat[p] - amount);
        if (amount > 0) {
          this.pushVisualEvent({
            type: 'lp_change',
            seat: p,
            delta: -amount,
            lpAfter: this.lpBySeat[p],
            reason: 'cost',
          });
        }
        this.addLog('lp_cost', { player: this.nicknamesBySeat[p], amount });
        break;
      }

      case MSG.LPUPDATE: {
        const p = this.mapEnginePlayer(r.u8());
        const lp = r.u32();
        const prev = this.lpBySeat[p];
        this.lpBySeat[p] = lp;
        if (lp !== prev) {
          this.pushVisualEvent({
            type: 'lp_change',
            seat: p,
            delta: lp - prev,
            lpAfter: lp,
            reason: 'set',
          });
        }
        break;
      }

      case MSG.SUMMONING:
      case MSG.SPSUMMONING:
      case MSG.FLIPSUMMONING: {
        const code = r.u32();
        const loc = r.locInfo();
        const card = cardDatabase.getCard(code);
        const seat = this.mapEnginePlayer(loc.controller);
        this.lastPhaseAction = { seat, kind: 'summon' };
        this.popTrailingToFieldEvent(seat, loc.location, loc.sequence);

        let summonKind: DuelSummonKind = 'normal';
        if (msgType === MSG.FLIPSUMMONING) {
          summonKind = 'flip';
        } else if (msgType === MSG.SUMMONING) {
          summonKind = this.pendingTributeBySeat[seat] ? 'tribute' : 'normal';
          this.pendingTributeBySeat[seat] = false;
        } else {
          const t = card?.type ?? 0;
          if ((t & CARD_TYPE.FUSION) !== 0) summonKind = 'fusion';
          else if ((t & CARD_TYPE.RITUAL) !== 0) summonKind = 'ritual';
          else if ((t & CARD_TYPE.SYNCHRO) !== 0) summonKind = 'synchro';
          else if ((t & CARD_TYPE.XYZ) !== 0) summonKind = 'xyz';
          else if ((t & CARD_TYPE.LINK) !== 0) summonKind = 'link';
          else summonKind = 'special';
        }

        if (card && card.atk >= 2000 && loc.location === LOCATION.MZONE) {
          this.lastBossSummon = {
            seat,
            seq: loc.sequence,
            atk: card.atk,
            timestamp: Date.now(),
          };
        }

        this.pushVisualEvent({
          type: 'summon',
          summonKind,
          seat,
          loc: loc.location,
          seq: loc.sequence,
          pos: loc.position,
          code,
          visualId: cardDatabase.resolveVisualId(code),
          name: card?.name,
          atk: card?.atk ?? 0,
        });

        this.addLog(msgType === MSG.SUMMONING ? 'summon' : msgType === MSG.SPSUMMONING ? 'spsummon' : 'flipsummon', {
          player: this.nicknamesBySeat[seat],
          card: card?.name ?? `#${code}`,
        });
        break;
      }

      case MSG.SHUFFLE_DECK: {
        const seat = this.mapEnginePlayer(r.u8());
        this.lastShuffle = { target: 'deck', seat, timestamp: Date.now() };
        this.pushVisualEvent({ type: 'shuffle', target: 'deck', seat });
        break;
      }

      case MSG.SHUFFLE_HAND: {
        const seat = this.mapEnginePlayer(r.u8());
        const count = r.remaining >= 4 ? r.u32() : 0;
        const codes: number[] = [];
        for (let i = 0; i < count && r.remaining >= 4; i++) {
          codes.push(r.u32());
        }
        this.lastShuffle = { target: 'hand', seat, timestamp: Date.now() };
        this.pushVisualEvent({ type: 'shuffle', target: 'hand', seat, codes: codes.length > 0 ? codes : undefined });
        break;
      }

      case MSG.SHUFFLE_SET_CARD: {
        const _loc = r.u8();
        const ct = r.u8();
        if (ct > 0) {
          const firstLoc = r.locInfo();
          const seat = this.mapEnginePlayer(firstLoc.controller);
          this.pushVisualEvent({ type: 'shuffle', target: 'set_cards', seat });
        }
        break;
      }

      case MSG.REVERSE_DECK: {
        this.deckReversed = !this.deckReversed;
        break;
      }

      case MSG.DECK_TOP: {
        const _con = r.u8();
        const _seq = r.u32();
        const _code = r.u32();
        const _pos = r.u32();
        break;
      }

      case MSG.MOVE: {
        const code = r.u32();
        const from = r.locInfo();
        const to = r.locInfo();
        const reason = r.u32();
        const fromSeat = this.mapEnginePlayer(from.controller);
        const toSeat = this.mapEnginePlayer(to.controller);

        // If declared attacker moved off MZONE before battle resolved, cancel attack wind-up
        if (
          this.lastAttack?.status === 'declared' &&
          fromSeat === this.lastAttack.attackerSeat &&
          from.location === LOCATION.MZONE &&
          from.sequence === this.lastAttack.attackerSeq &&
          to.location !== LOCATION.MZONE
        ) {
          this.lastAttack = { ...this.lastAttack, status: 'cancelled', timestamp: Date.now() };
          this.pushVisualEvent({ type: 'attack_cancel' });
        }

        if ((reason & 0x2) !== 0 && (from.location & LOCATION.ONFIELD) !== 0) {
          this.pendingTributeBySeat[fromSeat] = true;
        }

        // Skip token creation/removal to loc 0 or normal draw (handled by MSG.DRAW)
        const isNormalDrawMove = (reason & 0x2000000) !== 0;
        const isSameSpot =
          from.location === to.location && fromSeat === toSeat && from.sequence === to.sequence;
        const isOverlayInternal = (from.location & LOCATION.OVERLAY) !== 0 && (to.location & LOCATION.OVERLAY) !== 0;

        if (!isNormalDrawMove && !isSameSpot && !isOverlayInternal && (from.location !== 0 || to.location !== 0)) {
          let moveKind: DuelMoveKind | null = null;
          if ((from.location & LOCATION.ONFIELD) !== 0 && (to.location & LOCATION.ONFIELD) !== 0) {
            moveKind = fromSeat !== toSeat ? 'control_change' : 'to_field';
          } else if ((reason & 0x2) !== 0) {
            moveKind = 'tribute';
          } else if ((reason & (0x8 | 0x40000 | 0x80000 | 0x100000 | 0x200000 | 0x10000000)) !== 0) {
            moveKind = 'material';
          } else if ((reason & 0x1) !== 0) {
            moveKind = (reason & 0x20) !== 0 ? 'destroy_battle' : 'destroy_effect';
          } else if (from.location === LOCATION.HAND && to.location === LOCATION.GRAVE) {
            moveKind = 'discard';
          } else if (to.location === LOCATION.GRAVE) {
            moveKind = 'to_grave';
          } else if (to.location === LOCATION.REMOVED) {
            moveKind = 'banish';
          } else if (to.location === LOCATION.HAND) {
            moveKind = (from.location & LOCATION.ONFIELD) !== 0 ? 'to_hand' : 'add_to_hand';
          } else if (to.location === LOCATION.EXTRA) {
            moveKind = 'to_extra';
          } else if (to.location === LOCATION.DECK) {
            moveKind = 'to_deck';
          } else if ((to.location & LOCATION.ONFIELD) !== 0) {
            moveKind = 'to_field';
          }

          if (moveKind) {
            const card = code > 0 ? cardDatabase.getCard(code) : undefined;
            this.pushVisualEvent({
              type: 'move',
              moveKind,
              code,
              visualId: code > 0 ? cardDatabase.resolveVisualId(code) : 0,
              name: card?.name,
              fromSeat,
              fromLoc: from.location,
              fromSeq: from.sequence,
              fromPos: from.position,
              toSeat,
              toLoc: to.location,
              toSeq: to.sequence,
              toPos: to.position,
            });
          }
        }

        if (code > 0 && (to.location === LOCATION.DECK || to.location === LOCATION.GRAVE || to.location === LOCATION.REMOVED)) {
          this.lastMove = {
            visualId: cardDatabase.resolveVisualId(code),
            fromSeat,
            fromLoc: from.location,
            toSeat,
            toLoc: to.location,
            destroyed: (reason & 0x1) !== 0,
            timestamp: Date.now(),
          };
        }
        break;
      }

      case MSG.POS_CHANGE: {
        const code = r.u32();
        const con = r.u8();
        const loc = r.u8();
        const seq = r.u8();
        const prevPos = r.u8();
        const newPos = r.u8();
        const seat = this.mapEnginePlayer(con);
        this.lastPhaseAction = { seat, kind: 'pos_change' };
        if (
          this.lastAttack?.status === 'declared' &&
          seat === this.lastAttack.attackerSeat &&
          loc === LOCATION.MZONE &&
          seq === this.lastAttack.attackerSeq &&
          (newPos & POS.FACEDOWN) !== 0
        ) {
          this.lastAttack = { ...this.lastAttack, status: 'cancelled', timestamp: Date.now() };
          this.pushVisualEvent({ type: 'attack_cancel' });
        }
        this.pushVisualEvent({
          type: 'pos_change',
          seat,
          loc,
          seq,
          prevPos,
          newPos,
          code,
          visualId: code > 0 ? cardDatabase.resolveVisualId(code) : 0,
        });
        break;
      }

      case MSG.SET: {
        const code = r.u32();
        const loc = r.locInfo();
        const seat = this.mapEnginePlayer(loc.controller);
        this.lastPhaseAction = { seat, kind: 'set' };
        this.pendingTributeBySeat[seat] = false;
        this.popTrailingToFieldEvent(seat, loc.location, loc.sequence);
        this.pushVisualEvent({
          type: 'set_card',
          seat,
          loc: loc.location,
          seq: loc.sequence,
          pos: loc.position,
          code,
          visualId: code > 0 ? cardDatabase.resolveVisualId(code) : 0,
        });
        break;
      }

      case MSG.SWAP: {
        const code1 = r.u32();
        const info1 = r.locInfo();
        const code2 = r.u32();
        const info2 = r.locInfo();
        const seat1 = this.mapEnginePlayer(info1.controller);
        const seat2 = this.mapEnginePlayer(info2.controller);
        const card1 = code1 > 0 ? cardDatabase.getCard(code1) : undefined;
        const card2 = code2 > 0 ? cardDatabase.getCard(code2) : undefined;
        this.pushVisualEvent({
          type: 'move',
          moveKind: 'control_change',
          code: code1,
          visualId: code1 > 0 ? cardDatabase.resolveVisualId(code1) : 0,
          name: card1?.name,
          fromSeat: seat1,
          fromLoc: info1.location,
          fromSeq: info1.sequence,
          fromPos: info1.position,
          toSeat: seat2,
          toLoc: info2.location,
          toSeq: info2.sequence,
          toPos: info1.position,
        });
        this.pushVisualEvent({
          type: 'move',
          moveKind: 'control_change',
          code: code2,
          visualId: code2 > 0 ? cardDatabase.resolveVisualId(code2) : 0,
          name: card2?.name,
          fromSeat: seat2,
          fromLoc: info2.location,
          fromSeq: info2.sequence,
          fromPos: info2.position,
          toSeat: seat1,
          toLoc: info1.location,
          toSeq: info1.sequence,
          toPos: info2.position,
        });
        break;
      }

      case MSG.CONFIRM_DECKTOP:
      case MSG.CONFIRM_CARDS: {
        const _player = r.u8();
        const count = r.u32();
        const revealed: Array<{
          code: number;
          visualId: number;
          name?: string;
          controller?: 0 | 1;
          location?: number;
          sequence?: number;
        }> = [];
        for (let i = 0; i < count; i++) {
          const code = r.u32();
          const con = r.u8();
          const loc = r.u8();
          const seq = r.u32();
          if (code > 0) {
            revealed.push({
              code,
              visualId: cardDatabase.resolveVisualId(code),
              name: cardDatabase.getCard(code)?.name,
              controller: this.mapEnginePlayer(con),
              location: loc,
              sequence: seq,
            });
          }
        }
        if (revealed.length > 0) {
          this.lastReveal = { cards: revealed, timestamp: Date.now() };
          this.pushVisualEvent({ type: 'reveal', cards: revealed });
        }
        break;
      }

      case MSG.TOSS_COIN:
      case MSG.TOSS_DICE: {
        const _player = r.u8();
        const count = r.u8();
        const results: number[] = [];
        for (let i = 0; i < count; i++) {
          results.push(r.u8());
        }
        const kind = msgType === MSG.TOSS_COIN ? 'coin' : 'dice';
        this.lastCoinDice = {
          kind,
          results,
          timestamp: Date.now(),
        };
        this.pushVisualEvent({
          type: 'coin_dice',
          kind,
          results,
          cardVisualId: this.lastActivation?.visualId,
        });
        break;
      }

      case MSG.EQUIP: {
        const from = r.locInfo();
        const to = r.locInfo();
        this.pushVisualEvent({
          type: 'equip',
          from: {
            seat: this.mapEnginePlayer(from.controller),
            loc: from.location,
            seq: from.sequence,
          },
          to: {
            seat: this.mapEnginePlayer(to.controller),
            loc: to.location,
            seq: to.sequence,
          },
        });
        break;
      }

      case MSG.ADD_COUNTER:
      case MSG.REMOVE_COUNTER: {
        const _ctType = r.u16();
        const con = r.u8();
        const loc = r.u8();
        const seq = r.u8();
        const count = r.u16();
        if (count > 0) {
          this.pushVisualEvent({
            type: 'counter',
            seat: this.mapEnginePlayer(con),
            loc,
            seq,
            delta: msgType === MSG.ADD_COUNTER ? count : -count,
          });
        }
        break;
      }

      case MSG.ATTACK: {
        const attacker = r.locInfo();
        const defender = r.locInfo();
        const atkSeat = this.mapEnginePlayer(attacker.controller);
        const isDirect = defender.location === 0;
        const defSeat: 0 | 1 = isDirect
          ? ((atkSeat === 0 ? 1 : 0) as 0 | 1)
          : this.mapEnginePlayer(defender.controller);
        this.lastPhaseAction = { seat: atkSeat, kind: 'attack' };
        let atkVal = 0;
        let atkVisualId = 0;
        const mzoneRaw = this.parseLocationQuery(this.handle.queryLocation(attacker.controller as 0 | 1, LOCATION.MZONE));
        const atkCard = mzoneRaw[attacker.sequence];
        if (atkCard) {
          atkVal = Math.max(0, atkCard.atk);
          atkVisualId = cardDatabase.resolveVisualId(atkCard.code);
        }
        const defSeq = defender.location === 0 ? 255 : defender.sequence;
        this.lastAttack = {
          attackerSeat: atkSeat,
          attackerSeq: attacker.sequence,
          attackerVisualId: atkVisualId,
          defenderSeat: defSeat,
          defenderSeq: defSeq,
          atk: atkVal,
          status: 'declared',
          timestamp: Date.now(),
        };
        this.pushVisualEvent({
          type: 'attack_declare',
          attackerSeat: atkSeat,
          attackerSeq: attacker.sequence,
          attackerVisualId: atkVisualId,
          defenderSeat: defSeat,
          defenderSeq: defSeq,
          atk: atkVal,
        });
        this.addLog('declare_attack', {
          player: this.nicknamesBySeat[atkSeat],
        });
        break;
      }

      case MSG.BATTLE: {
        if (this.lastAttack) {
          this.lastAttack = { ...this.lastAttack, status: 'impact', timestamp: Date.now() };
          this.pushVisualEvent({
            type: 'attack_impact',
            attackerSeat: this.lastAttack.attackerSeat,
            attackerSeq: this.lastAttack.attackerSeq,
            attackerVisualId: this.lastAttack.attackerVisualId,
            defenderSeat: this.lastAttack.defenderSeat,
            defenderSeq: this.lastAttack.defenderSeq,
            atk: this.lastAttack.atk,
          });
        }
        break;
      }

      case MSG.ATTACK_DISABLED:
      case MSG.DAMAGE_STEP_END: {
        if (this.lastAttack && this.lastAttack.status === 'declared') {
          this.lastAttack = { ...this.lastAttack, status: 'cancelled', timestamp: Date.now() };
          this.pushVisualEvent({ type: 'attack_cancel' });
        }
        break;
      }

      case MSG.CHAINING: {
        const code = r.u32();
        const loc = r.locInfo();
        const trigCon = this.mapEnginePlayer(r.u8());
        const _trigLoc = r.u8();
        const _trigSeq = r.u32();
        const _desc = r.u64();
        const chainCount = r.u32();
        const card = cardDatabase.getCard(code);
        const visualId = cardDatabase.resolveVisualId(code);
        this.lastPhaseAction = { seat: trigCon, kind: 'chaining' };
        this.activeChains.push({
          chainIndex: chainCount,
          triggeringPlayer: trigCon,
          code,
          visualId,
          name: card?.name,
          location: loc.location,
          sequence: loc.sequence,
        });
        this.lastActivation = {
          code,
          visualId,
          name: card?.name,
          player: trigCon,
          timestamp: Date.now(),
        };
        const cType = card?.type ?? 0;
        this.pushVisualEvent({
          type: 'activate',
          seat: this.mapEnginePlayer(loc.controller),
          loc: loc.location,
          seq: loc.sequence,
          code,
          visualId,
          name: card?.name,
          chainIndex: chainCount,
          isFieldSpell: (cType & CARD_TYPE.FIELD) !== 0 || (loc.location === LOCATION.SZONE && loc.sequence === 5),
          isEquip: (cType & CARD_TYPE.EQUIP) !== 0,
        });
        this.addLog('chain_link', {
          link: chainCount,
          player: this.nicknamesBySeat[trigCon],
          card: card?.name ?? `#${code}`,
        });
        break;
      }

      case MSG.CHAIN_END: {
        this.activeChains = [];
        this.targetedCards = [];
        break;
      }

      case MSG.BECOME_TARGET: {
        const count = r.u32();
        const targets: Array<{ seat: 0 | 1; loc: number; seq: number }> = [];
        for (let i = 0; i < count; i++) {
          const loc = r.locInfo();
          const controller = this.mapEnginePlayer(loc.controller);
          this.targetedCards.push({
            controller,
            location: loc.location,
            sequence: loc.sequence,
          });
          targets.push({ seat: controller, loc: loc.location, seq: loc.sequence });
        }
        if (targets.length > 0) {
          this.pushVisualEvent({ type: 'target', targets });
        }
        break;
      }

      case MSG.CHAIN_NEGATED:
      case MSG.CHAIN_DISABLED: {
        const chainIndex = r.u8();
        const link = this.activeChains.find((c) => c.chainIndex === chainIndex);
        if (link) {
          this.lastNegated = {
            visualId: link.visualId,
            name: link.name,
            timestamp: Date.now(),
          };
          this.pushVisualEvent({
            type: 'negated',
            code: link.code,
            visualId: link.visualId,
            name: link.name,
          });
        }
        break;
      }

      // --- INTERACTIVE PROMPTS ---
      case MSG.SELECT_IDLECMD: {
        const player = this.mapEnginePlayer(r.u8());
        const readList = (seqAsU8 = false) => {
          const cnt = r.u32();
          const arr: SelectableCardOption[] = [];
          for (let i = 0; i < cnt; i++) {
            const code = r.u32();
            const con = r.u8();
            const loc = r.u8();
            const seq = seqAsU8 ? r.u8() : r.u32();
            arr.push(this.makeSelectableOption(i, code, con, loc, seq));
          }
          return arr;
        };
        const summon = readList();
        const spsummon = readList();
        const repos = readList(true); // ocgcore writes sequence as uint8_t for repositionable_cards
        const mset = readList();
        const sset = readList();

        const actCnt = r.u32();
        const activate: SelectableCardOption[] = [];
        for (let i = 0; i < actCnt; i++) {
          const code = r.u32();
          const con = r.u8();
          const loc = r.u8();
          const seq = r.u32();
          const desc = r.u64();
          const _mode = r.u8();
          activate.push(this.makeSelectableOption(i, code, con, loc, seq, undefined, desc));
        }

        const toBattlePhase = r.u8() === 1;
        const toEndPhase = r.u8() === 1;

        this.currentPrompt = {
          type: 'idle_cmd',
          player,
          actions: { summon, spsummon, repos, mset, sset, activate, toBattlePhase, toEndPhase },
        };
        break;
      }

      case MSG.SELECT_BATTLECMD: {
        if (this.lastAttack?.status === 'declared') {
          this.lastAttack = { ...this.lastAttack, status: 'cancelled', timestamp: Date.now() };
        }
        const player = this.mapEnginePlayer(r.u8());
        const actCnt = r.u32();
        const activate: SelectableCardOption[] = [];
        for (let i = 0; i < actCnt; i++) {
          const code = r.u32();
          const con = r.u8();
          const loc = r.u8();
          const seq = r.u32();
          const desc = r.u64();
          const _mode = r.u8();
          activate.push(this.makeSelectableOption(i, code, con, loc, seq, undefined, desc));
        }
        const atkCnt = r.u32();
        const attack: SelectableCardOption[] = [];
        for (let i = 0; i < atkCnt; i++) {
          const code = r.u32();
          const con = r.u8();
          const loc = r.u8();
          const seq = r.u8(); // ocgcore writes sequence as uint8_t for attackable_cards
          const _direct = r.u8();
          attack.push(this.makeSelectableOption(i, code, con, loc, seq));
        }
        const toMainPhase2 = r.u8() === 1;
        const toEndPhase = r.u8() === 1;

        this.currentPrompt = {
          type: 'battle_cmd',
          player,
          actions: { activate, attack, toMainPhase2, toEndPhase },
        };
        break;
      }

      case MSG.SELECT_EFFECTYN: {
        const player = this.mapEnginePlayer(r.u8());
        const code = r.u32();
        const _loc = r.locInfo();
        const descBig = r.u64();
        const desc = Number(descBig);
        const card = cardDatabase.getCard(code);
        this.currentPrompt = {
          type: 'select_effectyn',
          player,
          code,
          visualId: cardDatabase.resolveVisualId(code),
          name: card?.name,
          desc,
          effectHint: cardDatabase.resolveEffectHint(descBig),
        };
        break;
      }

      case MSG.SELECT_YESNO: {
        const player = this.mapEnginePlayer(r.u8());
        const descBig = r.u64();
        const desc = Number(descBig);
        this.currentPrompt = {
          type: 'select_yesno',
          player,
          desc,
          hintText: cardDatabase.resolveEffectHint(descBig),
        };
        break;
      }

      case MSG.SELECT_OPTION: {
        const player = this.mapEnginePlayer(r.u8());
        const count = r.u8();
        const options: Array<{ index: number; desc: number; label?: string }> = [];
        for (let i = 0; i < count; i++) {
          const descBig = r.u64();
          options.push({
            index: i,
            desc: Number(descBig),
            label: cardDatabase.resolveEffectHint(descBig),
          });
        }
        this.currentPrompt = { type: 'select_option', player, options };
        break;
      }

      case MSG.SELECT_CARD: {
        const player = this.mapEnginePlayer(r.u8());
        const cancelable = r.u8() !== 0;
        const min = r.u32();
        const max = r.u32();
        const count = r.u32();
        const cards: SelectableCardOption[] = [];
        for (let i = 0; i < count; i++) {
          const code = r.u32();
          const loc = r.locInfo();
          cards.push(
            this.makeSelectableOption(i, code, loc.controller, loc.location, loc.sequence, loc.position, undefined, player, true)
          );
        }
        this.currentPrompt = {
          type: 'select_card',
          player,
          cancelable,
          min,
          max,
          hintMsg: this.lastSelectHintBySeat[player],
          cards,
        };
        break;
      }

      case MSG.SELECT_UNSELECT_CARD: {
        const player = this.mapEnginePlayer(r.u8());
        const finishable = r.u8() !== 0;
        const cancelable = r.u8() !== 0;
        const min = r.u32();
        const max = r.u32();
        const selCnt = r.u32();
        const selectableCards: SelectableCardOption[] = [];
        for (let i = 0; i < selCnt; i++) {
          const code = r.u32();
          const loc = r.locInfo();
          const pos = this.getZoneCardPosition(loc.controller, loc.location, loc.sequence) ?? loc.position;
          selectableCards.push(
            this.makeSelectableOption(i, code, loc.controller, loc.location, loc.sequence, pos, undefined, player)
          );
        }
        const unselCnt = r.u32();
        const selectedCards: SelectableCardOption[] = [];
        for (let i = 0; i < unselCnt; i++) {
          const code = r.u32();
          const loc = r.locInfo();
          const pos = this.getZoneCardPosition(loc.controller, loc.location, loc.sequence) ?? loc.position;
          selectedCards.push(
            this.makeSelectableOption(selCnt + i, code, loc.controller, loc.location, loc.sequence, pos, undefined, player)
          );
        }
        this.currentPrompt = {
          type: 'select_unselect_card',
          player,
          finishable,
          cancelable,
          min,
          max,
          selectableCards,
          selectedCards,
        };
        break;
      }

      case MSG.SELECT_CHAIN: {
        const player = this.mapEnginePlayer(r.u8());
        const speCount = r.u8();
        const forced = r.u8() !== 0;
        const _hint0 = r.u32();
        const _hint1 = r.u32();
        const count = r.u32();
        const cards: SelectableCardOption[] = [];
        for (let i = 0; i < count; i++) {
          const code = r.u32();
          const loc = r.locInfo();
          const desc = r.u64();
          const _mode = r.u8();
          const opt = this.makeSelectableOption(i, code, loc.controller, loc.location, loc.sequence, loc.position, desc);
          const dbCard = cardDatabase.getCard(code);
          if (dbCard) {
            if (dbCard.category !== 0n) opt.category = dbCard.category.toString();
            opt.cardType = dbCard.type;
            opt.cardDesc = dbCard.desc;
          }
          cards.push(opt);
        }
        this.currentPrompt = {
          type: 'select_chain',
          player,
          forced,
          speCount,
          cards,
        };
        break;
      }

      case MSG.SELECT_PLACE:
      case MSG.SELECT_DISFIELD: {
        const enginePlayer = r.u8();
        const player = this.mapEnginePlayer(enginePlayer);
        const count = r.u8();
        const rawFlag = r.u32();
        // Normalize fieldMask so low 16 bits = `player`'s own zones, high 16 bits = opponent's zones
        this.currentPrompt = {
          type: 'select_place',
          player,
          count,
          fieldMask: rawFlag,
        };
        break;
      }

      case MSG.SELECT_POSITION: {
        const player = this.mapEnginePlayer(r.u8());
        const code = r.u32();
        const positions = r.u8();
        const card = cardDatabase.getCard(code);
        this.currentPrompt = {
          type: 'select_position',
          player,
          code,
          visualId: cardDatabase.resolveVisualId(code),
          name: card?.name,
          positions,
        };
        break;
      }

      case MSG.SELECT_TRIBUTE: {
        const player = this.mapEnginePlayer(r.u8());
        const cancelable = r.u8() !== 0;
        const min = r.u32();
        const max = r.u32();
        const count = r.u32();
        const cards: Array<SelectableCardOption & { releaseParam: number }> = [];
        for (let i = 0; i < count; i++) {
          const code = r.u32();
          const con = r.u8();
          const loc = r.u8();
          const seq = r.u32();
          const releaseParam = r.u8();
          const pos = this.getZoneCardPosition(con, loc, seq);
          cards.push({
            ...this.makeSelectableOption(i, code, con, loc, seq, pos, undefined, player),
            releaseParam,
          });
        }
        this.currentPrompt = { type: 'select_tribute', player, cancelable, min, max, cards };
        break;
      }

      case MSG.SELECT_SUM: {
        const player = this.mapEnginePlayer(r.u8());
        const selectMax = r.u8();
        const targetSum = r.u32();
        const min = r.u32();
        const max = r.u32();
        const mustCnt = r.u32();
        const mustCards: Array<SelectableCardOption & { opParam: number }> = [];
        for (let i = 0; i < mustCnt; i++) {
          const code = r.u32();
          const loc = r.locInfo();
          const opParam = r.u32();
          mustCards.push({
            ...this.makeSelectableOption(i, code, loc.controller, loc.location, loc.sequence, loc.position, undefined, player),
            opParam,
          });
        }
        const selCnt = r.u32();
        const selectableCards: Array<SelectableCardOption & { opParam: number }> = [];
        for (let i = 0; i < selCnt; i++) {
          const code = r.u32();
          const loc = r.locInfo();
          const opParam = r.u32();
          selectableCards.push({
            ...this.makeSelectableOption(i, code, loc.controller, loc.location, loc.sequence, loc.position, undefined, player),
            opParam,
          });
        }
        this.currentPrompt = {
          type: 'select_sum',
          player,
          selectMax,
          targetSum,
          min,
          max,
          mustCards,
          selectableCards,
        };
        break;
      }

      case MSG.SORT_CARD:
      case MSG.SORT_CHAIN: {
        const player = this.mapEnginePlayer(r.u8());
        const count = r.u32();
        const cards: SelectableCardOption[] = [];
        for (let i = 0; i < count; i++) {
          const code = r.u32();
          const con = r.u8();
          const loc = r.u32();
          const seq = r.u32();
          cards.push(this.makeSelectableOption(i, code, con, loc, seq));
        }
        this.currentPrompt = {
          type: 'sort_card',
          player,
          isChain: msgType === MSG.SORT_CHAIN,
          cards,
        };
        break;
      }

      case MSG.ANNOUNCE_RACE: {
        const player = this.mapEnginePlayer(r.u8());
        const count = r.u8();
        const availableMask = r.u64().toString();
        this.currentPrompt = { type: 'announce_race', player, count, availableMask };
        break;
      }

      case MSG.ANNOUNCE_ATTRIB: {
        const player = this.mapEnginePlayer(r.u8());
        const count = r.u8();
        const availableMask = r.u32();
        this.currentPrompt = { type: 'announce_attrib', player, count, availableMask };
        break;
      }

      case MSG.ANNOUNCE_NUMBER: {
        const player = this.mapEnginePlayer(r.u8());
        const count = r.u8();
        const options: number[] = [];
        for (let i = 0; i < count; i++) {
          options.push(Number(r.u64() & 0xffffffffn));
        }
        this.currentPrompt = { type: 'announce_number', player, options };
        break;
      }

      case MSG.ANNOUNCE_CARD: {
        const player = this.mapEnginePlayer(r.u8());
        const count = r.u8();
        const opcodes: string[] = [];
        for (let i = 0; i < count; i++) {
          opcodes.push(r.u64().toString());
        }
        this.currentPrompt = { type: 'announce_card', player, opcodes };
        break;
      }

      default:
        if (msgType >= 10 && msgType <= 26) {
          logError('duel-unhandled-prompt-msg', new Error(`Unhandled OCGCore prompt message ${msgType}`), {
            msgType,
            turn: this.turnCount,
            phase: this.phase,
          });
        }
        break;
    }
  }

  private tryBuildAutoResponse(prompt: DuelPrompt, chainSettingsBySeat: [ChainSetting, ChainSetting]): Buffer | null {
    const mode = chainSettingsBySeat[prompt.player] ?? 'auto';

    if (prompt.type === 'select_chain') {
      if (prompt.cards.length === 0 && !prompt.forced) {
        const b = Buffer.alloc(4);
        b.writeInt32LE(-1, 0);
        return b;
      }
      const board = this.buildBoardViewForViewer(prompt.player);
      if (shouldAutoPassSelectChain(prompt, board, prompt.player, mode)) {
        const b = Buffer.alloc(4);
        b.writeInt32LE(-1, 0);
        return b;
      }
      return null;
    }

    if (prompt.type === 'select_effectyn' && mode === 'off') {
      const b = Buffer.alloc(4);
      b.writeInt32LE(0, 0);
      return b;
    }

    if (prompt.type === 'sort_card' && prompt.isChain && mode !== 'on' && prompt.cards.length <= 1) {
      const b = Buffer.alloc(4);
      b.writeInt8(-1, 0);
      return b;
    }

    // Auto-select single mandatory zone if only 1 free bit exists in select_place
    if (prompt.type === 'select_place' && prompt.count === 1) {
      const freeZones: Array<{ isSelf: boolean; location: number; sequence: number }> = [];
      for (let seq = 0; seq < 7; seq++) {
        if (((prompt.fieldMask >>> seq) & 1) === 0) freeZones.push({ isSelf: true, location: LOCATION.MZONE, sequence: seq });
        if (((prompt.fieldMask >>> (16 + seq)) & 1) === 0)
          freeZones.push({ isSelf: false, location: LOCATION.MZONE, sequence: seq });
      }
      for (let seq = 0; seq < 8; seq++) {
        if (((prompt.fieldMask >>> (8 + seq)) & 1) === 0)
          freeZones.push({ isSelf: true, location: LOCATION.SZONE, sequence: seq });
        if (((prompt.fieldMask >>> (24 + seq)) & 1) === 0)
          freeZones.push({ isSelf: false, location: LOCATION.SZONE, sequence: seq });
      }
      if (freeZones.length === 1) {
        const z = freeZones[0];
        const selfEngine = this.mapSeatToEngine(prompt.player);
        const targetEngine = z.isSelf ? selfEngine : ((1 - selfEngine) as 0 | 1);
        return Buffer.from([targetEngine, z.location, z.sequence]);
      }
    }

    return null;
  }

  private encodeResponse(prompt: DuelPrompt, resp: DuelResponsePayload): Buffer {
    switch (prompt.type) {
      case 'idle_cmd': {
        if (resp.type !== 'idle_cmd') throw new Error('Tipo de respuesta incorrecto para idle_cmd');
        const val = ((resp.index & 0xffff) << 16) | (resp.actionType & 0xffff);
        const b = Buffer.alloc(4);
        b.writeInt32LE(val, 0);
        return b;
      }

      case 'battle_cmd': {
        if (resp.type !== 'battle_cmd') throw new Error('Tipo de respuesta incorrecto para battle_cmd');
        const val = ((resp.index & 0xffff) << 16) | (resp.actionType & 0xffff);
        const b = Buffer.alloc(4);
        b.writeInt32LE(val, 0);
        return b;
      }

      case 'select_chain': {
        if (resp.type !== 'select_chain') throw new Error('Tipo de respuesta incorrecto para select_chain');
        const b = Buffer.alloc(4);
        b.writeInt32LE(resp.index, 0);
        return b;
      }

      case 'select_effectyn':
      case 'select_yesno': {
        if (resp.type !== 'select_yesno') throw new Error('Tipo de respuesta incorrecto para select_yesno');
        const b = Buffer.alloc(4);
        b.writeInt32LE(resp.yes ? 1 : 0, 0);
        return b;
      }

      case 'select_option': {
        if (resp.type !== 'select_option') throw new Error('Tipo de respuesta incorrecto para select_option');
        const b = Buffer.alloc(4);
        b.writeInt32LE(resp.index, 0);
        return b;
      }

      case 'select_position': {
        if (resp.type !== 'select_position') throw new Error('Tipo de respuesta incorrecto para select_position');
        const b = Buffer.alloc(4);
        b.writeInt32LE(resp.position, 0);
        return b;
      }

      case 'select_card':
      case 'select_tribute':
      case 'select_sum': {
        if (resp.type !== 'select_card' && resp.type !== 'select_tribute' && resp.type !== 'select_sum') {
          throw new Error('Tipo de respuesta incorrecto para selección de cartas');
        }
        if ('cancel' in resp && resp.cancel) {
          const b = Buffer.alloc(4);
          b.writeInt32LE(-1, 0);
          return b;
        }
        // edo9300/ygopro-core v11 format: [int32(0), uint32(count), uint32(idx0), ...]
        const indices = resp.indices;
        const b = Buffer.alloc(8 + indices.length * 4);
        b.writeInt32LE(0, 0);
        b.writeUInt32LE(indices.length, 4);
        for (let i = 0; i < indices.length; i++) {
          b.writeUInt32LE(indices[i], 8 + i * 4);
        }
        return b;
      }

      case 'select_unselect_card': {
        if (resp.type !== 'select_unselect_card') throw new Error('Tipo de respuesta incorrecto');
        if (resp.cancelOrFinish) {
          const b = Buffer.alloc(4);
          b.writeInt32LE(-1, 0);
          return b;
        }
        const b = Buffer.alloc(8);
        b.writeInt32LE(1, 0);
        b.writeInt32LE(resp.index ?? 0, 4);
        return b;
      }

      case 'select_place': {
        if (resp.type !== 'select_place') throw new Error('Tipo de respuesta incorrecto para select_place');
        const b = Buffer.alloc(resp.places.length * 3);
        for (let i = 0; i < resp.places.length; i++) {
          const enginePlayer = this.mapSeatToEngine(resp.places[i].player);
          b.writeUInt8(enginePlayer, i * 3);
          b.writeUInt8(resp.places[i].location, i * 3 + 1);
          b.writeUInt8(resp.places[i].sequence, i * 3 + 2);
        }
        return b;
      }

      case 'sort_card': {
        if (resp.type !== 'sort_card') throw new Error('Tipo de respuesta incorrecto para sort_card');
        if (!resp.order || resp.order.length === 0) {
          const b = Buffer.alloc(4);
          b.writeInt8(-1, 0);
          return b;
        }
        const b = Buffer.alloc(resp.order.length);
        for (let i = 0; i < resp.order.length; i++) {
          b.writeInt8(resp.order[i], i);
        }
        return b;
      }

      case 'announce_attrib': {
        if (resp.type !== 'announce_attrib') throw new Error('Tipo de respuesta incorrecto para announce_attrib');
        const b = Buffer.alloc(4);
        b.writeUInt32LE(resp.mask >>> 0, 0);
        return b;
      }

      case 'announce_race': {
        if (resp.type !== 'announce_race') throw new Error('Tipo de respuesta incorrecto para announce_race');
        const b = Buffer.alloc(8);
        b.writeBigUInt64LE(BigInt(resp.mask), 0);
        return b;
      }

      case 'announce_number': {
        if (resp.type !== 'announce_number') throw new Error('Tipo de respuesta incorrecto para announce_number');
        const b = Buffer.alloc(4);
        b.writeInt32LE(resp.index, 0);
        return b;
      }

      case 'announce_card': {
        if (resp.type !== 'announce_card') throw new Error('Tipo de respuesta incorrecto para announce_card');
        const b = Buffer.alloc(4);
        b.writeInt32LE(resp.code, 0);
        return b;
      }
    }
  }

  private parseLocationQuery(buf: Buffer): Array<QueriedRawCard | null> {
    const result: Array<QueriedRawCard | null> = [];
    if (buf.length < 4) return result;
    const totalPayloadBytes = buf.readUInt32LE(0);
    const endOffset = Math.min(buf.length, 4 + totalPayloadBytes);
    let pos = 4;

    while (pos + 2 <= endOffset) {
      const firstLen = buf.readUInt16LE(pos);
      if (firstLen === 0) {
        result.push(null);
        pos += 2;
        continue;
      }

      const card: QueriedRawCard = {
        code: 0,
        position: 0,
        alias: 0,
        type: 0,
        level: 0,
        rank: 0,
        attribute: 0,
        race: 0,
        atk: 0,
        def: 0,
        baseAtk: 0,
        baseDef: 0,
        lscale: 0,
        rscale: 0,
        linkRating: 0,
        counters: 0,
        status: 0,
        isPublic: false,
        overlays: [],
      };

      while (pos + 6 <= endOffset) {
        const chunkLen = buf.readUInt16LE(pos);
        pos += 2;
        if (chunkLen < 4 || pos + chunkLen > endOffset) {
          pos = endOffset;
          break;
        }
        const flag = buf.readUInt32LE(pos);
        const valPos = pos + 4;
        pos += chunkLen;

        if (flag === QUERY_FLAGS.END) {
          break;
        }
        switch (flag) {
          case QUERY_FLAGS.CODE:
            card.code = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.POSITION:
            card.position = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.ALIAS:
            card.alias = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.TYPE:
            card.type = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.LEVEL:
            card.level = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.RANK:
            card.rank = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.ATTRIBUTE:
            card.attribute = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.RACE:
            card.race = Number(buf.readBigUInt64LE(valPos) & 0xffffffffn);
            break;
          case QUERY_FLAGS.ATTACK:
            card.atk = buf.readInt32LE(valPos);
            break;
          case QUERY_FLAGS.DEFENSE:
            card.def = buf.readInt32LE(valPos);
            break;
          case QUERY_FLAGS.BASE_ATTACK:
            card.baseAtk = buf.readInt32LE(valPos);
            break;
          case QUERY_FLAGS.BASE_DEFENSE:
            card.baseDef = buf.readInt32LE(valPos);
            break;
          case QUERY_FLAGS.LSCALE:
            card.lscale = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.RSCALE:
            card.rscale = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.LINK:
            card.linkRating = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.STATUS:
            card.status = buf.readUInt32LE(valPos);
            break;
          case QUERY_FLAGS.IS_PUBLIC:
            card.isPublic = buf.readUInt8(valPos) !== 0;
            break;
          case QUERY_FLAGS.COUNTERS: {
            const cnt = buf.readUInt32LE(valPos);
            let sum = 0;
            for (let i = 0; i < cnt && valPos + 8 + i * 4 <= pos; i++) {
              const entry = buf.readUInt32LE(valPos + 4 + i * 4);
              sum += entry >>> 16;
            }
            card.counters = sum;
            break;
          }
          case QUERY_FLAGS.OVERLAY_CARD: {
            const cnt = buf.readUInt32LE(valPos);
            for (let i = 0; i < cnt && valPos + 8 + i * 4 <= pos; i++) {
              card.overlays.push(buf.readUInt32LE(valPos + 4 + i * 4));
            }
            break;
          }
          default:
            break;
        }
      }
      result.push(card);
    }

    return result;
  }

  private toSanitizedCardView(
    raw: QueriedRawCard,
    seat: 0 | 1,
    location: number,
    sequence: number,
    viewer: 0 | 1 | 'spectator'
  ): FieldCardView {
    const isOwnerView = viewer === seat;
    const isFaceUp = (raw.position & POS.FACEUP) !== 0;
    const isPublicZone = location === LOCATION.GRAVE;
    const visible = isOwnerView || isFaceUp || isPublicZone || raw.isPublic;

    if (!visible) {
      return {
        code: 0,
        visualId: 0,
        controller: seat,
        location,
        sequence,
        position: raw.position,
      };
    }

    const dbCard = cardDatabase.getCard(raw.code);
    const effectiveCard = raw.alias && raw.alias !== raw.code ? cardDatabase.getCard(raw.alias) : undefined;
    return {
      code: raw.code,
      visualId: cardDatabase.resolveVisualId(raw.code),
      name: dbCard?.name,
      effectiveName: effectiveCard?.name,
      controller: seat,
      location,
      sequence,
      position: raw.position,
      atk: raw.atk,
      baseAtk: raw.baseAtk,
      def: (raw.type & CARD_TYPE.LINK) !== 0 ? undefined : raw.def,
      baseDef: (raw.type & CARD_TYPE.LINK) !== 0 ? undefined : raw.baseDef,
      level: raw.level,
      rank: raw.rank,
      linkRating: raw.linkRating,
      type: raw.type,
      baseType: dbCard?.type,
      attribute: raw.attribute,
      baseAttribute: dbCard?.attribute,
      race: raw.race,
      baseRace: dbCard ? Number(dbCard.race & 0xffffffffn) : undefined,
      lscale: raw.lscale,
      rscale: raw.rscale,
      counters: raw.counters,
      negated: (raw.status & STATUS_DISABLED) !== 0,
      overlayCards: raw.overlays.map((c) => ({
        code: c,
        visualId: cardDatabase.resolveVisualId(c),
        name: cardDatabase.getCard(c)?.name,
      })),
    };
  }

  buildBoardViewForViewer(viewer: 0 | 1 | 'spectator'): DuelBoardState {
    const playersView: [PlayerBoardView, PlayerBoardView] = [null as unknown as PlayerBoardView, null as unknown as PlayerBoardView];

    for (const seat of [0, 1] as const) {
      const engineTeam = this.mapSeatToEngine(seat);
      const deckCount = this.handle.queryCount(engineTeam, LOCATION.DECK);
      const extraRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.EXTRA));
      const extraFaceupCount = extraRaw.filter((c) => c && (c.position & POS.FACEUP) !== 0).length;

      const handRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.HAND));
      const mzoneRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.MZONE));
      const szoneRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.SZONE));
      const graveRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.GRAVE));
      const banishedRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.REMOVED));

      const mzone: Array<FieldCardView | null> = Array(7).fill(null);
      for (let i = 0; i < Math.min(7, mzoneRaw.length); i++) {
        if (mzoneRaw[i]) {
          mzone[i] = this.toSanitizedCardView(mzoneRaw[i]!, seat, LOCATION.MZONE, i, viewer);
        }
      }

      const szone: Array<FieldCardView | null> = Array(8).fill(null);
      for (let i = 0; i < Math.min(8, szoneRaw.length); i++) {
        if (szoneRaw[i]) {
          szone[i] = this.toSanitizedCardView(szoneRaw[i]!, seat, LOCATION.SZONE, i, viewer);
        }
      }

      let deckTopCard: FieldCardView | null = null;
      if (this.deckReversed && deckCount > 0) {
        const deckRaw = this.parseLocationQuery(this.handle.queryLocation(engineTeam, LOCATION.DECK));
        const topRaw = [...deckRaw].reverse().find((c): c is QueriedRawCard => c !== null && c.code > 0);
        if (topRaw) {
          deckTopCard = this.toSanitizedCardView(
            { ...topRaw, isPublic: true },
            seat,
            LOCATION.DECK,
            deckRaw.length - 1,
            viewer
          );
        }
      }

      playersView[seat] = {
        seat,
        nickname: this.nicknamesBySeat[seat],
        lp: this.lpBySeat[seat],
        deckCount,
        deckTopCard,
        extraCount: extraRaw.length,
        extraFaceupCount,
        extra: extraRaw
          .filter((c): c is QueriedRawCard => c !== null)
          .map((c, idx) => this.toSanitizedCardView(c, seat, LOCATION.EXTRA, idx, viewer)),
        hand: handRaw
          .filter((c): c is QueriedRawCard => c !== null)
          .map((c, idx) => this.toSanitizedCardView(c, seat, LOCATION.HAND, idx, viewer)),
        mzone,
        szone,
        grave: graveRaw
          .filter((c): c is QueriedRawCard => c !== null)
          .map((c, idx) => this.toSanitizedCardView(c, seat, LOCATION.GRAVE, idx, viewer)),
        banished: banishedRaw
          .filter((c): c is QueriedRawCard => c !== null)
          .map((c, idx) => this.toSanitizedCardView(c, seat, LOCATION.REMOVED, idx, viewer)),
      };
    }

    return {
      turnCount: this.turnCount,
      turnPlayer: this.turnSeat,
      phase: this.phase,
      format: this.format,
      deckReversed: this.deckReversed || undefined,
      players: playersView,
      activeChains: this.activeChains,
      logs: this.logs,
      lastAttack: this.lastAttack,
      lastActivation: this.lastActivation,
      lastShuffle: this.lastShuffle,
      lastMove: this.lastMove,
      lastBossSummon: this.lastBossSummon,
      lastDraw: this.lastDraw,
      lastCoinDice: this.lastCoinDice,
      lastReveal: this.lastReveal,
      lastNegated: this.lastNegated,
      lastPhaseAction: this.lastPhaseAction,
      targetedCards: this.targetedCards.length > 0 ? this.targetedCards : undefined,
      events: this.visualEvents.map((ev) => this.sanitizeEventForViewer(ev, viewer)),
    };
  }
}
