import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, GripHorizontal, Maximize2, Minimize2, RotateCcw, Swords } from 'lucide-react';
import {
  ATTRIBUTE,
  LOCATION,
  POS,
  type CardSummary,
  type ChainLinkView,
  type DuelBoardState,
  type DuelPrompt,
  type DuelResponsePayload,
  type FormatId,
} from '@yugi/shared';
import { api } from '../services/api';
import { loadLocalizedCardMeta } from '../services/cardImageCache';
import { CardArtwork } from './CardArtwork';

interface DuelPromptModalProps {
  prompt: DuelPrompt;
  format: FormatId;
  board?: DuelBoardState;
  activeChains?: ChainLinkView[];
  onRespond: (resp: DuelResponsePayload) => void;
  onInspectCard: (code: number, visualId: number, name?: string) => void;
}

const ATTRIBUTE_LIST = [
  { bit: ATTRIBUTE.EARTH, label: 'EARTH / TIERRA' },
  { bit: ATTRIBUTE.WATER, label: 'WATER / AGUA' },
  { bit: ATTRIBUTE.FIRE, label: 'FIRE / FUEGO' },
  { bit: ATTRIBUTE.WIND, label: 'WIND / VIENTO' },
  { bit: ATTRIBUTE.LIGHT, label: 'LIGHT / LUZ' },
  { bit: ATTRIBUTE.DARK, label: 'DARK / OSCURIDAD' },
  { bit: ATTRIBUTE.DIVINE, label: 'DIVINE / DIVINO' },
];

const RACE_LIST: Array<{ bit: bigint; label: string }> = [
  { bit: 0x1n, label: 'Warrior / Guerrero' },
  { bit: 0x2n, label: 'Spellcaster / Lanzador de Conjuros' },
  { bit: 0x4n, label: 'Fairy / Hada' },
  { bit: 0x8n, label: 'Fiend / Demonio' },
  { bit: 0x10n, label: 'Zombie / Zombi' },
  { bit: 0x20n, label: 'Machine / Máquina' },
  { bit: 0x40n, label: 'Aqua' },
  { bit: 0x80n, label: 'Pyro / Piro' },
  { bit: 0x100n, label: 'Rock / Roca' },
  { bit: 0x200n, label: 'Winged Beast / Bestia Alada' },
  { bit: 0x400n, label: 'Plant / Planta' },
  { bit: 0x800n, label: 'Insect / Insecto' },
  { bit: 0x1000n, label: 'Thunder / Trueno' },
  { bit: 0x2000n, label: 'Dragon / Dragón' },
  { bit: 0x4000n, label: 'Beast / Bestia' },
  { bit: 0x8000n, label: 'Beast-Warrior / Guerrero-Bestia' },
  { bit: 0x10000n, label: 'Dinosaur / Dinosaurio' },
  { bit: 0x20000n, label: 'Fish / Pez' },
  { bit: 0x40000n, label: 'Sea Serpent / Serpiente Marina' },
  { bit: 0x80000n, label: 'Reptile / Reptil' },
  { bit: 0x100000n, label: 'Psychic / Psíquico' },
  { bit: 0x200000n, label: 'Divine-Beast / Bestia Divina' },
  { bit: 0x800000n, label: 'Wyrm' },
  { bit: 0x1000000n, label: 'Cyberse / Ciberso' },
  { bit: 0x2000000n, label: 'Illusion / Ilusión' },
];

export function DuelPromptModal({
  prompt,
  format,
  board,
  activeChains = [],
  onRespond,
  onInspectCard,
}: DuelPromptModalProps) {
  const { t, i18n } = useTranslation();
  const isEs = i18n.language.startsWith('es');
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [sortOrder, setSortOrder] = useState<number[]>([]);
  const [selectedMask, setSelectedMask] = useState<bigint>(0n);
  const [declareQuery, setDeclareQuery] = useState('');
  const [declareResults, setDeclareResults] = useState<CardSummary[]>([]);
  const [chainPreviewCard, setChainPreviewCard] = useState<{ code: number; visualId: number; name?: string } | null>(
    null
  );
  const [chainPreviewMeta, setChainPreviewMeta] = useState<{ name: string; desc: string } | null>(null);
  const [isChainMinimized, setIsChainMinimized] = useState(false);

  // Draggable modal offset (persists across chain prompts during the duel so players can park it out of the way)
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const startDrag = (e: React.PointerEvent<HTMLElement>, fromHandle = false) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!fromHandle) {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, select, textarea, a, [data-no-drag="true"]')) {
        return;
      }
    }
    e.stopPropagation();
    dragSessionRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: dragOffset.x,
      origY: dragOffset.y,
    };
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }
  };

  const moveDrag = (e: React.PointerEvent<HTMLElement>) => {
    const sess = dragSessionRef.current;
    if (!sess || sess.pointerId !== e.pointerId) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
    const maxX = Math.max(120, vw * 0.46);
    const maxY = Math.max(120, vh * 0.44);
    const nextX = Math.max(-maxX, Math.min(maxX, sess.origX + (e.clientX - sess.startX)));
    const nextY = Math.max(-maxY, Math.min(maxY, sess.origY + (e.clientY - sess.startY)));
    setDragOffset({ x: Math.round(nextX), y: Math.round(nextY) });
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const sess = dragSessionRef.current;
    if (!sess || sess.pointerId !== e.pointerId) return;
    dragSessionRef.current = null;
    setIsDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  // Reset local selection state when prompt changes
  useEffect(() => {
    setSelectedIndices([]);
    setSelectedMask(0n);
    setIsChainMinimized(false);
    if (prompt.type === 'sort_card') {
      setSortOrder(prompt.cards.map((_, i) => i));
    } else {
      setSortOrder([]);
    }
    if (prompt.type === 'select_chain') {
      const trig = activeChains.length > 0 ? activeChains[activeChains.length - 1] : null;
      const initial = trig
        ? { code: trig.code, visualId: trig.visualId, name: trig.name }
        : prompt.cards[0]
          ? { code: prompt.cards[0].code, visualId: prompt.cards[0].visualId, name: prompt.cards[0].name }
          : null;
      setChainPreviewCard(initial);
      if (initial && initial.code > 0) {
        onInspectCard(initial.code, initial.visualId, initial.name);
      }
    } else {
      setChainPreviewCard(null);
      setChainPreviewMeta(null);
    }
  }, [prompt]);

  useEffect(() => {
    if (!chainPreviewCard || chainPreviewCard.code <= 0) {
      setChainPreviewMeta(null);
      return;
    }
    let cancelled = false;
    loadLocalizedCardMeta(chainPreviewCard.code, isEs ? 'es' : 'en')
      .then((res) => {
        if (!cancelled) setChainPreviewMeta(res);
      })
      .catch(() => {
        if (!cancelled) setChainPreviewMeta(null);
      });
    return () => {
      cancelled = true;
    };
  }, [chainPreviewCard, isEs]);

  useEffect(() => {
    if (prompt.type !== 'announce_card' || declareQuery.trim().length < 2) {
      setDeclareResults([]);
      return;
    }
    const timer = setTimeout(() => {
      api
        .searchCards({ q: declareQuery, format, limit: 18 })
        .then(({ cards }) => setDeclareResults(cards))
        .catch(() => {});
    }, 180);
    return () => clearTimeout(timer);
  }, [prompt.type, declareQuery, format]);

  // Idle, Battle, SelectPlace, pure-hand/pure-field SelectCard, and field SelectTribute are handled directly on the 2.5D board / hand
  if (
    prompt.type === 'idle_cmd' ||
    prompt.type === 'battle_cmd' ||
    prompt.type === 'select_place' ||
    (prompt.type === 'select_card' &&
      prompt.cards.length > 0 &&
      (prompt.cards.every((c) => c.controller === prompt.player && c.location === LOCATION.HAND) ||
        prompt.cards.every((c) => (c.location & (LOCATION.MZONE | LOCATION.SZONE)) !== 0))) ||
    (prompt.type === 'select_tribute' &&
      prompt.cards.length > 0 &&
      prompt.cards.every((c) => (c.location & (LOCATION.MZONE | LOCATION.SZONE)) !== 0)) ||
    (prompt.type === 'select_unselect_card' &&
      prompt.selectableCards.length + prompt.selectedCards.length > 0 &&
      [...prompt.selectableCards, ...prompt.selectedCards].every(
        (c) => (c.location & (LOCATION.MZONE | LOCATION.SZONE)) !== 0
      ))
  ) {
    return null;
  }

  if (prompt.type === 'select_chain' && isChainMinimized) {
    return (
      <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-40 pointer-events-auto">
        <button
          type="button"
          onClick={() => setIsChainMinimized(false)}
          className="flex items-center gap-2 px-4 py-2 rounded-full bg-slate-900/95 hover:bg-slate-800 border-2 border-amber-400 text-amber-300 font-extrabold text-xs shadow-[0_0_24px_rgba(251,191,36,0.4)] cursor-pointer transition active:scale-95"
        >
          <Maximize2 className="w-3.5 h-3.5" />
          <span>
            Cadena disponible ({prompt.cards.length}) — Tocar para mostrar
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-3 sm:p-4 pointer-events-none">
      <div
        data-prompt-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => startDrag(e, false)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={
          dragOffset.x !== 0 || dragOffset.y !== 0
            ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` }
            : undefined
        }
        className={`pointer-events-auto w-full max-w-2xl bg-slate-900/95 backdrop-blur-md border-2 border-amber-500/75 rounded-2xl shadow-[0_0_40px_rgba(0,0,0,0.88)] p-3.5 sm:p-4 space-y-2.5 ${
          isDragging ? 'cursor-grabbing select-none ring-2 ring-amber-300' : ''
        }`}
      >
        {/* Top Drag Handle Bar (works with mouse hold-drag and mobile touch hold-drag) */}
        <div
          data-drag-handle="true"
          onPointerDown={(e) => startDrag(e, true)}
          style={{ touchAction: 'none' }}
          className="flex items-center justify-between gap-2 pb-1.5 -mt-1 border-b border-slate-800/90 cursor-grab active:cursor-grabbing select-none"
        >
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <GripHorizontal className="w-3.5 h-3.5 text-amber-400" />
            <span>Mantén presionado y arrastra para mover</span>
          </div>
          <div className="flex items-center gap-1.5">
            {prompt.type === 'select_chain' && (
              <button
                type="button"
                onClick={() => setIsChainMinimized(true)}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-semibold text-amber-300 cursor-pointer"
                title="Minimizar ventana de encadenamiento"
              >
                <Minimize2 className="w-2.5 h-2.5" />
                <span>Minimizar</span>
              </button>
            )}
            {(dragOffset.x !== 0 || dragOffset.y !== 0) && (
              <button
                type="button"
                onClick={() => setDragOffset({ x: 0, y: 0 })}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-semibold text-amber-300 cursor-pointer"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span>Centrar</span>
              </button>
            )}
          </div>
        </div>
        {/* SELECT EFFECT YES/NO or GENERIC YES/NO */}
        {(prompt.type === 'select_effectyn' || prompt.type === 'select_yesno') && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {prompt.type === 'select_effectyn' && (
                <div
                  onMouseEnter={() => onInspectCard(prompt.code, prompt.visualId, prompt.name)}
                  className="shrink-0"
                >
                  <CardArtwork visualId={prompt.visualId} small className="w-14 aspect-[421/614]" />
                </div>
              )}
              <div>
                <h3 className="font-bold text-sm text-amber-300">
                  {prompt.type === 'select_effectyn' ? prompt.name || `#${prompt.code}` : t('actions.activate')}
                </h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  {(prompt.type === 'select_effectyn' ? prompt.effectHint : prompt.hintText) ||
                    '¿Deseas activar este efecto?'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onRespond({ type: 'select_yesno', yes: true })}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                {t('actions.yes')}
              </button>
              <button
                type="button"
                onClick={() => onRespond({ type: 'select_yesno', yes: false })}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs cursor-pointer"
              >
                {t('actions.no')}
              </button>
            </div>
          </div>
        )}

        {/* SELECT CHAIN */}
        {prompt.type === 'select_chain' && (() => {
          const triggeringLink = activeChains.length > 0 ? activeChains[activeChains.length - 1] : null;
          const declaredAtk = board?.lastAttack?.status === 'declared' ? board.lastAttack : null;
          const atkCard = declaredAtk ? board?.players[declaredAtk.attackerSeat]?.mzone[declaredAtk.attackerSeq] : null;
          const defCard =
            declaredAtk && declaredAtk.defenderSeq !== 255
              ? board?.players[declaredAtk.defenderSeat]?.mzone[declaredAtk.defenderSeq]
              : null;
          const defPlayer = declaredAtk ? board?.players[declaredAtk.defenderSeat] : null;

          const inspectChainTarget = (code: number, visualId: number, name?: string) => {
            if (code > 0) {
              setChainPreviewCard({ code, visualId, name });
              onInspectCard(code, visualId, name);
            }
          };
          return (
          <div className="space-y-3">
            {/* Attack Declaration Matchup Strip (shows clearly WHO is attacking WHOM!) */}
            {declaredAtk && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-rose-950/55 border border-rose-500/60">
                <div
                  onMouseEnter={() =>
                    atkCard && inspectChainTarget(atkCard.code, atkCard.visualId, atkCard.effectiveName || atkCard.name)
                  }
                  onClick={() =>
                    atkCard && inspectChainTarget(atkCard.code, atkCard.visualId, atkCard.effectiveName || atkCard.name)
                  }
                  className="flex items-center gap-2 min-w-0 cursor-pointer"
                >
                  <CardArtwork
                    visualId={atkCard?.visualId || declaredAtk.attackerVisualId}
                    small
                    className="w-8 aspect-[421/614] shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-[9px] font-extrabold uppercase text-rose-300">Atacante</div>
                    <div className="text-xs font-bold text-white truncate">
                      {atkCard?.effectiveName || atkCard?.name || 'Monstruo'}
                    </div>
                    <div className="text-[10px] font-mono font-black text-amber-300">ATK {declaredAtk.atk}</div>
                  </div>
                </div>

                <div className="flex flex-col items-center shrink-0 px-1 text-rose-400">
                  <Swords className="w-4 h-4 animate-pulse" />
                  <span className="text-[9px] font-black uppercase">ATACA A</span>
                </div>

                {declaredAtk.defenderSeq === 255 ? (
                  <div className="text-right min-w-0">
                    <div className="text-[9px] font-extrabold uppercase text-amber-300">Ataque Directo</div>
                    <div className="text-xs font-black text-rose-200 truncate">
                      {defPlayer?.nickname || 'Jugador'}
                    </div>
                    <div className="text-[10px] font-mono font-bold text-emerald-300">LP {defPlayer?.lp ?? 0}</div>
                  </div>
                ) : (
                  <div
                    onMouseEnter={() =>
                      defCard &&
                      defCard.code > 0 &&
                      inspectChainTarget(defCard.code, defCard.visualId, defCard.effectiveName || defCard.name)
                    }
                    onClick={() =>
                      defCard &&
                      defCard.code > 0 &&
                      inspectChainTarget(defCard.code, defCard.visualId, defCard.effectiveName || defCard.name)
                    }
                    className={`flex items-center gap-2 min-w-0 ${defCard && defCard.code > 0 ? 'cursor-pointer' : ''}`}
                  >
                    <div className="text-right min-w-0">
                      <div className="text-[9px] font-extrabold uppercase text-amber-300">Objetivo</div>
                      <div className="text-xs font-bold text-white truncate">
                        {defCard && defCard.code > 0
                          ? defCard.effectiveName || defCard.name || `#${defCard.code}`
                          : 'Boca Abajo'}
                      </div>
                      <div className="text-[10px] font-mono font-bold text-sky-300">
                        {defCard && defCard.code > 0
                          ? (defCard.position & POS.DEFENSE) !== 0
                            ? `DEF ${defCard.def ?? 0}`
                            : `ATK ${defCard.atk ?? 0}`
                          : 'Defensa'}
                      </div>
                    </div>
                    <CardArtwork
                      visualId={defCard?.visualId ?? 0}
                      faceDown={!defCard || defCard.code === 0}
                      small
                      className="w-8 aspect-[421/614] shrink-0"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                {triggeringLink && (
                  <button
                    type="button"
                    onMouseEnter={() =>
                      inspectChainTarget(triggeringLink.code, triggeringLink.visualId, triggeringLink.name)
                    }
                    onClick={() =>
                      inspectChainTarget(triggeringLink.code, triggeringLink.visualId, triggeringLink.name)
                    }
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950 border border-amber-500/50 hover:border-amber-300 transition cursor-pointer"
                  >
                    <CardArtwork visualId={triggeringLink.visualId} small className="w-9 aspect-[421/614]" />
                    <div className="text-left">
                      <div className="text-[10px] text-amber-400 font-bold uppercase">
                        Respondiendo a (CL {triggeringLink.chainIndex}):
                      </div>
                      <div className="text-xs font-bold text-slate-100 truncate max-w-[180px]">
                        {triggeringLink.name || `#${triggeringLink.code}`}
                      </div>
                    </div>
                  </button>
                )}
                <h3 className="font-bold text-sm text-amber-300">{t('actions.selectChainTitle')}</h3>
              </div>
              {!prompt.forced && (
                <button
                  type="button"
                  onClick={() => onRespond({ type: 'select_chain', index: -1 })}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold cursor-pointer shrink-0"
                >
                  {t('actions.cancel')}
                </button>
              )}
            </div>

            {chainPreviewCard && chainPreviewCard.code > 0 && (
              <div className="p-2.5 rounded-xl bg-slate-950/90 border border-slate-800 space-y-1 max-h-28 overflow-y-auto">
                <div className="text-xs font-bold text-amber-300">
                  {chainPreviewMeta?.name || chainPreviewCard.name || `#${chainPreviewCard.code}`}
                </div>
                <p className="text-[11px] text-slate-300 whitespace-pre-line leading-relaxed">
                  {chainPreviewMeta?.desc || '...'}
                </p>
              </div>
            )}

            <div data-no-drag="true" className="flex gap-2.5 overflow-x-auto pb-1">
              {prompt.cards.map((c) => (
                <button
                  key={`${c.index}-${c.code}`}
                  type="button"
                  onMouseEnter={() => inspectChainTarget(c.code, c.visualId, c.name)}
                  onFocus={() => inspectChainTarget(c.code, c.visualId, c.name)}
                  onClick={() => onRespond({ type: 'select_chain', index: c.index })}
                  className="flex flex-col items-center gap-1 p-2 rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 shrink-0 w-28 cursor-pointer"
                >
                  <CardArtwork visualId={c.visualId} small className="w-16 aspect-[421/614]" />
                  <span className="text-[11px] font-semibold text-slate-200 truncate w-full text-center">
                    {c.name || `#${c.code}`}
                  </span>
                  {c.effectHint && (
                    <span className="text-[10px] text-amber-300 truncate w-full text-center">{c.effectHint}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
          );
        })()}

        {/* SELECT CARD / TRIBUTE / SUM */}
        {(prompt.type === 'select_card' || prompt.type === 'select_tribute' || prompt.type === 'select_sum') && (() => {
          const cards = prompt.type === 'select_sum' ? prompt.selectableCards : prompt.cards;
          const min = prompt.min || 1;
          const max = prompt.max || Math.max(1, cards.length);
          const cancelable = prompt.type !== 'select_sum' && prompt.cancelable;

          const toggleIdx = (idx: number) => {
            if (min === 1 && max === 1) {
              onRespond({ type: prompt.type, indices: [idx] });
              return;
            }
            setSelectedIndices((prev) => {
              if (prev.includes(idx)) return prev.filter((x) => x !== idx);
              if (max === 1) return [idx];
              if (prev.length >= max) return prev;
              return [...prev, idx];
            });
          };

          const canConfirm =
            prompt.type === 'select_sum'
              ? selectedIndices.length >= 1
              : selectedIndices.length >= min && selectedIndices.length <= max;

          return (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-sm text-amber-300">
                  {t('actions.selectCardsTitle', { min, max })}
                </h3>
                <div className="flex gap-2">
                  {cancelable && (
                    <button
                      type="button"
                      onClick={() =>
                        onRespond({
                          type: prompt.type === 'select_tribute' ? 'select_tribute' : 'select_card',
                          cancel: true,
                          indices: [],
                        })
                      }
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
                    >
                      {t('actions.cancel')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canConfirm}
                    onClick={() =>
                      onRespond({
                        type: prompt.type,
                        indices: selectedIndices,
                      })
                    }
                    className="px-4 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs disabled:opacity-40 cursor-pointer"
                  >
                    {t('actions.confirmSelection', { count: selectedIndices.length })}
                  </button>
                </div>
              </div>

              <div className="flex gap-2 overflow-x-auto pb-1">
                {cards.map((c) => {
                  const chosen = selectedIndices.includes(c.index);
                  return (
                    <button
                      key={`${c.index}-${c.code}`}
                      type="button"
                      onMouseEnter={() => c.code > 0 && onInspectCard(c.code, c.visualId, c.name)}
                      onClick={() => toggleIdx(c.index)}
                      className={`flex flex-col items-center p-1.5 rounded-xl border shrink-0 w-24 transition cursor-pointer ${
                        chosen
                          ? 'bg-amber-500/20 border-amber-400 ring-2 ring-amber-400'
                          : 'bg-slate-950 border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      <CardArtwork visualId={c.visualId} faceDown={c.code === 0} small className="w-16 aspect-[421/614]" />
                      <span className="text-[10px] text-slate-200 truncate w-full text-center mt-1">
                        {c.code > 0 ? c.name || `#${c.code}` : 'Boca abajo'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* SELECT UNSELECT CARD */}
        {prompt.type === 'select_unselect_card' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-amber-300">
                {t('actions.selectCardsTitle', { min: prompt.min, max: prompt.max })}
              </h3>
              {(prompt.finishable || prompt.cancelable) && (
                <button
                  type="button"
                  onClick={() => onRespond({ type: 'select_unselect_card', cancelOrFinish: true })}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs cursor-pointer"
                >
                  {t('actions.finishSelection')}
                </button>
              )}
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {[...prompt.selectedCards, ...prompt.selectableCards].map((c) => {
                const isAlreadySelected = c.index >= prompt.selectableCards.length;
                return (
                  <button
                    key={`${c.index}-${c.code}`}
                    type="button"
                    onMouseEnter={() => c.code > 0 && onInspectCard(c.code, c.visualId, c.name)}
                    onClick={() => onRespond({ type: 'select_unselect_card', index: c.index })}
                    className={`flex flex-col items-center p-1.5 rounded-xl border shrink-0 w-24 cursor-pointer ${
                      isAlreadySelected ? 'bg-emerald-500/20 border-emerald-400' : 'bg-slate-950 border-slate-800'
                    }`}
                  >
                    <CardArtwork visualId={c.visualId} faceDown={c.code === 0} small className="w-16 aspect-[421/614]" />
                    <span className="text-[10px] text-slate-200 truncate w-full mt-1">
                      {c.code > 0 ? c.name || `#${c.code}` : 'Boca abajo'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* SELECT POSITION */}
        {prompt.type === 'select_position' && (
          <div className="space-y-2.5">
            <h3 className="font-bold text-sm text-amber-300">
              {t('actions.selectPositionTitle')} — {prompt.name || `#${prompt.code}`}
            </h3>
            <div className="flex flex-wrap gap-3">
              {[
                { pos: POS.FACEUP_ATTACK, label: t('actions.posFaceupAtk'), faceDown: false, def: false },
                { pos: POS.FACEUP_DEFENSE, label: t('actions.posFaceupDef'), faceDown: false, def: true },
                { pos: POS.FACEDOWN_DEFENSE, label: t('actions.posFacedownDef'), faceDown: true, def: true },
                { pos: POS.FACEDOWN_ATTACK, label: t('actions.posFacedownAtk'), faceDown: true, def: false },
              ]
                .filter((opt) => (prompt.positions & opt.pos) !== 0)
                .map((opt) => (
                  <button
                    key={opt.pos}
                    type="button"
                    onClick={() => onRespond({ type: 'select_position', position: opt.pos })}
                    className="flex flex-col items-center gap-2 p-3 rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 cursor-pointer min-w-[120px]"
                  >
                    <div className="h-20 flex items-center justify-center">
                      <CardArtwork
                        visualId={prompt.visualId}
                        faceDown={opt.faceDown}
                        small
                        className={`w-13 aspect-[421/614] ${opt.def ? '-rotate-90' : ''}`}
                      />
                    </div>
                    <span className="text-xs font-semibold text-slate-200">{opt.label}</span>
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* SELECT OPTION */}
        {prompt.type === 'select_option' && (
          <div className="space-y-2">
            <h3 className="font-bold text-sm text-amber-300">{t('actions.activate')}</h3>
            <div className="flex flex-wrap gap-2">
              {prompt.options.map((opt) => (
                <button
                  key={opt.index}
                  type="button"
                  onClick={() => onRespond({ type: 'select_option', index: opt.index })}
                  className="px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 text-xs font-semibold cursor-pointer"
                >
                  {opt.label || `Opción ${opt.index + 1}`}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* SORT CARD / CHAIN */}
        {prompt.type === 'sort_card' && (() => {
          const orderedCards = sortOrder.length === prompt.cards.length
            ? sortOrder.map((origIdx) => ({ origIdx, card: prompt.cards[origIdx] })).filter((x) => Boolean(x.card))
            : prompt.cards.map((card, origIdx) => ({ origIdx, card }));

          const moveSortPos = (pos: number, delta: number) => {
            const target = pos + delta;
            if (target < 0 || target >= orderedCards.length) return;
            const next = orderedCards.map((x) => x.origIdx);
            const [item] = next.splice(pos, 1);
            next.splice(target, 0, item);
            setSortOrder(next);
          };

          const confirmCustomOrder = () => {
            const responseOrder = new Array<number>(prompt.cards.length).fill(0);
            orderedCards.forEach((entry, newPos) => {
              responseOrder[entry.origIdx] = newPos;
            });
            onRespond({ type: 'sort_card', order: responseOrder });
          };

          const isOpponentDeck = !prompt.isChain && prompt.cards.some((c) => c.controller !== prompt.player);

          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-sm text-amber-300">
                    {prompt.isChain
                      ? `Ordenar eslabones de cadena (${prompt.cards.length})`
                      : isOpponentDeck
                        ? `Tope del Deck del rival (${prompt.cards.length}) — #1 queda arriba`
                        : `Ordenar cartas del tope del Deck (${prompt.cards.length}) — #1 queda arriba`}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Usa las flechas para acomodar el orden de izquierda (#1 Tope) a derecha.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onRespond({ type: 'sort_card', order: [] })}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs cursor-pointer"
                  >
                    Orden Automático
                  </button>
                  <button
                    type="button"
                    onClick={confirmCustomOrder}
                    className="px-4 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
                  >
                    Confirmar Orden
                  </button>
                </div>
              </div>

              <div data-no-drag="true" className="flex gap-2.5 overflow-x-auto pb-1">
                {orderedCards.map(({ origIdx, card }, pos) => (
                  <div
                    key={`${origIdx}-${card.code}`}
                    onMouseEnter={() => card.code > 0 && onInspectCard(card.code, card.visualId, card.name)}
                    onClick={() => card.code > 0 && onInspectCard(card.code, card.visualId, card.name)}
                    className="flex flex-col items-center gap-1.5 p-2 rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 shrink-0 w-28"
                  >
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-[10px] font-black text-amber-300">
                      #{pos + 1} {pos === 0 ? '(Tope)' : ''}
                    </span>
                    <CardArtwork
                      visualId={card.visualId}
                      faceDown={card.code === 0}
                      small
                      className="w-16 aspect-[421/614]"
                    />
                    <span className="text-[11px] font-semibold text-slate-200 truncate w-full text-center">
                      {card.name || (card.code > 0 ? `#${card.code}` : 'Carta')}
                    </span>
                    <div className="flex items-center justify-center gap-2 w-full">
                      <button
                        type="button"
                        disabled={pos === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveSortPos(pos, -1);
                        }}
                        title="Mover hacia el tope"
                        className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-200 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={pos === orderedCards.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveSortPos(pos, 1);
                        }}
                        title="Mover hacia abajo"
                        className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-200 cursor-pointer"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {/* ANNOUNCE ATTRIBUTE */}
        {prompt.type === 'announce_attrib' && (
          <div className="space-y-2">
            <h3 className="font-bold text-sm text-amber-300">Declara Atributo ({prompt.count})</h3>
            <div className="flex flex-wrap gap-2">
              {ATTRIBUTE_LIST.filter((a) => (prompt.availableMask & a.bit) !== 0).map((a) => {
                const active = (Number(selectedMask) & a.bit) !== 0;
                return (
                  <button
                    key={a.bit}
                    type="button"
                    onClick={() => {
                      if (prompt.count === 1) {
                        onRespond({ type: 'announce_attrib', mask: a.bit });
                      } else {
                        const next = active ? Number(selectedMask) & ~a.bit : Number(selectedMask) | a.bit;
                        setSelectedMask(BigInt(next));
                      }
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                      active ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-slate-950 border-slate-700'
                    }`}
                  >
                    {a.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* ANNOUNCE RACE */}
        {prompt.type === 'announce_race' && (() => {
          const avail = BigInt(prompt.availableMask);
          return (
            <div className="space-y-2">
              <h3 className="font-bold text-sm text-amber-300">Declara Tipo / Raza ({prompt.count})</h3>
              <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                {RACE_LIST.filter((r) => (avail & r.bit) !== 0n).map((r) => (
                  <button
                    key={r.bit.toString()}
                    type="button"
                    onClick={() => onRespond({ type: 'announce_race', mask: r.bit.toString() })}
                    className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 hover:border-amber-400 text-xs cursor-pointer"
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

        {/* ANNOUNCE NUMBER */}
        {prompt.type === 'announce_number' && (
          <div className="space-y-2">
            <h3 className="font-bold text-sm text-amber-300">Declara un Número</h3>
            <div className="flex flex-wrap gap-2">
              {prompt.options.map((num, idx) => (
                <button
                  key={`${idx}-${num}`}
                  type="button"
                  onClick={() => onRespond({ type: 'announce_number', index: idx })}
                  className="px-4 py-2 rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 font-mono font-bold text-sm cursor-pointer"
                >
                  {num}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ANNOUNCE CARD */}
        {prompt.type === 'announce_card' && (
          <div className="space-y-2.5">
            <input
              type="text"
              value={declareQuery}
              onChange={(e) => setDeclareQuery(e.target.value)}
              placeholder={t('actions.declareCardPlaceholder')}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs"
            />
            <div className="flex gap-2 overflow-x-auto pb-1">
              {declareResults.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onRespond({ type: 'announce_card', code: c.alias > 0 ? c.alias : c.id })}
                  className="flex flex-col items-center p-1.5 rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 shrink-0 w-24 cursor-pointer"
                >
                  <CardArtwork visualId={c.visualId} small className="w-14 aspect-[421/614]" />
                  <span className="text-[10px] truncate w-full text-center mt-1">{c.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
