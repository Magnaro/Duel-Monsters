import { useEffect, useState } from 'react';
import { Sparkles, CheckCircle2, Flame } from 'lucide-react';
import type { CardRarity, PackCardReveal } from '@yugi/shared';
import { CardArtwork, CardBackSvg } from './CardArtwork';
import { loadCardImageUrl } from '../services/cardImageCache';
import { soundManager } from '../services/soundManager';

interface ChampionPackModalProps {
  title: string;
  subtitle?: string;
  pack: PackCardReveal[];
  onClose: () => void;
  onBurnCard?: (cardCode: number) => Promise<void>;
}

export function getRarityBadgeClasses(rarity: CardRarity): string {
  switch (rarity) {
    case 'UR':
      return 'bg-gradient-to-r from-amber-300 via-fuchsia-400 to-cyan-300 text-slate-950 border-amber-200 shadow-[0_0_12px_rgba(251,191,36,0.9)]';
    case 'SR':
      return 'bg-gradient-to-r from-amber-400 to-yellow-500 text-slate-950 border-yellow-200 shadow-[0_0_10px_rgba(250,204,21,0.75)]';
    case 'R':
      return 'bg-sky-500 text-slate-950 border-sky-200 shadow-[0_0_8px_rgba(56,189,248,0.65)]';
    case 'N':
    default:
      return 'bg-slate-700 text-slate-100 border-slate-400';
  }
}

function getRarityCardRingClasses(rarity: CardRarity): string {
  switch (rarity) {
    case 'UR':
      return 'ring-3 ring-amber-300 animate-ur-glow';
    case 'SR':
      return 'ring-2 ring-amber-400 shadow-[0_0_28px_rgba(251,191,36,0.75)]';
    case 'R':
      return 'ring-2 ring-sky-400 shadow-[0_0_22px_rgba(56,189,248,0.55)]';
    case 'N':
    default:
      return 'ring-1 ring-slate-500 shadow-xl';
  }
}

export function ChampionPackModal({ title, subtitle, pack, onClose, onBurnCard }: ChampionPackModalProps) {
  const [revealedCount, setRevealedCount] = useState(0);
  const [isFlipping, setIsFlipping] = useState(false);
  const [confirmBurnSlot, setConfirmBurnSlot] = useState<number | null>(null);
  const [burningSlot, setBurningSlot] = useState<number | null>(null);
  const [burnedSlots, setBurnedSlots] = useState<Set<number>>(new Set());
  const [burnError, setBurnError] = useState<string | null>(null);
  const [selectedPull, setSelectedPull] = useState<PackCardReveal | null>(null);

  useEffect(() => {
    for (const p of pack) {
      if (p.card.visualId > 0) {
        void loadCardImageUrl(p.card.visualId, false);
      }
    }
  }, [pack]);

  const remaining = Math.max(0, pack.length - revealedCount);
  const latestRevealed = revealedCount > 0 ? pack[revealedCount - 1] : null;
  const activeInspect = selectedPull ?? latestRevealed;

  const handleRevealNext = () => {
    if (isFlipping || revealedCount >= pack.length) return;
    const nextPull = pack[revealedCount];
    setIsFlipping(true);
    setRevealedCount((prev) => prev + 1);
    setSelectedPull(nextPull);

    if (nextPull.rarity === 'UR') {
      soundManager.playSfx('Fusion Complete');
    } else if (nextPull.rarity === 'SR') {
      soundManager.playSfx('Special Summon');
    } else if (nextPull.rarity === 'R') {
      soundManager.playSfx('Confirm');
    } else {
      soundManager.playSfx('Flip');
    }

    setTimeout(() => {
      setIsFlipping(false);
    }, 340);
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/92 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="w-full max-w-5xl bg-gradient-to-b from-slate-900/95 via-slate-950/95 to-slate-900/95 border-2 border-amber-500/50 rounded-3xl p-4 sm:p-7 shadow-[0_0_80px_rgba(251,191,36,0.22)] space-y-5">
        {/* Header */}
        <div className="text-center space-y-1">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-300 text-xs font-extrabold uppercase tracking-wider">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Camino del Campeón • Formato GOAT</span>
          </div>
          <h2 className="text-xl sm:text-3xl font-black bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-500 bg-clip-text text-transparent">
            {title}
          </h2>
          {subtitle && <p className="text-xs sm:text-sm text-slate-400">{subtitle}</p>}
        </div>

        {/* Center Stage: 5-Card Face-Down Mini-Deck + Spotlight Reveal */}
        <div className="flex flex-col md:flex-row items-center justify-center gap-6 sm:gap-10 py-2">
          {/* Interactive Face-Down Mini-Deck Stack */}
          <div className="flex flex-col items-center gap-3">
            {remaining > 0 ? (
              <button
                type="button"
                onClick={handleRevealNext}
                className="group relative w-32 sm:w-40 aspect-[421/614] cursor-pointer focus:outline-none animate-pack-deck-idle"
                title="Haz clic para revelar la siguiente carta"
              >
                {Array.from({ length: remaining }).map((_, idx) => {
                  const depthFromBottom = idx;
                  const isTopCard = idx === remaining - 1;
                  const offsetPx = (remaining - 1 - depthFromBottom) * 5;
                  const rotDeg = (idx - (remaining - 1) / 2) * 1.8;
                  return (
                    <div
                      key={idx}
                      style={{
                        transform: `translate(${-offsetPx}px, ${offsetPx}px) rotate(${rotDeg}deg)`,
                        zIndex: idx + 1,
                      }}
                      className={`absolute inset-0 rounded-xl transition-transform duration-200 ${
                        isTopCard ? 'group-hover:-translate-y-2 group-active:scale-95' : ''
                      }`}
                    >
                      <CardBackSvg className="w-full h-full rounded-lg border-2 border-amber-400/70 shadow-2xl" />
                    </div>
                  );
                })}

                <div className="absolute -bottom-3 inset-x-0 z-20 flex justify-center">
                  <span className="px-3 py-1 rounded-full bg-amber-500 text-slate-950 font-black text-xs shadow-lg border border-amber-200 whitespace-nowrap">
                    Revelar ({revealedCount + 1} / {pack.length})
                  </span>
                </div>
              </button>
            ) : (
              <div className="w-32 sm:w-40 aspect-[421/614] rounded-2xl border-2 border-dashed border-emerald-500/50 bg-emerald-950/20 flex flex-col items-center justify-center p-4 text-center gap-2">
                <CheckCircle2 className="w-9 h-9 text-emerald-400" />
                <span className="text-xs font-extrabold text-emerald-300">¡Sobre abierto por completo!</span>
              </div>
            )}

            <span className="text-[11px] sm:text-xs font-semibold text-amber-300/90">
              {remaining > 0
                ? `Haz clic en la baraja (${remaining} carta${remaining === 1 ? '' : 's'} boca abajo)`
                : 'Haz clic en cualquier carta abajo para leer su efecto'}
            </span>
          </div>

          {/* Active Card Details / Spotlight */}
          {activeInspect && (
            <div
              key={`spotlight-${activeInspect.slot}`}
              className="w-full max-w-md bg-slate-950/85 border border-slate-800 rounded-2xl p-4 flex items-start gap-4 animate-card-enter"
            >
              <div
                className={`w-24 sm:w-28 shrink-0 aspect-[421/614] rounded-lg overflow-hidden ${getRarityCardRingClasses(
                  activeInspect.rarity
                )}`}
              >
                <CardArtwork visualId={activeInspect.card.visualId} small={false} className="w-full h-full" />
              </div>
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2 py-0.5 rounded-md border text-[11px] font-black tracking-wider ${getRarityBadgeClasses(
                      activeInspect.rarity
                    )}`}
                  >
                    {activeInspect.rarity}
                  </span>
                  {activeInspect.isNew ? (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400 text-emerald-300 text-[10px] font-extrabold uppercase">
                      ¡Nueva!
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-slate-300 text-[10px] font-bold">
                      En colección: x{activeInspect.ownedAfter}
                    </span>
                  )}
                </div>
                <h3 className="font-extrabold text-sm sm:text-base text-slate-100 leading-snug">
                  {activeInspect.card.name}
                </h3>
                {activeInspect.card.atk > 0 || activeInspect.card.level > 0 ? (
                  <div className="text-[11px] font-mono text-amber-300">
                    {activeInspect.card.level > 0 ? `Nv.${activeInspect.card.level} • ` : ''}
                    ATK {activeInspect.card.atk} / DEF {activeInspect.card.def}
                  </div>
                ) : null}
                <p className="text-[11px] text-slate-300 leading-relaxed max-h-28 overflow-y-auto pr-1">
                  {activeInspect.card.desc}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* 5-Card Revealed Lineup */}
        <div className="grid grid-cols-5 gap-2 sm:gap-4 pt-1">
          {pack.map((pull, idx) => {
            const isRevealed = idx < revealedCount;
            const isSelected = activeInspect?.slot === pull.slot && isRevealed;
            return (
              <div key={pull.slot} className="flex flex-col items-center gap-1.5">
                {isRevealed ? (
                  <button
                    type="button"
                    onClick={() => setSelectedPull(pull)}
                    className={`relative w-full max-w-[132px] aspect-[421/614] rounded-lg overflow-hidden cursor-pointer transition-transform hover:scale-105 animate-pack-card-reveal ${getRarityCardRingClasses(
                      pull.rarity
                    )} ${isSelected ? 'scale-105' : ''}`}
                  >
                    <CardArtwork visualId={pull.card.visualId} small={false} className="w-full h-full" />
                    <span
                      className={`absolute top-1 right-1 px-1.5 py-0.5 rounded border text-[9px] sm:text-[10px] font-black leading-none ${getRarityBadgeClasses(
                        pull.rarity
                      )}`}
                    >
                      {pull.rarity}
                    </span>
                    <span
                      className={`absolute bottom-1 left-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold leading-none ${
                        pull.isNew
                          ? 'bg-emerald-500 text-slate-950 shadow'
                          : 'bg-slate-950/90 text-amber-300 border border-slate-700'
                      }`}
                    >
                      {pull.isNew ? 'NUEVA' : `x${pull.ownedAfter}`}
                    </span>
                  </button>
                ) : (
                  <div className="w-full max-w-[132px] aspect-[421/614] rounded-lg border border-dashed border-slate-800 bg-slate-950/60 flex items-center justify-center text-xs font-mono font-bold text-slate-700">
                    #{idx + 1}
                  </div>
                )}
                <span className="text-[10px] sm:text-xs font-semibold text-slate-300 truncate w-full text-center">
                  {isRevealed ? pull.card.name : '???'}
                </span>
                {remaining === 0 && onBurnCard && (
                  burnedSlots.has(pull.slot) ? (
                    <span className="text-[9px] font-bold text-emerald-400">Quemada (+1 PD)</span>
                  ) : confirmBurnSlot === pull.slot ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={burningSlot === pull.slot}
                        onClick={async () => {
                          setBurningSlot(pull.slot);
                          setBurnError(null);
                          try {
                            await onBurnCard(pull.card.id);
                            setBurnedSlots((prev) => new Set(prev).add(pull.slot));
                            setConfirmBurnSlot(null);
                          } catch (err) {
                            setBurnError(err instanceof Error ? err.message : 'No se pudo quemar esta carta.');
                            setConfirmBurnSlot(null);
                          } finally {
                            setBurningSlot(null);
                          }
                        }}
                        className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[9px] font-black cursor-pointer disabled:opacity-50"
                      >
                        Sí
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmBurnSlot(null)}
                        className="px-1.5 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-200 text-[9px] font-bold cursor-pointer"
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setBurnError(null);
                        setConfirmBurnSlot(pull.slot);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-950/80 hover:bg-rose-900 border border-rose-500/60 text-rose-200 text-[9px] font-bold cursor-pointer transition"
                    >
                      <Flame className="w-2.5 h-2.5 text-rose-400" />
                      <span>Quemar (+1 PD)</span>
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>

        {burnError && (
          <div className="text-center text-xs font-semibold text-rose-300 bg-rose-950/70 border border-rose-500/50 rounded-xl px-3 py-1.5">
            {burnError}
          </div>
        )}

        {/* Footer Continue Button */}
        {remaining === 0 && (
          <div className="flex justify-center pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-8 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-sm shadow-[0_0_30px_rgba(251,191,36,0.5)] cursor-pointer transition active:scale-95"
            >
              Guardar Cartas y Continuar
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
