import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ArrowUpDown } from 'lucide-react';
import { CARD_TYPE, type CardSummary, type FormatId } from '@yugi/shared';
import { api } from '../services/api';
import { CardArtwork } from './CardArtwork';
import { CardInspector } from './CardInspector';

interface SideDeckViewProps {
  duelNumber: number;
  format: FormatId;
  initialDeck: { main: number[]; extra: number[]; side: number[] };
  submitted: boolean;
  onSubmit: (deck: { main: number[]; extra: number[]; side: number[] }) => void;
}

function isExtraCard(type: number): boolean {
  return (type & (CARD_TYPE.FUSION | CARD_TYPE.SYNCHRO | CARD_TYPE.XYZ | CARD_TYPE.LINK)) !== 0;
}

export function SideDeckView({ duelNumber, format, initialDeck, submitted, onSubmit }: SideDeckViewProps) {
  const { t } = useTranslation();
  const [main, setMain] = useState<number[]>(initialDeck.main);
  const [extra, setExtra] = useState<number[]>(initialDeck.extra);
  const [side, setSide] = useState<number[]>(initialDeck.side);
  const [cardMap, setCardMap] = useState<Map<number, CardSummary>>(new Map());
  const [inspected, setInspected] = useState<CardSummary | null>(null);

  // Selected card index for easy 2-click swap between Main/Extra <-> Side
  const [selectedMainOrExtra, setSelectedMainOrExtra] = useState<{ section: 'main' | 'extra'; idx: number } | null>(null);
  const [selectedSideIdx, setSelectedSideIdx] = useState<number | null>(null);

  useEffect(() => {
    const ids = [...main, ...extra, ...side];
    api.getCardsBatch(ids, format).then(({ cards }) => {
      const m = new Map<number, CardSummary>();
      for (const c of cards) m.set(c.id, c);
      setCardMap(m);
    }).catch(() => {});
  }, [format]);

  const tryExecuteSwap = (target: { section: 'main' | 'extra'; idx: number }, sideIdx: number) => {
    const sideCode = side[sideIdx];
    const sideCard = cardMap.get(sideCode);
    const sideIsExtra = sideCard ? isExtraCard(sideCard.type) : false;

    if (target.section === 'extra' && !sideIsExtra) return;
    if (target.section === 'main' && sideIsExtra) return;

    if (target.section === 'main') {
      const outCode = main[target.idx];
      const nextMain = [...main];
      const nextSide = [...side];
      nextMain[target.idx] = sideCode;
      nextSide[sideIdx] = outCode;
      setMain(nextMain);
      setSide(nextSide);
    } else {
      const outCode = extra[target.idx];
      const nextExtra = [...extra];
      const nextSide = [...side];
      nextExtra[target.idx] = sideCode;
      nextSide[sideIdx] = outCode;
      setExtra(nextExtra);
      setSide(nextSide);
    }
    setSelectedMainOrExtra(null);
    setSelectedSideIdx(null);
  };

  const handleClickMainExtra = (section: 'main' | 'extra', idx: number) => {
    if (submitted) return;
    if (selectedSideIdx !== null) {
      tryExecuteSwap({ section, idx }, selectedSideIdx);
    } else {
      setSelectedMainOrExtra((prev) =>
        prev && prev.section === section && prev.idx === idx ? null : { section, idx }
      );
    }
  };

  const handleClickSide = (idx: number) => {
    if (submitted) return;
    if (selectedMainOrExtra !== null) {
      tryExecuteSwap(selectedMainOrExtra, idx);
    } else {
      setSelectedSideIdx((prev) => (prev === idx ? null : idx));
    }
  };

  const countsMatch =
    main.length === initialDeck.main.length &&
    extra.length === initialDeck.extra.length &&
    side.length === initialDeck.side.length;

  return (
    <div className="h-[calc(100vh-112px)] grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 overflow-hidden">
      <div className="hidden lg:block lg:col-span-3 bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
        <CardInspector
          code={inspected?.id ?? 0}
          visualId={inspected?.visualId ?? 0}
          fallbackName={inspected?.name}
          fallbackDesc={inspected?.desc}
          atk={inspected?.atk}
          def={inspected?.def}
          level={inspected?.level}
          type={inspected?.type}
          attribute={inspected?.attribute}
          race={inspected?.race}
        />
      </div>

      <div className="lg:col-span-9 bg-slate-900/90 border border-amber-500/30 rounded-2xl p-4 flex flex-col gap-3 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-extrabold text-amber-300 flex items-center gap-2">
              <ArrowUpDown className="w-5 h-5" />
              {t('room.sidingTitle', { duel: duelNumber })}
            </h2>
            <p className="text-xs text-slate-400">{t('room.sidingSubtitle')}</p>
          </div>

          {submitted ? (
            <div className="px-4 py-2 rounded-xl bg-emerald-950 border border-emerald-600 text-emerald-300 text-xs font-bold">
              {t('room.waitingSide')}
            </div>
          ) : (
            <button
              type="button"
              disabled={!countsMatch}
              onClick={() => onSubmit({ main, extra, side })}
              className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs shadow-lg cursor-pointer disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              {t('room.submitSide')}
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto space-y-3 pr-1">
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3">
            <div className="text-xs font-bold text-slate-300 mb-2">
              Main Deck ({main.length} / {initialDeck.main.length})
            </div>
            <div className="grid grid-cols-8 sm:grid-cols-10 md:grid-cols-12 gap-1.5">
              {main.map((id, idx) => {
                const c = cardMap.get(id);
                const selected = selectedMainOrExtra?.section === 'main' && selectedMainOrExtra.idx === idx;
                return (
                  <div
                    key={`m-${idx}-${id}`}
                    onMouseEnter={() => c && setInspected(c)}
                    onClick={() => handleClickMainExtra('main', idx)}
                    className={`cursor-pointer rounded transition ${
                      selected ? 'ring-2 ring-amber-400 scale-105' : 'hover:scale-105'
                    }`}
                  >
                    <CardArtwork visualId={c?.visualId ?? id} small className="w-full aspect-[421/614]" />
                  </div>
                );
              })}
            </div>
          </div>

          {extra.length > 0 && (
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3">
              <div className="text-xs font-bold text-purple-300 mb-2">
                Extra Deck ({extra.length} / {initialDeck.extra.length})
              </div>
              <div className="grid grid-cols-8 sm:grid-cols-10 md:grid-cols-12 gap-1.5">
                {extra.map((id, idx) => {
                  const c = cardMap.get(id);
                  const selected = selectedMainOrExtra?.section === 'extra' && selectedMainOrExtra.idx === idx;
                  return (
                    <div
                      key={`e-${idx}-${id}`}
                      onMouseEnter={() => c && setInspected(c)}
                      onClick={() => handleClickMainExtra('extra', idx)}
                      className={`cursor-pointer rounded transition ${
                        selected ? 'ring-2 ring-amber-400 scale-105' : 'hover:scale-105'
                      }`}
                    >
                      <CardArtwork visualId={c?.visualId ?? id} small className="w-full aspect-[421/614]" />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-indigo-950/30 border border-indigo-500/40 rounded-xl p-3">
            <div className="text-xs font-bold text-indigo-300 mb-2">
              Side Deck ({side.length} / {initialDeck.side.length}) — Haz clic en una carta de arriba y una de aquí para intercambiarlas
            </div>
            <div className="grid grid-cols-8 sm:grid-cols-10 md:grid-cols-12 gap-1.5">
              {side.map((id, idx) => {
                const c = cardMap.get(id);
                const selected = selectedSideIdx === idx;
                return (
                  <div
                    key={`s-${idx}-${id}`}
                    onMouseEnter={() => c && setInspected(c)}
                    onClick={() => handleClickSide(idx)}
                    className={`cursor-pointer rounded transition ${
                      selected ? 'ring-2 ring-indigo-400 scale-105' : 'hover:scale-105'
                    }`}
                  >
                    <CardArtwork visualId={c?.visualId ?? id} small className="w-full aspect-[421/614]" />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
