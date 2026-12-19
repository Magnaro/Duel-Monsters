import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LogOut, Trophy, Send, CheckCircle2, Play, Upload, Bot, Eye, UserPlus, X } from 'lucide-react';
import type {
  ChampionWeeklyRanking,
  ClientWsMessage,
  DeckData,
  DuelBoardState,
  FormatInfo,
  RoomDetailState,
  RpsChoice,
} from '@yugi/shared';
import { api } from '../services/api';
import { DuelBoard25D } from './DuelBoard25D';
import { SideDeckView } from './SideDeckView';

interface RoomViewProps {
  room: RoomDetailState;
  currentUserId: number;
  formats: FormatInfo[];
  chatMessages: Array<{ sender: string; text: string; timestamp: number }>;
  lastRpsResult: { p0: RpsChoice; p1: RpsChoice; winnerSeat: 0 | 1 | 'tie' } | null;
  onSendWs: (msg: ClientWsMessage) => void;
}

export function RoomView({ room, currentUserId, formats, chatMessages, lastRpsResult, onSendWs }: RoomViewProps) {
  const { t } = useTranslation();
  const [savedDecks, setSavedDecks] = useState<DeckData[]>([]);
  const [selectedDeckId, setSelectedDeckId] = useState('');
  const [weeklyRanking, setWeeklyRanking] = useState<ChampionWeeklyRanking | null>(null);
  const [chatText, setChatText] = useState('');
  const roomChatListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = roomChatListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages.length]);
  const [dismissedEndKey, setDismissedEndKey] = useState<string | null>(null);
  const wasDuelingRef = useRef<boolean>(room.stage === 'dueling');
  const preEndWinsRef = useRef<[number, number]>([
    room.players[0]?.matchWins ?? 0,
    room.players[1]?.matchWins ?? 0,
  ]);
  const lastBoardRef = useRef<DuelBoardState | null>(room.board ?? null);

  if (room.board) {
    lastBoardRef.current = room.board;
  }

  const currentEndKey = `${room.id}-${room.duelNumber}-${room.stage}`;

  if (room.stage === 'dueling' || room.stage === 'choose_order' || room.stage === 'rps') {
    wasDuelingRef.current = true;
    preEndWinsRef.current = [
      room.players[0]?.matchWins ?? 0,
      room.players[1]?.matchWins ?? 0,
    ];
  } else if (room.stage === 'waiting') {
    wasDuelingRef.current = false;
  }

  const isPostDuelTransition =
    wasDuelingRef.current &&
    (room.stage === 'siding' || room.stage === 'finished') &&
    dismissedEndKey !== currentEndKey;

  const duelEndOutcome: 'victory' | 'defeat' | 'finished' | null = isPostDuelTransition
    ? room.mySeat === 'spectator'
      ? 'finished'
      : (() => {
          const w0 = room.players[0]?.matchWins ?? 0;
          const w1 = room.players[1]?.matchWins ?? 0;
          const [pw0, pw1] = preEndWinsRef.current;
          const myWon = room.mySeat === 0 ? w0 > pw0 : w1 > pw1;
          return myWon ? 'victory' : 'defeat';
        })()
    : null;

  const fmtInfo = formats.find((f) => f.id === room.format);
  const roomGameMode = room.gameMode === 'champion' ? 'champion' : 'standard';
  const myPlayer = room.mySeat !== 'spectator' ? room.players[room.mySeat] : null;
  const isHost = room.hostUserId === currentUserId;
  const canSetupRoom = room.mySeat !== 'spectator' || isHost;

  useEffect(() => {
    if (room.stage === 'waiting' || room.stage === 'finished') {
      api.listDecks(roomGameMode).then(({ decks }) => {
        setSavedDecks(decks);
        const matching = decks.find((d) => d.format === room.format) ?? decks[0];
        if (matching && matching.id) {
          setSelectedDeckId(matching.id);
        } else {
          setSelectedDeckId('');
        }
      }).catch(() => {});
      if (roomGameMode === 'champion') {
        api.getChampionRanking().then(setWeeklyRanking).catch(() => {});
      }
    }
  }, [room.stage, room.format, roomGameMode]);

  const handleApplyDeck = (deckId: string) => {
    setSelectedDeckId(deckId);
    const d = savedDecks.find((x) => x.id === deckId);
    if (!d) return;
    onSendWs({
      type: 'select_deck',
      deck: { name: d.name, main: d.main, extra: d.extra, side: d.side },
    });
  };

  const handleQuickYdkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const { deck } = await api.importYdk(text, room.format, file.name.replace(/\.ydk$/i, ''));
    const { decks } = await api.listDecks();
    setSavedDecks(decks);
    if (deck.id) setSelectedDeckId(deck.id);
    onSendWs({
      type: 'select_deck',
      deck: { name: deck.name, main: deck.main, extra: deck.extra, side: deck.side },
    });
    e.target.value = '';
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim()) return;
    onSendWs({ type: 'chat', text: chatText });
    setChatText('');
  };

  // Keep the exact same DuelBoard25D mounted synchronously across dueling -> siding/finished
  // so every final attack / effect / LP=0 animation plays in full before showing Victoria/Derrota!
  const activeDuelBoard = room.board ?? lastBoardRef.current;
  if ((room.stage === 'dueling' && activeDuelBoard) || (isPostDuelTransition && activeDuelBoard)) {
    return (
      <DuelBoard25D
        key={`duel-${room.duelNumber}`}
        board={activeDuelBoard}
        formatInfo={fmtInfo}
        mySeat={room.mySeat}
        playersInfo={room.players}
        pendingPrompt={room.stage === 'dueling' ? room.pendingPrompt ?? null : null}
        awaitingSeat={room.stage === 'dueling' ? room.awaitingSeat ?? null : null}
        chatMessages={chatMessages}
        onSendChat={(text) => onSendWs({ type: 'chat', text })}
        onRespond={(response) => onSendWs({ type: 'duel_response', response })}
        onSetChain={(setting) => onSendWs({ type: 'set_chain_setting', setting })}
        onSetChainOverride={(setting) => onSendWs({ type: 'set_chain_override', setting })}
        onSurrender={() => onSendWs({ type: 'surrender' })}
        onLeaveRoom={() => onSendWs({ type: 'leave_room' })}
        duelEndResult={
          duelEndOutcome
            ? {
                outcome: duelEndOutcome,
                buttonLabel: room.stage === 'siding' ? 'Ir al Entretiempo (Side Deck)' : 'Continuar',
                wagerOutcome: room.wagerOutcome,
                onContinue: () => {
                  wasDuelingRef.current = false;
                  lastBoardRef.current = null;
                  setDismissedEndKey(currentEndKey);
                  if (room.isMatchmaking && room.stage === 'finished') {
                    onSendWs({ type: 'leave_room' });
                  }
                },
              }
            : null
        }
      />
    );
  }

  // Match Bo3 Side Decking Stage
  if (room.stage === 'siding' && room.mySeat !== 'spectator' && room.myCurrentDeck) {
    return (
      <SideDeckView
        duelNumber={room.duelNumber + 1}
        format={room.format}
        initialDeck={room.myCurrentDeck}
        submitted={Boolean(myPlayer?.sideSubmitted)}
        onSubmit={(deck) => onSendWs({ type: 'submit_side_deck', deck })}
      />
    );
  }

  const bothReady = Boolean(room.players[0]?.ready && room.players[1]?.ready);

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Main Room Pre-Duel / RPS / Order / Post-Match Panel */}
      <div className="lg:col-span-8 bg-slate-900/90 border border-slate-800 rounded-2xl p-6 space-y-6 shadow-xl">
        {/* Room Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-amber-400">
                #{room.id}
              </span>
              <h2 className="text-lg font-extrabold text-slate-100">{room.name}</h2>
              {roomGameMode === 'champion' && (
                <span className="text-xs font-black px-2.5 py-0.5 rounded-full bg-amber-500 text-slate-950">
                  🏆 CAMINO DEL CAMPEÓN
                </span>
              )}
              <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 uppercase">
                {room.format}
              </span>
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300">
                {room.mode === 'match' ? 'Match Bo3' : 'Single Bo1'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(room.stage === 'waiting' || room.stage === 'finished') && room.mySeat !== 'spectator' && (
              <button
                type="button"
                onClick={() => onSendWs({ type: 'set_spectator', asSpectator: true })}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-amber-300 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                {t('room.switchToSpectator')}
              </button>
            )}
            <button
              type="button"
              onClick={() => onSendWs({ type: 'leave_room' })}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              {t('room.leave')}
            </button>
          </div>
        </div>

        {/* Player Seats */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {([0, 1] as const).map((seat) => {
            const p = room.players[seat];
            return (
              <div
                key={seat}
                className={`p-4 rounded-2xl border ${
                  p?.ready ? 'bg-slate-950/90 border-emerald-500/50' : 'bg-slate-950/60 border-slate-800'
                }`}
              >
                {p ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm text-slate-100">{p.nickname}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                          Wins: {p.matchWins}
                        </span>
                        {p.isBot && (room.stage === 'waiting' || room.stage === 'finished') && canSetupRoom && (
                          <button
                            type="button"
                            title={t('room.removeBot')}
                            onClick={() => onSendWs({ type: 'remove_bot', seat })}
                            className="p-1 rounded-lg bg-slate-800 hover:bg-red-900/80 text-slate-300 hover:text-red-200 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400 truncate max-w-[160px]">
                        {p.seat === room.mySeat
                          ? p.deckName || 'Sin mazo elegido'
                          : p.ready
                            ? 'Mazo listo (Oculto)'
                            : 'Eligiendo mazo...'}
                      </span>
                      <span className={p.ready ? 'text-emerald-400 font-bold flex items-center gap-1' : 'text-amber-400'}>
                        {p.ready && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {p.ready ? t('room.ready') : t('room.notReady')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="min-h-14 flex flex-col items-center justify-center gap-2 text-xs text-slate-500 italic">
                    <span>{t('room.waitingOpponent')}</span>
                    {(room.stage === 'waiting' || room.stage === 'finished') && (
                      <div className="flex flex-wrap items-center justify-center gap-2 not-italic">
                        {room.mySeat === 'spectator' && (
                          <button
                            type="button"
                            onClick={() => onSendWs({ type: 'set_spectator', asSpectator: false, seat })}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow cursor-pointer"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            {t('room.takeSeat')}
                          </button>
                        )}
                        {canSetupRoom && !room.isMatchmaking && (
                          <button
                            type="button"
                            onClick={() => onSendWs({ type: 'add_bot', seat })}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow cursor-pointer"
                          >
                            <Bot className="w-3.5 h-3.5" />
                            {t('room.addBot')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* STAGE: WAITING OR FINISHED */}
        {(room.stage === 'waiting' || room.stage === 'finished') && (
          <div className="space-y-4">
            {room.stage === 'finished' && (
              <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/50 flex items-center gap-3">
                <Trophy className="w-7 h-7 text-amber-400 shrink-0" />
                <div>
                  <h3 className="font-extrabold text-base text-amber-300">
                    {t('room.winnerBanner', {
                      winner:
                        room.winnerSeat !== null && room.winnerSeat !== undefined
                          ? room.players[room.winnerSeat]?.nickname ?? '—'
                          : '—',
                    })}
                  </h3>
                  <p className="text-xs text-slate-300">
                    {room.isMatchmaking
                      ? 'Partida de Matchmaking finalizada. Saliendo de la sala automáticamente...'
                      : t('room.rematchHint')}
                  </p>
                </div>
              </div>
            )}

            {room.mySeat !== 'spectator' && !room.isMatchmaking && (
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
                <label className="block text-xs font-bold text-slate-300">{t('room.selectDeck')}</label>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={selectedDeckId}
                    onChange={(e) => handleApplyDeck(e.target.value)}
                    className="flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs"
                  >
                    <option value="">-- Elegir de Mis Mazos --</option>
                    {savedDecks.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.format.toUpperCase()} • {d.main.length}/{d.extra.length}/{d.side.length})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => selectedDeckId && handleApplyDeck(selectedDeckId)}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                  >
                    Confirmar Mazo
                  </button>

                  {roomGameMode !== 'champion' && (
                    <label className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Cargar .YDK</span>
                      <input type="file" accept=".ydk" className="hidden" onChange={handleQuickYdkUpload} />
                    </label>
                  )}
                </div>
              </div>
            )}

            {canSetupRoom && !room.isMatchmaking && (
              <button
                type="button"
                disabled={!bothReady}
                onClick={() => onSendWs({ type: 'start_match' })}
                className="w-full py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-extrabold text-sm shadow-lg disabled:opacity-40 flex items-center justify-center gap-2 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                {t('room.startMatch')}
              </button>
            )}

            {roomGameMode === 'champion' && weeklyRanking && (
              <div className="p-3.5 rounded-2xl bg-slate-950/75 border border-amber-500/35 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-extrabold text-amber-300 flex items-center gap-1.5">
                    <Trophy className="w-4 h-4" />
                    Ranking Semanal (Lunes • 🥇3 / 🥈2 / 🥉1 sobres)
                  </span>
                  <span className="text-slate-300 font-semibold">
                    Tus victorias: <strong className="text-amber-300">{weeklyRanking.myWins}</strong>
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {weeklyRanking.entries.slice(0, 5).map((e) => (
                    <span
                      key={e.userId}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-slate-200"
                    >
                      #{e.rank} <strong>{e.nickname}</strong> ({e.wins}V)
                    </span>
                  ))}
                  {weeklyRanking.entries.length === 0 && (
                    <span className="text-[11px] text-slate-500 italic">Sin victorias registradas esta semana.</span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* STAGE: SIDING (SPECTATOR VIEW) */}
        {room.stage === 'siding' && room.mySeat === 'spectator' && (
          <div className="p-6 rounded-2xl bg-slate-950/90 border border-amber-500/40 text-center space-y-2">
            <h3 className="text-base font-extrabold text-amber-300">
              {t('room.sidingTitle', { duel: room.duelNumber + 1 })}
            </h3>
            <p className="text-xs text-slate-300 animate-pulse">{t('room.sidingSpectatorWait')}</p>
          </div>
        )}

        {/* STAGE: ROCK PAPER SCISSORS */}
        {room.stage === 'rps' && (
          <div className="p-6 rounded-2xl bg-slate-950/90 border border-amber-500/40 text-center space-y-4">
            <h3 className="text-lg font-extrabold text-amber-300">{t('room.rpsTitle')}</h3>
            <p className="text-xs text-slate-400">{t('room.rpsSubtitle')}</p>

            {lastRpsResult && lastRpsResult.winnerSeat === 'tie' && (
              <p className="text-xs text-amber-400 font-semibold">¡Empate ({lastRpsResult.p0})! Elige de nuevo.</p>
            )}

            {room.mySeat !== 'spectator' && !myPlayer?.rpsSubmitted ? (
              <div className="flex justify-center gap-4 pt-2">
                {(
                  [
                    { id: 'rock', icon: '✊', label: t('room.rock') },
                    { id: 'paper', icon: '✋', label: t('room.paper') },
                    { id: 'scissors', icon: '✌️', label: t('room.scissors') },
                  ] as Array<{ id: RpsChoice; icon: string; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onSendWs({ type: 'rps_choice', choice: opt.id })}
                    className="w-28 py-4 rounded-2xl bg-slate-900 border border-slate-700 hover:border-amber-400 hover:scale-105 transition flex flex-col items-center gap-2 cursor-pointer"
                  >
                    <span className="text-3xl">{opt.icon}</span>
                    <span className="text-xs font-bold">{opt.label}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-emerald-400 font-semibold animate-pulse">Esperando elección del rival...</p>
            )}
          </div>
        )}

        {/* STAGE: CHOOSE TURN ORDER */}
        {room.stage === 'choose_order' && (
          <div className="p-6 rounded-2xl bg-slate-950/90 border border-amber-500/40 text-center space-y-4">
            {room.mySeat === room.orderChooserSeat ? (
              <>
                <h3 className="text-lg font-extrabold text-amber-300">{t('room.chooseOrderTitle')}</h3>
                <div className="flex justify-center gap-4 pt-2">
                  <button
                    type="button"
                    onClick={() => onSendWs({ type: 'choose_turn_order', goFirst: true })}
                    className="px-6 py-3 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-sm cursor-pointer"
                  >
                    {t('room.goFirst')}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSendWs({ type: 'choose_turn_order', goFirst: false })}
                    className="px-6 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold text-sm cursor-pointer"
                  >
                    {t('room.goSecond')}
                  </button>
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-300">
                {t('room.waitingOrderChoice', {
                  player: room.players[room.orderChooserSeat ?? 0]?.nickname ?? 'Rival',
                })}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Room Chat Sidebar */}
      <div className="lg:col-span-4 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col h-[460px]">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 border-b border-slate-800 pb-2 mb-3">
          Chat ({room.spectators.length} espectadores)
        </h3>
        <div ref={roomChatListRef} className="flex-1 overflow-y-auto space-y-2 text-xs pr-1">
          {chatMessages.map((m, idx) => (
            <div key={idx} className="bg-slate-950/70 rounded-lg px-2.5 py-1.5 border border-slate-800/70">
              <span className="font-bold text-amber-300">{m.sender}: </span>
              <span className="text-slate-200">{m.text}</span>
            </div>
          ))}
        </div>
        <form onSubmit={handleChatSubmit} className="mt-3 flex gap-2">
          <input
            type="text"
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            placeholder={t('room.chatPlaceholder')}
            className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs focus:border-amber-500 focus:outline-none"
          />
          <button
            type="submit"
            className="p-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
