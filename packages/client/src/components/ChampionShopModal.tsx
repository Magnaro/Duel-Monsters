import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Sparkles, X, Check, Coins, Gift, Trophy, ShoppingBag, Clock } from 'lucide-react';
import type { CardRarity, ChampionCollectionItem, ChampionStatus, PackCardReveal } from '@yugi/shared';
import { api } from '../services/api';
import { CardArtwork } from './CardArtwork';
import { getRarityBadgeClasses } from './ChampionPackModal';

interface ChampionShopModalProps {
  championStatus?: ChampionStatus | null;
  midnightCountdownText?: string;
  buyingPack?: boolean;
  claimingDaily?: boolean;
  onBuyPack?: () => void;
  onClaimDailyPack?: () => void;
  onClaimRewardPack?: () => void;
  onClose: () => void;
  onStatusUpdated: (status: ChampionStatus) => void;
}

const TRADE_OPTIONS: Array<{ from: 'N' | 'R' | 'SR'; to: 'R' | 'SR' | 'UR'; label: string }> = [
  { from: 'N', to: 'R', label: '5× N → 1× R' },
  { from: 'R', to: 'SR', label: '5× R → 1× SR' },
  { from: 'SR', to: 'UR', label: '5× SR → 1× UR' },
];

export function ChampionShopModal({
  championStatus,
  midnightCountdownText,
  buyingPack = false,
  claimingDaily = false,
  onBuyPack,
  onClaimDailyPack,
  onClaimRewardPack,
  onClose,
  onStatusUpdated,
}: ChampionShopModalProps) {
  const [shopTab, setShopTab] = useState<'packs' | 'trade'>('packs');
  const [collection, setCollection] = useState<ChampionCollectionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTier, setActiveTier] = useState<'N' | 'R' | 'SR'>('N');
  const [selectedCodes, setSelectedCodes] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receivedCard, setReceivedCard] = useState<PackCardReveal | null>(null);

  useEffect(() => {
    setLoading(true);
    api
      .getChampionCollection()
      .then((res) => {
        setCollection(res.collection);
        onStatusUpdated(res.status);
      })
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Error cargando tu colección.'))
      .finally(() => setLoading(false));
  }, [championStatus?.packsOpened]);

  const eligibleItems = useMemo(() => {
    return collection
      .filter((item) => item.rarity === activeTier && item.destroyableCount > 0)
      .sort((a, b) => b.destroyableCount - a.destroyableCount || a.card.name.localeCompare(b.card.name));
  }, [collection, activeTier]);

  const selectedCountByCode = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of selectedCodes) {
      map.set(c, (map.get(c) ?? 0) + 1);
    }
    return map;
  }, [selectedCodes]);

  const totalSpareByRarity = useMemo(() => {
    const counts: Record<CardRarity, number> = { N: 0, R: 0, SR: 0, UR: 0 };
    for (const item of collection) {
      counts[item.rarity] += item.destroyableCount;
    }
    return counts;
  }, [collection]);

  const handleTierChange = (tier: 'N' | 'R' | 'SR') => {
    setActiveTier(tier);
    setSelectedCodes([]);
    setErrorMsg(null);
    setReceivedCard(null);
  };

  const handleAddCopy = (item: ChampionCollectionItem) => {
    if (selectedCodes.length >= 5) return;
    const used = selectedCountByCode.get(item.card.id) ?? 0;
    if (used >= item.destroyableCount) return;
    setSelectedCodes((prev) => [...prev, item.card.id]);
    setErrorMsg(null);
  };

  const handleRemoveCopy = (cardId: number) => {
    setSelectedCodes((prev) => {
      const idx = prev.indexOf(cardId);
      if (idx === -1) return prev;
      const next = [...prev];
      next.splice(idx, 1);
      return next;
    });
  };

  const handleAutoPick = () => {
    const picked: number[] = [];
    for (const item of eligibleItems) {
      for (let i = 0; i < item.destroyableCount && picked.length < 5; i++) {
        picked.push(item.card.id);
      }
      if (picked.length >= 5) break;
    }
    setSelectedCodes(picked);
    setErrorMsg(null);
  };

  const handleExchange = async () => {
    if (selectedCodes.length !== 5 || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await api.tradeUpChampionCards(activeTier, selectedCodes);
      setCollection(res.collection);
      onStatusUpdated(res.status);
      setReceivedCard(res.receivedCard);
      setSelectedCodes([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo completar el canje.');
    } finally {
      setSubmitting(false);
    }
  };

  const duelPoints = championStatus?.duelPoints ?? 0;
  const rewardPacks = championStatus?.rewardPacks ?? 0;
  const canClaimDaily = Boolean(championStatus?.canClaimDailyPack);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 backdrop-blur-md p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-slate-900 border-2 border-indigo-500/60 rounded-3xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-500 text-white flex items-center justify-center">
              <ShoppingBag className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-black text-indigo-200 leading-tight">Tienda</h2>
              <p className="text-[11px] text-slate-400">Sobres GOAT, sobre diario gratis y canje de rarezas</p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 border border-amber-500/50 text-xs font-mono font-black text-amber-300">
              <Coins className="w-4 h-4 text-amber-400" />
              <span>{duelPoints} PD</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-2 px-5 pt-3 border-b border-slate-800 shrink-0">
          <button
            type="button"
            onClick={() => setShopTab('packs')}
            className={`relative flex items-center gap-1.5 px-4 py-2.5 text-xs font-black border-b-2 transition cursor-pointer ${
              shopTab === 'packs'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>Sobres</span>
            {(canClaimDaily || rewardPacks > 0) && (
              <span className="ml-1 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShopTab('trade')}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-black border-b-2 transition cursor-pointer ${
              shopTab === 'trade'
                ? 'border-indigo-400 text-indigo-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <ArrowRightLeft className="w-4 h-4" />
            <span>Canje de Rarezas (5×1)</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {shopTab === 'packs' ? (
            <div className="space-y-4">
              {rewardPacks > 0 && (
                <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-950/60 via-slate-950 to-yellow-950/50 border-2 border-amber-400/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shrink-0">
                      <Trophy className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-black text-sm text-amber-300">
                        Premio Semanal ({rewardPacks} {rewardPacks === 1 ? 'sobre' : 'sobres'})
                      </div>
                      <div className="text-[11px] text-slate-300">
                        Recompensa por terminar en el Top 3 del ranking semanal.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onClaimRewardPack}
                    className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-400 hover:brightness-110 text-slate-950 font-black text-xs shadow cursor-pointer shrink-0"
                  >
                    Abrir Premio ({rewardPacks})
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Daily Free Pack */}
                <div
                  className={`p-5 rounded-2xl border-2 flex flex-col justify-between gap-4 ${
                    canClaimDaily
                      ? 'bg-emerald-950/35 border-emerald-500/60'
                      : 'bg-slate-950/70 border-slate-800'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        canClaimDaily ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      <Gift className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-black text-sm text-slate-100">Sobre Diario Gratis</div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        1 sobre de 5 cartas gratis cada día (reinicia a las 00:00).
                      </p>
                    </div>
                  </div>

                  {canClaimDaily ? (
                    <button
                      type="button"
                      disabled={claimingDaily}
                      onClick={onClaimDailyPack}
                      className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs shadow cursor-pointer transition"
                    >
                      {claimingDaily ? 'Abriendo...' : 'Reclamar Sobre Diario'}
                    </button>
                  ) : (
                    <div className="w-full py-2.5 px-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 text-xs font-bold flex items-center justify-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-400" />
                      <span>
                        Reclamado{midnightCountdownText ? ` • Próx. en ${midnightCountdownText}` : ''}
                      </span>
                    </div>
                  )}
                </div>

                {/* Buy Pack with DP */}
                <div className="p-5 rounded-2xl bg-indigo-950/35 border-2 border-indigo-500/50 flex flex-col justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-indigo-500 text-white flex items-center justify-center shrink-0">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-black text-sm text-indigo-100">Sobre GOAT (5 cartas)</div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        3 N • 95% N / 5% R • 75% R / 20% SR / 5% UR
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={buyingPack || duelPoints < 5}
                    onClick={onBuyPack}
                    className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-xs shadow disabled:opacity-40 cursor-pointer transition flex items-center justify-center gap-1.5"
                  >
                    <Coins className="w-4 h-4" />
                    <span>{buyingPack ? 'Comprando...' : 'Comprar Sobre (5 PD)'}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Tier Selector */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {TRADE_OPTIONS.map((opt) => {
                  const active = activeTier === opt.from;
                  const spare = totalSpareByRarity[opt.from];
                  return (
                    <button
                      key={opt.from}
                      type="button"
                      onClick={() => handleTierChange(opt.from)}
                      className={`p-3 rounded-2xl border-2 text-left transition cursor-pointer ${
                        active
                          ? 'bg-indigo-950/70 border-indigo-400 shadow-[0_0_20px_rgba(99,102,241,0.3)]'
                          : 'bg-slate-950/70 border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      <div className="text-xs font-black text-slate-100">{opt.label}</div>
                      <div className="text-[10px] text-slate-400 mt-0.5">Sobrantes {opt.from}: {spare}</div>
                    </button>
                  );
                })}
                <div className="p-3 rounded-2xl border-2 border-dashed border-slate-800 bg-slate-950/40 text-left opacity-55">
                  <div className="text-xs font-black text-amber-300">UR — Máxima</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">No disponible para canje</div>
                </div>
              </div>

              {receivedCard && (
                <div className="flex items-center gap-4 p-4 rounded-2xl bg-gradient-to-r from-emerald-950/70 via-slate-950 to-indigo-950/70 border-2 border-amber-400">
                  <CardArtwork visualId={receivedCard.card.visualId} small className="w-16 aspect-[421/614] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <Sparkles className="w-4 h-4 text-amber-400" />
                      <span className="text-xs font-black uppercase text-amber-300">¡Carta obtenida!</span>
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-black ${getRarityBadgeClasses(receivedCard.rarity)}`}>
                        {receivedCard.rarity}
                      </span>
                    </div>
                    <div className="font-extrabold text-sm text-white truncate">{receivedCard.card.name}</div>
                    <div className="text-[11px] text-slate-300">
                      {receivedCard.isNew ? '¡Nueva en tu colección!' : `Ahora tienes x${receivedCard.ownedAfter}`}
                    </div>
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-950/70 border border-rose-500/60 text-xs text-rose-200 font-semibold">
                  {errorMsg}
                </div>
              )}

              {/* Selected Progress & Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-slate-950/80 border border-slate-800">
                <div className="text-xs font-bold text-slate-200">
                  Seleccionadas: <span className="text-amber-300 font-mono">{selectedCodes.length} / 5</span> ({activeTier})
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={eligibleItems.length === 0}
                    onClick={handleAutoPick}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer disabled:opacity-40"
                  >
                    Auto-seleccionar 5
                  </button>
                  <button
                    type="button"
                    disabled={selectedCodes.length === 0}
                    onClick={() => setSelectedCodes([])}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs cursor-pointer disabled:opacity-40"
                  >
                    Limpiar
                  </button>
                  <button
                    type="button"
                    disabled={selectedCodes.length !== 5 || submitting}
                    onClick={handleExchange}
                    className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-purple-500 hover:brightness-110 text-white font-black text-xs shadow cursor-pointer disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Canjeando...' : 'Canjear 5 cartas'}</span>
                  </button>
                </div>
              </div>

              {/* Cards Grid */}
              {loading ? (
                <div className="py-12 text-center text-xs text-slate-400">Cargando tu colección...</div>
              ) : eligibleItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  No tienes cartas sobrantes de rareza {activeTier} para canjear.
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2.5">
                  {eligibleItems.map((item) => {
                    const picked = selectedCountByCode.get(item.card.id) ?? 0;
                    const remaining = item.destroyableCount - picked;
                    return (
                      <div
                        key={item.card.id}
                        className={`relative flex flex-col gap-1 p-1.5 rounded-xl border-2 transition ${
                          picked > 0 ? 'bg-indigo-950/60 border-indigo-400' : 'bg-slate-950/70 border-slate-800'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={remaining <= 0 || selectedCodes.length >= 5}
                          onClick={() => handleAddCopy(item)}
                          className="relative w-full aspect-[421/614] rounded-lg overflow-hidden cursor-pointer disabled:opacity-50"
                        >
                          <CardArtwork visualId={item.card.visualId} small className="w-full h-full" />
                          <span
                            className={`absolute top-1 right-1 px-1 py-0.5 rounded border text-[9px] font-black leading-none ${getRarityBadgeClasses(
                              item.rarity
                            )}`}
                          >
                            {item.rarity}
                          </span>
                          <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/90 text-amber-300 text-[9px] font-extrabold leading-none">
                            Disp: {remaining}
                          </span>
                        </button>
                        <div className="text-[10px] font-semibold text-slate-200 truncate text-center">
                          {item.card.name}
                        </div>
                        {picked > 0 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveCopy(item.card.id)}
                            className="w-full py-0.5 rounded-lg bg-rose-600/85 hover:bg-rose-500 text-white text-[9px] font-black cursor-pointer"
                          >
                            Quitar ({picked})
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
