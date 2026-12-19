import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Sparkles, Clock, BookOpen, X, Volume2, VolumeX, Send, ScrollText, LogOut, Eye } from 'lucide-react';
import {
  LOCATION,
  PHASE,
  POS,
  getEffectiveChainSetting,
  shouldAutoPassSelectChain,
  type ChainSetting,
  type DuelBoardState,
  type DuelPrompt,
  type DuelResponsePayload,
  type DuelVisualEvent,
  type FieldCardView,
  type FormatInfo,
  type RoomPlayerInfo,
} from '@yugi/shared';
import { CardArtwork, CardBackSvg } from './CardArtwork';
import { CardInspector } from './CardInspector';
import { DuelPromptModal } from './DuelPromptModal';
import { soundManager } from '../services/soundManager';
import { loadCardImageUrl } from '../services/cardImageCache';

interface DuelBoard25DProps {
  board: DuelBoardState;
  formatInfo?: FormatInfo;
  mySeat: 0 | 1 | 'spectator';
  playersInfo: [RoomPlayerInfo | null, RoomPlayerInfo | null];
  pendingPrompt: DuelPrompt | null;
  awaitingSeat: 0 | 1 | null;
  chatMessages?: Array<{ sender: string; text: string; timestamp: number }>;
  onSendChat?: (text: string) => void;
  onRespond: (resp: DuelResponsePayload) => void;
  onSetChain: (setting: ChainSetting) => void;
  onSetChainOverride?: (setting: ChainSetting | null) => void;
  onSurrender: () => void;
  onLeaveRoom?: () => void;
  onTimelineBusyChange?: (busy: boolean) => void;
  duelEndResult?: {
    outcome: 'victory' | 'defeat' | 'finished';
    buttonLabel: string;
    wagerOutcome?: {
      potAwarded: number;
      myNetDelta: number;
      duelPointsAfter?: number;
    };
    onContinue: () => void;
  } | null;
}

interface ActionMenuEntry {
  label: string;
  onSelect: () => void;
}

const FINAL_BLOW_PHRASES = [
  'REMATALO',
  'ES EL FINAL',
  'AQUÍ TERMINA ESTO',
  'BIEN JUGADO',
  'OOOOOAAAAAAAAAAA',
  'Hoy se come, familia',
  'Ahora quién se ríe?',
  'Nos vemos en el infierno',
  'Capurro puto',
  'Se terminó',
  'Cómo se le sube la dificultad al bot?',
  'Buena salvada',
  'Cuántas copas tenés?',
];

function shufflePhrases(list: string[]): string[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function CompactLpStrip({
  nickname,
  lp,
  timeSec,
  isThinking,
  isTurnActive,
  isSelf,
  leftSlot,
  rightSlot,
}: {
  nickname: string;
  lp: number;
  timeSec: number;
  isThinking: boolean;
  isTurnActive: boolean;
  isSelf: boolean;
  leftSlot?: React.ReactNode;
  rightSlot?: React.ReactNode;
}) {
  const [displayLp, setDisplayLp] = useState(lp);
  const [liveTimeSec, setLiveTimeSec] = useState(() => Math.max(0, Math.min(240, timeSec)));
  const [delta, setDelta] = useState<{ val: number; key: number } | null>(null);
  const prevLpRef = useRef(lp);

  useEffect(() => {
    setLiveTimeSec(Math.max(0, Math.min(240, timeSec)));
  }, [timeSec]);

  useEffect(() => {
    if (!isThinking) return;
    const id = setInterval(() => {
      setLiveTimeSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [isThinking]);

  useEffect(() => {
    const prev = prevLpRef.current;
    if (prev === lp) return;
    prevLpRef.current = lp;
    const diff = lp - prev;
    setDelta({ val: diff, key: Date.now() });

    const start = displayLp;
    const startTime = performance.now();
    const duration = 550;
    let rafId = 0;

    const tick = (now: number) => {
      const p = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplayLp(Math.round(start + (lp - start) * eased));
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    const clearDelta = setTimeout(() => setDelta(null), 1450);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(clearDelta);
    };
  }, [lp]);

  const clampedTime = Math.max(0, Math.min(240, liveTimeSec));
  const m = Math.floor(clampedTime / 60);
  const s = clampedTime % 60;
  const clock = `${m}:${String(s).padStart(2, '0')}`;

  return (
    <div
      data-ui-control="true"
      className={`relative w-full h-9 sm:h-10 px-2.5 sm:px-3.5 flex items-center justify-between gap-2 shrink-0 z-30 transition-all duration-300 ${
        isSelf ? 'border-t' : 'border-b'
      } ${
        isTurnActive
          ? isSelf
            ? 'bg-gradient-to-r from-emerald-950/95 via-slate-900/95 to-slate-950/95 border-emerald-400 shadow-[0_-2px_18px_rgba(52,211,153,0.35)]'
            : 'bg-gradient-to-r from-amber-950/95 via-slate-900/95 to-slate-950/95 border-amber-400 shadow-[0_2px_18px_rgba(251,191,36,0.35)]'
          : 'bg-slate-950/92 border-slate-800/80'
      }`}
    >
      {/* Strictly single-line "Nombre LP 8000" + turn indicator */}
      <div className="relative flex items-center gap-2 min-w-0">
        {leftSlot && <div className="flex items-center gap-1.5 shrink-0">{leftSlot}</div>}
        {isTurnActive && (
          <span
            title="Turno activo"
            className={`w-2 h-2 rounded-full shrink-0 animate-pulse ${
              isSelf ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-amber-400 shadow-[0_0_8px_#fbbf24]'
            }`}
          />
        )}
        <span className="font-bold text-xs sm:text-sm text-slate-100 truncate max-w-[96px] sm:max-w-[160px]">
          {nickname}
        </span>
        <span
          className={`font-mono font-black text-xs sm:text-base whitespace-nowrap ${
            isSelf ? 'text-emerald-400' : 'text-rose-400'
          }`}
        >
          LP {displayLp}
        </span>
        <span
          className={`hidden min-[380px]:inline-flex items-center gap-0.5 text-[10px] font-mono ${
            isThinking ? 'text-amber-300 font-bold' : 'text-slate-500'
          }`}
        >
          <Clock className="w-2.5 h-2.5" />
          {clock}
        </span>

        {delta && (
          <span
            key={delta.key}
            className={`animate-lp-delta pointer-events-none absolute ${
              isSelf ? '-top-6' : 'top-6'
            } left-16 font-mono font-black text-sm drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)] z-50 ${
              delta.val > 0 ? 'text-emerald-400' : 'text-red-400'
            }`}
          >
            {delta.val > 0 ? `+${delta.val}` : delta.val}
          </span>
        )}
      </div>

      {rightSlot && <div className="flex items-center gap-1.5 shrink-0">{rightSlot}</div>}
    </div>
  );
}

export function DuelBoard25D({
  board,
  formatInfo,
  mySeat,
  playersInfo,
  pendingPrompt,
  awaitingSeat,
  chatMessages = [],
  onSendChat,
  onRespond,
  onSetChain,
  onSetChainOverride,
  onSurrender,
  onLeaveRoom,
  onTimelineBusyChange,
  duelEndResult,
}: DuelBoard25DProps) {
  const { t } = useTranslation();

  // Perspective: bottom = mySeat (or seat 0 for spectators), top = opponent
  const bottomSeat: 0 | 1 = mySeat === 1 ? 1 : 0;
  const topSeat: 0 | 1 = bottomSeat === 0 ? 1 : 0;

  const bottomBoard = board.players[bottomSeat];
  const topBoard = board.players[topSeat];
  const bottomMeta = playersInfo[bottomSeat];
  const topMeta = playersInfo[topSeat];

  const [inspected, setInspected] = useState<{
    code: number;
    visualId: number;
    name?: string;
    effectiveName?: string;
    atk?: number;
    baseAtk?: number;
    def?: number;
    baseDef?: number;
    level?: number;
    type?: number;
    baseType?: number;
    attribute?: number;
    baseAttribute?: number;
    race?: number;
    baseRace?: number;
  }>({
    code: 0,
    visualId: 0,
  });

  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [pileModal, setPileModal] = useState<{ title: string; cards: FieldCardView[] } | null>(null);
  const [turnBanner, setTurnBanner] = useState<string | null>(null);
  const [phaseBanner, setPhaseBanner] = useState<{ label: string; key: number } | null>(null);
  const [handSelectedIndices, setHandSelectedIndices] = useState<number[]>([]);
  const [attackAnim, setAttackAnim] = useState<{
    seat: 0 | 1;
    seq: number;
    visualId: number;
    dir: 'up' | 'down';
    startX: number;
    startY: number;
    width: number;
    phase: 'windup';
  } | null>(null);
  const [attackFlight, setAttackFlight] = useState<{
    seat: 0 | 1;
    seq: number;
    visualId: number;
    startX: number;
    startY: number;
    width: number;
    dx: number;
    dy: number;
    pullX: number;
    pullY: number;
    rotDeg: number;
    tiltDeg: number;
    key: number;
  } | null>(null);
  const [hitSparkPoint, setHitSparkPoint] = useState<{
    x: number;
    y: number;
    key: number;
  } | null>(null);
  const [preAttackLethal, setPreAttackLethal] = useState<boolean>(false);
  const [marqueePhrases, setMarqueePhrases] = useState<string[]>(() => shufflePhrases(FINAL_BLOW_PHRASES));
  const [showEndOverlay, setShowEndOverlay] = useState<boolean>(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rivalHandRef = useRef<HTMLDivElement | null>(null);
  const matRef = useRef<HTMLDivElement | null>(null);
  const [matFit, setMatFit] = useState<{ scale: number; rotateDeg: number }>({ scale: 1, rotateDeg: 0 });
  const matFitRef = useRef(matFit);
  matFitRef.current = matFit;
  const impactCoordRef = useRef<{ x: number; y: number } | null>(null);
  const attackCleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [shakeLevel, setShakeLevel] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [shuffleAnim, setShuffleAnim] = useState<{ target: 'deck' | 'hand' | 'set_cards'; seat: 0 | 1 } | null>(null);
  const [flyToDeckAnim, setFlyToDeckAnim] = useState<{ seat: 0 | 1; visualId: number; key: number } | null>(null);
  const [bossSummonAnim, setBossSummonAnim] = useState<{ seat: 0 | 1; seq: number; key: number } | null>(null);
  const [zoneArriveAnim, setZoneArriveAnim] = useState<{
    seat: 0 | 1;
    loc: number;
    seq: number;
    cls: string;
    fromY?: number;
    key: number;
  } | null>(null);
  const [zonePlaceAnim, setZonePlaceAnim] = useState<{
    seat: 0 | 1;
    loc: number;
    seq: number;
    code: number;
    visualId: number;
    pos: number;
    cls: string;
    endX: number;
    endY: number;
    fromDx: number;
    fromDy: number;
    width: number;
    isOpponentSide: boolean;
    key: number;
  } | null>(null);
  const [zoneDepartAnim, setZoneDepartAnim] = useState<{
    seat: 0 | 1;
    loc: number;
    seq: number;
    code: number;
    visualId: number;
    pos: number;
    cls: string;
    startX: number;
    startY: number;
    width: number;
    dx: number;
    dy: number;
    isOpponentSide: boolean;
    key: number;
  } | null>(null);
  const [targetPulseZones, setTargetPulseZones] = useState<Array<{ seat: 0 | 1; loc: number; seq: number }> | null>(
    null
  );
  const [counterPulseZone, setCounterPulseZone] = useState<{
    seat: 0 | 1;
    loc: number;
    seq: number;
    delta: number;
    key: number;
  } | null>(null);
  const [handRise, setHandRise] = useState<{ seat: 0 | 1; key: number } | null>(null);
  const [handShuffle, setHandShuffle] = useState<{ seat: 0 | 1; key: number } | null>(null);
  const [handArriveAnim, setHandArriveAnim] = useState<{
    seat: 0 | 1;
    visualId: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    width: number;
    key: number;
  } | null>(null);
  const [pilePulse, setPilePulse] = useState<{
    seat: 0 | 1;
    loc: number;
    visualId: number;
    destroyed?: boolean;
    key: number;
  } | null>(null);
  const [discardAnim, setDiscardAnim] = useState<{ visualId: number; key: number } | null>(null);
  const [graveFlightAnim, setGraveFlightAnim] = useState<{
    fromSeat: 0 | 1;
    fromLoc: number;
    fromSeq: number;
    toSeat: 0 | 1;
    code: number;
    visualId: number;
    name?: string;
    originLabel: string;
    ownerNickname: string;
    isSelfOwner: boolean;
    isDestroyed: boolean;
    midX: number;
    midY: number;
    startDx: number;
    startDy: number;
    endDx: number;
    endDy: number;
    key: number;
  } | null>(null);
  const [exodiaAnim, setExodiaAnim] = useState<{
    winnerSeat: 0 | 1 | 'draw';
    pieces: number[];
    revealedCount: number;
    obliterateActive: boolean;
    settledAfterTimeline: boolean;
  } | null>(null);
  const [negatedAnim, setNegatedAnim] = useState<{ visualId: number; name?: string; key: number } | null>(null);
  const [coinDiceBanner, setCoinDiceBanner] = useState<{
    kind: 'coin' | 'dice';
    results: number[];
    cardVisualId?: number;
    displayNum?: number;
    settled: boolean;
    key: number;
  } | null>(null);
  const [revealCutIn, setRevealCutIn] = useState<{
    cards: Array<{
      code: number;
      visualId: number;
      name?: string;
      controller?: 0 | 1;
      location?: number;
      sequence?: number;
    }>;
    key: number;
  } | null>(null);
  const duelChatListRef = useRef<HTMLDivElement | null>(null);
  const [deckMenuOpen, setDeckMenuOpen] = useState(false);
  const [confirmSurrender, setConfirmSurrender] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [isCompactScreen, setIsCompactScreen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth < 1024
  );
  const [attackVectorLine, setAttackVectorLine] = useState<{
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    isDirect: boolean;
  } | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [muted, setMuted] = useState(() => soundManager.isMuted());
  const [musicVol, setMusicVol] = useState(() => soundManager.getMusicVolume());
  const [sfxVol, setSfxVol] = useState(() => soundManager.getSfxVolume());
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);

  const isFreshDuelInit = board.turnCount <= 1 && (board.events?.length ?? 0) <= 12;
  const [openingRevealCount, setOpeningRevealCount] = useState<number>(() => (isFreshDuelInit ? 0 : 99));
  const [displayTurnCount, setDisplayTurnCount] = useState<number>(board.turnCount);
  const [displayTurnPlayer, setDisplayTurnPlayer] = useState<0 | 1>(board.turnPlayer);
  const [displayPhase, setDisplayPhase] = useState<number>(() => (isFreshDuelInit ? PHASE.DRAW : board.phase));
  const [displayLp, setDisplayLp] = useState<[number, number]>([board.players[0].lp, board.players[1].lp]);
  const [centerLpDelta, setCenterLpDelta] = useState<{ label: string; positive: boolean; key: number } | null>(null);
  const [activationCutIn, setActivationCutIn] = useState<{
    code: number;
    visualId: number;
    name?: string;
    key: number;
  } | null>(null);

  // Unified strictly sequential FIFO timeline queue
  interface TimelineStep {
    durationMs: number;
    manualContinue?: boolean;
    sourceEvent?: DuelVisualEvent;
    start: () => void;
    stop: () => void;
  }

  const timelineQueueRef = useRef<TimelineStep[]>([]);
  const isPlayingTimelineRef = useRef<boolean>(false);
  const resumeManualStepRef = useRef<(() => void) | null>(null);
  const activeTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const lastProcessedEventIdRef = useRef<number>(
    isFreshDuelInit
      ? 0
      : board.events && board.events.length > 0
        ? board.events[board.events.length - 1].id
        : 0
  );
  const [isTimelineBusy, setIsTimelineBusy] = useState<boolean>(isFreshDuelInit);
  const [queuedEventsView, setQueuedEventsView] = useState<DuelVisualEvent[]>([]);
  const [activeStepEvent, setActiveStepEvent] = useState<DuelVisualEvent | null>(null);
  const [displayedHands, setDisplayedHands] = useState<[FieldCardView[], FieldCardView[]]>(() => {
    if (!isFreshDuelInit) return [board.players[0].hand, board.players[1].hand];
    // Fresh duel: hide cards whose draw events will be animated by the timeline
    const pending: [number, number] = [0, 0];
    for (const ev of board.events ?? []) {
      if (ev.type === 'draw') pending[ev.seat] += ev.count;
    }
    return [
      board.players[0].hand.slice(0, Math.max(0, board.players[0].hand.length - pending[0])),
      board.players[1].hand.slice(0, Math.max(0, board.players[1].hand.length - pending[1])),
    ];
  });
  const displayedHandsRef = useRef(displayedHands);
  displayedHandsRef.current = displayedHands;
  const latestBoardRef = useRef<DuelBoardState>(board);
  latestBoardRef.current = board;
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    onTimelineBusyChange?.(isTimelineBusy);
  }, [isTimelineBusy, onTimelineBusyChange]);

  const registerSubTimer = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      activeTimersRef.current = activeTimersRef.current.filter((x) => x !== id);
      fn();
    }, ms);
    activeTimersRef.current.push(id);
    return id;
  };

  const syncWaitingEventsState = () => {
    const waiting = timelineQueueRef.current
      .map((s) => s.sourceEvent)
      .filter((ev): ev is DuelVisualEvent => Boolean(ev));
    setQueuedEventsView(waiting);
  };

  const pumpTimeline = () => {
    if (isPlayingTimelineRef.current) return;
    if (timelineQueueRef.current.length === 0) {
      const cur = latestBoardRef.current;
      const hasUnprocessed = (cur.events ?? []).some((ev) => ev.id > lastProcessedEventIdRef.current);
      if (hasUnprocessed) {
        setActiveStepEvent(null);
        setZoneDepartAnim(null);
        setGraveFlightAnim(null);
        setZonePlaceAnim(null);
        setZoneArriveAnim(null);
        setBossSummonAnim(null);
        return;
      }
      setIsTimelineBusy(false);
      setQueuedEventsView([]);
      setActiveStepEvent(null);
      setZoneDepartAnim(null);
      setGraveFlightAnim(null);
      setZonePlaceAnim(null);
      setZoneArriveAnim(null);
      setBossSummonAnim(null);
      // Self-heal displayed counters against latest authoritative board when idle
      setDisplayTurnCount(cur.turnCount);
      setDisplayTurnPlayer(cur.turnPlayer);
      setDisplayPhase(cur.phase);
      setDisplayLp([cur.players[0].lp, cur.players[1].lp]);
      setDisplayedHands([cur.players[0].hand, cur.players[1].hand]);
      return;
    }

    const next = timelineQueueRef.current.shift()!;
    isPlayingTimelineRef.current = true;
    setIsTimelineBusy(true);
    setActiveStepEvent(next.sourceEvent ?? null);
    syncWaitingEventsState();

    try {
      next.start();
    } catch {
      // Never allow an animation callback error to stall the queue
    }

    if (next.manualContinue) {
      resumeManualStepRef.current = () => {
        resumeManualStepRef.current = null;
        try {
          next.stop();
        } catch {
          // Ignore cleanup errors
        }
        isPlayingTimelineRef.current = false;
        pumpTimeline();
      };
      return;
    }

    registerSubTimer(() => {
      try {
        next.stop();
      } catch {
        // Ignore cleanup errors
      }
      isPlayingTimelineRef.current = false;
      pumpTimeline();
    }, next.durationMs);
  };

  const enqueueTimelineSteps = (steps: TimelineStep[]) => {
    if (steps.length === 0) return;
    timelineQueueRef.current.push(...steps);
    syncWaitingEventsState();
    setIsTimelineBusy(true);
    pumpTimeline();
  };

  const computeZoneDestOffset = (
    fromSeat: 0 | 1,
    fromLoc: number,
    fromSeq: number,
    toSeat: 0 | 1,
    toLoc: number
  ): { dx: number; dy: number } => {
    const isBottom = fromSeat === bottomSeat;
    const destBottom = toSeat === bottomSeat;
    const col = isBottom ? fromSeq : 4 - fromSeq; // 0..4 left-to-right inside center 5 cols

    if (toLoc === LOCATION.GRAVE || toLoc === LOCATION.REMOVED) {
      // Bottom GY/Banish is col 6 (right); Top GY/Banish is col 0 (left)
      const dx = destBottom ? (5 - col) * 90 : -(col + 1) * 90;
      const dy =
        fromSeat !== toSeat
          ? destBottom
            ? 145
            : -145
          : fromLoc === LOCATION.SZONE
            ? isBottom
              ? -68
              : 68
            : 0;
      return { dx, dy };
    }
    if (toLoc === LOCATION.DECK) {
      const dx = destBottom ? (5 - col) * 90 : -(col + 1) * 90;
      const dy = destBottom ? 75 : -75;
      return { dx, dy };
    }
    if (toLoc === LOCATION.EXTRA) {
      const dx = destBottom ? -(col + 1) * 90 : (5 - col) * 90;
      const dy = destBottom ? 75 : -75;
      return { dx, dy };
    }
    // LOCATION.HAND
    return {
      dx: (2 - col) * 65,
      dy: destBottom ? 140 : -140,
    };
  };

  // Start duel music + Opening Turn 1 Banner + Sequential Opening 5-Card Draw on mount
  useEffect(() => {
    soundManager.playSfx('Start Duel');
    soundManager.startDuelMusic();

    if (isFreshDuelInit) {
      const initSteps: TimelineStep[] = [];
      if (mySeat !== 'spectator') {
        initSteps.push({
          durationMs: 1200,
          start: () => {
            setTurnBanner(
              latestBoardRef.current.turnPlayer === mySeat
                ? tRef.current('room.goFirstBanner')
                : tRef.current('room.goSecondBanner')
            );
          },
          stop: () => setTurnBanner(null),
        });
      }
      for (let i = 1; i <= 5; i++) {
        initSteps.push({
          durationMs: 195,
          start: () => {
            soundManager.playSfx('Draw');
            setOpeningRevealCount(i);
          },
          stop: () => {},
        });
      }
      initSteps.push({
        durationMs: 60,
        start: () => setOpeningRevealCount(99),
        stop: () => {},
      });
      enqueueTimelineSteps(initSteps);
    }

    return () => {
      soundManager.stopDuelMusic();
      activeTimersRef.current.forEach(clearTimeout);
      activeTimersRef.current = [];
      if (attackCleanupTimerRef.current) {
        clearTimeout(attackCleanupTimerRef.current);
        attackCleanupTimerRef.current = null;
      }
      isPlayingTimelineRef.current = false;
      resumeManualStepRef.current = null;
      timelineQueueRef.current = [];
    };
  }, []);

  // Auto-scroll duel chat to bottom when new messages arrive
  useEffect(() => {
    const el = duelChatListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages.length]);

  // If duel ended while a manual reveal pause is open, release it so end overlay isn't blocked
  useEffect(() => {
    if (duelEndResult && resumeManualStepRef.current) {
      resumeManualStepRef.current();
    }
  }, [duelEndResult]);

  // Reset in-hand selection when prompt changes
  useEffect(() => {
    setHandSelectedIndices([]);
  }, [pendingPrompt]);

  // Track compact/mobile viewport (< 1024px) where left CardInspector sidebar is hidden
  useEffect(() => {
    const onResize = () => setIsCompactScreen(window.innerWidth < 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Compute live screen-space arrow from attacking monster to target monster (or direct attack target)
  useEffect(() => {
    const atk = board.lastAttack;
    if (!atk || atk.status !== 'declared' || attackFlight) {
      setAttackVectorLine(null);
      return;
    }

    const updateVector = () => {
      const atkEl = document.querySelector(
        `[data-zone-key="${atk.attackerSeat}-${LOCATION.MZONE}-${atk.attackerSeq}"]`
      ) as HTMLElement | null;
      const isDirect = atk.defenderSeq === 255;
      const defEl = (
        isDirect
          ? document.querySelector(`[data-hand-row="${atk.defenderSeat}"]`)
          : document.querySelector(`[data-zone-key="${atk.defenderSeat}-${LOCATION.MZONE}-${atk.defenderSeq}"]`)
      ) as HTMLElement | null;

      if (!atkEl || !defEl) {
        setAttackVectorLine(null);
        return;
      }
      const aRect = atkEl.getBoundingClientRect();
      const dRect = defEl.getBoundingClientRect();
      setAttackVectorLine({
        fromX: Math.round(aRect.left + aRect.width / 2),
        fromY: Math.round(aRect.top + aRect.height / 2),
        toX: Math.round(dRect.left + dRect.width / 2),
        toY: Math.round(dRect.top + dRect.height / 2),
        isDirect,
      });
    };

    updateVector();
    const raf = requestAnimationFrame(updateVector);
    window.addEventListener('resize', updateVector);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateVector);
    };
  }, [board.lastAttack, attackAnim, attackFlight, matFit]);

  // Keep displayedHands synced with board.players unless an animation that touches that seat's hand
  // (draw, add-to-hand, leave-hand, hand shuffle) is active, queued, or not yet enqueued.
  useEffect(() => {
    const unprocessed = (board.events ?? []).filter((ev) => ev.id > lastProcessedEventIdRef.current);
    const allEvs = [...(activeStepEvent ? [activeStepEvent] : []), ...queuedEventsView, ...unprocessed];
    const touchesHand = (ev: DuelVisualEvent, seat: 0 | 1) =>
      (ev.type === 'draw' && ev.seat === seat) ||
      (ev.type === 'shuffle' && ev.target === 'hand' && ev.seat === seat) ||
      (ev.type === 'summon' && ev.summonKind !== 'flip' && ev.seat === seat) ||
      (ev.type === 'set_card' && ev.seat === seat) ||
      (ev.type === 'move' &&
        ((ev.toLoc === LOCATION.HAND && ev.toSeat === seat) || (ev.fromLoc === LOCATION.HAND && ev.fromSeat === seat)));
    setDisplayedHands((prev) => {
      const hold0 = allEvs.some((ev) => touchesHand(ev, 0));
      const hold1 = allEvs.some((ev) => touchesHand(ev, 1));
      const next0 = hold0 ? prev[0] : board.players[0].hand;
      const next1 = hold1 ? prev[1] : board.players[1].hand;
      if (next0 === prev[0] && next1 === prev[1]) return prev;
      return [next0, next1];
    });
  }, [board.players, board.events, activeStepEvent, queuedEventsView]);

  const updateDisplayedHand = (seat: 0 | 1, fn: (hand: FieldCardView[]) => FieldCardView[]) => {
    setDisplayedHands((prev) => {
      const nextHand = fn(prev[seat]);
      if (nextHand === prev[seat]) return prev;
      return seat === 0 ? [nextHand, prev[1]] : [prev[0], nextHand];
    });
  };

  // Find the card that arrived in hand: multiset diff (by code) between authoritative hand and shown hand
  const pickArrivingHandCard = (seat: 0 | 1, preferCode?: number): FieldCardView => {
    const shown = displayedHandsRef.current[seat];
    const final = latestBoardRef.current.players[seat].hand;
    const remaining = new Map<number, number>();
    for (const c of shown) remaining.set(c.code, (remaining.get(c.code) ?? 0) + 1);
    const extras: FieldCardView[] = [];
    for (const c of final) {
      const n = remaining.get(c.code) ?? 0;
      if (n > 0) remaining.set(c.code, n - 1);
      else extras.push(c);
    }
    if (preferCode) {
      const m = extras.find((c) => c.code === preferCode);
      if (m) return m;
    }
    return (
      extras[0] ?? {
        code: 0,
        visualId: 0,
        controller: seat,
        location: LOCATION.HAND,
        sequence: shown.length,
        position: POS.FACEDOWN_DEFENSE,
      }
    );
  };

  // Remove a card that left the hand (known move from hand)
  const removeFromDisplayedHand = (seat: 0 | 1, code: number, seqHint?: number) => {
    updateDisplayedHand(seat, (arr) => {
      const codes = arr.map((c) => c.code);
      let idx = -1;
      if (seqHint !== undefined && arr[seqHint] && (arr[seqHint].code === code || arr[seqHint].code === 0)) idx = seqHint;
      if (idx < 0 && code) idx = codes.lastIndexOf(code);
      if (idx < 0) idx = codes.lastIndexOf(0);
      if (idx < 0 && seqHint !== undefined && seqHint < arr.length) idx = seqHint;
      if (idx < 0) return arr;
      return arr.filter((_, i) => i !== idx);
    });
  };

  // Remove a card from shown hand only if it is over-represented compared to the authoritative hand
  // (e.g. summoned/set from hand while the hand is held for other pending animations)
  const reconcileHandLeave = (seat: 0 | 1, code: number) => {
    updateDisplayedHand(seat, (arr) => {
      const final = latestBoardRef.current.players[seat].hand;
      const cnt = (a: FieldCardView[], c: number) => a.filter((x) => x.code === c).length;
      const codes = arr.map((c) => c.code);
      let idx = -1;
      if (code && cnt(arr, code) > cnt(final, code)) idx = codes.lastIndexOf(code);
      else if (arr.length > final.length && cnt(arr, 0) > cnt(final, 0)) idx = codes.lastIndexOf(0);
      if (idx < 0) return arr;
      return arr.filter((_, i) => i !== idx);
    });
  };

  // Reorder the shown cards following targetCodes (if visible) or the authoritative hand order
  const reorderDisplayedHandLikeBoard = (seat: 0 | 1, targetCodes?: number[]) => {
    updateDisplayedHand(seat, (arr) => {
      const final = latestBoardRef.current.players[seat].hand;
      const pool = new Map<number, FieldCardView[]>();
      for (const c of arr) pool.set(c.code, [...(pool.get(c.code) ?? []), c]);
      const out: FieldCardView[] = [];

      if (targetCodes && targetCodes.length === arr.length && targetCodes.some((c) => c > 0)) {
        for (const code of targetCodes) {
          const list = pool.get(code);
          if (list && list.length > 0) {
            out.push(list.shift()!);
          } else {
            const match = final.find((c) => c.code === code);
            if (match) out.push(match);
          }
        }
      } else {
        for (const c of final) {
          const list = pool.get(c.code);
          if (list && list.length > 0) {
            list.shift();
            out.push(c);
          }
        }
      }

      for (const list of pool.values()) out.push(...list);
      return out;
    });
  };

  const launchZonePlaceAnim = (params: {
    seat: 0 | 1;
    loc: number;
    seq: number;
    code: number;
    visualId: number;
    pos: number;
    cls: string;
    fromSelector?: string;
    key: number;
  }) => {
    const toEl = document.querySelector(`[data-zone-key="${params.seat}-${params.loc}-${params.seq}"]`) as HTMLElement | null;
    const fromEl = params.fromSelector ? (document.querySelector(params.fromSelector) as HTMLElement | null) : null;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
    const toRect = toEl?.getBoundingClientRect();
    const fromRect = fromEl?.getBoundingClientRect();
    const endX = toRect ? toRect.left + toRect.width / 2 : vw / 2;
    const endY = toRect ? toRect.top + toRect.height / 2 : params.seat === bottomSeat ? vh * 0.6 : vh * 0.4;
    const startX = fromRect ? fromRect.left + fromRect.width / 2 : endX;
    const startY = fromRect ? fromRect.top + fromRect.height / 2 : params.seat === bottomSeat ? vh * 0.85 : vh * 0.12;
    const baseWidth = vw >= 1024 ? 80 : vw >= 640 ? 64 : 44;
    const width = Math.round(baseWidth * matFitRef.current.scale);

    setZonePlaceAnim({
      seat: params.seat,
      loc: params.loc,
      seq: params.seq,
      code: params.code,
      visualId: params.visualId,
      pos: params.pos,
      cls: params.cls,
      endX,
      endY,
      fromDx: startX - endX,
      fromDy: startY - endY,
      width,
      isOpponentSide: params.seat === topSeat,
      key: params.key,
    });
  };

  const launchHandArriveFlight = (
    toSeat: 0 | 1,
    fromSelector: string,
    visualId: number,
    key: number,
    outsideHand = false
  ) => {
    const fromEl = document.querySelector(fromSelector) as HTMLElement | null;
    const toEl = document.querySelector(`[data-hand-row="${toSeat}"]`) as HTMLElement | null;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
    const fromRect = fromEl?.getBoundingClientRect();
    const toRect = toEl?.getBoundingClientRect();
    const startX = fromRect ? fromRect.left + fromRect.width / 2 : vw * 0.78;
    const startY = fromRect ? fromRect.top + fromRect.height / 2 : vh * 0.5;
    let endX = toRect ? toRect.left + toRect.width / 2 : vw / 2;
    let endY = toRect ? toRect.top + toRect.height / 2 : toSeat === bottomSeat ? vh * 0.82 : vh * 0.14;
    let width = fromRect ? Math.max(40, Math.min(72, fromRect.width * 0.9)) : 52;
    if (outsideHand && toEl) {
      // Park the card just below (own) / above (rival) the hand, where the new last slot will be
      const cards = toEl.querySelectorAll('[data-hand-card]');
      const lastRect = cards.length > 0 ? (cards[cards.length - 1] as HTMLElement).getBoundingClientRect() : null;
      const cw = lastRect?.width ?? (toSeat === bottomSeat ? 74 : 40);
      const ch = cw * (614 / 421);
      width = cw;
      if (lastRect) endX = lastRect.right + cw * 0.35;
      if (toRect) {
        endY =
          toSeat === bottomSeat
            ? Math.min(vh - ch * 0.35, toRect.bottom + ch * 0.55)
            : Math.max(ch * 0.35, toRect.top - ch * 0.55);
      }
    }
    setHandArriveAnim({
      seat: toSeat,
      visualId,
      startX,
      startY,
      dx: endX - startX,
      dy: endY - startY,
      width,
      key,
    });
  };

  // Enqueue every new DuelVisualEvent into the strictly sequential timeline queue
  useEffect(() => {
    const evs = board.events ?? [];
    if (evs.length === 0) return;
    const fresh = evs.filter((ev) => ev.id > lastProcessedEventIdRef.current);
    if (fresh.length === 0) return;
    lastProcessedEventIdRef.current = fresh[fresh.length - 1].id;

    // Preload full-resolution card images ahead of their timeline steps so face-up reveals & Exodia pieces render crisp immediately
    for (const ev of fresh) {
      if ('visualId' in ev && typeof ev.visualId === 'number' && ev.visualId > 0) {
        void loadCardImageUrl(ev.visualId, false);
      } else if (ev.type === 'exodia_win') {
        for (const pieceCode of ev.pieces) {
          void loadCardImageUrl(pieceCode, false);
        }
      }
    }

    const stepsToPush: TimelineStep[] = [];

    // Two-phase hand arrival: card flies to a parking spot outside the hand, then rises face-up into its slot
    const pushHandArrivalStep = (
      seat: 0 | 1,
      fromSelector: string,
      sourceEvent: DuelVisualEvent,
      key: number,
      opts: { preferCode?: number; flightVisualId?: number } = {}
    ) => {
      stepsToPush.push({
        durationMs: 800,
        sourceEvent,
        start: () => {
          soundManager.playSfx('Draw');
          const card = pickArrivingHandCard(seat, opts.preferCode);
          if (card.visualId > 0) void loadCardImageUrl(card.visualId, false);
          const flightVid =
            opts.flightVisualId !== undefined
              ? opts.flightVisualId
              : latestBoardRef.current.deckReversed
                ? card.visualId
                : 0;
          launchHandArriveFlight(seat, fromSelector, flightVid, key, true);
          registerSubTimer(() => {
            setHandArriveAnim(null);
            updateDisplayedHand(seat, (arr) => [...arr, card]);
            setHandRise({ seat, key });
          }, 430);
        },
        stop: () => {
          setHandArriveAnim(null);
          setHandRise(null);
        },
      });
    };

    for (const ev of fresh) {
      const stepsBefore = stepsToPush.length;
      let handArrivalHandled = false;
      switch (ev.type) {
        case 'turn_change': {
          // Turn 1 banner is already handled by opening sequence; Turn >= 2 gets dedicated turn banner + SFX
          if (ev.turnCount <= 1) {
            stepsToPush.push({
              durationMs: 50,
              sourceEvent: ev,
              start: () => {
                setDisplayTurnCount(ev.turnCount);
                setDisplayTurnPlayer(ev.turnPlayer);
              },
              stop: () => {},
            });
          } else {
            stepsToPush.push({
              durationMs: 900,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('Turn Change');
                setDisplayTurnCount(ev.turnCount);
                setDisplayTurnPlayer(ev.turnPlayer);
                const pName = latestBoardRef.current.players[ev.turnPlayer]?.nickname ?? '';
                setTurnBanner(`${tRef.current('room.turn', { n: ev.turnCount })} — ${pName}`);
              },
              stop: () => setTurnBanner(null),
            });
          }
          break;
        }

        case 'phase_change': {
          stepsToPush.push({
            durationMs: 1080,
            sourceEvent: ev,
            start: () => {
              setDisplayPhase(ev.phase);
              if (ev.phase === PHASE.BATTLE_START || ev.phase === PHASE.BATTLE) {
                soundManager.playSfx('Battle Phase');
              }
              const label = tRef.current(`phases.${ev.phase}`, { defaultValue: '' });
              if (label) {
                setPhaseBanner({ label, key: ev.id });
              }
            },
            stop: () => setPhaseBanner(null),
          });
          break;
        }

        case 'draw': {
          const cardsToDraw = Math.max(1, ev.count);
          for (let c = 0; c < cardsToDraw; c++) {
            const singleDrawEv: DuelVisualEvent = { ...ev, count: 1 };
            const drawKey = ev.id * 100 + c;
            stepsToPush.push({
              durationMs: 420,
              sourceEvent: singleDrawEv,
              start: () => {
                soundManager.playSfx('Draw');
                const card = pickArrivingHandCard(ev.seat);
                if (card.visualId > 0) void loadCardImageUrl(card.visualId, false);
                updateDisplayedHand(ev.seat, (arr) => [...arr, card]);
                setHandRise({ seat: ev.seat, key: drawKey });
              },
              stop: () => {
                setHandRise(null);
              },
            });
          }
          break;
        }

        case 'summon': {
          const isBoss = ev.atk >= 2000 && ev.loc === LOCATION.MZONE && ev.summonKind !== 'flip';
          const dur = isBoss ? 820 : ev.summonKind === 'flip' ? 580 : 620;
          stepsToPush.push({
            durationMs: dur,
            sourceEvent: ev,
            start: () => {
              if (ev.summonKind === 'flip') {
                soundManager.playSfx('Flip');
                setZoneArriveAnim({ seat: ev.seat, loc: ev.loc, seq: ev.seq, cls: 'animate-card-flip', key: ev.id });
                return;
              }

              if (ev.summonKind === 'fusion') {
                soundManager.playSfx('Fusion Complete');
              } else if (ev.summonKind === 'normal' || ev.summonKind === 'tribute') {
                soundManager.playSfx('Normal Summon');
              } else {
                soundManager.playSfx('Special Summon');
              }

              const fromSelector =
                ev.summonKind === 'fusion' ||
                ev.summonKind === 'synchro' ||
                ev.summonKind === 'xyz' ||
                ev.summonKind === 'link'
                  ? `[data-pile-key="${ev.seat}-extra"]`
                  : `[data-hand-row="${ev.seat}"]`;
              const cls = isBoss
                ? 'animate-place-boss-slam'
                : ev.summonKind === 'normal' || ev.summonKind === 'tribute'
                  ? 'animate-place-normal-summon'
                  : 'animate-place-special-summon';

              launchZonePlaceAnim({
                seat: ev.seat,
                loc: ev.loc,
                seq: ev.seq,
                code: ev.code,
                visualId: ev.visualId,
                pos: ev.pos,
                cls,
                fromSelector,
                key: ev.id,
              });

              if (isBoss) {
                registerSubTimer(() => {
                  setShakeLevel(ev.atk >= 3000 ? 4 : 3);
                }, 420);
              }
            },
            stop: () => {
              setBossSummonAnim(null);
              setZoneArriveAnim(null);
              setZonePlaceAnim(null);
              setShakeLevel(0);
            },
          });
          break;
        }

        case 'set_card': {
          stepsToPush.push({
            durationMs: 460,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Flip');
              launchZonePlaceAnim({
                seat: ev.seat,
                loc: ev.loc,
                seq: ev.seq,
                code: 0,
                visualId: 0,
                pos: ev.pos ?? (ev.loc === LOCATION.MZONE ? POS.FACEDOWN_DEFENSE : POS.FACEDOWN_ATTACK),
                cls: 'animate-place-set-card',
                fromSelector: `[data-hand-row="${ev.seat}"]`,
                key: ev.id,
              });
            },
            stop: () => setZonePlaceAnim(null),
          });
          break;
        }

        case 'pos_change': {
          const wasFaceDown = (ev.prevPos & POS.FACEDOWN) !== 0;
          const nowFaceUp = (ev.newPos & POS.FACEUP) !== 0;
          const isFlipFace = wasFaceDown !== !nowFaceUp;
          stepsToPush.push({
            durationMs: 540,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Flip');
              setZoneArriveAnim({
                seat: ev.seat,
                loc: ev.loc,
                seq: ev.seq,
                cls: isFlipFace ? 'animate-card-flip' : 'animate-pos-change',
                key: ev.id,
              });
            },
            stop: () => setZoneArriveAnim(null),
          });
          break;
        }

        case 'move': {
          // 1) Departing from field (Tribute, Material, Destroy by Battle/Effect, Bounce, Send to GY/Banish, Control Change)
          if (ev.moveKind === 'control_change') {
            stepsToPush.push({
              durationMs: 660,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('Equip');
                launchZonePlaceAnim({
                  seat: ev.toSeat,
                  loc: ev.toLoc,
                  seq: ev.toSeq,
                  code: ev.code,
                  visualId: ev.visualId,
                  pos: ev.toPos,
                  cls: 'animate-place-flight',
                  fromSelector: `[data-zone-key="${ev.fromSeat}-${ev.fromLoc}-${ev.fromSeq}"]`,
                  key: ev.id,
                });
              },
              stop: () => setZonePlaceAnim(null),
            });
            break;
          }

          if (ev.moveKind === 'to_field') {
            const fromSelector =
              (ev.fromLoc & LOCATION.ONFIELD) !== 0
                ? `[data-zone-key="${ev.fromSeat}-${ev.fromLoc}-${ev.fromSeq}"]`
                : ev.fromLoc === LOCATION.GRAVE
                  ? `[data-pile-key="${ev.fromSeat}-grave"]`
                  : ev.fromLoc === LOCATION.REMOVED
                    ? `[data-pile-key="${ev.fromSeat}-banish"]`
                    : ev.fromLoc === LOCATION.DECK
                      ? `[data-pile-key="${ev.fromSeat}-deck"]`
                      : ev.fromLoc === LOCATION.EXTRA
                        ? `[data-pile-key="${ev.fromSeat}-extra"]`
                        : `[data-hand-row="${ev.fromSeat}"]`;
            stepsToPush.push({
              durationMs: 480,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('Confirm');
                launchZonePlaceAnim({
                  seat: ev.toSeat,
                  loc: ev.toLoc,
                  seq: ev.toSeq,
                  code: ev.code,
                  visualId: ev.visualId,
                  pos: ev.toPos,
                  cls: 'animate-place-flight',
                  fromSelector,
                  key: ev.id,
                });
              },
              stop: () => setZonePlaceAnim(null),
            });
            break;
          }

          // Unified sequential face-up contemplation & Graveyard flight (from Hand, Field, Deck, or Extra — own or rival!)
          if (ev.toLoc === LOCATION.GRAVE) {
            stepsToPush.push({
              durationMs: 1200,
              sourceEvent: ev,
              start: () => {
                if (ev.moveKind === 'tribute') soundManager.playSfx('Tribute');
                else if (ev.moveKind === 'material') soundManager.playSfx('Fusion');
                else if (ev.moveKind === 'destroy_battle') soundManager.playSfx('Monster destroyed by battle');
                else if (ev.moveKind === 'destroy_effect') soundManager.playSfx('Card destroyed by effect');
                else soundManager.playSfx('Flip');

                const onFieldLoc = ev.fromLoc & LOCATION.ONFIELD;
                const fromSelector =
                  onFieldLoc !== 0
                    ? `[data-zone-key="${ev.fromSeat}-${onFieldLoc}-${ev.fromSeq}"]`
                    : ev.fromLoc === LOCATION.DECK
                      ? `[data-pile-key="${ev.fromSeat}-deck"]`
                      : ev.fromLoc === LOCATION.EXTRA
                        ? `[data-pile-key="${ev.fromSeat}-extra"]`
                        : ev.fromLoc === LOCATION.REMOVED
                          ? `[data-pile-key="${ev.fromSeat}-banish"]`
                          : `[data-hand-row="${ev.fromSeat}"]`;
                const destSelector = `[data-pile-key="${ev.toSeat}-grave"]`;
                const fromEl = document.querySelector(fromSelector) as HTMLElement | null;
                const destEl = document.querySelector(destSelector) as HTMLElement | null;
                const matRect = matRef.current?.getBoundingClientRect();

                const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
                const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
                const fromRect = fromEl?.getBoundingClientRect();
                const destRect = destEl?.getBoundingClientRect();

                const startX = fromRect ? fromRect.left + fromRect.width / 2 : vw / 2;
                const startY = fromRect
                  ? fromRect.top + fromRect.height / 2
                  : ev.fromSeat === bottomSeat
                    ? vh * 0.82
                    : vh * 0.16;
                const endX = destRect
                  ? destRect.left + destRect.width / 2
                  : ev.toSeat === bottomSeat
                    ? vw * 0.76
                    : vw * 0.24;
                const endY = destRect
                  ? destRect.top + destRect.height / 2
                  : ev.toSeat === bottomSeat
                    ? vh * 0.58
                    : vh * 0.36;

                const matCx = matRect ? matRect.left + matRect.width / 2 : vw / 2;
                const matCy = matRect ? matRect.top + matRect.height / 2 : vh / 2;
                const midX = Math.round(matCx + (endX - matCx) * 0.28);
                const midY = Math.round(matCy + (ev.toSeat === bottomSeat ? 24 : -24));

                const originLabel =
                  onFieldLoc !== 0
                    ? 'Campo'
                    : ev.fromLoc === LOCATION.DECK
                      ? 'Baraja'
                      : ev.fromLoc === LOCATION.EXTRA
                        ? latestBoardRef.current.format === 'goat'
                          ? 'Fusion Deck'
                          : 'Extra Deck'
                        : 'Mano';
                const isDestroyed = ev.moveKind === 'destroy_battle' || ev.moveKind === 'destroy_effect';

                setGraveFlightAnim({
                  fromSeat: ev.fromSeat,
                  fromLoc: ev.fromLoc,
                  fromSeq: ev.fromSeq,
                  toSeat: ev.toSeat,
                  code: ev.code,
                  visualId: ev.visualId,
                  name: ev.name,
                  originLabel,
                  ownerNickname: latestBoardRef.current.players[ev.toSeat]?.nickname ?? '',
                  isSelfOwner: ev.toSeat === bottomSeat,
                  isDestroyed,
                  midX,
                  midY,
                  startDx: Math.round(startX - midX),
                  startDy: Math.round(startY - midY),
                  endDx: Math.round(endX - midX),
                  endDy: Math.round(endY - midY),
                  key: ev.id,
                });

                registerSubTimer(() => {
                  setPilePulse({
                    seat: ev.toSeat,
                    loc: LOCATION.GRAVE,
                    visualId: ev.visualId,
                    destroyed: isDestroyed,
                    key: ev.id,
                  });
                }, 740);
              },
              stop: () => {
                setGraveFlightAnim(null);
                setPilePulse(null);
              },
            });
            break;
          }

          if ((ev.fromLoc & LOCATION.ONFIELD) !== 0) {
            const fallbackOffset = computeZoneDestOffset(ev.fromSeat, ev.fromLoc, ev.fromSeq, ev.toSeat, ev.toLoc);
            const dur =
              ev.moveKind === 'destroy_battle'
                ? 760
                : ev.moveKind === 'destroy_effect'
                  ? 740
                  : ev.moveKind === 'tribute'
                    ? 690
                    : ev.moveKind === 'material'
                      ? 590
                      : 550;
            const cls =
              ev.moveKind === 'destroy_battle'
                ? 'animate-battle-shatter'
                : ev.moveKind === 'destroy_effect'
                  ? 'animate-destroy-tremble'
                  : ev.moveKind === 'tribute'
                    ? 'animate-tribute-fly'
                    : ev.moveKind === 'material'
                      ? 'animate-material-swirl'
                      : 'animate-bounce-return';

            stepsToPush.push({
              durationMs: dur,
              sourceEvent: ev,
              start: () => {
                if (ev.moveKind === 'tribute') soundManager.playSfx('Tribute');
                else if (ev.moveKind === 'material') soundManager.playSfx('Fusion');
                else if (ev.moveKind === 'destroy_battle') soundManager.playSfx('Monster destroyed by battle');
                else if (ev.moveKind === 'destroy_effect') soundManager.playSfx('Card destroyed by effect');
                else if (ev.moveKind === 'to_hand' || ev.moveKind === 'to_extra' || ev.moveKind === 'to_deck')
                  soundManager.playSfx('Bounce');

                const fromEl = document.querySelector(
                  `[data-zone-key="${ev.fromSeat}-${ev.fromLoc}-${ev.fromSeq}"]`
                ) as HTMLElement | null;
                const destSelector =
                  ev.toLoc === LOCATION.GRAVE
                    ? `[data-pile-key="${ev.toSeat}-grave"]`
                    : ev.toLoc === LOCATION.REMOVED
                      ? `[data-pile-key="${ev.toSeat}-banish"]`
                      : ev.toLoc === LOCATION.DECK
                        ? `[data-pile-key="${ev.toSeat}-deck"]`
                        : ev.toLoc === LOCATION.EXTRA
                          ? `[data-pile-key="${ev.toSeat}-extra"]`
                          : `[data-hand-row="${ev.toSeat}"]`;
                const destEl = document.querySelector(destSelector) as HTMLElement | null;

                const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
                const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
                const fromRect = fromEl?.getBoundingClientRect();
                const destRect = destEl?.getBoundingClientRect();

                const startX = fromRect ? fromRect.left + fromRect.width / 2 : vw / 2;
                const startY = fromRect ? fromRect.top + fromRect.height / 2 : vh / 2;
                const cardWidth = fromRect ? Math.max(44, Math.min(88, fromRect.width * 0.84)) : 60;
                const dx = destRect ? destRect.left + destRect.width / 2 - startX : fallbackOffset.dx;
                const dy = destRect ? destRect.top + destRect.height / 2 - startY : fallbackOffset.dy;

                setZoneDepartAnim({
                  seat: ev.fromSeat,
                  loc: ev.fromLoc,
                  seq: ev.fromSeq,
                  code: ev.code,
                  visualId: ev.visualId,
                  pos: ev.fromPos,
                  cls,
                  startX,
                  startY,
                  width: cardWidth,
                  dx,
                  dy,
                  isOpponentSide: ev.fromSeat === topSeat,
                  key: ev.id,
                });

                if (ev.toLoc === LOCATION.GRAVE || ev.toLoc === LOCATION.REMOVED) {
                  setPilePulse({
                    seat: ev.toSeat,
                    loc: ev.toLoc,
                    visualId: ev.visualId,
                    destroyed: ev.moveKind === 'destroy_battle' || ev.moveKind === 'destroy_effect',
                    key: ev.id,
                  });
                } else if (ev.toLoc === LOCATION.DECK) {
                  setFlyToDeckAnim({ seat: ev.toSeat, visualId: ev.visualId, key: ev.id });
                }
              },
              stop: () => {
                setZoneDepartAnim(null);
                setPilePulse(null);
                setFlyToDeckAnim(null);
              },
            });
            break;
          }

          // 2) Off-field moves: Discard (Hand -> GY), Add/Search to Hand, Mill/Banish from Deck/Hand/Extra, Return to Deck
          if (ev.moveKind === 'discard' || (ev.fromLoc === LOCATION.HAND && ev.toLoc === LOCATION.REMOVED)) {
            stepsToPush.push({
              durationMs: 650,
              sourceEvent: ev,
              start: () => {
                if (ev.moveKind === 'destroy_effect') soundManager.playSfx('Card destroyed by effect');
                else soundManager.playSfx('Flip');
                setDiscardAnim({ visualId: ev.visualId, key: ev.id });
                setPilePulse({ seat: ev.toSeat, loc: ev.toLoc, visualId: ev.visualId, key: ev.id });
              },
              stop: () => {
                setDiscardAnim(null);
                setPilePulse(null);
              },
            });
          } else if (ev.toLoc === LOCATION.HAND) {
            const fromSelector =
              ev.fromLoc === LOCATION.GRAVE
                ? `[data-pile-key="${ev.fromSeat}-grave"]`
                : ev.fromLoc === LOCATION.REMOVED
                  ? `[data-pile-key="${ev.fromSeat}-banish"]`
                  : ev.fromLoc === LOCATION.EXTRA
                    ? `[data-pile-key="${ev.fromSeat}-extra"]`
                    : `[data-pile-key="${ev.fromSeat}-deck"]`;
            handArrivalHandled = true;
            pushHandArrivalStep(ev.toSeat, fromSelector, ev, ev.id, {
              preferCode: ev.code,
              flightVisualId: ev.visualId,
            });
          } else if (ev.toLoc === LOCATION.DECK || ev.toLoc === LOCATION.EXTRA) {
            stepsToPush.push({
              durationMs: 480,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('Bounce');
                setFlyToDeckAnim({ seat: ev.toSeat, visualId: ev.visualId, key: ev.id });
              },
              stop: () => setFlyToDeckAnim(null),
            });
          } else if (ev.toLoc === LOCATION.GRAVE || ev.toLoc === LOCATION.REMOVED) {
            stepsToPush.push({
              durationMs: 520,
              sourceEvent: ev,
              start: () => {
                if (ev.moveKind === 'destroy_effect') soundManager.playSfx('Card destroyed by effect');
                else if (ev.moveKind === 'tribute') soundManager.playSfx('Tribute');
                else soundManager.playSfx('Flip');
                setDiscardAnim({ visualId: ev.visualId, key: ev.id });
                setPilePulse({
                  seat: ev.toSeat,
                  loc: ev.toLoc,
                  visualId: ev.visualId,
                  destroyed: ev.moveKind === 'destroy_effect',
                  key: ev.id,
                });
              },
              stop: () => {
                setDiscardAnim(null);
                setPilePulse(null);
              },
            });
          }
          break;
        }

        case 'activate': {
          stepsToPush.push({
            durationMs: 1000,
            sourceEvent: ev,
            start: () => {
              if (ev.code === 72302403) soundManager.playSfx('Swords of Revealing Light');
              else if (ev.isFieldSpell) soundManager.playSfx('Field Spell');
              else if (ev.isEquip) soundManager.playSfx('Equip');
              else if (ev.chainIndex > 1) soundManager.playSfx('Chain Link');
              else soundManager.playSfx('Card effect activates');

              setActivationCutIn({
                code: ev.code,
                visualId: ev.visualId,
                name: ev.name,
                key: ev.id,
              });
            },
            stop: () => setActivationCutIn(null),
          });
          break;
        }

        case 'target': {
          stepsToPush.push({
            durationMs: 480,
            sourceEvent: ev,
            start: () => setTargetPulseZones(ev.targets),
            stop: () => setTargetPulseZones(null),
          });
          break;
        }

        case 'equip': {
          stepsToPush.push({
            durationMs: 500,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Equip');
              setTargetPulseZones([ev.from, ev.to]);
            },
            stop: () => setTargetPulseZones(null),
          });
          break;
        }

        case 'counter': {
          stepsToPush.push({
            durationMs: 460,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Confirm');
              setCounterPulseZone({
                seat: ev.seat,
                loc: ev.loc,
                seq: ev.seq,
                delta: ev.delta,
                key: ev.id,
              });
            },
            stop: () => setCounterPulseZone(null),
          });
          break;
        }

        case 'negated': {
          stepsToPush.push({
            durationMs: 950,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Cancel');
              setNegatedAnim({ visualId: ev.visualId, name: ev.name, key: ev.id });
            },
            stop: () => setNegatedAnim(null),
          });
          break;
        }

        case 'attack_declare': {
          const dir = ev.attackerSeat === bottomSeat ? 'up' : 'down';

          // Wind-up stance in screen space: pull slightly back and pulse up/down repeatedly until confirmed or canceled
          stepsToPush.push({
            durationMs: 280,
            sourceEvent: ev,
            start: () => {
              const atkEl = document.querySelector(
                `[data-zone-key="${ev.attackerSeat}-${LOCATION.MZONE}-${ev.attackerSeq}"]`
              ) as HTMLElement | null;
              const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
              const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
              const atkRect = atkEl?.getBoundingClientRect();
              const startX = atkRect ? atkRect.left + atkRect.width / 2 : vw / 2;
              const startY = atkRect
                ? atkRect.top + atkRect.height / 2
                : ev.attackerSeat === bottomSeat
                  ? vh * 0.65
                  : vh * 0.35;
              const cardWidth = atkRect ? Math.max(48, Math.min(92, atkRect.width * 0.86)) : 64;

              setAttackAnim({
                seat: ev.attackerSeat,
                seq: ev.attackerSeq,
                visualId: ev.attackerVisualId,
                dir,
                startX,
                startY,
                width: cardWidth,
                phase: 'windup',
              });
            },
            stop: () => {
              // Leave in windup until attack_impact or attack_cancel resolves!
            },
          });
          break;
        }

        case 'attack_impact': {
          const isDirect = ev.defenderSeq === 255;
          const level: 1 | 2 | 3 | 4 =
            ev.atk >= 3000 ? 4 : ev.atk >= 2000 ? 3 : ev.atk >= 1000 ? 2 : 1;

          // Attack step ends AT IMPACT (240ms) so LP damage / destruction plays immediately
          // while the monster visually finishes returning to its slot!
          stepsToPush.push({
            durationMs: 245,
            sourceEvent: ev,
            start: () => {
              setPreAttackLethal(false);
              setAttackAnim(null);
              if (attackCleanupTimerRef.current) {
                clearTimeout(attackCleanupTimerRef.current);
                attackCleanupTimerRef.current = null;
              }

              const atkEl = document.querySelector(
                `[data-zone-key="${ev.attackerSeat}-${LOCATION.MZONE}-${ev.attackerSeq}"]`
              ) as HTMLElement | null;
              // Direct attack rams straight into the rival's hand position; monster attack rams the target monster!
              const defEl = (
                isDirect
                  ? document.querySelector(`[data-hand-row="${ev.defenderSeat}"]`)
                  : document.querySelector(
                      `[data-zone-key="${ev.defenderSeat}-${LOCATION.MZONE}-${ev.defenderSeq}"]`
                    )
              ) as HTMLElement | null;

              const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
              const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
              const atkRect = atkEl?.getBoundingClientRect();
              const defRect = defEl?.getBoundingClientRect();

              const startX = atkRect ? atkRect.left + atkRect.width / 2 : vw / 2;
              const startY = atkRect
                ? atkRect.top + atkRect.height / 2
                : ev.attackerSeat === bottomSeat
                  ? vh * 0.65
                  : vh * 0.35;
              const endX = defRect ? defRect.left + defRect.width / 2 : startX;
              const endY = defRect
                ? defRect.top + defRect.height / 2
                : ev.defenderSeat === topSeat
                  ? vh * 0.1
                  : vh * 0.85;
              const cardWidth = atkRect ? Math.max(48, Math.min(92, atkRect.width * 0.86)) : 64;
              const dx = endX - startX;
              const dy = endY - startY;
              const rotDeg = ev.attackerSeat === topSeat ? 180 : 0;
              // Lean the card nose toward the target as it rams
              const angleRad = Math.atan2(dx, ev.attackerSeat === topSeat ? dy : -dy);
              const leanDeg = Math.max(-28, Math.min(28, (angleRad * 180) / Math.PI * 0.55));
              const tiltDeg = rotDeg + leanDeg;
              const pullX = Math.round(-dx * 0.12);
              const pullY = Math.round(-dy * 0.12);

              impactCoordRef.current = { x: endX, y: endY };
              const flightKey = ev.id;
              setAttackFlight({
                seat: ev.attackerSeat,
                seq: ev.attackerSeq,
                visualId: ev.attackerVisualId,
                startX,
                startY,
                width: cardWidth,
                dx,
                dy,
                pullX,
                pullY,
                rotDeg,
                tiltDeg,
                key: flightKey,
              });

              // Guaranteed independent cleanup after the 640ms flight animation finishes
              attackCleanupTimerRef.current = setTimeout(() => {
                setAttackFlight((cur) => (cur?.key === flightKey ? null : cur));
                setHitSparkPoint((cur) => (cur?.key === flightKey ? null : cur));
                setShakeLevel(0);
                attackCleanupTimerRef.current = null;
              }, 650);
            },
            stop: () => {
              soundManager.playSfx('Attack');
              setShakeLevel(level);
              if (impactCoordRef.current) {
                setHitSparkPoint({
                  x: impactCoordRef.current.x,
                  y: impactCoordRef.current.y,
                  key: ev.id,
                });
              }
            },
          });
          break;
        }

        case 'attack_cancel': {
          stepsToPush.push({
            durationMs: 320,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Cancel');
              setPreAttackLethal(false);
              setAttackAnim(null);
              if (attackCleanupTimerRef.current) {
                clearTimeout(attackCleanupTimerRef.current);
                attackCleanupTimerRef.current = null;
              }
              setAttackFlight(null);
              setShakeLevel(0);
            },
            stop: () => {},
          });
          break;
        }

        case 'lp_change': {
          stepsToPush.push({
            durationMs: 780,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx(ev.delta > 0 ? 'LP increases' : 'Damage');
              setDisplayLp((prev) =>
                ev.seat === 0 ? [ev.lpAfter, prev[1]] : [prev[0], ev.lpAfter]
              );
              const targetName = latestBoardRef.current.players[ev.seat]?.nickname ?? '';
              setCenterLpDelta({
                label: `${targetName}: ${ev.delta > 0 ? `+${ev.delta}` : ev.delta} LP`,
                positive: ev.delta > 0,
                key: ev.id,
              });
            },
            stop: () => setCenterLpDelta(null),
          });
          break;
        }

        case 'shuffle': {
          if (ev.target === 'hand') {
            stepsToPush.push({
              durationMs: 680,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('deck_shuffle');
                for (const c of latestBoardRef.current.players[ev.seat].hand) {
                  if (c.visualId > 0) void loadCardImageUrl(c.visualId, false);
                }
                setHandShuffle({ seat: ev.seat, key: ev.id });
              },
              stop: () => {
                setHandShuffle(null);
                reorderDisplayedHandLikeBoard(ev.seat, ev.codes);
              },
            });
            break;
          }
          stepsToPush.push({
            durationMs: 650,
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('deck_shuffle');
              setShuffleAnim({ target: ev.target, seat: ev.seat });
            },
            stop: () => {
              setShuffleAnim(null);
            },
          });
          break;
        }

        case 'coin_dice': {
          if (ev.kind === 'dice') {
            const finalVal = ev.results[0] ?? 1;
            stepsToPush.push({
              durationMs: 1850,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('Coin Toss');
                setCoinDiceBanner({
                  kind: 'dice',
                  results: ev.results,
                  cardVisualId: ev.cardVisualId,
                  displayNum: 1,
                  settled: false,
                  key: ev.id,
                });
                const steps = [70, 90, 120, 160, 220, 300];
                let elapsed = 0;
                steps.forEach((delay, idx) => {
                  elapsed += delay;
                  registerSubTimer(() => {
                    setCoinDiceBanner((prev) =>
                      prev ? { ...prev, displayNum: ((idx * 2 + 3) % 6) + 1 } : null
                    );
                  }, elapsed);
                });
                registerSubTimer(() => {
                  setCoinDiceBanner((prev) =>
                    prev ? { ...prev, displayNum: finalVal, settled: true } : null
                  );
                }, elapsed + 220);
              },
              stop: () => setCoinDiceBanner(null),
            });
          } else {
            stepsToPush.push({
              durationMs: 1900,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx('Coin Toss');
                setCoinDiceBanner({
                  kind: 'coin',
                  results: ev.results,
                  cardVisualId: ev.cardVisualId,
                  settled: false,
                  key: ev.id,
                });
                registerSubTimer(() => {
                  setCoinDiceBanner((prev) => (prev ? { ...prev, settled: true } : null));
                }, 1050);
              },
              stop: () => setCoinDiceBanner(null),
            });
          }
          break;
        }

        case 'reveal': {
          stepsToPush.push({
            durationMs: 2200,
            manualContinue: mySeat !== 'spectator',
            sourceEvent: ev,
            start: () => {
              soundManager.playSfx('Confirm');
              setRevealCutIn({ cards: ev.cards, key: ev.id });
              const first = ev.cards[0];
              if (first && first.code > 0) {
                setInspected({ code: first.code, visualId: first.visualId, name: first.name });
              }
            },
            stop: () => setRevealCutIn(null),
          });
          break;
        }

        case 'exodia_win': {
          const orderedPieces =
            ev.pieces.length >= 5 ? ev.pieces.slice(0, 5) : [8124921, 44519536, 70903634, 7902349, 33396948];
          const stepDurations = [760, 760, 760, 820, 2700];

          orderedPieces.forEach((_pieceCode, idx) => {
            const countNow = idx + 1;
            const isFinalHead = countNow === 5;
            stepsToPush.push({
              durationMs: stepDurations[idx] ?? 760,
              sourceEvent: ev,
              start: () => {
                soundManager.playSfx(`Exodia${countNow}`);
                setExodiaAnim({
                  winnerSeat: ev.winnerSeat,
                  pieces: orderedPieces,
                  revealedCount: countNow,
                  obliterateActive: isFinalHead,
                  settledAfterTimeline: false,
                });
                if (isFinalHead) {
                  setShakeLevel(4);
                  registerSubTimer(() => setShakeLevel(0), 650);
                }
              },
              stop: () => {
                if (isFinalHead) {
                  setShakeLevel(0);
                  setExodiaAnim((prev) => (prev ? { ...prev, settledAfterTimeline: true } : null));
                }
              },
            });
          });
          break;
        }
      }

      // Hand bookkeeping for staged displayed hands (keeps hand order/content in sync with the animations)
      const evSteps = stepsToPush.slice(stepsBefore);
      const firstStep = evSteps[0];
      const lastStep = evSteps[evSteps.length - 1];
      if (ev.type === 'move') {
        if (ev.fromLoc === LOCATION.HAND) {
          const leave = () => removeFromDisplayedHand(ev.fromSeat, ev.code, ev.fromSeq);
          if (firstStep) {
            const origStart = firstStep.start;
            firstStep.start = () => {
              leave();
              origStart();
            };
          } else {
            stepsToPush.push({ durationMs: 0, sourceEvent: ev, start: leave, stop: () => {} });
          }
        }
        if (ev.toLoc === LOCATION.HAND && !handArrivalHandled) {
          const arrive = () => {
            const card = pickArrivingHandCard(ev.toSeat, ev.code);
            updateDisplayedHand(ev.toSeat, (arr) => [...arr, card]);
          };
          if (lastStep) {
            const origStop = lastStep.stop;
            lastStep.stop = () => {
              origStop();
              arrive();
            };
          } else {
            stepsToPush.push({ durationMs: 0, sourceEvent: ev, start: arrive, stop: () => {} });
          }
        }
      } else if ((ev.type === 'summon' && ev.summonKind !== 'flip') || ev.type === 'set_card') {
        const code = ev.type === 'summon' ? ev.code : ev.code ?? 0;
        const seat = ev.seat;
        if (firstStep) {
          const origStart = firstStep.start;
          firstStep.start = () => {
            reconcileHandLeave(seat, code);
            origStart();
          };
        }
      }
    }

    enqueueTimelineSteps(stepsToPush);
  }, [board.events]);

  // Safety guard: clear attack wind-up if idle back in battle_cmd or different phase with empty queue
  useEffect(() => {
    if (isTimelineBusy || !attackAnim || attackAnim.phase !== 'windup') return;
    const cardNow = board.players[attackAnim.seat].mzone[attackAnim.seq];
    const isGoneOrFaceDown = !cardNow || (cardNow.position & POS.FACEDOWN) !== 0;
    if (isGoneOrFaceDown || pendingPrompt?.type === 'battle_cmd' || pendingPrompt?.type === 'idle_cmd') {
      setAttackAnim(null);
    }
  }, [isTimelineBusy, attackAnim, board.players, pendingPrompt]);

  // Compute staged board state across active, queued, and unprocessed events so
  // cards never appear on the field before their placement animation completes.
  const unprocessedEvents = (board.events ?? []).filter((ev) => ev.id > lastProcessedEventIdRef.current);
  const incompleteEvents: DuelVisualEvent[] = [
    ...(activeStepEvent ? [activeStepEvent] : []),
    ...queuedEventsView,
    ...unprocessedEvents,
  ];

  const findSubsequentDepartGhost = (key: string, afterIdx: number): FieldCardView | null => {
    for (let j = afterIdx + 1; j < incompleteEvents.length; j++) {
      const later = incompleteEvents[j];
      if (
        later.type === 'move' &&
        (later.fromLoc & LOCATION.ONFIELD) !== 0 &&
        `${later.fromSeat}-${later.fromLoc}-${later.fromSeq}` === key &&
        `${later.toSeat}-${later.toLoc}-${later.toSeq}` !== key
      ) {
        return {
          code: later.code,
          visualId: later.visualId,
          name: later.name,
          controller: later.fromSeat,
          location: later.fromLoc,
          sequence: later.fromSeq,
          position: later.fromPos,
        };
      }
    }
    return null;
  };

  const resolveStagedZoneCard = (
    seat: 0 | 1,
    location: number,
    sequence: number,
    rawCard: FieldCardView | null
  ): FieldCardView | null => {
    const key = `${seat}-${location}-${sequence}`;
    for (let i = 0; i < incompleteEvents.length; i++) {
      const ev = incompleteEvents[i];
      const isPlacementHere =
        (ev.type === 'summon' && ev.summonKind !== 'flip' && `${ev.seat}-${ev.loc}-${ev.seq}` === key) ||
        (ev.type === 'set_card' && `${ev.seat}-${ev.loc}-${ev.seq}` === key) ||
        (ev.type === 'move' &&
          (ev.toLoc & LOCATION.ONFIELD) !== 0 &&
          `${ev.toSeat}-${ev.toLoc}-${ev.toSeq}` === key &&
          `${ev.fromSeat}-${ev.fromLoc}-${ev.fromSeq}` !== key);
      if (isPlacementHere) {
        return null;
      }

      const isDepartHere =
        ev.type === 'move' &&
        (ev.fromLoc & LOCATION.ONFIELD) !== 0 &&
        `${ev.fromSeat}-${ev.fromLoc}-${ev.fromSeq}` === key &&
        `${ev.toSeat}-${ev.toLoc}-${ev.toSeq}` !== key;
      if (isDepartHere) {
        if (ev === activeStepEvent) {
          return null;
        }
        return {
          code: ev.code,
          visualId: ev.visualId,
          name: ev.name,
          controller: ev.fromSeat,
          location: ev.fromLoc,
          sequence: ev.fromSeq,
          position: ev.fromPos,
        };
      }

      if (ev.type === 'pos_change' && `${ev.seat}-${ev.loc}-${ev.seq}` === key) {
        const base = rawCard ?? findSubsequentDepartGhost(key, i);
        if (ev === activeStepEvent) {
          return base;
        }
        return base ? { ...base, position: ev.prevPos } : null;
      }

      if (ev.type === 'summon' && ev.summonKind === 'flip' && `${ev.seat}-${ev.loc}-${ev.seq}` === key) {
        const base = rawCard ?? findSubsequentDepartGhost(key, i);
        if (ev === activeStepEvent) {
          return base;
        }
        return base ? { ...base, position: POS.FACEDOWN_DEFENSE } : null;
      }
    }
    return rawCard;
  };

  // Interactive prompt is unlocked only once all queued animations finish
  const uiPrompt: DuelPrompt | null = isTimelineBusy ? null : pendingPrompt;

  const inspectFieldCard = (c: FieldCardView | null | undefined) => {
    if (!c || c.code <= 0) return;
    setInspected({
      code: c.code,
      visualId: c.visualId,
      name: c.name,
      effectiveName: c.effectiveName,
      atk: c.atk,
      baseAtk: c.baseAtk,
      def: c.def,
      baseDef: c.baseDef,
      level: c.level || c.rank || c.linkRating,
      type: c.type,
      baseType: c.baseType,
      attribute: c.attribute,
      baseAttribute: c.baseAttribute,
      race: c.race,
      baseRace: c.baseRace,
    });
  };

  const canMonsterDealLethal = (attackerSeat: 0 | 1, seq: number): boolean => {
    const defenderSeat: 0 | 1 = attackerSeat === 0 ? 1 : 0;
    const defLp = displayLp[defenderSeat];
    if (defLp <= 0) return false;
    const atkCard = board.players[attackerSeat].mzone[seq];
    if (!atkCard || atkCard.atk === undefined) return false;
    const myAtk = atkCard.atk;
    const oppMonsters = board.players[defenderSeat].mzone.filter((m): m is FieldCardView => m !== null);
    if (oppMonsters.length === 0) {
      return myAtk >= defLp;
    }
    return oppMonsters.some(
      (m) => (m.position & POS.FACEUP_ATTACK) === POS.FACEUP_ATTACK && m.atk !== undefined && myAtk - m.atk >= defLp
    );
  };

  // Compute available actions for any card at (controller, location, sequence)
  const getActionsForCard = (seat: 0 | 1, location: number, sequence: number): ActionMenuEntry[] => {
    if (!uiPrompt || uiPrompt.player !== mySeat) return [];
    const entries: ActionMenuEntry[] = [];

    if (uiPrompt.type === 'idle_cmd') {
      const a = uiPrompt.actions;
      a.summon
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: t('actions.summon'),
            onSelect: () => onRespond({ type: 'idle_cmd', actionType: 0, index: x.index }),
          })
        );
      a.spsummon
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: t('actions.spsummon'),
            onSelect: () => onRespond({ type: 'idle_cmd', actionType: 1, index: x.index }),
          })
        );
      a.repos
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: t('actions.repos'),
            onSelect: () => onRespond({ type: 'idle_cmd', actionType: 2, index: x.index }),
          })
        );
      a.activate
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: x.effectHint ? `${t('actions.activate')}: ${x.effectHint}` : t('actions.activate'),
            onSelect: () => onRespond({ type: 'idle_cmd', actionType: 5, index: x.index }),
          })
        );
      a.mset
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: t('actions.mset'),
            onSelect: () => onRespond({ type: 'idle_cmd', actionType: 3, index: x.index }),
          })
        );
      a.sset
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: t('actions.sset'),
            onSelect: () => onRespond({ type: 'idle_cmd', actionType: 4, index: x.index }),
          })
        );
    } else if (uiPrompt.type === 'battle_cmd') {
      const a = uiPrompt.actions;
      a.attack
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: t('actions.attack'),
            onSelect: () => {
              setPreAttackLethal(canMonsterDealLethal(seat, sequence));
              onRespond({ type: 'battle_cmd', actionType: 1, index: x.index });
            },
          })
        );
      a.activate
        .filter((x) => x.controller === seat && x.location === location && x.sequence === sequence)
        .forEach((x) =>
          entries.push({
            label: x.effectHint ? `${t('actions.activate')}: ${x.effectHint}` : t('actions.activate'),
            onSelect: () => {
              setPreAttackLethal(false);
              onRespond({ type: 'battle_cmd', actionType: 0, index: x.index });
            },
          })
        );
    }

    return entries;
  };

  // Check if a field zone is selectable during MSG_SELECT_PLACE
  const isZoneSelectable = (seat: 0 | 1, location: number, sequence: number): boolean => {
    if (!uiPrompt || uiPrompt.type !== 'select_place' || uiPrompt.player !== mySeat) return false;
    const isSelf = seat === mySeat;
    let bitIndex = sequence;
    if (location === LOCATION.SZONE) bitIndex += 8;
    if (!isSelf) bitIndex += 16;
    return ((uiPrompt.fieldMask >>> bitIndex) & 1) === 0;
  };

  const getChainBadge = (seat: 0 | 1, location: number, sequence: number): number | undefined => {
    const found = board.activeChains.find(
      (ch) => ch.triggeringPlayer === seat && ch.location === location && ch.sequence === sequence
    );
    return found?.chainIndex;
  };

  const renderDeckStack = (
    count: number,
    label: string,
    isShuffling: boolean,
    borderColor = 'border-amber-500/40',
    flyingCard?: { visualId: number; isSelf: boolean; key: number } | null,
    topCard?: FieldCardView | null,
    isOpponentSide = false
  ) => (
    <div className={`relative h-16 sm:h-24 lg:h-28 flex items-center justify-center ${isShuffling ? 'animate-shuffle' : ''}`}>
      {flyingCard && (
        <div
          key={flyingCard.key}
          className={`pointer-events-none absolute z-40 w-10 sm:w-14 lg:w-16 aspect-[421/614] ${
            flyingCard.isSelf ? 'animate-fly-deck-self' : 'animate-fly-deck-opp'
          }`}
        >
          <CardArtwork visualId={flyingCard.visualId} faceDown={flyingCard.visualId === 0} small className="w-full h-full shadow-2xl" />
        </div>
      )}
      {count > 0 ? (
        <div
          onMouseEnter={() => topCard && inspectFieldCard(topCard)}
          className="relative w-10 sm:w-14 lg:w-16 aspect-[421/614]"
        >
          {count > 15 && <CardBackSvg className="w-full h-full absolute -top-1 -left-1 opacity-75" />}
          {count > 5 && <CardBackSvg className="w-full h-full absolute -top-0.5 -left-0.5 opacity-90" />}
          {topCard && topCard.code > 0 ? (
            <CardArtwork
              visualId={topCard.visualId}
              faceDown={false}
              small
              className={`relative z-[1] w-full h-full shadow-xl border ${borderColor} ${isOpponentSide ? 'rotate-180' : ''}`}
            />
          ) : (
            <CardBackSvg className={`relative z-[1] w-full h-full shadow-xl ${borderColor}`} />
          )}
          <span className="absolute inset-x-0 bottom-0.5 sm:bottom-1 mx-auto w-fit px-1 sm:px-1.5 py-0.5 rounded bg-black/90 text-[8px] sm:text-[10px] font-mono font-extrabold text-amber-300 border border-slate-700 z-10">
            {label} {count}
          </span>
        </div>
      ) : (
        <div className="w-10 sm:w-14 lg:w-16 aspect-[421/614] rounded border border-dashed border-slate-700 flex items-center justify-center text-[8px] sm:text-[10px] text-slate-600">
          {label} 0
        </div>
      )}
    </div>
  );

  const columnsIndices = formatInfo?.columns === 3 ? [1, 2, 3] : [0, 1, 2, 3, 4];

  const renderZoneSlot = (
    seat: 0 | 1,
    location: number,
    sequence: number,
    rawCard: FieldCardView | null,
    label: string,
    isOpponentSide: boolean
  ) => {
    const key = `${seat}-${location}-${sequence}`;
    const isDepartingHere =
      (zoneDepartAnim?.seat === seat && zoneDepartAnim.loc === location && zoneDepartAnim.seq === sequence) ||
      (graveFlightAnim !== null &&
        (graveFlightAnim.fromLoc & LOCATION.ONFIELD) !== 0 &&
        graveFlightAnim.fromSeat === seat &&
        (graveFlightAnim.fromLoc & LOCATION.ONFIELD) === location &&
        graveFlightAnim.fromSeq === sequence);

    // Resolve staged card visibility & position so queued departures stay visible and queued/active arrivals wait
    const card = isDepartingHere ? null : resolveStagedZoneCard(seat, location, sequence, rawCard);

    const actions = getActionsForCard(seat, location, sequence);
    const targetInspectCard = card ?? rawCard;
    const menuEntries: ActionMenuEntry[] =
      isCompactScreen && targetInspectCard && targetInspectCard.code > 0
        ? [
            ...actions,
            {
              label: '🔍 Inspeccionar',
              onSelect: () => {
                inspectFieldCard(targetInspectCard);
                setMobileInspectorOpen(true);
              },
            },
          ]
        : actions;
    const isAttackTargetHere = Boolean(
      location === LOCATION.MZONE &&
        board.lastAttack?.status === 'declared' &&
        !attackFlight &&
        board.lastAttack.defenderSeat === seat &&
        board.lastAttack.defenderSeq === sequence
    );
    const selectablePlace = isZoneSelectable(seat, location, sequence);
    const chainLink = getChainBadge(seat, location, sequence);
    const isDef = card && location === LOCATION.MZONE ? (card.position & POS.DEFENSE) !== 0 : false;
    const isFaceDown = card ? (card.position & POS.FACEDOWN) !== 0 : false;
    const revealedFieldCard =
      location === LOCATION.MZONE || location === LOCATION.SZONE
        ? revealCutIn?.cards.find(
            (c) => c.controller === seat && c.location === location && c.sequence === sequence
          )
        : undefined;
    const showAsRevealedFaceUp = Boolean(revealedFieldCard);
    const isAttacking =
      location === LOCATION.MZONE && attackAnim?.seat === seat && attackAnim?.seq === sequence;
    const isFlyingAttackHere =
      location === LOCATION.MZONE && attackFlight?.seat === seat && attackFlight?.seq === sequence;
    const isArriveHere =
      zoneArriveAnim?.seat === seat && zoneArriveAnim.loc === location && zoneArriveAnim.seq === sequence;
    const isTargetedHere = Boolean(
      targetPulseZones?.some((z) => z.seat === seat && z.loc === location && z.seq === sequence)
    );
    const isCounterHere =
      counterPulseZone?.seat === seat && counterPulseZone.loc === location && counterPulseZone.seq === sequence;
    const isSetShuffling =
      shuffleAnim?.target === 'set_cards' && shuffleAnim.seat === seat && isFaceDown;
    const canAttackNow =
      location === LOCATION.MZONE &&
      uiPrompt?.type === 'battle_cmd' &&
      uiPrompt.player === mySeat &&
      uiPrompt.actions.attack.some((a) => a.controller === seat && a.sequence === sequence);

    const unselectOpt =
      isFieldUnselectMode && uiPrompt?.type === 'select_unselect_card'
        ? [...uiPrompt.selectableCards, ...uiPrompt.selectedCards].find(
            (c) => c.controller === seat && c.location === location && c.sequence === sequence
          )
        : undefined;
    const isUnselectAlreadySelected = Boolean(
      unselectOpt && uiPrompt?.type === 'select_unselect_card' && unselectOpt.index >= uiPrompt.selectableCards.length
    );

    const fieldSelectOpt =
      isFieldSelectMode && uiPrompt?.type === 'select_card'
        ? uiPrompt.cards.find((c) => c.controller === seat && c.location === location && c.sequence === sequence)
        : isFieldTributeMode && uiPrompt?.type === 'select_tribute'
          ? uiPrompt.cards.find((c) => c.controller === seat && c.location === location && c.sequence === sequence)
          : unselectOpt;
    const isFieldChosen = isUnselectAlreadySelected || (fieldSelectOpt ? handSelectedIndices.includes(fieldSelectOpt.index) : false);

    return (
      <div
        key={key}
        data-zone-key={key}
        data-card-interactive={card || selectablePlace || fieldSelectOpt || menuEntries.length > 0 ? 'true' : undefined}
        onMouseEnter={() => {
          if (revealedFieldCard) {
            inspectFieldCard({
              ...(card ?? rawCard!),
              code: revealedFieldCard.code,
              visualId: revealedFieldCard.visualId,
              name: revealedFieldCard.name,
            });
          } else {
            inspectFieldCard(card ?? rawCard);
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (revealedFieldCard) {
            inspectFieldCard({
              ...(card ?? rawCard!),
              code: revealedFieldCard.code,
              visualId: revealedFieldCard.visualId,
              name: revealedFieldCard.name,
            });
          } else {
            inspectFieldCard(card ?? rawCard);
          }
          if (fieldSelectOpt) {
            toggleCardSelectIdx(fieldSelectOpt.index);
            return;
          }
          if (selectablePlace) {
            onRespond({ type: 'select_place', places: [{ player: seat, location, sequence }] });
            return;
          }
          if (menuEntries.length > 0) {
            setOpenMenuKey((prev) => (prev === key ? null : key));
          }
        }}
        className={`duel-zone-slot relative h-16 sm:h-24 lg:h-28 rounded-lg border flex items-center justify-center transition ${
          isFieldChosen
            ? 'border-emerald-400 bg-emerald-500/25 ring-4 ring-emerald-400 cursor-pointer'
            : fieldSelectOpt || selectablePlace
              ? 'border-emerald-400 bg-emerald-500/20 ring-2 ring-emerald-400 cursor-pointer animate-pulse'
              : isAttackTargetHere
                ? 'border-rose-400 bg-rose-500/25 ring-4 ring-rose-500 shadow-[0_0_24px_rgba(244,63,94,0.85)]'
                : actions.length > 0
                  ? 'border-amber-400/90 bg-amber-500/10 cursor-pointer'
                  : 'border-sky-500/25 bg-slate-900/65'
        }`}
      >
        {!card && !isAttacking && !isFlyingAttackHere && !isDepartingHere && (
          <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-600 select-none">{label}</span>
        )}

        {!isAttacking && !isFlyingAttackHere && card && (
          <div
            key={`${card.code}-${card.position}-${isArriveHere ? zoneArriveAnim?.key : 'idle'}`}
            style={
              isArriveHere && zoneArriveAnim?.fromY !== undefined
                ? ({ '--from-y': `${zoneArriveAnim.fromY}px` } as React.CSSProperties)
                : undefined
            }
            className={`duel-card-3d ${
              location === LOCATION.MZONE && bossSummonAnim?.seat === seat && bossSummonAnim?.seq === sequence
                ? 'animate-boss-slam'
                : isArriveHere && zoneArriveAnim
                  ? zoneArriveAnim.cls
                  : isSetShuffling
                    ? 'animate-shuffle'
                    : ''
            } relative flex items-center justify-center ${
              chainLink !== undefined
                ? 'animate-card-activate rounded-[4px]'
                : actions.length > 0
                  ? 'card-actionable-glow rounded-[4px]'
                  : ''
            } ${isOpponentSide ? 'rotate-180' : ''}`}
          >
            <div className={`relative ${showAsRevealedFaceUp ? 'ring-2 ring-cyan-400 rounded-[4px] shadow-[0_0_20px_rgba(34,211,238,0.85)]' : ''}`}>
              <CardArtwork
                visualId={revealedFieldCard?.visualId || card.visualId}
                faceDown={showAsRevealedFaceUp ? false : isFaceDown && card.code === 0}
                small
                className={`w-11 sm:w-16 lg:w-20 aspect-[421/614] ${isDef ? '-rotate-90' : ''}`}
              />
              {isFaceDown && !showAsRevealedFaceUp && card.code > 0 && (
                <CardBackSvg
                  className={`absolute inset-0 w-full h-full animate-facedown-peek pointer-events-none ${
                    isDef ? '-rotate-90' : ''
                  }`}
                />
              )}
            </div>

            {/* Live ATK / DEF overlay on face-up monsters */}
            {location === LOCATION.MZONE && card.code > 0 && !isFaceDown && card.atk !== undefined && (
              <div
                className={`absolute -bottom-2 inset-x-[-8px] px-1.5 py-0.5 rounded bg-black/95 border border-slate-600 text-[11px] font-mono font-extrabold text-center leading-none shadow-lg ${
                  isOpponentSide ? 'rotate-180' : ''
                }`}
              >
                <span
                  className={
                    card.baseAtk !== undefined && card.atk > card.baseAtk
                      ? 'text-emerald-400'
                      : card.baseAtk !== undefined && card.atk < card.baseAtk
                        ? 'text-red-400'
                        : 'text-white'
                  }
                >
                  {card.atk}
                </span>
                {card.def !== undefined && (
                  <>
                    <span className="text-slate-500">/</span>
                    <span
                      className={
                        card.baseDef !== undefined && card.def > card.baseDef
                          ? 'text-emerald-400'
                          : card.baseDef !== undefined && card.def < card.baseDef
                            ? 'text-red-400'
                            : 'text-sky-200'
                      }
                    >
                      {card.def}
                    </span>
                  </>
                )}
              </div>
            )}

            {/* Counters / Xyz Materials / Negated / Can Attack badges */}
            {canAttackNow && (
              <span
                className={`absolute -top-2.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-full bg-rose-600/95 border border-amber-300 text-[9px] font-black text-white shadow-[0_0_12px_rgba(244,63,94,0.95)] whitespace-nowrap animate-pulse z-20 ${
                  isOpponentSide ? 'rotate-180' : ''
                }`}
              >
                ⚔️ Atacar
              </span>
            )}
            {Boolean(card.counters && card.counters > 0) && (
              <span className="absolute -top-1.5 -right-1.5 px-1.5 py-0.5 rounded-full bg-purple-600 text-[9px] font-bold text-white shadow">
                C:{card.counters}
              </span>
            )}
            {Boolean(card.overlayCards && card.overlayCards.length > 0) && (
              <span className="absolute -top-1.5 -left-1.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[9px] font-extrabold shadow">
                X:{card.overlayCards!.length}
              </span>
            )}
            {card.negated && (
              <span className="absolute inset-0 bg-red-950/45 rounded-[4px] flex items-center justify-center text-[10px] font-black text-red-300">
                NEG
              </span>
            )}
          </div>
        )}

        {chainLink !== undefined && (
          <div className="absolute z-30 -top-2.5 left-1/2 -translate-x-1/2 w-6 h-6 rounded-full bg-gradient-to-br from-amber-300 to-amber-500 border-2 border-slate-950 text-slate-950 font-black text-xs flex items-center justify-center shadow-[0_0_12px_rgba(251,191,36,0.95)]">
            {chainLink}
          </div>
        )}

        {isTargetedHere && (
          <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center animate-target-reticle">
            <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-full border-4 border-rose-400 shadow-[0_0_24px_rgba(251,113,133,0.95)] flex items-center justify-center">
              <div className="w-2.5 h-2.5 rounded-full bg-amber-300" />
            </div>
          </div>
        )}

        {isCounterHere && counterPulseZone && (
          <div
            key={counterPulseZone.key}
            className="pointer-events-none absolute -top-4 inset-x-0 z-45 flex justify-center animate-lp-delta"
          >
            <span className="px-2 py-0.5 rounded-full bg-purple-600 border border-purple-300 text-[10px] font-black text-white shadow-lg">
              {counterPulseZone.delta > 0 ? `+${counterPulseZone.delta}` : counterPulseZone.delta} Counter
            </span>
          </div>
        )}

        {isAttackTargetHere && (
          <div className="pointer-events-none absolute -top-3 left-1/2 -translate-x-1/2 z-40 px-2 py-0.5 rounded-full bg-rose-600 border border-amber-300 text-[9px] font-black text-white shadow-[0_0_14px_rgba(244,63,94,1)] whitespace-nowrap animate-bounce">
            🎯 OBJETIVO
          </div>
        )}

        {/* Multi-action context menu (opens downward for top opponent row so it never clips, upward for bottom row) */}
        {openMenuKey === key && menuEntries.length > 0 && (
          <div
            onClick={(e) => e.stopPropagation()}
            className={`absolute z-50 ${
              isOpponentSide ? 'top-full mt-2' : 'bottom-full mb-2'
            } left-1/2 -translate-x-1/2 min-w-[165px] bg-slate-950 border-2 border-amber-400 rounded-xl shadow-[0_10px_30px_rgba(0,0,0,0.95)] p-1.5 space-y-1`}
          >
            {menuEntries.map((act, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setOpenMenuKey(null);
                  act.onSelect();
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-amber-500 hover:text-slate-950 text-xs font-semibold text-slate-100 cursor-pointer"
              >
                {act.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const isHandSelectMode =
    uiPrompt?.type === 'select_card' &&
    uiPrompt.player === mySeat &&
    uiPrompt.cards.length > 0 &&
    uiPrompt.cards.every((c) => c.controller === promptPlayerOrSeat(mySeat) && c.location === LOCATION.HAND);

  const isFieldSelectMode =
    uiPrompt?.type === 'select_card' &&
    uiPrompt.player === mySeat &&
    uiPrompt.cards.length > 0 &&
    uiPrompt.cards.every((c) => (c.location & (LOCATION.MZONE | LOCATION.SZONE)) !== 0);

  const isFieldTributeMode =
    uiPrompt?.type === 'select_tribute' &&
    uiPrompt.player === mySeat &&
    uiPrompt.cards.length > 0 &&
    uiPrompt.cards.every((c) => (c.location & (LOCATION.MZONE | LOCATION.SZONE)) !== 0);

  const isFieldUnselectMode =
    uiPrompt?.type === 'select_unselect_card' &&
    uiPrompt.player === mySeat &&
    uiPrompt.selectableCards.length + uiPrompt.selectedCards.length > 0 &&
    [...uiPrompt.selectableCards, ...uiPrompt.selectedCards].every(
      (c) => (c.location & (LOCATION.MZONE | LOCATION.SZONE)) !== 0
    );

  function promptPlayerOrSeat(seat: 0 | 1 | 'spectator'): number {
    return seat === 'spectator' ? -1 : seat;
  }

  const toggleCardSelectIdx = (optionIndex: number) => {
    if (isFieldUnselectMode && uiPrompt?.type === 'select_unselect_card') {
      onRespond({ type: 'select_unselect_card', index: optionIndex });
      return;
    }
    if (isFieldTributeMode && uiPrompt?.type === 'select_tribute') {
      const min = uiPrompt.min || 1;
      const max = uiPrompt.max || 1;
      if (min === 1 && max === 1) {
        onRespond({ type: 'select_tribute', indices: [optionIndex] });
        return;
      }
      setHandSelectedIndices((prev) => {
        if (prev.includes(optionIndex)) return prev.filter((x) => x !== optionIndex);
        if (max === 1) return [optionIndex];
        if (prev.length >= max) return prev;
        return [...prev, optionIndex];
      });
      return;
    }

    if ((!isHandSelectMode && !isFieldSelectMode) || uiPrompt?.type !== 'select_card') return;
    const min = uiPrompt.min || 1;
    const max = uiPrompt.max || 1;
    if (min === 1 && max === 1) {
      onRespond({ type: 'select_card', indices: [optionIndex] });
      return;
    }
    setHandSelectedIndices((prev) => {
      if (prev.includes(optionIndex)) return prev.filter((x) => x !== optionIndex);
      if (max === 1) return [optionIndex];
      if (prev.length >= max) return prev;
      return [...prev, optionIndex];
    });
  };

  const myChainSetting = mySeat !== 'spectator' ? playersInfo[mySeat]?.chainSetting ?? 'auto' : 'auto';
  const [holdRightMouse, setHoldRightMouse] = useState(false);
  const [holdLeftEmpty, setHoldLeftEmpty] = useState(false);
  const [holdOffKey, setHoldOffKey] = useState(false);
  const [holdOnKey, setHoldOnKey] = useState(false);
  const rightMouseDownAtRef = useRef<number>(0);
  const shownOpenChainPromptRef = useRef<boolean>(false);
  const autoRespondedPromptRef = useRef<DuelPrompt | null>(null);

  useEffect(() => {
    const syncModifiers = (e: KeyboardEvent | MouseEvent) => {
      setHoldOffKey(e.altKey || e.ctrlKey);
      setHoldOnKey(e.shiftKey);
    };
    const clearMouseHolds = (e?: MouseEvent) => {
      if (!e || e.button === 2 || (e.buttons & 2) === 0) setHoldRightMouse(false);
      if (!e || e.button === 0 || (e.buttons & 1) === 0) setHoldLeftEmpty(false);
    };
    const clearAll = () => {
      setHoldRightMouse(false);
      setHoldLeftEmpty(false);
      setHoldOffKey(false);
      setHoldOnKey(false);
    };
    window.addEventListener('keydown', syncModifiers);
    window.addEventListener('keyup', syncModifiers);
    window.addEventListener('mouseup', clearMouseHolds);
    window.addEventListener('blur', clearAll);
    return () => {
      window.removeEventListener('keydown', syncModifiers);
      window.removeEventListener('keyup', syncModifiers);
      window.removeEventListener('mouseup', clearMouseHolds);
      window.removeEventListener('blur', clearAll);
    };
  }, []);

  const holdForceOff = holdRightMouse || holdOffKey;
  const holdForceOn = holdLeftEmpty || holdOnKey;
  const holdOverride: ChainSetting | null = holdForceOff ? 'off' : holdForceOn ? 'on' : null;
  const effectiveChainSetting = getEffectiveChainSetting(myChainSetting, holdForceOff, holdForceOn);

  const onSetChainOverrideRef = useRef(onSetChainOverride);
  onSetChainOverrideRef.current = onSetChainOverride;

  useEffect(() => {
    if (mySeat === 'spectator') return;
    onSetChainOverrideRef.current?.(holdOverride);
  }, [holdOverride, mySeat]);

  useEffect(() => {
    return () => {
      onSetChainOverrideRef.current?.(null);
    };
  }, []);

  const isSelectChainForMe =
    pendingPrompt?.type === 'select_chain' && mySeat !== 'spectator' && pendingPrompt.player === mySeat;

  // Evaluate incoming MSG_SELECT_CHAIN against effective priority mode before opening modal.
  // Once a select_chain modal is opened (e.g. while holding Shift), releasing the hold key
  // keeps the already-open prompt visible so the player can click their choice.
  const shouldAutoPassIncomingChain =
    pendingPrompt?.type === 'select_chain' &&
    mySeat !== 'spectator' &&
    pendingPrompt.player === mySeat &&
    !shownOpenChainPromptRef.current &&
    shouldAutoPassSelectChain(pendingPrompt, board, mySeat, effectiveChainSetting);

  useEffect(() => {
    if (!isSelectChainForMe) {
      shownOpenChainPromptRef.current = false;
      return;
    }
    if (shouldAutoPassIncomingChain) {
      if (autoRespondedPromptRef.current !== pendingPrompt) {
        autoRespondedPromptRef.current = pendingPrompt;
        onRespond({ type: 'select_chain', index: -1 });
      }
      return;
    }
    shownOpenChainPromptRef.current = true;
  }, [isSelectChainForMe, shouldAutoPassIncomingChain, pendingPrompt, onRespond]);

  const passOrCancelAction: { label: string; run: () => void } | null = (() => {
    if (openMenuKey) {
      return { label: t('actions.cancel'), run: () => setOpenMenuKey(null) };
    }
    if (!uiPrompt || uiPrompt.player !== mySeat || shouldAutoPassIncomingChain) return null;
    if (uiPrompt.type === 'select_chain' && !uiPrompt.forced) {
      return { label: t('actions.no'), run: () => onRespond({ type: 'select_chain', index: -1 }) };
    }
    if (uiPrompt.type === 'select_effectyn' || uiPrompt.type === 'select_yesno') {
      return { label: t('actions.no'), run: () => onRespond({ type: 'select_yesno', yes: false }) };
    }
    if (uiPrompt.type === 'select_card' && uiPrompt.cancelable) {
      return { label: t('actions.cancel'), run: () => onRespond({ type: 'select_card', cancel: true, indices: [] }) };
    }
    if (uiPrompt.type === 'select_tribute' && uiPrompt.cancelable) {
      return { label: t('actions.cancel'), run: () => onRespond({ type: 'select_tribute', cancel: true, indices: [] }) };
    }
    if (
      uiPrompt.type === 'select_unselect_card' &&
      (uiPrompt.finishable || uiPrompt.cancelable)
    ) {
      return {
        label: t('actions.finishSelection'),
        run: () => onRespond({ type: 'select_unselect_card', cancelOrFinish: true }),
      };
    }
    return null;
  })();

  const handleBoardMouseDown = (e: React.MouseEvent) => {
    if (e.button === 2) {
      rightMouseDownAtRef.current = Date.now();
      setHoldRightMouse(true);
      return;
    }
    if (e.button === 0) {
      const targetEl = e.target as HTMLElement | null;
      const isInteractive = Boolean(
        targetEl?.closest(
          'button, a, input, select, textarea, [data-card-interactive="true"], [data-prompt-modal="true"], [data-ui-control="true"]'
        )
      );
      if (!isInteractive) {
        setHoldLeftEmpty(true);
      }
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const heldMs = rightMouseDownAtRef.current ? Date.now() - rightMouseDownAtRef.current : 0;
    if (heldMs < 260 && passOrCancelAction) {
      passOrCancelAction.run();
    }
  };

  // Auto-scale & auto-rotate the 2.5D playmat to fit 100% inside the middle stage with zero scrolling
  useEffect(() => {
    const stageEl = stageRef.current;
    const matEl = matRef.current;
    if (!stageEl || !matEl) return;

    const recompute = () => {
      const availW = stageEl.clientWidth;
      const rivalHandH = rivalHandRef.current?.offsetHeight ?? 0;
      const availH = Math.max(80, stageEl.clientHeight - rivalHandH);
      const matW = matEl.offsetWidth || 412;
      const matH = matEl.offsetHeight || 350;
      if (availW <= 0 || availH <= 0) return;

      const pad = 8;
      const w = Math.max(100, availW - pad);
      const h = Math.max(80, availH - pad);
      const scale0 = Math.min(1, w / matW, h / matH);
      const scale90 = Math.min(1, w / matH, h / matW);
      const shouldRotate = scale0 < 0.72 && scale90 > scale0 * 1.15;
      const chosen = shouldRotate ? scale90 : scale0;
      const nextScale = chosen >= 0.99 ? 1 : Number(chosen.toFixed(3));
      const nextRotateDeg = shouldRotate ? -90 : 0;
      setMatFit((prev) =>
        prev.scale === nextScale && prev.rotateDeg === nextRotateDeg
          ? prev
          : { scale: nextScale, rotateDeg: nextRotateDeg }
      );
    };

    recompute();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(recompute);
      ro.observe(stageEl);
      ro.observe(matEl);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', recompute);
    return () => window.removeEventListener('resize', recompute);
  }, [formatInfo?.hasExtraMonsterZones]);

  // Clear sticky pre-attack lethal flag once returning to main/battle command prompt
  useEffect(() => {
    if (!uiPrompt || uiPrompt.type === 'battle_cmd' || uiPrompt.type === 'idle_cmd') {
      setPreAttackLethal(false);
    }
  }, [uiPrompt]);

  // Pre-declaration Final Blow check: triggers as soon as player selects an attackable monster capable of lethal!
  const isSelectedBattleMonsterLethal = (() => {
    if (mySeat === 'spectator' || !openMenuKey) return false;
    if (!uiPrompt || uiPrompt.type !== 'battle_cmd' || uiPrompt.player !== mySeat) return false;
    const prefix = `${mySeat}-${LOCATION.MZONE}-`;
    if (!openMenuKey.startsWith(prefix)) return false;
    const seq = Number(openMenuKey.slice(prefix.length));
    if (!Number.isInteger(seq)) return false;
    const canAtk = uiPrompt.actions.attack.some(
      (a) => a.controller === mySeat && a.location === LOCATION.MZONE && a.sequence === seq
    );
    return canAtk && canMonsterDealLethal(mySeat, seq);
  })();

  const isWindupLethal = (() => {
    if (attackAnim?.phase !== 'windup' || !board.lastAttack) return false;
    const atk = board.lastAttack;
    const defLp = displayLp[atk.defenderSeat];
    if (defLp <= 0) return false;
    const defCard = atk.defenderSeq !== 255 ? board.players[atk.defenderSeat].mzone[atk.defenderSeq] : null;
    const potentialDmg =
      atk.defenderSeq === 255
        ? atk.atk
        : defCard && (defCard.position & POS.FACEUP_ATTACK) === POS.FACEUP_ATTACK && defCard.atk !== undefined
          ? Math.max(0, atk.atk - defCard.atk)
          : 0;
    return potentialDmg >= defLp;
  })();

  const showFinalBlow = isSelectedBattleMonsterLethal || preAttackLethal || isWindupLethal;
  const prevShowFinalBlowRef = useRef(false);
  useEffect(() => {
    if (showFinalBlow && !prevShowFinalBlowRef.current) {
      setMarqueePhrases(shufflePhrases(FINAL_BLOW_PHRASES));
    }
    prevShowFinalBlowRef.current = showFinalBlow;
  }, [showFinalBlow]);

  // Synchronously gate Victory/Defeat overlay until ALL queued & active animations finish
  const latestEventId = board.events && board.events.length > 0 ? board.events[board.events.length - 1].id : 0;
  const hasUnprocessedEvents = latestEventId > lastProcessedEventIdRef.current;
  const isVisualActiveForEnd =
    hasUnprocessedEvents ||
    isTimelineBusy ||
    Boolean(attackFlight) ||
    Boolean(zonePlaceAnim) ||
    Boolean(zoneDepartAnim) ||
    Boolean(graveFlightAnim) ||
    Boolean(activationCutIn) ||
    Boolean(centerLpDelta) ||
    Boolean(exodiaAnim && !exodiaAnim.settledAfterTimeline);

  useEffect(() => {
    if (!duelEndResult || isVisualActiveForEnd) {
      setShowEndOverlay(false);
      return;
    }
    const timer = setTimeout(() => {
      setShowEndOverlay(true);
    }, 650);
    return () => clearTimeout(timer);
  }, [duelEndResult, isVisualActiveForEnd]);

  const marqueeText = `⚡ ${marqueePhrases.join(' • ')} •`;

  return (
    <div
      onMouseDown={handleBoardMouseDown}
      onClick={() => setOpenMenuKey(null)}
      onContextMenu={handleContextMenu}
      className="fixed inset-0 z-30 lg:static lg:h-[calc(100dvh-44px)] grid grid-cols-1 lg:grid-cols-12 bg-[radial-gradient(ellipse_at_center,_#0f172a_0%,_#020617_80%)] overflow-hidden select-none"
    >
      {/* Left Sidebar: Card Inspector (Desktop) */}
      <div className="hidden lg:flex lg:col-span-3 flex-col border-r border-slate-800/90 bg-slate-950/75 overflow-hidden">
        <div className="flex-1 overflow-hidden">
          <CardInspector
            code={inspected.code}
            visualId={inspected.visualId}
            fallbackName={inspected.name}
            effectiveName={inspected.effectiveName}
            atk={inspected.atk}
            baseAtk={inspected.baseAtk}
            def={inspected.def}
            baseDef={inspected.baseDef}
            level={inspected.level}
            type={inspected.type}
            baseType={inspected.baseType}
            attribute={inspected.attribute}
            baseAttribute={inspected.baseAttribute}
            race={inspected.race}
            baseRace={inspected.baseRace}
          />
        </div>

        {/* Live Chat (with quick button to view Duel Log) */}
        <div
          data-ui-control="true"
          className="h-48 border-t border-slate-800 p-2.5 flex flex-col gap-1.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {t('room.chatTitle')}
            </span>
            <button
              type="button"
              onClick={() => setLogModalOpen(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 hover:border-amber-400 text-[10px] font-bold text-amber-300 cursor-pointer"
            >
              <ScrollText className="w-3 h-3" />
              <span>Duel Log</span>
            </button>
          </div>
          <div
            ref={duelChatListRef}
            className="flex-1 overflow-y-auto space-y-1 text-[11px] bg-slate-900/50 rounded-lg p-1.5 border border-slate-800/80"
          >
            {chatMessages.length === 0 ? (
              <div className="text-slate-600 text-[10px] italic">Sin mensajes aún...</div>
            ) : (
              chatMessages.map((m, idx) => (
                <div key={idx} className="break-words leading-snug">
                  <span className="font-bold text-amber-300">{m.sender}: </span>
                  <span className="text-slate-200">{m.text}</span>
                </div>
              ))
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!chatInput.trim() || !onSendChat) return;
              onSendChat(chatInput);
              setChatInput('');
            }}
            className="flex gap-1"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={t('room.chatPlaceholder')}
              className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-slate-100 focus:outline-none focus:border-amber-400"
            />
            <button
              type="submit"
              className="px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      </div>

      {/* Main 2.5D Arena — Strict 5-Row Zero-Scroll Stack:
          1) Rival LP Strip (Very Top)
          2) Rival Hand (Below Rival LP)
          3) Auto-Scaled / Auto-Rotated 2.5D Playmat Stage
          4) Player Hand (Below Field, Above Player LP)
          5) Player LP Strip + Chain Toggle (Very Bottom) */}
      <div className="lg:col-span-9 h-full min-h-0 flex flex-col justify-between relative overflow-hidden">
        {/* ROW 1 (Very Top): Rival Name & LP + Utility Controls */}
        <CompactLpStrip
          nickname={topBoard.nickname}
          lp={displayLp[topSeat]}
          timeSec={topMeta?.timeRemainingSec ?? 240}
          isThinking={!isTimelineBusy && awaitingSeat === topSeat}
          isTurnActive={displayTurnPlayer === topSeat}
          isSelf={false}
          rightSlot={
            <div className="relative flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAudioMenuOpen((v) => !v);
                }}
                title="Volumen Música / SFX"
                className="p-1 rounded-lg bg-slate-900/90 border border-slate-700/80 text-slate-300 hover:text-amber-300 cursor-pointer"
              >
                {muted ? <VolumeX className="w-3.5 h-3.5 text-red-400" /> : <Volume2 className="w-3.5 h-3.5 text-amber-400" />}
              </button>

              {audioMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute top-full mt-1.5 right-0 w-52 p-3 rounded-2xl bg-slate-950/95 border border-amber-500/60 shadow-2xl space-y-2.5 z-50"
                >
                  <div className="flex items-center justify-between text-xs font-bold text-slate-200">
                    <span>Audio</span>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !muted;
                        soundManager.setMuted(next);
                        setMuted(next);
                      }}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                        muted ? 'bg-red-600 text-white' : 'bg-slate-800 text-amber-300'
                      }`}
                    >
                      {muted ? 'Silenciado' : 'Activo'}
                    </button>
                  </div>

                  <label className="block text-[11px] text-slate-300 space-y-1">
                    <div className="flex justify-between">
                      <span>Música</span>
                      <span className="font-mono text-amber-300">{Math.round(musicVol * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={musicVol}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setMusicVol(v);
                        soundManager.setMusicVolume(v);
                      }}
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </label>

                  <label className="block text-[11px] text-slate-300 space-y-1">
                    <div className="flex justify-between">
                      <span>SFX</span>
                      <span className="font-mono text-amber-300">{Math.round(sfxVol * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={sfxVol}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setSfxVol(v);
                        soundManager.setSfxVolume(v);
                      }}
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </label>
                </div>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLogModalOpen(true);
                }}
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-700 hover:border-amber-400 text-slate-200 text-[10px] font-bold cursor-pointer"
              >
                <ScrollText className="w-3 h-3 text-amber-400" />
                <span>Log</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setMobileInspectorOpen(true);
                }}
                className="lg:hidden flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/90 border border-amber-500/50 text-amber-300 text-[10px] font-bold cursor-pointer"
              >
                <BookOpen className="w-3 h-3" />
                <span>Info</span>
              </button>
            </div>
          }
        />

        {/* ROW 2+3 (Middle Stage): Rival Hand immediately above Auto-Scaled 2.5D Playmat */}
        <div
          ref={stageRef}
          className="flex-1 min-h-0 w-full flex flex-col items-center justify-center overflow-hidden relative z-10"
        >
          <div
            ref={rivalHandRef}
            data-hand-row={topSeat}
            className={`h-11 sm:h-14 shrink-0 flex items-center justify-center ${
              displayedHands[topSeat].length >= 6 ? '-space-x-3' : '-space-x-1.5'
            } px-2 py-0.5 z-20 pointer-events-auto`}
          >
            {displayedHands[topSeat]
              .slice(0, Math.max(0, Math.min(openingRevealCount, displayedHands[topSeat].length)))
              .map((c, idx, arr) => {
                const isShufflingTop = handShuffle?.seat === topSeat;
                const gatherX = Math.round(((arr.length - 1) / 2 - idx) * 26);
                return (
                  <div
                    key={isShufflingTop ? `shuf-${handShuffle.key}-${idx}` : idx}
                    data-hand-card="true"
                    onMouseEnter={() => inspectFieldCard(c)}
                    style={isShufflingTop ? ({ '--gather-x': `${gatherX}px` } as React.CSSProperties) : undefined}
                    className={`w-7 sm:w-10 lg:w-12 ${
                      isShufflingTop
                        ? 'animate-hand-card-shuffle'
                        : handRise?.seat === topSeat && idx === arr.length - 1
                          ? 'animate-hand-rise-top'
                          : openingRevealCount <= displayedHands[topSeat].length
                            ? 'animate-draw-card'
                            : ''
                    }`}
                  >
                    <CardArtwork visualId={c.visualId} faceDown={c.code === 0} small className="w-full aspect-[421/614] shadow-md" />
                  </div>
                );
              })}
          </div>

          <div
            style={
              matFit.scale !== 1 || matFit.rotateDeg !== 0
                ? {
                    transform: `${matFit.scale !== 1 ? `scale(${matFit.scale})` : ''}${
                      matFit.rotateDeg ? ` rotate(${matFit.rotateDeg}deg)` : ''
                    }`.trim(),
                    transformOrigin: 'center center',
                  }
                : undefined
            }
            className="flex items-center justify-center shrink-0"
          >
            <div className="duel-scene-25d flex items-center justify-center">
              <div
                ref={matRef}
                className={`duel-board-plane relative w-[412px] sm:w-[660px] lg:w-[780px] p-2 sm:p-3.5 space-y-1.5 sm:space-y-2 ${
                  shakeLevel > 0 ? `animate-shake-${shakeLevel}` : ''
                }`}
              >
                {/* Decorative 2.5D tilted playmat backdrop (isolated from 2D card grid so GPU never ghosts cards!) */}
                <div className="duel-board-backdrop pointer-events-none absolute inset-0 rounded-2xl border border-sky-500/30 bg-gradient-to-b from-slate-900/90 via-indigo-950/35 to-slate-900/90 shadow-[0_25px_60px_rgba(0,0,0,0.85)]" />
                {/* OPPONENT S/T ROW + Deck/Extra */}
                <div className="grid grid-cols-7 gap-1.5 sm:gap-2 items-center">
                  <div data-pile-key={`${topSeat}-deck`}>
                    {renderDeckStack(
                      topBoard.deckCount,
                      'Deck',
                      shuffleAnim?.target === 'deck' && shuffleAnim.seat === topSeat,
                      'border-amber-500/40',
                      flyToDeckAnim?.seat === topSeat
                        ? { visualId: flyToDeckAnim.visualId, isSelf: false, key: flyToDeckAnim.key }
                        : null,
                      topBoard.deckTopCard,
                      true
                    )}
                  </div>

                  {[...columnsIndices].reverse().map((seq) =>
                    renderZoneSlot(topSeat, LOCATION.SZONE, seq, topBoard.szone[seq], 'S/T', true)
                  )}

                  <button
                    type="button"
                    data-pile-key={`${topSeat}-extra`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const extraTitle = board.format === 'goat' ? 'Fusion Deck' : t('room.extra');
                      setPileModal({
                        title: `${topBoard.nickname} — ${extraTitle}`,
                        cards: topBoard.extra ?? [],
                      });
                    }}
                    className="cursor-pointer transition hover:scale-105"
                  >
                    {renderDeckStack(
                      topBoard.extraCount,
                      board.format === 'goat' ? 'Fusion' : 'Extra',
                      false,
                      'border-purple-500/50'
                    )}
                  </button>
                </div>

                {/* OPPONENT MONSTER ROW + Grave/Banish + Field */}
                <div className="grid grid-cols-7 gap-1.5 sm:gap-2 items-center">
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      data-pile-key={`${topSeat}-grave`}
                      onClick={() => setPileModal({ title: `${topBoard.nickname} — ${t('room.grave')}`, cards: topBoard.grave })}
                      className={`h-8 sm:h-10 rounded-lg border text-[9px] sm:text-[10px] font-semibold text-slate-200 cursor-pointer transition ${
                        pilePulse?.seat === topSeat && pilePulse.loc === LOCATION.GRAVE
                          ? 'border-amber-400 bg-amber-500/25 ring-2 ring-amber-400 animate-pulse'
                          : 'border-slate-700 bg-slate-950/85 hover:border-amber-400'
                      }`}
                    >
                      GY ({topBoard.grave.length})
                    </button>
                    <button
                      type="button"
                      data-pile-key={`${topSeat}-banish`}
                      onClick={() =>
                        setPileModal({ title: `${topBoard.nickname} — ${t('room.banished')}`, cards: topBoard.banished })
                      }
                      className={`h-8 sm:h-10 rounded-lg border text-[9px] sm:text-[10px] font-semibold text-slate-400 cursor-pointer transition ${
                        pilePulse?.seat === topSeat && pilePulse.loc === LOCATION.REMOVED
                          ? 'border-purple-400 bg-purple-500/25 ring-2 ring-purple-400 animate-pulse'
                          : 'border-slate-700 bg-slate-950/85 hover:border-amber-400'
                      }`}
                    >
                      Ban ({topBoard.banished.length})
                    </button>
                  </div>

                {[...columnsIndices].reverse().map((seq) =>
                  renderZoneSlot(topSeat, LOCATION.MZONE, seq, topBoard.mzone[seq], 'MZone', true)
                )}

                {renderZoneSlot(topSeat, LOCATION.SZONE, 5, topBoard.szone[5], 'Field', true)}
              </div>

              {/* CENTER PHASE RIBBON + Optional Extra Monster Zones */}
              <div className="flex flex-wrap items-center justify-between gap-1.5 py-1 px-2.5 sm:py-1.5 sm:px-3 rounded-xl bg-slate-950/90 border border-slate-800">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] sm:text-xs font-extrabold text-amber-400">
                    {t('room.turn', { n: displayTurnCount })}
                  </span>
                  <span className="text-[10px] sm:text-[11px] text-slate-400 truncate max-w-[90px] sm:max-w-none">
                    ({board.players[displayTurnPlayer]?.nickname})
                  </span>
                </div>

                {formatInfo?.hasExtraMonsterZones && (() => {
                  const matchesKey = (ev: DuelVisualEvent, key: string) =>
                    ((ev.type === 'summon' || ev.type === 'set_card' || ev.type === 'pos_change') &&
                      `${ev.seat}-${ev.loc}-${ev.seq}` === key) ||
                    (ev.type === 'move' &&
                      (`${ev.fromSeat}-${ev.fromLoc}-${ev.fromSeq}` === key ||
                        `${ev.toSeat}-${ev.toLoc}-${ev.toSeq}` === key));
                  const resolveEmzSlot = (bottomSeq: 5 | 6, topSeq: 6 | 5, label: string) => {
                    const bottomKey = `${bottomSeat}-${LOCATION.MZONE}-${bottomSeq}`;
                    const topKey = `${topSeat}-${LOCATION.MZONE}-${topSeq}`;
                    const firstEv = incompleteEvents.find((ev) => matchesKey(ev, bottomKey) || matchesKey(ev, topKey));
                    const useTop = firstEv
                      ? matchesKey(firstEv, topKey)
                      : Boolean(!bottomBoard.mzone[bottomSeq] && topBoard.mzone[topSeq]);
                    return useTop
                      ? renderZoneSlot(topSeat, LOCATION.MZONE, topSeq, topBoard.mzone[topSeq], label, true)
                      : renderZoneSlot(bottomSeat, LOCATION.MZONE, bottomSeq, bottomBoard.mzone[bottomSeq], label, false);
                  };
                  return (
                    <div className="flex items-center gap-2 sm:gap-3">
                      {resolveEmzSlot(5, 6, 'EMZ L')}
                      {resolveEmzSlot(6, 5, 'EMZ R')}
                    </div>
                  );
                })()}

                {/* Interactive Phase Buttons */}
                <div className="flex items-center gap-1">
                  {[
                    { p: PHASE.DRAW, label: 'DP' },
                    { p: PHASE.STANDBY, label: 'SP' },
                    { p: PHASE.MAIN1, label: 'M1' },
                    { p: PHASE.BATTLE_START | PHASE.BATTLE_STEP | PHASE.DAMAGE | PHASE.DAMAGE_CAL | PHASE.BATTLE, label: 'BP' },
                    { p: PHASE.MAIN2, label: 'M2' },
                    { p: PHASE.END, label: 'EP' },
                  ].map((ph) => {
                    const active = (displayPhase & ph.p) !== 0;
                    const canClickBP =
                      ph.label === 'BP' &&
                      uiPrompt?.type === 'idle_cmd' &&
                      uiPrompt.player === mySeat &&
                      uiPrompt.actions.toBattlePhase;
                    const canClickM2 =
                      ph.label === 'M2' &&
                      uiPrompt?.type === 'battle_cmd' &&
                      uiPrompt.player === mySeat &&
                      uiPrompt.actions.toMainPhase2;
                    const canClickEP =
                      ph.label === 'EP' &&
                      uiPrompt?.player === mySeat &&
                      ((uiPrompt.type === 'idle_cmd' && uiPrompt.actions.toEndPhase) ||
                        (uiPrompt.type === 'battle_cmd' && uiPrompt.actions.toEndPhase));

                    const clickable = canClickBP || canClickM2 || canClickEP;

                    return (
                      <button
                        key={ph.label}
                        type="button"
                        disabled={!clickable}
                        onClick={() => {
                          if (canClickBP) onRespond({ type: 'idle_cmd', actionType: 6, index: 0 });
                          else if (canClickM2) onRespond({ type: 'battle_cmd', actionType: 2, index: 0 });
                          else if (canClickEP) {
                            if (uiPrompt?.type === 'idle_cmd') onRespond({ type: 'idle_cmd', actionType: 7, index: 0 });
                            else onRespond({ type: 'battle_cmd', actionType: 3, index: 0 });
                          }
                        }}
                        className={`px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg text-[10px] sm:text-[11px] font-extrabold transition ${
                          active
                            ? 'bg-amber-500 text-slate-950 shadow'
                            : clickable
                              ? 'bg-emerald-600/30 border border-emerald-400 text-emerald-200 hover:bg-emerald-500 hover:text-slate-950 cursor-pointer'
                              : 'bg-slate-900 text-slate-500'
                        }`}
                      >
                        {ph.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* PLAYER MONSTER ROW + Field + Grave/Banish */}
              <div className="grid grid-cols-7 gap-1.5 sm:gap-2 items-center">
                {renderZoneSlot(bottomSeat, LOCATION.SZONE, 5, bottomBoard.szone[5], 'Field', false)}

                {columnsIndices.map((seq) =>
                  renderZoneSlot(bottomSeat, LOCATION.MZONE, seq, bottomBoard.mzone[seq], 'MZone', false)
                )}

                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    data-pile-key={`${bottomSeat}-grave`}
                    onClick={() =>
                      setPileModal({ title: `${bottomBoard.nickname} — ${t('room.grave')}`, cards: bottomBoard.grave })
                    }
                    className={`h-8 sm:h-10 rounded-lg border text-[9px] sm:text-[10px] font-semibold text-slate-200 cursor-pointer transition ${
                      pilePulse?.seat === bottomSeat && pilePulse.loc === LOCATION.GRAVE
                        ? 'border-amber-400 bg-amber-500/25 ring-2 ring-amber-400 animate-pulse'
                        : 'border-slate-700 bg-slate-950/85 hover:border-amber-400'
                    }`}
                  >
                    GY ({bottomBoard.grave.length})
                  </button>
                  <button
                    type="button"
                    data-pile-key={`${bottomSeat}-banish`}
                    onClick={() =>
                      setPileModal({
                        title: `${bottomBoard.nickname} — ${t('room.banished')}`,
                        cards: bottomBoard.banished,
                      })
                    }
                    className={`h-8 sm:h-10 rounded-lg border text-[9px] sm:text-[10px] font-semibold text-slate-400 cursor-pointer transition ${
                      pilePulse?.seat === bottomSeat && pilePulse.loc === LOCATION.REMOVED
                        ? 'border-purple-400 bg-purple-500/25 ring-2 ring-purple-400 animate-pulse'
                        : 'border-slate-700 bg-slate-950/85 hover:border-amber-400'
                    }`}
                  >
                    Ban ({bottomBoard.banished.length})
                  </button>
                </div>
              </div>

              {/* PLAYER S/T ROW + Extra + Main Deck */}
              <div className="grid grid-cols-7 gap-1.5 sm:gap-2 items-center">
                <button
                  type="button"
                  data-pile-key={`${bottomSeat}-extra`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const extraTitle = board.format === 'goat' ? 'Fusion Deck' : t('room.extra');
                    setPileModal({
                      title: `${bottomBoard.nickname} — ${extraTitle}`,
                      cards: bottomBoard.extra ?? [],
                    });
                  }}
                  className={`cursor-pointer transition hover:scale-105 rounded-lg ${
                    (bottomBoard.extra ?? []).some((_, idx) => getActionsForCard(bottomSeat, LOCATION.EXTRA, idx).length > 0)
                      ? 'ring-2 ring-amber-400 shadow-[0_0_16px_rgba(251,191,36,0.75)]'
                      : ''
                  }`}
                >
                  {renderDeckStack(
                    bottomBoard.extraCount,
                    board.format === 'goat' ? 'Fusion' : 'Extra',
                    false,
                    'border-purple-500/50'
                  )}
                </button>

                {columnsIndices.map((seq) =>
                  renderZoneSlot(bottomSeat, LOCATION.SZONE, seq, bottomBoard.szone[seq], 'S/T', false)
                )}

                <div
                  data-pile-key={`${bottomSeat}-deck`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (mySeat !== 'spectator') {
                      setDeckMenuOpen((v) => !v);
                      setConfirmSurrender(false);
                    }
                  }}
                  className={`relative ${mySeat !== 'spectator' ? 'cursor-pointer' : ''}`}
                >
                  {renderDeckStack(
                    bottomBoard.deckCount,
                    'Deck',
                    shuffleAnim?.target === 'deck' && shuffleAnim.seat === bottomSeat,
                    'border-amber-500/40',
                    flyToDeckAnim?.seat === bottomSeat
                      ? { visualId: flyToDeckAnim.visualId, isSelf: true, key: flyToDeckAnim.key }
                      : null,
                    bottomBoard.deckTopCard,
                    false
                  )}

                  {deckMenuOpen && mySeat !== 'spectator' && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute z-50 bottom-full mb-2 right-0 min-w-[175px] bg-slate-950 border-2 border-amber-400 rounded-xl shadow-2xl p-2 space-y-1.5"
                    >
                      {!confirmSurrender ? (
                        <button
                          type="button"
                          onClick={() => setConfirmSurrender(true)}
                          className="w-full px-3 py-1.5 rounded-lg bg-red-950/80 hover:bg-red-900 text-red-200 text-xs font-bold cursor-pointer text-left"
                        >
                          🏳️ {t('room.surrender')}
                        </button>
                      ) : (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-bold text-amber-300 text-center">¿Confirmar rendición?</div>
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setDeckMenuOpen(false);
                                setConfirmSurrender(false);
                                onSurrender();
                              }}
                              className="flex-1 px-2 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold cursor-pointer"
                            >
                              Sí
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmSurrender(false);
                                setDeckMenuOpen(false);
                              }}
                              className="flex-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer"
                            >
                              No
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              </div>
            </div>
          </div>
        </div>

        {/* ROW 4 (Below Field, Above Player LP & Name): Player Hand — Large cards & unobstructed upward menus */}
        <div
          data-ui-control="true"
          data-hand-row={bottomSeat}
          className={`relative z-[35] h-[94px] sm:h-[112px] lg:h-[124px] shrink-0 flex flex-col items-center justify-end px-2 pb-1 pointer-events-auto`}
        >
          {isHandSelectMode && uiPrompt?.type === 'select_card' && (
            <div className="pointer-events-auto absolute -top-9 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-3.5 py-1 rounded-full bg-slate-950/95 border-2 border-amber-400 shadow-2xl whitespace-nowrap">
              <span className="text-[11px] font-bold text-amber-300">
                {t('actions.selectCardsTitle', { min: uiPrompt.min || 1, max: uiPrompt.max || 1 })}
              </span>
              {uiPrompt.cancelable && (
                <button
                  type="button"
                  onClick={() => onRespond({ type: 'select_card', cancel: true, indices: [] })}
                  className="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold cursor-pointer"
                >
                  {t('actions.cancel')}
                </button>
              )}
              <button
                type="button"
                disabled={
                  handSelectedIndices.length < (uiPrompt.min || 1) ||
                  handSelectedIndices.length > (uiPrompt.max || 99)
                }
                onClick={() => onRespond({ type: 'select_card', indices: handSelectedIndices })}
                className="px-2.5 py-0.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-[11px] disabled:opacity-40 cursor-pointer"
              >
                {t('actions.confirmSelection', { count: handSelectedIndices.length })}
              </button>
            </div>
          )}

          <div
            className={`flex items-end justify-center max-w-full ${
              displayedHands[bottomSeat].length >= 7
                ? '-space-x-5 sm:-space-x-4'
                : displayedHands[bottomSeat].length >= 5
                  ? '-space-x-2.5 sm:-space-x-2'
                  : 'gap-1 sm:gap-1.5'
            }`}
          >
            {(() => {
              const bottomHand = displayedHands[bottomSeat];
              const visibleBottomHandCount = Math.max(
                0,
                Math.min(openingRevealCount, bottomHand.length)
              );
              const isShufflingBottom = handShuffle?.seat === bottomSeat;
              return bottomHand.slice(0, visibleBottomHandCount).map((card, idx) => {
                const key = `hand-${bottomSeat}-${idx}`;
                const actions = getActionsForCard(bottomSeat, LOCATION.HAND, idx);
                const handMenuEntries: ActionMenuEntry[] =
                  isCompactScreen && card.code > 0
                    ? [
                        ...actions,
                        {
                          label: '🔍 Inspeccionar',
                          onSelect: () => {
                            inspectFieldCard(card);
                            setMobileInspectorOpen(true);
                          },
                        },
                      ]
                    : actions;
                const handSelectOpt =
                  isHandSelectMode && uiPrompt?.type === 'select_card'
                    ? uiPrompt.cards.find((c) => c.sequence === idx)
                    : undefined;
                const isHandChosen = handSelectOpt ? handSelectedIndices.includes(handSelectOpt.index) : false;
                const isOpeningDraw = openingRevealCount <= bottomHand.length;
                const isRising = handRise?.seat === bottomSeat && idx === visibleBottomHandCount - 1;
                const isMenuOpenHere = openMenuKey === key;
                const gatherX = Math.round(((visibleBottomHandCount - 1) / 2 - idx) * 48);
                const menuAlignCls =
                  idx === 0
                    ? 'left-0'
                    : idx === visibleBottomHandCount - 1 && visibleBottomHandCount > 1
                      ? 'right-0'
                      : 'left-1/2 -translate-x-1/2';

                return (
                  <div
                    key={isShufflingBottom ? `${key}-shuf-${handShuffle.key}` : key}
                    data-hand-card="true"
                    data-card-interactive="true"
                    onMouseEnter={() => inspectFieldCard(card)}
                    onClick={(e) => {
                      e.stopPropagation();
                      inspectFieldCard(card);
                      if (handSelectOpt) {
                        soundManager.playSfx('Selecting hand');
                        toggleCardSelectIdx(handSelectOpt.index);
                        return;
                      }
                      if (handMenuEntries.length > 0) {
                        soundManager.playSfx('Selecting hand');
                        setOpenMenuKey((prev) => (prev === key ? null : key));
                      }
                    }}
                    style={isShufflingBottom ? ({ '--gather-x': `${gatherX}px` } as React.CSSProperties) : undefined}
                    className={`pointer-events-auto relative transition-transform duration-150 ${
                      isShufflingBottom
                        ? 'animate-hand-card-shuffle'
                        : isRising
                          ? 'animate-hand-rise-bottom'
                          : isOpeningDraw
                            ? 'animate-draw-card'
                            : ''
                    } ${
                      isMenuOpenHere
                        ? '-translate-y-2.5 z-40'
                        : handSelectOpt || actions.length > 0
                          ? 'hover:-translate-y-2 cursor-pointer'
                          : 'hover:-translate-y-1'
                    } ${isHandChosen ? '-translate-y-3 z-30' : ''}`}
                  >
                    <CardArtwork
                      visualId={card.visualId}
                      faceDown={card.code === 0}
                      small={false}
                      className={`w-[60px] sm:w-[74px] lg:w-[82px] aspect-[421/614] shadow-2xl ${
                        isHandChosen
                          ? 'ring-4 ring-emerald-400 shadow-[0_0_24px_rgba(52,211,153,0.9)]'
                          : handSelectOpt || actions.length > 0
                            ? 'card-actionable-glow'
                            : ''
                      }`}
                    />

                    {isHandChosen && (
                      <span className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-emerald-400 text-slate-950 font-black text-[11px] flex items-center justify-center shadow-lg">
                        ✓
                      </span>
                    )}

                    {/* Multi-action dropdown opens UPWARD over the playmat, never blocked by LP bar */}
                    {isMenuOpenHere && handMenuEntries.length > 0 && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className={`absolute z-50 bottom-full mb-2 ${menuAlignCls} min-w-[160px] bg-slate-950 border-2 border-amber-400 rounded-xl shadow-[0_12px_35px_rgba(0,0,0,0.95)] p-1.5 space-y-1`}
                      >
                        {handMenuEntries.map((act, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => {
                              setOpenMenuKey(null);
                              act.onSelect();
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-amber-500 hover:text-slate-950 text-xs font-bold text-slate-100 cursor-pointer"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              });
            })()}
          </div>
        </div>

        {/* ROW 5 (Very Bottom): Player Name & LP + Chain Priority Toggle + Pass/Cancel on the exact same line */}
        <CompactLpStrip
          nickname={bottomBoard.nickname}
          lp={displayLp[bottomSeat]}
          timeSec={bottomMeta?.timeRemainingSec ?? 240}
          isThinking={!isTimelineBusy && awaitingSeat === bottomSeat}
          isTurnActive={displayTurnPlayer === bottomSeat}
          isSelf={true}
          leftSlot={
            mySeat !== 'spectator' ? (
              <div
                data-ui-control="true"
                title="Prioridad de cadena"
                className={`flex sm:hidden items-center gap-0.5 bg-slate-900/95 border rounded-lg p-0.5 text-[10px] transition-colors ${
                  holdForceOff
                    ? 'border-rose-400 ring-2 ring-rose-500/40'
                    : holdForceOn
                      ? 'border-emerald-400 ring-2 ring-emerald-500/40'
                      : 'border-slate-700/80'
                }`}
              >
                {(['auto', 'on', 'off'] as ChainSetting[]).map((mode) => {
                  const isEffective = effectiveChainSetting === mode;
                  const isBase = myChainSetting === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetChain(mode);
                      }}
                      className={`px-1.5 py-0.5 rounded-md font-extrabold uppercase cursor-pointer transition ${
                        isEffective && holdForceOff
                          ? 'bg-rose-500 text-white'
                          : isEffective && holdForceOn
                            ? 'bg-emerald-500 text-slate-950'
                            : isEffective
                              ? 'bg-amber-500 text-slate-950'
                              : isBase
                                ? 'ring-1 ring-amber-400/60 text-amber-300'
                                : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {mode}
                    </button>
                  );
                })}
              </div>
            ) : undefined
          }
          rightSlot={
            <div className="flex items-center gap-1.5">
              {mySeat === 'spectator' && (
                <div data-ui-control="true" className="flex items-center gap-2">
                  <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-[10px] font-bold text-slate-300">
                    <Eye className="w-3 h-3 text-amber-400" />
                    {t('room.spectatorMode')}
                  </span>
                  {onLeaveRoom && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onLeaveRoom();
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-950/90 hover:bg-red-900 border border-red-500/80 text-red-100 font-extrabold text-[11px] shadow cursor-pointer transition active:scale-95 whitespace-nowrap"
                    >
                      <LogOut className="w-3 h-3" />
                      <span>{t('room.leave')}</span>
                    </button>
                  )}
                </div>
              )}

              {mySeat !== 'spectator' && (
                <div
                  data-ui-control="true"
                  title="Prioridad de cadena: Shift / Clic izq. en zona vacía = ON temporal · Alt/Ctrl / Clic der. = OFF temporal"
                  className={`hidden sm:flex items-center gap-0.5 bg-slate-900/95 border rounded-lg p-0.5 text-[10px] sm:text-[11px] transition-colors ${
                    holdForceOff
                      ? 'border-rose-400 ring-2 ring-rose-500/40'
                      : holdForceOn
                        ? 'border-emerald-400 ring-2 ring-emerald-500/40'
                        : 'border-slate-700/80'
                  }`}
                >
                  {(['auto', 'on', 'off'] as ChainSetting[]).map((mode) => {
                    const isEffective = effectiveChainSetting === mode;
                    const isBase = myChainSetting === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSetChain(mode);
                        }}
                        className={`px-2 py-0.5 rounded-md font-extrabold uppercase cursor-pointer transition ${
                          isEffective && holdForceOff
                            ? 'bg-rose-500 text-white'
                            : isEffective && holdForceOn
                              ? 'bg-emerald-500 text-slate-950'
                              : isEffective
                                ? 'bg-amber-500 text-slate-950'
                                : isBase
                                  ? 'ring-1 ring-amber-400/60 text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {mode}
                      </button>
                    );
                  })}
                  {(holdForceOff || holdForceOn) && (
                    <span
                      className={`px-1 text-[9px] font-black uppercase tracking-wider ${
                        holdForceOff ? 'text-rose-300' : 'text-emerald-300'
                      }`}
                    >
                      HOLD
                    </span>
                  )}
                </div>
              )}

              {passOrCancelAction && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    passOrCancelAction.run();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border-2 border-amber-400 text-amber-300 font-extrabold text-[11px] shadow-lg cursor-pointer active:scale-95 transition whitespace-nowrap"
                >
                  ✕ {passOrCancelAction.label}
                </button>
              )}
            </div>
          }
        />

        {/* Phase Change Sweep Banner (fast-in left, slow center, fast-out right) */}
        {phaseBanner && (
          <div key={`phase-${phaseBanner.key}`} className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center overflow-hidden">
            <div className="animate-phase-sweep px-12 py-3 rounded-xl bg-gradient-to-r from-transparent via-slate-950/95 to-transparent border-y-2 border-amber-400/80 shadow-[0_0_40px_rgba(251,191,36,0.4)]">
              <span className="text-2xl sm:text-3xl font-black uppercase tracking-widest text-amber-300 drop-shadow">
                {phaseBanner.label}
              </span>
            </div>
          </div>
        )}

        {/* Turn 1 Go First / Go Second Animated Banner */}
        {turnBanner && (
          <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
            <div className="px-10 py-5 rounded-2xl bg-slate-950/90 border-2 border-amber-400 shadow-[0_0_60px_rgba(251,191,36,0.55)] animate-bounce">
              <span className="text-3xl sm:text-4xl font-black tracking-wide bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-500 bg-clip-text text-transparent">
                {turnBanner}
              </span>
            </div>
          </div>
        )}

        {/* Card Activation Center Cut-In Animation (1s appearing + glowing simultaneously, hoverable to inspect) */}
        {activationCutIn && (
          <div
            key={`act-${activationCutIn.key}`}
            className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center"
          >
            <div
              onMouseEnter={() =>
                setInspected({
                  code: activationCutIn.code,
                  visualId: activationCutIn.visualId,
                  name: activationCutIn.name,
                })
              }
              className="pointer-events-auto flex flex-col items-center gap-2 p-4 rounded-2xl bg-slate-950/90 border-2 border-amber-400 shadow-[0_0_50px_rgba(251,191,36,0.7)] animate-card-enter animate-card-activate"
            >
              <CardArtwork visualId={activationCutIn.visualId} small={false} className="w-36 sm:w-44 aspect-[421/614] shadow-2xl" />
              <div className="text-center">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-amber-400">
                  {t('actions.activate')}
                </div>
                <div className="text-sm font-bold text-slate-100 max-w-[200px] truncate">
                  {activationCutIn.name || `#${activationCutIn.code}`}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Coin / Dice Result Center Cut-In */}
        {coinDiceBanner && (
          <div
            key={`coindice-${coinDiceBanner.key}`}
            className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center"
          >
            <div className="flex flex-col items-center gap-4 px-8 py-6 rounded-3xl bg-slate-950/95 border-2 border-sky-400 shadow-[0_0_55px_rgba(56,189,248,0.7)]">
              {coinDiceBanner.cardVisualId && (
                <CardArtwork visualId={coinDiceBanner.cardVisualId} small className="w-20 aspect-[421/614] shadow-xl" />
              )}
              {coinDiceBanner.kind === 'dice' ? (
                <div
                  className={`w-24 h-24 rounded-2xl border-4 flex items-center justify-center font-mono font-black text-5xl transition-all ${
                    coinDiceBanner.settled
                      ? 'bg-amber-500/20 border-amber-400 text-amber-300 shadow-[0_0_30px_rgba(251,191,36,0.9)] scale-110'
                      : 'bg-slate-900 border-sky-400 text-sky-200'
                  }`}
                >
                  🎲 {coinDiceBanner.displayNum ?? coinDiceBanner.results[0]}
                </div>
              ) : (
                <div className="flex items-center gap-4">
                  {coinDiceBanner.results.map((r, idx) => (
                    <div
                      key={idx}
                      className={`w-24 h-24 rounded-full border-4 flex flex-col items-center justify-center font-black transition-all ${
                        !coinDiceBanner.settled
                          ? 'animate-coin-spin bg-amber-500/20 border-amber-300 text-amber-200'
                          : r === 1
                            ? 'bg-amber-400/30 border-amber-300 text-amber-200 shadow-[0_0_30px_rgba(251,191,36,0.95)] scale-110'
                            : 'bg-slate-800 border-slate-400 text-slate-200 shadow-[0_0_20px_rgba(148,163,184,0.6)] scale-105'
                      }`}
                    >
                      <span className="text-2xl">🪙</span>
                      <span className="text-sm uppercase">{coinDiceBanner.settled ? (r === 1 ? 'Cara' : 'Cruz') : '...'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Discard / Banish from Hand Fallback Animation */}
        {discardAnim && (
          <div key={`discard-${discardAnim.key}`} className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center">
            <div className="animate-discard-fly">
              <CardArtwork visualId={discardAnim.visualId} small className="w-20 aspect-[421/614] shadow-2xl ring-2 ring-amber-400" />
            </div>
          </div>
        )}

        {/* Face-Up Graveyard Flight & Contemplation Animation (Hand / Field / Deck -> Showcase Pause -> Owner's GY) */}
        {graveFlightAnim && (
          <div
            key={`grave-flight-${graveFlightAnim.key}`}
            style={
              {
                left: `${graveFlightAnim.midX}px`,
                top: `${graveFlightAnim.midY}px`,
                zIndex: 77,
                '--gy-start-dx': `${graveFlightAnim.startDx}px`,
                '--gy-start-dy': `${graveFlightAnim.startDy}px`,
                '--gy-end-dx': `${graveFlightAnim.endDx}px`,
                '--gy-end-dy': `${graveFlightAnim.endDy}px`,
              } as React.CSSProperties
            }
            onMouseEnter={() => {
              if (graveFlightAnim.code > 0) {
                setInspected({
                  code: graveFlightAnim.code,
                  visualId: graveFlightAnim.visualId,
                  name: graveFlightAnim.name,
                });
              }
            }}
            className="pointer-events-auto fixed flex flex-col items-center gap-1.5 animate-grave-contemplate-flight"
          >
            <div
              className={`w-28 sm:w-36 aspect-[421/614] rounded-lg overflow-hidden shadow-[0_16px_45px_rgba(0,0,0,0.92)] ring-2 ${
                graveFlightAnim.isDestroyed
                  ? 'ring-rose-400 shadow-[0_0_30px_rgba(244,63,94,0.75)]'
                  : graveFlightAnim.isSelfOwner
                    ? 'ring-emerald-400 shadow-[0_0_26px_rgba(52,211,153,0.65)]'
                    : 'ring-amber-400 shadow-[0_0_26px_rgba(251,191,36,0.65)]'
              }`}
            >
              <CardArtwork
                visualId={graveFlightAnim.visualId}
                faceDown={graveFlightAnim.visualId === 0}
                small={false}
                className="w-full h-full"
              />
            </div>
            <div
              className={`animate-grave-badge-hold px-2.5 py-1 rounded-xl bg-slate-950/95 border text-center shadow-xl max-w-[195px] ${
                graveFlightAnim.isSelfOwner ? 'border-emerald-400/80' : 'border-amber-400/80'
              }`}
            >
              <div className="text-[11px] font-extrabold text-slate-100 truncate">
                {graveFlightAnim.name || (graveFlightAnim.code > 0 ? `#${graveFlightAnim.code}` : 'Carta')}
              </div>
              <div
                className={`text-[9px] font-bold uppercase tracking-wider truncate ${
                  graveFlightAnim.isSelfOwner ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {graveFlightAnim.ownerNickname} • {graveFlightAnim.originLabel} → GY
              </div>
            </div>
          </div>
        )}

        {/* Exodia 5-Piece Levitation Over the Field (holds Victory/Defeat until all 5 pieces assemble & levitate!) */}
        {exodiaAnim && (
          <div
            style={{ zIndex: 72 }}
            className="pointer-events-none fixed inset-0 flex items-center justify-center overflow-hidden"
          >
            <div
              className={`absolute inset-0 transition-opacity duration-500 ${
                exodiaAnim.obliterateActive
                  ? 'bg-[radial-gradient(circle_at_center,_rgba(251,191,36,0.34)_0%,_rgba(120,53,15,0.38)_42%,_rgba(2,6,23,0.72)_85%)] opacity-100'
                  : 'bg-[radial-gradient(circle_at_center,_rgba(251,191,36,0.16)_0%,_rgba(2,6,23,0.48)_80%)] opacity-95'
              }`}
            />

            {/* Golden Arcane Seal behind the 5 levitating Exodia cards */}
            <div
              className={`absolute left-1/2 top-1/2 w-[300px] h-[300px] sm:w-[440px] sm:h-[440px] rounded-full border-2 animate-exodia-seal transition-all duration-500 ${
                exodiaAnim.obliterateActive
                  ? 'border-amber-300/90 shadow-[0_0_90px_rgba(251,191,36,0.85),inset_0_0_60px_rgba(251,191,36,0.5)]'
                  : 'border-amber-400/45 shadow-[0_0_45px_rgba(251,191,36,0.4)]'
              }`}
            >
              <div className="absolute inset-5 rounded-full border border-dashed border-amber-300/60" />
              <div className="absolute inset-12 rounded-full border border-amber-400/40 rotate-45" />
            </div>

            {/* 5 Levitating Pieces of Exodia in anatomical formation:
                0: Right Leg, 1: Left Leg, 2: Right Arm, 3: Left Arm, 4: Exodia Head */}
            <div className="relative w-full h-full">
              {(() => {
                const isWide = typeof window !== 'undefined' && window.innerWidth >= 640;
                const slots = isWide
                  ? [
                      { x: -102, y: 112, rot: -5, delay: '0s', isHead: false },
                      { x: 102, y: 112, rot: 5, delay: '0.35s', isHead: false },
                      { x: -192, y: -14, rot: -9, delay: '0.7s', isHead: false },
                      { x: 192, y: -14, rot: 9, delay: '1.05s', isHead: false },
                      { x: 0, y: -66, rot: 0, delay: '0.2s', isHead: true },
                    ]
                  : [
                      { x: -66, y: 78, rot: -5, delay: '0s', isHead: false },
                      { x: 66, y: 78, rot: 5, delay: '0.35s', isHead: false },
                      { x: -124, y: -10, rot: -9, delay: '0.7s', isHead: false },
                      { x: 124, y: -10, rot: 9, delay: '1.05s', isHead: false },
                      { x: 0, y: -48, rot: 0, delay: '0.2s', isHead: true },
                    ];

                return exodiaAnim.pieces.slice(0, exodiaAnim.revealedCount).map((pieceCode, idx) => {
                  const slot = slots[idx] ?? slots[4];
                  return (
                    <div
                      key={`exodia-piece-${pieceCode}-${idx}`}
                      style={
                        {
                          left: '50%',
                          top: '50%',
                          '--ex-x': `${slot.x}px`,
                          '--ex-y': `${slot.y}px`,
                          '--ex-rot': `${slot.rot}deg`,
                        } as React.CSSProperties
                      }
                      className="absolute animate-exodia-summon"
                    >
                      <div
                        style={{ animationDelay: slot.delay }}
                        className={`animate-exodia-levitate rounded-lg overflow-hidden ring-2 ring-amber-300 ${
                          slot.isHead
                            ? 'w-[86px] sm:w-[126px] shadow-[0_0_45px_rgba(251,191,36,1)]'
                            : 'w-[74px] sm:w-[108px] shadow-[0_0_32px_rgba(251,191,36,0.85)]'
                        } aspect-[421/614]`}
                      >
                        <CardArtwork visualId={pieceCode} faceDown={false} small={false} className="w-full h-full" />
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            {exodiaAnim.obliterateActive && !showEndOverlay && (
              <div className="absolute bottom-14 sm:bottom-16 left-1/2 -translate-x-1/2 px-7 py-2.5 rounded-2xl bg-slate-950/90 border-2 border-amber-300 shadow-[0_0_45px_rgba(251,191,36,0.9)] animate-card-enter whitespace-nowrap">
                <span className="text-lg sm:text-2xl font-black tracking-widest bg-gradient-to-r from-amber-100 via-amber-300 to-yellow-500 bg-clip-text text-transparent">
                  ✨ ¡EXODIA, EL PROHIBIDO! ✨
                </span>
              </div>
            )}
          </div>
        )}

        {/* Negated Card B&W Animation */}
        {negatedAnim && (
          <div key={`negated-${negatedAnim.key}`} className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
            <div className="animate-negate-fade flex flex-col items-center gap-2 p-3 rounded-2xl bg-slate-950/90 border-2 border-slate-500">
              <CardArtwork visualId={negatedAnim.visualId} small className="w-28 aspect-[421/614]" />
              <span className="text-xs font-black uppercase text-slate-300">NEGADO</span>
            </div>
          </div>
        )}

        {/* Revealed / Confirmed Cards Cut-In (pauses until user clicks Continuar) */}
        {revealCutIn && (
          <div
            key={`reveal-${revealCutIn.key}`}
            className="pointer-events-auto fixed top-20 sm:top-24 right-3 sm:right-6 z-40 max-h-[75vh] max-w-[min(92vw,32rem)] flex flex-col gap-2.5 px-4 py-3 rounded-2xl bg-slate-950/95 border-2 border-cyan-400 shadow-[0_0_35px_rgba(34,211,238,0.55)] animate-card-enter"
          >
            <div className="flex items-center justify-between gap-3 shrink-0">
              <span className="text-[11px] font-black uppercase tracking-wider text-cyan-300">
                Cartas reveladas ({revealCutIn.cards.length})
              </span>
              <span className="text-[10px] text-slate-400">
                Toca una carta para leer su efecto
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 overflow-y-auto min-h-0 flex-1 pr-1">
              {revealCutIn.cards.map((c, idx) => (
                <button
                  key={idx}
                  type="button"
                  onMouseEnter={() => setInspected({ code: c.code, visualId: c.visualId, name: c.name })}
                  onClick={() => setInspected({ code: c.code, visualId: c.visualId, name: c.name })}
                  className="group flex flex-col items-center gap-1 p-1 rounded-lg bg-slate-900/80 border border-slate-700 hover:border-cyan-400 cursor-pointer transition"
                >
                  <CardArtwork visualId={c.visualId} small className="w-12 aspect-[421/614]" />
                  <span className="text-[10px] font-semibold text-cyan-200 max-w-[68px] truncate">
                    {c.name || `#${c.code}`}
                  </span>
                </button>
              ))}
            </div>
            <div className="flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (resumeManualStepRef.current) {
                    resumeManualStepRef.current();
                  } else {
                    setRevealCutIn(null);
                  }
                }}
                className="px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer transition shadow-md"
              >
                Continuar duelo
              </button>
            </div>
          </div>
        )}

        {/* Center-Screen +LP / -LP Popup */}
        {centerLpDelta && (
          <div key={`lp-${centerLpDelta.key}`} className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
            <div
              className={`animate-lp-delta px-8 py-4 rounded-2xl bg-slate-950/90 border-2 shadow-2xl font-mono font-black text-2xl sm:text-3xl ${
                centerLpDelta.positive
                  ? 'border-emerald-400 text-emerald-400 shadow-[0_0_40px_rgba(52,211,153,0.5)]'
                  : 'border-red-500 text-red-400 shadow-[0_0_40px_rgba(239,68,68,0.5)]'
              }`}
            >
              {centerLpDelta.label}
            </div>
          </div>
        )}

        {/* In-Field Card / Tribute / Unselect Selection Floating Bar */}
        {((isFieldSelectMode && uiPrompt?.type === 'select_card') ||
          (isFieldTributeMode && uiPrompt?.type === 'select_tribute') ||
          (isFieldUnselectMode && uiPrompt?.type === 'select_unselect_card')) && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-5 py-2 rounded-full bg-slate-950/95 border-2 border-emerald-400 shadow-2xl">
            <span className="text-xs font-bold text-emerald-300">
              {isFieldUnselectMode && uiPrompt?.type === 'select_unselect_card'
                ? `Selecciona en el campo (${uiPrompt.selectedCards.length}/${uiPrompt.max || uiPrompt.min || 1})`
                : isFieldTributeMode
                  ? `Sacrificar ${uiPrompt.min || 1}${
                      uiPrompt.max && uiPrompt.max !== uiPrompt.min ? `–${uiPrompt.max}` : ''
                    } carta(s) en el campo`
                  : t('actions.selectCardsTitle', { min: uiPrompt.min || 1, max: uiPrompt.max || 1 })}
            </span>
            {isFieldUnselectMode && uiPrompt?.type === 'select_unselect_card' ? (
              (uiPrompt.finishable || uiPrompt.cancelable) && (
                <button
                  type="button"
                  onClick={() => onRespond({ type: 'select_unselect_card', cancelOrFinish: true })}
                  className="px-4 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                >
                  {uiPrompt.finishable ? t('actions.finishSelection') : t('actions.cancel')}
                </button>
              )
            ) : (
              <>
                {uiPrompt.cancelable && (
                  <button
                    type="button"
                    onClick={() =>
                      onRespond({
                        type: isFieldTributeMode ? 'select_tribute' : 'select_card',
                        cancel: true,
                        indices: [],
                      })
                    }
                    className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    {t('actions.cancel')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    handSelectedIndices.length < (uiPrompt.min || 1) ||
                    handSelectedIndices.length > (uiPrompt.max || 99)
                  }
                  onClick={() =>
                    onRespond({
                      type: isFieldTributeMode ? 'select_tribute' : 'select_card',
                      indices: handSelectedIndices,
                    })
                  }
                  className="px-4 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs disabled:opacity-40 cursor-pointer"
                >
                  {t('actions.confirmSelection', { count: handSelectedIndices.length })}
                </button>
              </>
            )}
          </div>
        )}

        {/* Screen-Space Hand Arrival Flight Overlay (Draw / Search / Bounce to Hand) */}
        {handArriveAnim && (
          <div
            key={`hand-arrive-${handArriveAnim.key}`}
            style={
              {
                left: `${handArriveAnim.startX}px`,
                top: `${handArriveAnim.startY}px`,
                width: `${handArriveAnim.width}px`,
                zIndex: 75,
                '--ha-x': `${handArriveAnim.dx}px`,
                '--ha-y': `${handArriveAnim.dy}px`,
              } as React.CSSProperties
            }
            className="pointer-events-none fixed aspect-[421/614] animate-hand-arrive-flight"
          >
            <CardArtwork
              visualId={handArriveAnim.visualId}
              faceDown={handArriveAnim.visualId === 0}
              small
              className="w-full h-full shadow-2xl"
            />
          </div>
        )}

        {/* Screen-Space Field Placement Overlay (card appears on field only once animation completes) */}
        {zonePlaceAnim && (
          <div
            key={`place-${zonePlaceAnim.key}`}
            style={
              {
                left: `${zonePlaceAnim.endX}px`,
                top: `${zonePlaceAnim.endY}px`,
                width: `${zonePlaceAnim.width}px`,
                zIndex: 75,
                '--from-dx': `${zonePlaceAnim.fromDx}px`,
                '--from-dy': `${zonePlaceAnim.fromDy}px`,
              } as React.CSSProperties
            }
            className={`pointer-events-none fixed aspect-[421/614] ${zonePlaceAnim.cls}`}
          >
            <div
              style={matFit.rotateDeg ? { transform: `rotate(${matFit.rotateDeg}deg)` } : undefined}
              className="w-full h-full"
            >
              <CardArtwork
                visualId={zonePlaceAnim.visualId}
                faceDown={(zonePlaceAnim.pos & POS.FACEDOWN) !== 0 || zonePlaceAnim.visualId === 0}
                small={false}
                className={`w-full h-full shadow-2xl ${
                  zonePlaceAnim.loc === LOCATION.MZONE && (zonePlaceAnim.pos & POS.DEFENSE) !== 0 ? '-rotate-90' : ''
                } ${zonePlaceAnim.isOpponentSide ? 'rotate-180' : ''}`}
              />
            </div>
          </div>
        )}

        {/* Screen-Space Departing Card Overlay (Tribute, Battle/Effect Destroy, Bounce, Material) */}
        {zoneDepartAnim && (
          <div
            key={`depart-${zoneDepartAnim.key}`}
            style={
              {
                left: `${zoneDepartAnim.startX}px`,
                top: `${zoneDepartAnim.startY}px`,
                width: `${zoneDepartAnim.width}px`,
                zIndex: 74,
                '--dest-x': `${zoneDepartAnim.dx}px`,
                '--dest-y': `${zoneDepartAnim.dy}px`,
              } as React.CSSProperties
            }
            className={`pointer-events-none fixed aspect-[421/614] ${zoneDepartAnim.cls}`}
          >
            <CardArtwork
              visualId={zoneDepartAnim.visualId}
              faceDown={(zoneDepartAnim.pos & POS.FACEDOWN) !== 0 && zoneDepartAnim.code === 0}
              small={false}
              className={`w-full h-full shadow-2xl ${
                zoneDepartAnim.loc === LOCATION.MZONE && (zoneDepartAnim.pos & POS.DEFENSE) !== 0 ? '-rotate-90' : ''
              } ${zoneDepartAnim.isOpponentSide ? 'rotate-180' : ''}`}
            />
          </div>
        )}

        {/* Screen-Space Attack Wind-Up Overlay */}
        {attackAnim && !attackFlight && attackAnim.visualId > 0 && (
          <div
            style={{
              left: `${attackAnim.startX}px`,
              top: `${attackAnim.startY}px`,
              width: `${attackAnim.width}px`,
              zIndex: 76,
            }}
            className={`pointer-events-none fixed aspect-[421/614] rounded-[4px] ${
              attackAnim.dir === 'up' ? 'animate-attack-windup-up' : 'animate-attack-windup-down'
            }`}
          >
            <CardArtwork
              visualId={attackAnim.visualId}
              faceDown={false}
              small={false}
              className="w-full h-full shadow-2xl"
            />
          </div>
        )}

        {/* Pixel-Exact Screen-Space Attack Flight Overlay */}
        {attackFlight && (
          <div
            key={`flight-${attackFlight.key}`}
            style={
              {
                left: `${attackFlight.startX}px`,
                top: `${attackFlight.startY}px`,
                width: `${attackFlight.width}px`,
                zIndex: 76,
                '--atk-x': `${attackFlight.dx}px`,
                '--atk-y': `${attackFlight.dy}px`,
                '--pull-x': `${attackFlight.pullX}px`,
                '--pull-y': `${attackFlight.pullY}px`,
                '--atk-rot': `${attackFlight.rotDeg}deg`,
                '--atk-tilt': `${attackFlight.tiltDeg}deg`,
              } as React.CSSProperties
            }
            className="pointer-events-none fixed aspect-[421/614] animate-attack-screen-flight"
          >
            <CardArtwork
              visualId={attackFlight.visualId}
              faceDown={attackFlight.visualId === 0}
              small={false}
              className="w-full h-full shadow-[0_0_32px_rgba(251,191,36,0.95)]"
            />
          </div>
        )}

        {/* Exact-Coordinate Attack Hit Spark Burst */}
        {hitSparkPoint && (
          <div
            key={`spark-${hitSparkPoint.key}`}
            style={{
              left: `${hitSparkPoint.x - 56}px`,
              top: `${hitSparkPoint.y - 56}px`,
              zIndex: 78,
            }}
            className="pointer-events-none fixed w-28 h-28 flex items-center justify-center animate-hit-spark"
          >
            <div className="w-full h-full rounded-full bg-[radial-gradient(circle,_rgba(254,240,138,0.95)_0%,_rgba(249,115,22,0.85)_45%,_transparent_75%)] shadow-[0_0_50px_rgba(249,115,22,1)]" />
          </div>
        )}

        {/* Final Blow Finisher Ticker (Pre-Declaration Selection + Target Selection + Lethal Windup) */}
        {showFinalBlow && (
          <div className="pointer-events-none fixed inset-x-0 top-1/3 z-50 overflow-hidden bg-gradient-to-r from-red-950/90 via-amber-950/95 to-red-950/90 border-y-4 border-amber-400 py-2.5 sm:py-3 shadow-[0_0_50px_rgba(251,191,36,0.7)]">
            <div className="animate-lethal-marquee text-xl sm:text-3xl font-black tracking-widest text-amber-300 uppercase whitespace-nowrap">
              <span className="mx-6">{marqueeText}</span>
              <span className="mx-6">{marqueeText}</span>
            </div>
          </div>
        )}

        {/* Battle Phase Helper Banner */}
        {uiPrompt?.type === 'battle_cmd' &&
          uiPrompt.player === mySeat &&
          uiPrompt.actions.attack.length > 0 && (
            <div className="fixed top-12 sm:top-16 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1 rounded-full bg-rose-950/90 border border-rose-400 text-rose-200 text-[11px] sm:text-xs font-bold shadow-xl pointer-events-none whitespace-nowrap">
              ⚔️ Battle Phase — Toca un monstruo iluminado para Atacar
            </div>
          )}

        {/* SelectPlace Helper Banner */}
        {uiPrompt?.type === 'select_place' && uiPrompt.player === mySeat && (
          <div className="fixed top-12 sm:top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-1.5 rounded-full bg-emerald-950/95 border border-emerald-400 text-emerald-200 text-xs font-bold shadow-xl">
            {t('actions.selectPlaceTitle')}
          </div>
        )}

        {/* Declared Attack Targeting Arrow & Crosshair Overlay (shows clearly WHO is attacking WHOM!) */}
        {attackVectorLine && (
          <svg
            style={{ zIndex: 73 }}
            className="pointer-events-none fixed inset-0 w-screen h-screen overflow-visible"
          >
            <defs>
              <marker
                id="yugi-atk-arrowhead"
                markerWidth="12"
                markerHeight="12"
                refX="9"
                refY="6"
                orient="auto"
              >
                <polygon points="0 1, 11 6, 0 11" fill="#fbbf24" stroke="#e11d48" strokeWidth="1.2" />
              </marker>
            </defs>
            <line
              x1={attackVectorLine.fromX}
              y1={attackVectorLine.fromY}
              x2={attackVectorLine.toX}
              y2={attackVectorLine.toY}
              stroke="rgba(225, 29, 72, 0.55)"
              strokeWidth="10"
              strokeLinecap="round"
            />
            <line
              x1={attackVectorLine.fromX}
              y1={attackVectorLine.fromY}
              x2={attackVectorLine.toX}
              y2={attackVectorLine.toY}
              stroke="#fbbf24"
              strokeWidth="3.5"
              strokeDasharray="10 6"
              strokeLinecap="round"
              markerEnd="url(#yugi-atk-arrowhead)"
            />
            <circle
              cx={attackVectorLine.toX}
              cy={attackVectorLine.toY}
              r={attackVectorLine.isDirect ? 26 : 22}
              fill="rgba(244, 63, 94, 0.16)"
              stroke="#fbbf24"
              strokeWidth="2.5"
            />
          </svg>
        )}

        {/* Modal Prompts */}
        {uiPrompt && uiPrompt.player === mySeat && !shouldAutoPassIncomingChain && (
          <DuelPromptModal
            prompt={uiPrompt}
            format={board.format}
            board={board}
            activeChains={board.activeChains}
            onRespond={onRespond}
            onInspectCard={(code, visualId, name) => setInspected({ code, visualId, name })}
          />
        )}

        {/* Delayed Victory / Defeat Overlay (waits until ALL duel animations settle!) */}
        {duelEndResult && showEndOverlay && (
          <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4">
            <div
              data-prompt-modal="true"
              onClick={(e) => e.stopPropagation()}
              className={`px-8 sm:px-10 py-6 sm:py-7 rounded-3xl border-4 shadow-2xl text-center space-y-5 animate-card-enter ${
                duelEndResult.outcome === 'victory'
                  ? 'bg-emerald-950/90 border-amber-400 shadow-[0_0_80px_rgba(251,191,36,0.65)]'
                  : duelEndResult.outcome === 'defeat'
                    ? 'bg-red-950/90 border-red-500 shadow-[0_0_80px_rgba(239,68,68,0.65)]'
                    : 'bg-slate-900/95 border-amber-400 shadow-[0_0_80px_rgba(251,191,36,0.45)]'
              }`}
            >
              <h1
                className={`text-4xl sm:text-6xl font-black tracking-widest ${
                  duelEndResult.outcome === 'victory'
                    ? 'bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-500 bg-clip-text text-transparent'
                    : duelEndResult.outcome === 'defeat'
                      ? 'text-red-400'
                      : 'text-amber-300'
                }`}
              >
                {duelEndResult.outcome === 'victory'
                  ? '¡VICTORIA!'
                  : duelEndResult.outcome === 'defeat'
                    ? 'DERROTA'
                    : 'FIN DEL DUELO'}
              </h1>

              {exodiaAnim && (
                <div className="text-xs sm:text-sm font-extrabold tracking-wider text-amber-300 uppercase">
                  ✨ Exodia, el Prohibido ✨
                </div>
              )}

              {duelEndResult.wagerOutcome && (
                <div
                  className={`inline-flex flex-col items-center gap-0.5 px-5 py-2.5 rounded-2xl border-2 ${
                    duelEndResult.wagerOutcome.myNetDelta > 0
                      ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                      : duelEndResult.wagerOutcome.myNetDelta < 0
                        ? 'bg-rose-950/80 border-rose-500/80 text-rose-200'
                        : 'bg-slate-800/80 border-slate-600 text-slate-200'
                  }`}
                >
                  <span className="text-sm sm:text-base font-black">
                    {duelEndResult.wagerOutcome.myNetDelta > 0
                      ? `🪙 +${duelEndResult.wagerOutcome.potAwarded} Puntos de Duelo obtenidos`
                      : duelEndResult.wagerOutcome.myNetDelta < 0
                        ? '🪙 -1 Punto de Duelo (Apuesta perdida)'
                        : '🪙 Apuesta reembolsada (Empate)'}
                  </span>
                  {duelEndResult.wagerOutcome.duelPointsAfter !== undefined && (
                    <span className="text-[11px] font-mono text-slate-300">
                      Saldo actual: {duelEndResult.wagerOutcome.duelPointsAfter} PD
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={duelEndResult.onContinue}
                  className="px-7 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-sm shadow-xl cursor-pointer transition active:scale-95"
                >
                  {duelEndResult.buttonLabel}
                </button>
                {mySeat === 'spectator' && onLeaveRoom && (
                  <button
                    type="button"
                    onClick={onLeaveRoom}
                    className="flex items-center gap-1.5 px-6 py-3 rounded-2xl bg-red-950/90 hover:bg-red-900 border border-red-500/80 text-red-100 font-extrabold text-sm shadow-xl cursor-pointer transition active:scale-95"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>{t('room.leave')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Mobile Card Inspector & Duel Log Drawer */}
        {mobileInspectorOpen && (
          <div
            onClick={() => setMobileInspectorOpen(false)}
            className="lg:hidden fixed inset-0 z-[90] bg-black/80 flex justify-start"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-80 max-w-[85vw] h-full bg-slate-950 border-r border-slate-800 flex flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800">
                <span className="text-xs font-bold text-amber-300">Inspector & Log</span>
                <button
                  type="button"
                  onClick={() => setMobileInspectorOpen(false)}
                  className="p-1 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 overflow-hidden">
                <CardInspector
                  code={inspected.code}
                  visualId={inspected.visualId}
                  fallbackName={inspected.name}
                  effectiveName={inspected.effectiveName}
                  atk={inspected.atk}
                  baseAtk={inspected.baseAtk}
                  def={inspected.def}
                  baseDef={inspected.baseDef}
                  level={inspected.level}
                  type={inspected.type}
                  baseType={inspected.baseType}
                  attribute={inspected.attribute}
                  baseAttribute={inspected.baseAttribute}
                  race={inspected.race}
                  baseRace={inspected.baseRace}
                />
              </div>
              <div className="h-36 border-t border-slate-800 p-2.5 overflow-y-auto space-y-1 text-[11px] text-slate-300 font-mono">
                {[...board.logs].reverse().map((entry) => (
                  <div key={entry.id} className="truncate">
                    • {t(`logs.${entry.key}`, entry.params ?? {})}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Duel Event Log Modal */}
        {logModalOpen && (
          <div
            onClick={() => setLogModalOpen(false)}
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          >
            <div
              data-prompt-modal="true"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg bg-slate-900 border border-slate-700 rounded-2xl p-4 space-y-3 max-h-[75vh] flex flex-col shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h3 className="font-bold text-sm text-amber-300 flex items-center gap-1.5">
                  <ScrollText className="w-4 h-4" />
                  <span>Duel Log ({board.logs.length})</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setLogModalOpen(false)}
                  className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
                >
                  ✕
                </button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-1 text-xs text-slate-200 font-mono">
                {[...board.logs].reverse().map((entry) => (
                  <div key={entry.id} className="px-2 py-1 rounded bg-slate-950/60 border border-slate-800/70">
                    • {t(`logs.${entry.key}`, entry.params ?? {})}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Graveyard / Banished / Fusion-Extra Deck Pile Viewer Modal */}
        {pileModal && (
          <div
            onClick={() => setPileModal(null)}
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          >
            <div
              data-prompt-modal="true"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl bg-slate-900 border border-slate-700 rounded-2xl p-4 space-y-3 max-h-[80vh] flex flex-col shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h3 className="font-bold text-sm text-amber-300">
                  {pileModal.title} ({pileModal.cards.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setPileModal(null)}
                  className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
                >
                  ✕
                </button>
              </div>
              {pileModal.cards.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400 italic">No hay cartas en esta zona.</div>
              ) : (
                <div className="flex-1 overflow-y-auto grid grid-cols-4 sm:grid-cols-6 gap-2.5 p-1">
                  {pileModal.cards.map((c, i) => {
                    const cardActions =
                      c.code > 0 && c.controller === mySeat ? getActionsForCard(c.controller, c.location, c.sequence) : [];
                    return (
                      <div
                        key={i}
                        onMouseEnter={() => inspectFieldCard(c)}
                        onClick={() => {
                          inspectFieldCard(c);
                          if (isCompactScreen && c.code > 0) {
                            setMobileInspectorOpen(true);
                          }
                        }}
                        className={`flex flex-col items-center p-1 rounded-lg transition ${
                          c.code > 0 ? 'cursor-pointer hover:bg-slate-800/80' : ''
                        } ${cardActions.length > 0 ? 'ring-2 ring-amber-400 bg-amber-500/10' : ''}`}
                      >
                        <CardArtwork visualId={c.visualId} faceDown={c.code === 0} small className="w-full aspect-[421/614]" />
                        <span className="text-[10px] text-slate-200 truncate w-full text-center mt-1 font-medium">
                          {c.code > 0 ? c.name || `#${c.code}` : '???'}
                        </span>
                        {cardActions.map((act, aIdx) => (
                          <button
                            key={aIdx}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPileModal(null);
                              act.onSelect();
                            }}
                            className="mt-1 w-full px-1.5 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-[9px] truncate cursor-pointer"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
