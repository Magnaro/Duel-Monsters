import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, Plus, Users, Eye, Play, Trophy, Swords, Coins, ShoppingBag, X } from 'lucide-react';
import type {
  ChampionStatus,
  ChampionWeeklyRanking,
  DeckData,
  FormatId,
  FormatInfo,
  GameMode,
  MatchMode,
  RoomSummary,
} from '@yugi/shared';
import { api } from '../services/api';

interface LobbyViewProps {
  rooms: RoomSummary[];
  formats: FormatInfo[];
  gameMode?: GameMode;
  championStatus?: ChampionStatus | null;
  matchmakingSearching?: boolean;
  matchmakingSecondsLeft?: number;
  onStartMatchmaking?: (deck: { name: string; main: number[]; extra: number[]; side: number[] }) => void;
  onCancelMatchmaking?: () => void;
  onOpenShop?: () => void;
  onJoinRoom: (roomId: string, password?: string, asSpectator?: boolean) => void;
}

export function LobbyView({
  rooms,
  formats,
  gameMode = 'standard',
  championStatus,
  matchmakingSearching = false,
  matchmakingSecondsLeft = 0,
  onStartMatchmaking,
  onCancelMatchmaking,
  onOpenShop,
  onJoinRoom,
}: LobbyViewProps) {
  const { t, i18n } = useTranslation();
  const isEs = i18n.language.startsWith('es');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [roomName, setRoomName] = useState('');
  const [format, setFormat] = useState<FormatId>('goat');
  const [mode, setMode] = useState<MatchMode>('match');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);

  const [joinCode, setJoinCode] = useState('');
  const [joinPassword, setJoinPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const isChampion = gameMode === 'champion';
  const effectiveFormat: FormatId = isChampion ? 'goat' : format;
  const visibleRooms = rooms.filter((r) => (r.gameMode ?? 'standard') === gameMode);
  const selectedFmt = formats.find((f) => f.id === effectiveFormat);

  const [championDecks, setChampionDecks] = useState<DeckData[]>([]);
  const [selectedMatchDeckId, setSelectedMatchDeckId] = useState('');
  const [weeklyRanking, setWeeklyRanking] = useState<ChampionWeeklyRanking | null>(null);

  useEffect(() => {
    if (isChampion) {
      setFormat('goat');
      api
        .listDecks('champion')
        .then(({ decks }) => {
          setChampionDecks(decks);
          if (decks.length > 0 && decks[0].id) {
            setSelectedMatchDeckId((prev) => (prev && decks.some((d) => d.id === prev) ? prev : decks[0].id!));
          }
        })
        .catch(() => {});
      api
        .getChampionRanking()
        .then((r) => setWeeklyRanking(r))
        .catch(() => {});
    }
  }, [isChampion, championStatus?.packsOpened, championStatus?.duelPoints]);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const { room } = await api.createRoom({
        name: roomName,
        format: effectiveFormat,
        mode,
        password: password || undefined,
        gameMode,
      });
      setShowCreateModal(false);
      onJoinRoom(room.id, password || undefined, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error');
    } finally {
      setCreating(false);
    }
  };

  const chosenMatchDeck = championDecks.find((d) => d.id === selectedMatchDeckId) ?? championDecks[0] ?? null;
  const hasShopAlert = Boolean(championStatus?.canClaimDailyPack || (championStatus?.rewardPacks ?? 0) > 0);
  const duelPoints = championStatus?.duelPoints ?? 0;

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6">
      <div className={`grid grid-cols-1 ${isChampion ? 'lg:grid-cols-12' : ''} gap-5 items-start`}>
        {/* Main Column */}
        <div className={`${isChampion ? 'lg:col-span-9' : ''} space-y-4`}>
          {/* Top Compact Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            {isChampion && (
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <select
                  value={chosenMatchDeck?.id ?? ''}
                  disabled={matchmakingSearching}
                  onChange={(e) => setSelectedMatchDeckId(e.target.value)}
                  className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-700 focus:border-amber-500 focus:outline-none text-xs sm:text-sm font-semibold text-slate-100 disabled:opacity-50"
                >
                  {championDecks.length === 0 ? (
                    <option value="">-- Crea o guarda un mazo primero --</option>
                  ) : (
                    championDecks.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.main.length} Main / {d.extra.length} Fusión)
                      </option>
                    ))
                  )}
                </select>

                {matchmakingSearching ? (
                  <button
                    type="button"
                    onClick={onCancelMatchmaking}
                    className="px-4 py-2.5 rounded-xl bg-red-950 hover:bg-red-900 border border-red-500/80 text-red-100 font-black text-xs sm:text-sm shadow cursor-pointer transition flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <span className="w-2 h-2 rounded-full bg-red-400 animate-ping" />
                    <X className="w-4 h-4" />
                    <span>Cancelar ({matchmakingSecondsLeft}s)</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!chosenMatchDeck}
                    onClick={() =>
                      chosenMatchDeck &&
                      onStartMatchmaking?.({
                        name: chosenMatchDeck.name,
                        main: chosenMatchDeck.main,
                        extra: chosenMatchDeck.extra,
                        side: chosenMatchDeck.side,
                      })
                    }
                    className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-xs sm:text-sm shadow-lg disabled:opacity-45 cursor-pointer transition active:scale-95 whitespace-nowrap flex items-center gap-1.5 shrink-0"
                  >
                    <Swords className="w-4 h-4" />
                    <span>Buscar</span>
                  </button>
                )}
              </div>
            )}

            <div className={`flex items-center gap-2 ${isChampion ? 'shrink-0' : 'w-full justify-end'}`}>
              {isChampion && (
                <button
                  type="button"
                  onClick={onOpenShop}
                  className="relative flex-1 sm:flex-initial px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/60 text-white font-black text-xs sm:text-sm shadow cursor-pointer transition flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <ShoppingBag className="w-4 h-4" />
                  <span>Tienda</span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-950/75 text-amber-300 font-mono text-xs font-black">
                    <Coins className="w-3.5 h-3.5 text-amber-400" />
                    {duelPoints} PD
                  </span>
                  {hasShopAlert && (
                    <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-emerald-400 border-2 border-slate-950 animate-pulse" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setShowCreateModal(true);
                }}
                className="flex-1 sm:flex-initial px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-amber-500/60 text-slate-100 font-bold text-xs sm:text-sm shadow cursor-pointer transition flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4 text-amber-400" />
                <span>Partida personalizada</span>
              </button>
            </div>
          </div>

          {/* Active Rooms List */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col min-h-[460px]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-2">
                {isChampion ? <Trophy className="w-5 h-5 text-amber-400" /> : <Users className="w-5 h-5 text-amber-400" />}
                <h2 className="font-bold text-base text-slate-100">
                  {isChampion ? 'Salas — Camino del Campeón' : t('nav.lobby')}{' '}
                  <span className="text-slate-400 text-xs font-normal">({visibleRooms.length})</span>
                </h2>
              </div>

              {/* Compact Join by Code */}
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder={t('lobby.codePlaceholder')}
                  className="w-28 sm:w-32 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 focus:border-amber-500 focus:outline-none text-xs font-mono uppercase"
                />
                <input
                  type="password"
                  value={joinPassword}
                  onChange={(e) => setJoinPassword(e.target.value)}
                  placeholder="Clave"
                  className="w-20 sm:w-24 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-amber-500 focus:outline-none text-xs"
                />
                <button
                  type="button"
                  onClick={() => joinCode.trim() && onJoinRoom(joinCode.trim(), joinPassword || undefined, false)}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  {t('lobby.joinBtn')}
                </button>
              </div>
            </div>

            {visibleRooms.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-slate-400 text-sm text-center p-8">
                {isChampion
                  ? 'No hay salas activas en Camino del Campeón.'
                  : t('lobby.noRooms')}
              </div>
            ) : (
              <div className="space-y-3 overflow-y-auto">
                {visibleRooms.map((room) => {
                  const canPlay = room.stage === 'waiting' && room.players.length < 2;
                  return (
                    <div
                      key={room.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-slate-950/80 border border-slate-800 hover:border-amber-500/40 transition"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
                            #{room.id}
                          </span>
                          <span className="font-bold text-sm text-slate-100">{room.name}</span>
                          {room.hasPassword && <Lock className="w-3.5 h-3.5 text-amber-400" />}
                          <span
                            className={`text-[11px] font-bold px-2 py-0.5 rounded-full uppercase ${
                              room.format === 'goat'
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                : 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                            }`}
                          >
                            {room.format}
                          </span>
                          {room.gameMode === 'champion' && (
                            <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-amber-500 text-slate-950">
                              🏆 CAMPEÓN
                            </span>
                          )}
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                            {room.mode === 'match' ? 'Match Bo3' : 'Single Bo1'}
                          </span>
                        </div>

                        <div className="text-xs text-slate-400 flex items-center gap-3">
                          <span>
                            {t('lobby.players')}:{' '}
                            <strong className="text-slate-200">
                              {room.players.map((p) => p.nickname).join(' vs ') || '—'}
                            </strong>{' '}
                            ({room.players.length}/2)
                          </span>
                          <span>•</span>
                          <span className="text-emerald-400">{t(`lobby.stage_${room.stage}`)}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {canPlay && (
                          <button
                            type="button"
                            onClick={() => {
                              const pwd = room.hasPassword ? window.prompt(t('lobby.passwordOptional')) ?? '' : undefined;
                              onJoinRoom(room.id, pwd, false);
                            }}
                            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                            {t('lobby.joinBtn')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const pwd = room.hasPassword ? window.prompt(t('lobby.passwordOptional')) ?? '' : undefined;
                            onJoinRoom(room.id, pwd, true);
                          }}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          {t('lobby.spectateBtn')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Sidebar: Vertical Weekly Ranking (PC right side, 1 name per row) */}
        {isChampion && (
          <aside className="lg:col-span-3 bg-slate-900/90 border border-amber-500/35 rounded-2xl p-4 shadow-xl space-y-3 lg:sticky lg:top-16">
            <div className="border-b border-slate-800 pb-2.5 space-y-1">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
                <h3 className="font-black text-sm text-amber-300">Ranking Semanal</h3>
              </div>
              <p className="text-[10px] text-slate-400">
                Reinicia lunes • #1: 3 • #2: 2 • #3: 1 sobre
              </p>
              {weeklyRanking && (
                <div className="text-[11px] font-semibold text-slate-300 bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-lg">
                  Tus victorias: <strong className="text-amber-300">{weeklyRanking.myWins}</strong>
                  {weeklyRanking.myRank ? ` (#${weeklyRanking.myRank})` : ''}
                </div>
              )}
            </div>

            {!weeklyRanking || weeklyRanking.entries.length === 0 ? (
              <p className="text-xs text-slate-500 italic py-2">
                Aún no hay victorias esta semana.
              </p>
            ) : (
              <div className="flex flex-col gap-2 max-h-[520px] overflow-y-auto pr-0.5">
                {weeklyRanking.entries.map((entry) => {
                  const medal = entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `#${entry.rank}`;
                  const rewardHint = entry.rank === 1 ? '3 sobres' : entry.rank === 2 ? '2 sobres' : entry.rank === 3 ? '1 sobre' : null;
                  return (
                    <div
                      key={entry.userId}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                        entry.rank <= 3
                          ? 'bg-amber-950/30 border-amber-500/45 text-amber-100'
                          : 'bg-slate-950/70 border-slate-800 text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-black shrink-0 w-6 text-center">{medal}</span>
                        <span className="font-bold truncate">{entry.nickname}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="font-mono font-black text-amber-300">{entry.wins}V</span>
                        {rewardHint && <div className="text-[9px] text-emerald-300 font-semibold leading-tight">{rewardHint}</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Partida Personalizada (Create Room) Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4"
          onClick={() => setShowCreateModal(false)}
        >
          <form
            onSubmit={handleCreateRoom}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Plus className="w-5 h-5 text-amber-400" />
                <h2 className="font-bold text-base text-slate-100">Partida personalizada</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">{t('lobby.roomName')}</label>
              <input
                type="text"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                placeholder={isChampion ? 'Duelo Camino del Campeón...' : 'GOAT 2005 Competitive...'}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-500 focus:outline-none text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">{t('lobby.format')}</label>
              {isChampion ? (
                <div className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-amber-500/40 text-amber-300 text-xs font-extrabold flex items-center justify-between">
                  <span>GOAT (2005.04) — Colección Propia</span>
                  <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-amber-500/20">Fijo</span>
                </div>
              ) : (
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as FormatId)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-500 focus:outline-none text-sm"
                >
                  {formats.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              )}
              {selectedFmt && !isChampion && (
                <p className="text-[11px] text-slate-400 mt-1.5 leading-snug">
                  {isEs ? selectedFmt.descriptionEs : selectedFmt.descriptionEn}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">{t('lobby.mode')}</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMode('match')}
                  className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                    mode === 'match'
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t('lobby.match')}
                </button>
                <button
                  type="button"
                  onClick={() => setMode('single')}
                  className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                    mode === 'single'
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t('lobby.single')}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">{t('lobby.passwordOptional')}</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-500 focus:outline-none text-sm"
              />
            </div>

            {error && <div className="text-xs text-red-300 bg-red-950/60 p-2 rounded-lg">{error}</div>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-sm cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm shadow cursor-pointer"
              >
                {creating ? '...' : t('lobby.createBtn')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
