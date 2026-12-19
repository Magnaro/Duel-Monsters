import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Save, Search, Trash2, Upload, Plus, CheckCircle2, AlertTriangle, Trophy, Flame, X } from 'lucide-react';
import {
  ATTRIBUTE,
  CARD_TYPE,
  type CardRarity,
  type CardSummary,
  type ChampionCollectionItem,
  type ChampionStatus,
  type DeckData,
  type FormatId,
  type FormatInfo,
  type GameMode,
} from '@yugi/shared';
import { api } from '../services/api';
import { CardArtwork } from './CardArtwork';
import { CardInspector } from './CardInspector';
import { getRarityBadgeClasses } from './ChampionPackModal';
import { loadLocalizedCardMeta } from '../services/cardImageCache';

interface DeckBuilderViewProps {
  formats: FormatInfo[];
  gameMode?: GameMode;
  collectionRefreshKey?: number;
  onChampionStatusUpdated?: (status: ChampionStatus) => void;
}

function isExtraCard(type: number): boolean {
  return (type & (CARD_TYPE.FUSION | CARD_TYPE.SYNCHRO | CARD_TYPE.XYZ | CARD_TYPE.LINK)) !== 0;
}

function canonicalOfSummary(c: CardSummary): number {
  return c.alias > 0 ? c.alias : c.id;
}

export function DeckBuilderView({
  formats,
  gameMode = 'standard',
  collectionRefreshKey = 0,
  onChampionStatusUpdated,
}: DeckBuilderViewProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isChampion = gameMode === 'champion';

  const [decks, setDecks] = useState<DeckData[]>([]);
  const [currentDeckId, setCurrentDeckId] = useState<string | undefined>(undefined);
  const [deckName, setDeckName] = useState(isChampion ? 'Mazo del Campeón' : 'Goat Control 2005');
  const [format, setFormat] = useState<FormatId>('goat');
  const [mainIds, setMainIds] = useState<number[]>([]);
  const [extraIds, setExtraIds] = useState<number[]>([]);
  const [sideIds, setSideIds] = useState<number[]>([]);
  const [activeTargetSection, setActiveTargetSection] = useState<'main' | 'side'>('main');

  const [cardMap, setCardMap] = useState<Map<number, CardSummary>>(new Map());
  const [championCollection, setChampionCollection] = useState<ChampionCollectionItem[]>([]);
  const [rarityFilter, setRarityFilter] = useState<CardRarity | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<number>(0);
  const [attributeFilter, setAttributeFilter] = useState<number>(0);
  const [levelFilter, setLevelFilter] = useState<'all' | '1-4' | '5-6' | '7+'>('all');
  const [sortBy, setSortBy] = useState<
    'acquired_desc' | 'default' | 'name_asc' | 'atk_desc' | 'def_desc' | 'level_desc' | 'owned_desc'
  >('acquired_desc');
  const [searchResults, setSearchResults] = useState<CardSummary[]>([]);
  const [inspectedCard, setInspectedCard] = useState<CardSummary | null>(null);
  const [detailCard, setDetailCard] = useState<{ card: CardSummary; item?: ChampionCollectionItem } | null>(null);
  const [detailMeta, setDetailMeta] = useState<{ name: string; desc: string } | null>(null);
  const [confirmBurn, setConfirmBurn] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [destroyingCode, setDestroyingCode] = useState<number | null>(null);

  useEffect(() => {
    setConfirmBurn(false);
    if (!detailCard) {
      setDetailMeta(null);
      return;
    }
    let cancelled = false;
    loadLocalizedCardMeta(detailCard.card.id, 'es')
      .then((m) => {
        if (!cancelled) setDetailMeta(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detailCard]);

  const handleDestroySpareCard = async (item: ChampionCollectionItem) => {
    if (!isChampion || destroyingCode !== null || item.destroyableCount <= 0) return;
    setDestroyingCode(item.canonicalCode);
    try {
      const res = await api.destroyChampionCard(item.card.id, 1);
      setChampionCollection(res.collection);
      onChampionStatusUpdated?.(res.status);
      const updated = res.collection.find((x) => x.canonicalCode === item.canonicalCode);
      if (updated) {
        setDetailCard({ card: updated.card, item: updated });
      } else {
        setDetailCard(null);
      }
      setConfirmBurn(false);
      setStatusMsg({
        ok: true,
        text: `Destruiste 1 copia de "${item.card.name}" (+1 Punto de Duelo • Saldo: ${res.status.duelPoints} PD).`,
      });
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'No se pudo destruir la carta.',
      });
    } finally {
      setDestroyingCode(null);
    }
  };

  const effectiveFormat: FormatId = isChampion ? 'goat' : format;

  // Load saved user decks whenever mode changes
  useEffect(() => {
    if (isChampion) {
      setFormat('goat');
    }
    api
      .listDecks(gameMode)
      .then(({ decks: list }) => {
        setDecks(list);
        if (list.length > 0) {
          selectSavedDeck(list[0], isChampion);
        } else {
          setCurrentDeckId(undefined);
          setDeckName(isChampion ? 'Mazo del Campeón' : 'Goat Control 2005');
          setMainIds([]);
          setExtraIds([]);
          setSideIds([]);
        }
      })
      .catch(() => {});
  }, [gameMode, collectionRefreshKey]);

  // Load owned card collection in Camino del Campeón mode
  useEffect(() => {
    if (!isChampion) return;
    api
      .getChampionCollection()
      .then(({ collection }) => {
        setChampionCollection(collection);
        setCardMap((prev) => {
          const next = new Map(prev);
          for (const item of collection) {
            next.set(item.card.id, item.card);
          }
          return next;
        });
      })
      .catch(() => {});
  }, [isChampion, collectionRefreshKey]);

  const ownedByCanonical = useMemo(() => {
    const map = new Map<number, ChampionCollectionItem>();
    for (const item of championCollection) {
      map.set(item.canonicalCode, item);
    }
    return map;
  }, [championCollection]);

  const deckCopiesByCanonical = useMemo(() => {
    const counts = new Map<number, number>();
    for (const id of [...mainIds, ...extraIds, ...sideIds]) {
      const c = cardMap.get(id);
      const can = c ? canonicalOfSummary(c) : id;
      counts.set(can, (counts.get(can) ?? 0) + 1);
    }
    return counts;
  }, [mainIds, extraIds, sideIds, cardMap]);

  const lastHydratedFormatRef = React.useRef<FormatId>(effectiveFormat);

  // Hydrate card summaries whenever deck IDs or format change
  useEffect(() => {
    const allIds = [...mainIds, ...extraIds, ...sideIds];
    const formatChanged = lastHydratedFormatRef.current !== effectiveFormat;
    const toFetch = formatChanged ? allIds : allIds.filter((id) => !cardMap.has(id));
    lastHydratedFormatRef.current = effectiveFormat;
    if (toFetch.length === 0) return;
    api
      .getCardsBatch(toFetch, effectiveFormat)
      .then(({ cards }) => {
        setCardMap((prev) => {
          const next = new Map(prev);
          for (const c of cards) {
            next.set(c.id, c);
          }
          return next;
        });
      })
      .catch(() => {});
  }, [mainIds, extraIds, sideIds, effectiveFormat]);

  // Standard mode: search full server catalog
  useEffect(() => {
    if (isChampion) return;
    const handle = setTimeout(() => {
      api
        .searchCards({
          q: searchQuery,
          format: effectiveFormat,
          typeMask: typeFilter || undefined,
          limit: 60,
        })
        .then(({ cards }) => {
          setSearchResults(cards);
          setCardMap((prev) => {
            const next = new Map(prev);
            for (const c of cards) next.set(c.id, c);
            return next;
          });
        })
        .catch(() => {});
    }, 180);
    return () => clearTimeout(handle);
  }, [isChampion, searchQuery, effectiveFormat, typeFilter]);

  const matchesExtraFilters = (card: CardSummary) => {
    if (attributeFilter !== 0 && card.attribute !== attributeFilter) return false;
    if (levelFilter !== 'all') {
      const isMon = (card.type & CARD_TYPE.MONSTER) !== 0;
      if (!isMon) return false;
      if (levelFilter === '1-4' && (card.level < 1 || card.level > 4)) return false;
      if (levelFilter === '5-6' && (card.level < 5 || card.level > 6)) return false;
      if (levelFilter === '7+' && card.level < 7) return false;
    }
    return true;
  };

  const sortCardsList = <T,>(
    list: T[],
    getCard: (x: T) => CardSummary,
    getOwned?: (x: T) => number,
    getAcquired?: (x: T) => string
  ): T[] => {
    if (sortBy === 'default') return list;
    return [...list].sort((a, b) => {
      const ca = getCard(a);
      const cb = getCard(b);
      switch (sortBy) {
        case 'acquired_desc': {
          const da = getAcquired?.(a) ?? '';
          const db = getAcquired?.(b) ?? '';
          return db.localeCompare(da) || ca.name.localeCompare(cb.name);
        }
        case 'name_asc':
          return ca.name.localeCompare(cb.name);
        case 'atk_desc':
          return (cb.atk ?? -1) - (ca.atk ?? -1) || ca.name.localeCompare(cb.name);
        case 'def_desc':
          return (cb.def ?? -1) - (ca.def ?? -1) || ca.name.localeCompare(cb.name);
        case 'level_desc':
          return (cb.level ?? 0) - (ca.level ?? 0) || ca.name.localeCompare(cb.name);
        case 'owned_desc':
          return (getOwned?.(b) ?? 0) - (getOwned?.(a) ?? 0) || ca.name.localeCompare(cb.name);
        default:
          return 0;
      }
    });
  };

  // Champion mode: filter exclusively owned cards from collection
  const filteredChampionItems = useMemo(() => {
    if (!isChampion) return [];
    const q = searchQuery.trim().toLowerCase();
    const filtered = championCollection.filter((item) => {
      if (rarityFilter !== 'ALL' && item.rarity !== rarityFilter) return false;
      if (typeFilter && (item.card.type & typeFilter) === 0) return false;
      if (!matchesExtraFilters(item.card)) return false;
      if (
        q &&
        !item.card.name.toLowerCase().includes(q) &&
        !item.card.desc.toLowerCase().includes(q) &&
        String(item.card.visualId) !== q
      ) {
        return false;
      }
      return true;
    });
    return sortCardsList(
      filtered,
      (x) => x.card,
      (x) => x.ownedCount,
      (x) => x.obtainedAt ?? ''
    );
  }, [isChampion, championCollection, rarityFilter, typeFilter, attributeFilter, levelFilter, sortBy, searchQuery]);

  const filteredSearchResults = useMemo(() => {
    if (isChampion) return [];
    const filtered = searchResults.filter(matchesExtraFilters);
    return sortCardsList(filtered, (x) => x);
  }, [isChampion, searchResults, attributeFilter, levelFilter, sortBy]);

  const selectSavedDeck = (d: DeckData, forceGoat = isChampion) => {
    setCurrentDeckId(d.id);
    setDeckName(d.name);
    setFormat(forceGoat ? 'goat' : d.format);
    setMainIds(d.main);
    setExtraIds(d.extra);
    setSideIds(d.side);
    setStatusMsg(null);
  };

  const handleNewDeck = async () => {
    const defaultName = isChampion
      ? `Mazo del Campeón ${decks.length + 1}`
      : effectiveFormat === 'goat'
        ? `Nuevo Mazo GOAT ${decks.length + 1}`
        : `Nuevo Mazo ${effectiveFormat.toUpperCase()}`;
    try {
      const { deck } = await api.saveDeck({
        name: defaultName,
        format: effectiveFormat,
        gameMode,
        main: [],
        extra: [],
        side: [],
      });
      const { decks: refreshed } = await api.listDecks(gameMode);
      setDecks(refreshed);
      selectSavedDeck(deck);
      setStatusMsg({ ok: true, text: `Mazo "${deck.name}" creado y guardado en tu cuenta.` });
    } catch {
      setCurrentDeckId(undefined);
      setDeckName(defaultName);
      setMainIds([]);
      setExtraIds([]);
      setSideIds([]);
      setStatusMsg(null);
    }
  };

  const addCardToDeck = (card: CardSummary) => {
    setInspectedCard(card);
    const canonical = canonicalOfSummary(card);
    const currentCopies = deckCopiesByCanonical.get(canonical) ?? 0;

    if (isChampion) {
      const ownedEntry = ownedByCanonical.get(canonical);
      const ownedCount = ownedEntry?.ownedCount ?? 0;
      if (ownedCount <= 0) {
        setStatusMsg({ ok: false, text: `No posees "${card.name}" en tu colección.` });
        return;
      }
      if (currentCopies >= ownedCount) {
        setStatusMsg({
          ok: false,
          text: `Solo posees ${ownedCount} copia(s) de "${card.name}" en tu colección.`,
        });
        return;
      }
      const allowed = ownedEntry?.effectiveLimit ?? Math.min(ownedCount, card.limit ?? 3);
      if (allowed <= 0) {
        setStatusMsg({ ok: false, text: `"${card.name}" está prohibida (0) en GOAT.` });
        return;
      }
      if (currentCopies >= allowed) {
        setStatusMsg({ ok: false, text: `Máximo ${allowed} copia(s) permitidas de "${card.name}".` });
        return;
      }
    } else {
      const allowed = card.limit ?? 3;
      if (allowed <= 0) {
        setStatusMsg({ ok: false, text: `"${card.name}" está prohibida (0) en este formato.` });
        return;
      }
      if (currentCopies >= allowed) {
        setStatusMsg({ ok: false, text: `Máximo ${allowed} copia(s) de "${card.name}".` });
        return;
      }
    }

    if (activeTargetSection === 'side') {
      if (sideIds.length >= 15) return;
      setSideIds((prev) => [...prev, card.id]);
    } else if (isExtraCard(card.type)) {
      const fmt = formats.find((f) => f.id === effectiveFormat);
      if (extraIds.length >= (fmt?.extraDeckMax ?? 15)) return;
      setExtraIds((prev) => [...prev, card.id]);
    } else {
      const fmt = formats.find((f) => f.id === effectiveFormat);
      if (mainIds.length >= (fmt?.mainDeckMax ?? 60)) return;
      setMainIds((prev) => [...prev, card.id]);
    }
    setStatusMsg(null);
  };

  const removeAtIndex = (section: 'main' | 'extra' | 'side', idx: number) => {
    if (section === 'main') setMainIds((p) => p.filter((_, i) => i !== idx));
    else if (section === 'extra') setExtraIds((p) => p.filter((_, i) => i !== idx));
    else setSideIds((p) => p.filter((_, i) => i !== idx));
  };

  const handleSave = async () => {
    try {
      const { deck, validation } = await api.saveDeck({
        id: currentDeckId,
        name: deckName,
        format: effectiveFormat,
        gameMode,
        main: mainIds,
        extra: extraIds,
        side: sideIds,
      });
      setCurrentDeckId(deck.id);
      setMainIds(deck.main);
      setExtraIds(deck.extra);
      setSideIds(deck.side);
      const { decks: refreshed } = await api.listDecks(gameMode);
      setDecks(refreshed);
      if (validation.valid) {
        setStatusMsg({
          ok: true,
          text: isChampion
            ? `Mazo guardado y válido para Camino del Campeón (GOAT).`
            : t('deckBuilder.validDeck', { format: effectiveFormat.toUpperCase() }),
        });
      } else {
        setStatusMsg({ ok: false, text: `Guardado con avisos: ${validation.errors[0]}` });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Error' });
    }
  };

  const handleDelete = async () => {
    if (!currentDeckId) {
      handleNewDeck();
      return;
    }
    await api.deleteDeck(currentDeckId, gameMode);
    const { decks: refreshed } = await api.listDecks(gameMode);
    setDecks(refreshed);
    if (refreshed.length > 0) selectSavedDeck(refreshed[0]);
    else handleNewDeck();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isChampion) return;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const baseName = file.name.replace(/\.ydk$/i, '');
      const { deck, validation } = await api.importYdk(text, effectiveFormat, baseName);
      const { decks: refreshed } = await api.listDecks(gameMode);
      setDecks(refreshed);
      setCurrentDeckId(deck.id);
      setDeckName(deck.name);
      setMainIds(deck.main);
      setExtraIds(deck.extra);
      setSideIds(deck.side);
      setStatusMsg(
        validation.valid
          ? {
              ok: true,
              text: `YDK importado y guardado (${deck.main.length} Main / ${deck.extra.length} Extra / ${deck.side.length} Side)`,
            }
          : { ok: false, text: `Guardado con avisos: ${validation.errors[0]}` }
      );
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Error importando .ydk' });
    } finally {
      e.target.value = '';
    }
  };

  const handleExportYdk = async () => {
    const { ydk } = await api.exportYdk({
      name: deckName,
      main: mainIds,
      extra: extraIds,
      side: sideIds,
    });
    const blob = new Blob([ydk], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${deckName.replace(/[^a-z0-9_-]+/gi, '_')}.ydk`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderCardGrid = (ids: number[], section: 'main' | 'extra' | 'side', colsClass: string) => (
    <div className={`grid ${colsClass} gap-1.5`}>
      {ids.map((id, idx) => {
        const c = cardMap.get(id);
        const visualId = c?.visualId ?? id;
        return (
          <div
            key={`${id}-${idx}`}
            onMouseEnter={() => c && setInspectedCard(c)}
            onClick={() => removeAtIndex(section, idx)}
            title={c?.name ?? `#${id}`}
            className="relative group cursor-pointer transition-transform hover:scale-105"
          >
            <CardArtwork visualId={visualId} small className="w-full aspect-[421/614] ring-1 ring-slate-700/80" />
            {c?.limit !== undefined && c.limit < 3 && (
              <span className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-black/90 border border-amber-400 text-[10px] font-extrabold text-amber-300 flex items-center justify-center">
                {c.limit}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="h-[calc(100vh-56px)] grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden">
      {/* Left: Card Inspector */}
      <div className="hidden lg:block lg:col-span-3 bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
        <CardInspector
          code={inspectedCard?.id ?? 0}
          visualId={inspectedCard?.visualId ?? 0}
          fallbackName={inspectedCard?.name}
          fallbackDesc={inspectedCard?.desc}
          atk={inspectedCard ? (inspectedCard.type & CARD_TYPE.MONSTER ? inspectedCard.atk : undefined) : undefined}
          def={
            inspectedCard && (inspectedCard.type & CARD_TYPE.MONSTER) && !(inspectedCard.type & CARD_TYPE.LINK)
              ? inspectedCard.def
              : undefined
          }
          level={inspectedCard?.level}
          type={inspectedCard?.type}
          attribute={inspectedCard?.attribute}
          race={inspectedCard?.race}
        />
      </div>

      {/* Center: Active Deck Canvas */}
      <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 flex flex-col gap-3 overflow-hidden">
        {/* Top Deck Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={currentDeckId ?? ''}
            onChange={(e) => {
              const found = decks.find((d) => d.id === e.target.value);
              if (found) selectSavedDeck(found);
            }}
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs max-w-[165px]"
          >
            <option value="">{t('deckBuilder.myDecks')}...</option>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.format.toUpperCase()})
              </option>
            ))}
          </select>

          <input
            type="text"
            value={deckName}
            onChange={(e) => setDeckName(e.target.value)}
            className="flex-1 min-w-[130px] px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-semibold"
          />

          {isChampion ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-400/50 text-amber-300 text-xs font-extrabold">
              <Trophy className="w-3.5 h-3.5" />
              <span>GOAT</span>
            </span>
          ) : (
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as FormatId)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-amber-500/40 text-amber-300 text-xs font-bold"
            >
              {formats.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleNewDeck}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {t('deckBuilder.newDeck')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {t('deckBuilder.saveDeck')}
            </button>
            <button
              type="button"
              onClick={handleDelete}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-950/70 hover:bg-red-900/70 text-red-200 text-xs cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {!isChampion && (
              <>
                <input ref={fileInputRef} type="file" accept=".ydk" className="hidden" onChange={handleImportFile} />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  .YDK
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleExportYdk}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              .YDK
            </button>
          </div>
        </div>

        {statusMsg && (
          <div
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs ${
              statusMsg.ok
                ? 'bg-emerald-950/70 border border-emerald-700/60 text-emerald-200'
                : 'bg-amber-950/70 border border-amber-700/60 text-amber-200'
            }`}
          >
            {statusMsg.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate">{statusMsg.text}</span>
          </div>
        )}

        {/* Target toggle: Add to Main/Extra vs Add to Side */}
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span>{t('deckBuilder.clickHint')}</span>
          <div className="flex gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setActiveTargetSection('main')}
              className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                activeTargetSection === 'main' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
              }`}
            >
              + Main/Extra
            </button>
            <button
              type="button"
              onClick={() => setActiveTargetSection('side')}
              className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                activeTargetSection === 'side' ? 'bg-indigo-500 text-white' : 'text-slate-400'
              }`}
            >
              + Side Deck
            </button>
          </div>
        </div>

        {/* Deck Sections Scrollable */}
        <div className="flex-1 overflow-y-auto space-y-3 pr-1">
          <div className="bg-slate-950/70 border border-slate-800/90 rounded-xl p-2.5">
            <div className="text-xs font-bold text-slate-300 mb-2 flex justify-between">
              <span>{t('deckBuilder.mainDeck')}</span>
              <span className="text-amber-400 font-mono">{mainIds.length}</span>
            </div>
            {renderCardGrid(mainIds, 'main', 'grid-cols-8 sm:grid-cols-10')}
          </div>

          <div className="bg-slate-950/70 border border-slate-800/90 rounded-xl p-2.5">
            <div className="text-xs font-bold text-purple-300 mb-2 flex justify-between">
              <span>{t('deckBuilder.extraDeck')}</span>
              <span className="font-mono">{extraIds.length}</span>
            </div>
            {renderCardGrid(extraIds, 'extra', 'grid-cols-8 sm:grid-cols-10')}
          </div>

          <div className="bg-slate-950/70 border border-slate-800/90 rounded-xl p-2.5">
            <div className="text-xs font-bold text-indigo-300 mb-2 flex justify-between">
              <span>{t('deckBuilder.sideDeck')}</span>
              <span className="font-mono">{sideIds.length} / 15</span>
            </div>
            {renderCardGrid(sideIds, 'side', 'grid-cols-8 sm:grid-cols-10')}
          </div>
        </div>
      </div>

      {/* Right: Card Search / Owned Collection Catalog */}
      <div className="lg:col-span-4 bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 flex flex-col gap-2.5 overflow-hidden">
        {isChampion && (
          <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs">
            <span className="font-extrabold text-amber-300">Mi Colección GOAT</span>
            <span className="font-mono text-[11px] text-slate-300">
              {championCollection.length} únicas •{' '}
              {championCollection.reduce((acc, x) => acc + x.ownedCount, 0)} totales
            </span>
          </div>
        )}

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              isChampion ? 'Buscar en tus cartas obtenidas...' : t('deckBuilder.searchPlaceholder')
            }
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-500 focus:outline-none text-xs"
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {[
            { label: t('deckBuilder.allTypes'), mask: 0 },
            { label: t('deckBuilder.monsters'), mask: CARD_TYPE.MONSTER },
            { label: t('deckBuilder.spells'), mask: CARD_TYPE.SPELL },
            { label: t('deckBuilder.traps'), mask: CARD_TYPE.TRAP },
            {
              label: t('deckBuilder.fusionsExtra'),
              mask: CARD_TYPE.FUSION | CARD_TYPE.SYNCHRO | CARD_TYPE.XYZ | CARD_TYPE.LINK,
            },
          ].map((btn) => (
            <button
              key={btn.mask}
              type="button"
              onClick={() => setTypeFilter(btn.mask)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                typeFilter === btn.mask
                  ? 'bg-amber-500 text-slate-950'
                  : 'bg-slate-950 text-slate-300 border border-slate-800 hover:border-slate-700'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        {isChampion && (
          <div className="flex items-center gap-1">
            {(['ALL', 'UR', 'SR', 'R', 'N'] as const).map((rar) => (
              <button
                key={rar}
                type="button"
                onClick={() => setRarityFilter(rar)}
                className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold border cursor-pointer transition ${
                  rarityFilter === rar
                    ? 'bg-amber-500 text-slate-950 border-amber-300'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {rar === 'ALL' ? 'Todas' : rar}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-3 gap-1.5">
          <select
            value={attributeFilter}
            onChange={(e) => setAttributeFilter(Number(e.target.value))}
            className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200"
          >
            <option value={0}>Atributo: Todos</option>
            <option value={ATTRIBUTE.DARK}>OSCURIDAD</option>
            <option value={ATTRIBUTE.LIGHT}>LUZ</option>
            <option value={ATTRIBUTE.EARTH}>TIERRA</option>
            <option value={ATTRIBUTE.WATER}>AGUA</option>
            <option value={ATTRIBUTE.FIRE}>FUEGO</option>
            <option value={ATTRIBUTE.WIND}>VIENTO</option>
          </select>

          <select
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value as typeof levelFilter)}
            className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200"
          >
            <option value="all">Nivel: Todos</option>
            <option value="1-4">Nivel 1 - 4</option>
            <option value="5-6">Nivel 5 - 6</option>
            <option value="7+">Nivel 7+</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200"
          >
            <option value="acquired_desc">Fecha de adquisición (recientes)</option>
            <option value="default">Orden: Por defecto</option>
            <option value="name_asc">Nombre (A-Z)</option>
            <option value="atk_desc">Mayor ATK</option>
            <option value="def_desc">Mayor DEF</option>
            <option value="level_desc">Mayor Nivel</option>
            {isChampion && <option value="owned_desc">Más copias</option>}
          </select>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-4 sm:grid-cols-5 gap-2 pr-1 content-start">
          {isChampion
            ? filteredChampionItems.map((item) => {
                const { card, rarity, ownedCount, effectiveLimit, canonicalCode, inDeckCount } = item;
                const usedInDeck = deckCopiesByCanonical.get(canonicalCode) ?? 0;
                const maxedOut = usedInDeck >= effectiveLimit;
                return (
                  <div
                    key={card.id}
                    onMouseEnter={() => setInspectedCard(card)}
                    onClick={() => {
                      setInspectedCard(card);
                      setDetailCard({ card, item });
                    }}
                    title={`${card.name} — Posees: ${ownedCount} (En mazos guardados: ${inDeckCount})`}
                    className={`relative cursor-pointer group flex flex-col items-center ${
                      maxedOut ? 'opacity-70' : ''
                    }`}
                  >
                    <div className="relative w-full">
                      <CardArtwork
                        visualId={card.visualId}
                        small
                        alt={card.name}
                        className="w-full aspect-[421/614] ring-1 ring-slate-700 group-hover:ring-amber-400 transition"
                      />
                      {card.limit !== undefined && card.limit < 3 && (
                        <span
                          className={`absolute top-1 left-1 w-4 h-4 rounded-full text-[10px] font-extrabold flex items-center justify-center border ${
                            card.limit === 0
                              ? 'bg-red-950 text-red-300 border-red-500'
                              : 'bg-black/90 text-amber-300 border-amber-400'
                          }`}
                        >
                          {card.limit}
                        </span>
                      )}
                      <span
                        className={`absolute top-1 right-1 px-1 py-0.5 rounded border text-[8px] font-black leading-none ${getRarityBadgeClasses(
                          rarity
                        )}`}
                      >
                        {rarity}
                      </span>
                      <span
                        className={`absolute bottom-1 right-1 px-1.5 py-0.5 rounded text-[9px] font-mono font-black leading-none border shadow ${
                          usedInDeck > 0
                            ? maxedOut
                              ? 'bg-slate-950/95 text-slate-400 border-slate-600'
                              : 'bg-emerald-950/95 text-emerald-300 border-emerald-400'
                            : 'bg-slate-950/95 text-amber-300 border-amber-500/60'
                        }`}
                      >
                        {usedInDeck > 0 ? `${usedInDeck}/${ownedCount}` : `x${ownedCount}`}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-300 truncate w-full text-center mt-0.5">{card.name}</span>
                  </div>
                );
              })
            : filteredSearchResults.map((card) => (
                <div
                  key={card.id}
                  onMouseEnter={() => setInspectedCard(card)}
                  onClick={() => {
                    setInspectedCard(card);
                    setDetailCard({ card });
                  }}
                  className="relative cursor-pointer group flex flex-col items-center"
                >
                  <CardArtwork
                    visualId={card.visualId}
                    small
                    alt={card.name}
                    className="w-full aspect-[421/614] ring-1 ring-slate-700 group-hover:ring-amber-400 transition"
                  />
                  {card.limit !== undefined && card.limit < 3 && (
                    <span
                      className={`absolute top-1 left-1 w-4 h-4 rounded-full text-[10px] font-extrabold flex items-center justify-center border ${
                        card.limit === 0
                          ? 'bg-red-950 text-red-300 border-red-500'
                          : 'bg-black/90 text-amber-300 border-amber-400'
                      }`}
                    >
                      {card.limit}
                    </span>
                  )}
                  <span className="text-[10px] text-slate-300 truncate w-full text-center mt-0.5">{card.name}</span>
                </div>
              ))}
        </div>
      </div>

      {/* Modal en grande al hacer click en una carta */}
      {detailCard && (
        <div
          onClick={() => setDetailCard(null)}
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl p-5 flex flex-col sm:flex-row gap-5"
          >
            <div className="sm:w-56 shrink-0 flex flex-col items-center gap-2">
              <CardArtwork
                visualId={detailCard.card.visualId}
                alt={detailMeta?.name || detailCard.card.name}
                className="w-48 sm:w-full aspect-[421/614] rounded-xl shadow-xl ring-1 ring-slate-700"
              />
              {detailCard.item && (
                <div className="text-xs text-slate-300 font-semibold">
                  Posees: <strong className="text-amber-300">{detailCard.item.ownedCount}</strong> • En mazos:{' '}
                  <strong>{detailCard.item.inDeckCount}</strong>
                </div>
              )}
            </div>

            <div className="flex-1 flex flex-col justify-between gap-4 min-w-0">
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-black text-amber-300 leading-tight">
                      {detailMeta?.name || detailCard.card.name}
                    </h3>
                    {(detailCard.card.type & CARD_TYPE.MONSTER) !== 0 && (
                      <div className="text-xs text-slate-400 font-mono mt-0.5">
                        Nivel {detailCard.card.level} • ATK {detailCard.card.atk} / DEF {detailCard.card.def}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setDetailCard(null)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 max-h-56 overflow-y-auto text-xs text-slate-200 whitespace-pre-line leading-relaxed">
                  {detailMeta?.desc || detailCard.card.desc}
                </div>
              </div>

              <div className="space-y-2.5">
                {confirmBurn && detailCard.item && detailCard.item.destroyableCount > 0 ? (
                  <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-500/60 space-y-2">
                    <p className="text-xs text-rose-100 font-semibold">
                      ¿Confirmas quemar 1 copia de <strong>{detailMeta?.name || detailCard.card.name}</strong> por +1 Punto de Duelo?
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={destroyingCode === detailCard.item.canonicalCode}
                        onClick={() => detailCard.item && void handleDestroySpareCard(detailCard.item)}
                        className="flex-1 py-2 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer"
                      >
                        Confirmar (+1 PD)
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmBurn(false)}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs cursor-pointer"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => addCardToDeck(detailCard.card)}
                      className="flex-1 py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Agregar al mazo</span>
                    </button>

                    {isChampion && detailCard.item && detailCard.item.destroyableCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setConfirmBurn(true)}
                        className="py-2.5 px-4 rounded-xl bg-rose-950 hover:bg-rose-800 border border-rose-500/70 text-rose-100 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Flame className="w-4 h-4 text-amber-300" />
                        <span>Quemar por 1 PD</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
