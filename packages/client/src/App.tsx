import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Swords, Layers, LogOut, Globe, User, Trophy, Home, Coins, ShoppingBag } from 'lucide-react';
import type {
  AuthUser,
  ChampionStatus,
  ClientWsMessage,
  FormatInfo,
  GameMode,
  PackCardReveal,
  RoomDetailState,
  RoomSummary,
  RpsChoice,
  ServerWsMessage,
} from '@yugi/shared';
import { api } from './services/api';
import { soundManager } from './services/soundManager';
import { AuthView } from './components/AuthView';
import { MainMenuView } from './components/MainMenuView';
import { LobbyView } from './components/LobbyView';
import { DeckBuilderView } from './components/DeckBuilderView';
import { RoomView } from './components/RoomView';
import { ChampionStarterSelect } from './components/ChampionStarterSelect';
import { ChampionPackModal } from './components/ChampionPackModal';
import { ChampionShopModal } from './components/ChampionShopModal';

function formatCountdownMs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function App() {
  const { t, i18n } = useTranslation();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('yugi_token'));
  const [authChecked, setAuthChecked] = useState(false);

  const [screen, setScreen] = useState<'menu' | 'mode'>('menu');
  const [gameMode, setGameMode] = useState<GameMode>('standard');
  const [tab, setTab] = useState<'lobby' | 'decks'>('lobby');
  const [formats, setFormats] = useState<FormatInfo[]>([]);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [activeRoom, setActiveRoom] = useState<RoomDetailState | null>(null);
  const [chatMessages, setChatMessages] = useState<Array<{ sender: string; text: string; timestamp: number }>>([]);
  const [lastRps, setLastRps] = useState<{ p0: RpsChoice; p1: RpsChoice; winnerSeat: 0 | 1 | 'tie' } | null>(null);
  const [toastError, setToastError] = useState<string | null>(null);

  // Camino del Campeón state
  const [championStatus, setChampionStatus] = useState<ChampionStatus | null>(null);
  const [championLoading, setChampionLoading] = useState(false);
  const [claimingDaily, setClaimingDaily] = useState(false);
  const [buyingPack, setBuyingPack] = useState(false);
  const [showShopModal, setShowShopModal] = useState(false);
  const [midnightCountdownMs, setMidnightCountdownMs] = useState<number>(0);
  const [matchmakingSearching, setMatchmakingSearching] = useState(false);
  const [matchmakingSecondsLeft, setMatchmakingSecondsLeft] = useState(10);
  const [packModalState, setPackModalState] = useState<{
    title: string;
    subtitle?: string;
    pack: PackCardReveal[];
  } | null>(null);
  const [collectionRefreshKey, setCollectionRefreshKey] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);

  // Restore session on startup
  useEffect(() => {
    api
      .getMe()
      .then((res) => {
        setUser(res.user);
        setToken(res.token);
        localStorage.setItem('yugi_token', res.token);
      })
      .catch(() => {
        setUser(null);
        setToken(null);
        localStorage.removeItem('yugi_token');
      })
      .finally(() => setAuthChecked(true));
  }, []);

  // Load supported formats & initial Champion status
  useEffect(() => {
    if (!user) return;
    api.getFormats().then(({ formats: list }) => setFormats(list)).catch(() => {});
    api
      .getChampionStatus()
      .then(({ status }) => {
        setChampionStatus(status);
        setMidnightCountdownMs(status.msUntilMidnight);
      })
      .catch(() => {});
  }, [user]);

  // Refresh Champion status whenever switching into Camino del Campeón
  const refreshChampionStatus = useCallback(() => {
    if (!user) return;
    setChampionLoading(true);
    api
      .getChampionStatus()
      .then(({ status }) => {
        setChampionStatus(status);
        setMidnightCountdownMs(status.msUntilMidnight);
      })
      .catch(() => {})
      .finally(() => setChampionLoading(false));
  }, [user]);

  useEffect(() => {
    if (screen === 'mode' && gameMode === 'champion' && user) {
      refreshChampionStatus();
    }
  }, [screen, gameMode, user, refreshChampionStatus]);

  // Live 00:00 daily pack reset countdown
  useEffect(() => {
    if (!championStatus?.initialized || championStatus.canClaimDailyPack) return;
    const id = setInterval(() => {
      setMidnightCountdownMs((prev) => {
        if (prev <= 1000) {
          refreshChampionStatus();
          return 0;
        }
        return prev - 1000;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [championStatus?.initialized, championStatus?.canClaimDailyPack, refreshChampionStatus]);

  // Live 10s matchmaking countdown
  useEffect(() => {
    if (!matchmakingSearching) return;
    const id = setInterval(() => {
      setMatchmakingSecondsLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [matchmakingSearching]);

  // Maintain persistent WebSocket connection when authenticated
  useEffect(() => {
    if (!user || !token) return;
    let closedIntentionally = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as ServerWsMessage;
          if (msg.type === 'lobby_rooms') {
            setRooms(msg.rooms);
          } else if (msg.type === 'room_state') {
            setActiveRoom(msg.room);
            setScreen('mode');
            if (msg.room.gameMode === 'champion') {
              setGameMode('champion');
            }
          } else if (msg.type === 'matchmaking_status') {
            setMatchmakingSearching(msg.searching);
            if (msg.searching && msg.timeoutSec) {
              setMatchmakingSecondsLeft(msg.timeoutSec);
            }
          } else if (msg.type === 'duel_points_sync') {
            setChampionStatus((prev) => (prev ? { ...prev, duelPoints: msg.duelPoints } : prev));
          } else if (msg.type === 'timer_sync') {
            setActiveRoom((prev) => {
              if (!prev || prev.stage !== 'dueling') return prev;
              const nextP0 = prev.players[0] ? { ...prev.players[0], timeRemainingSec: msg.times[0] } : null;
              const nextP1 = prev.players[1] ? { ...prev.players[1], timeRemainingSec: msg.times[1] } : null;
              return {
                ...prev,
                players: [nextP0, nextP1],
                awaitingSeat: msg.awaitingSeat,
              };
            });
          } else if (msg.type === 'rps_result') {
            setLastRps({ p0: msg.p0, p1: msg.p1, winnerSeat: msg.winnerSeat });
          } else if (msg.type === 'chat_message') {
            setChatMessages((prev) => [...prev.slice(-80), msg]);
          } else if (msg.type === 'room_closed') {
            setActiveRoom(null);
            setChatMessages([]);
            setLastRps(null);
          } else if (msg.type === 'error') {
            soundManager.playSfx('Error');
            setToastError(msg.message);
            setTimeout(() => setToastError(null), 8000);
          }
        } catch {
          // Ignore malformed packet
        }
      };

      ws.onclose = () => {
        if (!closedIntentionally) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    };

    connect();

    return () => {
      closedIntentionally = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [user, token]);

  const sendWs = useCallback((msg: ClientWsMessage) => {
    if (msg.type === 'leave_room') {
      setActiveRoom(null);
      setChatMessages([]);
      setLastRps(null);
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  const toggleLanguage = () => {
    const next = i18n.language.startsWith('es') ? 'en' : 'es';
    i18n.changeLanguage(next);
    localStorage.setItem('yugi_lang', next);
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    localStorage.removeItem('yugi_token');
    setActiveRoom(null);
    setChampionStatus(null);
    setMatchmakingSearching(false);
    setGameMode('standard');
    setScreen('menu');
    setUser(null);
    setToken(null);
  };

  const handleClaimDailyPack = async () => {
    if (claimingDaily) return;
    setClaimingDaily(true);
    try {
      const res = await api.claimChampionDailyPack();
      setChampionStatus(res.status);
      setMidnightCountdownMs(res.status.msUntilMidnight);
      setCollectionRefreshKey((k) => k + 1);
      setPackModalState({
        title: '¡Sobre Diario GOAT!',
        subtitle: '5 cartas nuevas añadidas a tu colección de Camino del Campeón',
        pack: res.pack,
      });
    } catch (err) {
      soundManager.playSfx('Error');
      setToastError(err instanceof Error ? err.message : 'No se pudo reclamar el sobre diario.');
      setTimeout(() => setToastError(null), 6000);
    } finally {
      setClaimingDaily(false);
    }
  };

  const handleBuyPackWithPoints = async () => {
    if (buyingPack) return;
    setBuyingPack(true);
    try {
      const res = await api.buyChampionPack();
      setChampionStatus(res.status);
      setCollectionRefreshKey((k) => k + 1);
      setPackModalState({
        title: '¡Sobre Canjeado (5 PD)!',
        subtitle: '5 cartas nuevas añadidas a tu colección de Camino del Campeón',
        pack: res.pack,
      });
    } catch (err) {
      soundManager.playSfx('Error');
      setToastError(err instanceof Error ? err.message : 'No se pudo canjear el sobre.');
      setTimeout(() => setToastError(null), 6000);
    } finally {
      setBuyingPack(false);
    }
  };

  const handleClaimRewardPack = async () => {
    if (buyingPack) return;
    setBuyingPack(true);
    try {
      const res = await api.claimChampionRewardPack();
      setChampionStatus(res.status);
      setCollectionRefreshKey((k) => k + 1);
      setPackModalState({
        title: '¡Sobre de Premio Semanal!',
        subtitle: 'Recompensa del Ranking Semanal añadida a tu colección',
        pack: res.pack,
      });
    } catch (err) {
      soundManager.playSfx('Error');
      setToastError(err instanceof Error ? err.message : 'No se pudo reclamar el sobre de premio.');
      setTimeout(() => setToastError(null), 6000);
    } finally {
      setBuyingPack(false);
    }
  };

  if (!authChecked) {
    return <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400 text-sm">...</div>;
  }

  if (!user) {
    return (
      <AuthView
        onAuthenticated={(u, tok) => {
          setUser(u);
          setToken(tok);
          setScreen('menu');
        }}
      />
    );
  }

  const isInActiveDuel = Boolean(activeRoom && activeRoom.stage === 'dueling');
  const isChampion = gameMode === 'champion';
  const showChampionOnboarding =
    screen === 'mode' && isChampion && championStatus !== null && !championStatus.initialized;

  const standardRoomsCount = rooms.filter((r) => (r.gameMode ?? 'standard') === 'standard').length;
  const championRoomsCount = rooms.filter((r) => r.gameMode === 'champion').length;

  return (
    <div
      className={`${
        isInActiveDuel ? 'h-[100dvh] max-h-[100dvh] overflow-hidden' : 'min-h-screen'
      } flex flex-col bg-slate-950 text-slate-100`}
    >
      {/* Global Game Header */}
      <header
        className={`${
          isInActiveDuel ? 'hidden lg:flex h-11' : activeRoom ? 'flex h-11' : 'flex min-h-14 py-1.5'
        } shrink-0 px-4 border-b border-slate-800/90 bg-slate-950/95 backdrop-blur flex-wrap items-center justify-between gap-3 sticky top-0 z-30`}
      >
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3.5">
          <button
            type="button"
            disabled={Boolean(activeRoom)}
            onClick={() => {
              if (!activeRoom) {
                sendWs({ type: 'cancel_matchmaking' });
                setScreen('menu');
              }
            }}
            className={`flex items-center gap-2 ${!activeRoom ? 'cursor-pointer hover:opacity-90' : ''}`}
          >
            <Swords className="w-5 h-5 text-amber-400" />
            <span className="font-extrabold text-sm sm:text-base bg-gradient-to-r from-amber-200 to-amber-500 bg-clip-text text-transparent">
              {t('appTitle')}
            </span>
          </button>

          {!activeRoom && screen === 'mode' && (
            <>
              <button
                type="button"
                onClick={() => {
                  sendWs({ type: 'cancel_matchmaking' });
                  setScreen('menu');
                }}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
              >
                <Home className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Menú Principal</span>
              </button>

              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-black border ${
                  isChampion
                    ? 'bg-amber-500/15 border-amber-400/50 text-amber-300'
                    : 'bg-sky-500/15 border-sky-400/50 text-sky-300'
                }`}
              >
                {isChampion ? <Trophy className="w-3.5 h-3.5" /> : <Swords className="w-3.5 h-3.5" />}
                <span>{isChampion ? 'Camino del Campeón' : 'Duelos Libres'}</span>
              </span>

              {/* Sub-navigation */}
              {!showChampionOnboarding && (
                <nav className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setTab('lobby')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                      tab === 'lobby' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:bg-slate-900'
                    }`}
                  >
                    <Swords className="w-3.5 h-3.5" />
                    {isChampion ? 'Salas y Matchmaking' : t('nav.lobby')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('decks')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                      tab === 'decks' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:bg-slate-900'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    {isChampion ? 'Mi Mazo y Colección' : t('nav.decks')}
                  </button>

                  {isChampion && championStatus?.initialized && tab === 'decks' && (
                    <button
                      type="button"
                      onClick={() => setShowShopModal(true)}
                      className="relative ml-1 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/60 text-white text-xs font-black cursor-pointer"
                    >
                      <ShoppingBag className="w-3.5 h-3.5" />
                      <span>Tienda</span>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-amber-300 font-mono text-[11px] font-black">
                        <Coins className="w-3 h-3 text-amber-400" />
                        {championStatus.duelPoints} PD
                      </span>
                      {(championStatus.canClaimDailyPack || (championStatus.rewardPacks ?? 0) > 0) && (
                        <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-400 border border-slate-950 animate-pulse" />
                      )}
                    </button>
                  )}
                </nav>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={toggleLanguage}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-amber-500/50 text-xs font-semibold cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-amber-400" />
            <span className="uppercase">{i18n.language.slice(0, 2)}</span>
          </button>

          <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs">
            <User className="w-3.5 h-3.5 text-amber-400" />
            <span className="font-bold text-slate-200">{user.nickname}</span>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            title={t('nav.logout')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-red-950/70 border border-slate-800 text-xs text-slate-300 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Error Toast */}
      {toastError && (
        <div className="fixed top-16 right-4 z-50 px-4 py-2.5 rounded-xl bg-red-950/95 border border-red-500 text-xs font-semibold text-red-100 shadow-2xl">
          {toastError}
        </div>
      )}

      {/* Main Content */}
      <main className={`flex-1 ${isInActiveDuel ? 'min-h-0 overflow-hidden' : ''}`}>
        {activeRoom ? (
          <RoomView
            room={activeRoom}
            currentUserId={user.id}
            formats={formats}
            chatMessages={chatMessages}
            lastRpsResult={lastRps}
            onSendWs={sendWs}
          />
        ) : screen === 'menu' ? (
          <MainMenuView
            nickname={user.nickname}
            championStatus={championStatus}
            activeRoomsCount={standardRoomsCount}
            championRoomsCount={championRoomsCount}
            onSelectMode={(mode, initialTab = 'lobby') => {
              setGameMode(mode);
              setTab(initialTab);
              setScreen('mode');
            }}
          />
        ) : isChampion && championLoading && !championStatus ? (
          <div className="p-10 text-center text-sm text-slate-400">Cargando Camino del Campeón...</div>
        ) : showChampionOnboarding ? (
          <ChampionStarterSelect
            onChosen={(res) => {
              setChampionStatus(res.status);
              setMidnightCountdownMs(res.status.msUntilMidnight);
              setCollectionRefreshKey((k) => k + 1);
              setPackModalState({
                title: '¡Sobre de Bienvenida!',
                subtitle: `Has elegido ${res.deck.name}. Haz clic en la baraja para descubrir tus primeras 5 cartas.`,
                pack: res.pack,
              });
            }}
          />
        ) : tab === 'lobby' ? (
          <LobbyView
            rooms={rooms}
            formats={formats}
            gameMode={gameMode}
            championStatus={championStatus}
            matchmakingSearching={matchmakingSearching}
            matchmakingSecondsLeft={matchmakingSecondsLeft}
            onStartMatchmaking={(deck) => sendWs({ type: 'join_matchmaking', deck })}
            onCancelMatchmaking={() => sendWs({ type: 'cancel_matchmaking' })}
            onOpenShop={() => setShowShopModal(true)}
            onJoinRoom={(roomId, password, asSpectator) => {
              setChatMessages([]);
              setLastRps(null);
              sendWs({
                type: 'join_room',
                roomId,
                password,
                asSpectator,
                expectedGameMode: gameMode,
              });
            }}
          />
        ) : (
          <DeckBuilderView
            formats={formats}
            gameMode={gameMode}
            collectionRefreshKey={collectionRefreshKey}
            onChampionStatusUpdated={(nextStatus) => setChampionStatus(nextStatus)}
          />
        )}
      </main>

      {/* Unified Champion Shop Modal */}
      {isChampion && showShopModal && (
        <ChampionShopModal
          championStatus={championStatus}
          midnightCountdownText={formatCountdownMs(midnightCountdownMs)}
          buyingPack={buyingPack}
          claimingDaily={claimingDaily}
          onBuyPack={handleBuyPackWithPoints}
          onClaimDailyPack={handleClaimDailyPack}
          onClaimRewardPack={handleClaimRewardPack}
          onStatusUpdated={(status) => setChampionStatus(status)}
          onClose={() => setShowShopModal(false)}
        />
      )}

      {/* Interactive 5-Card Face-Down Deck Pack Opening Ceremony */}
      {packModalState && (
        <ChampionPackModal
          title={packModalState.title}
          subtitle={packModalState.subtitle}
          pack={packModalState.pack}
          onClose={() => setPackModalState(null)}
          onBurnCard={async (cardCode) => {
            const res = await api.destroyChampionCard(cardCode, 1);
            setChampionStatus(res.status);
          }}
        />
      )}
    </div>
  );
}
