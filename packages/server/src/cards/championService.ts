import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CARD_TYPE,
  type CardRarity,
  type CardSummary,
  type ChampionCollectionItem,
  type ChampionStatus,
  type ChampionWeeklyRanking,
  type DeckData,
  type DeckValidationResult,
  type PackCardReveal,
  type StarterDeckOption,
} from '@yugi/shared';
import { MD_RARITIES_PATH, STARTER_DECKS_DIR } from '../config/paths.js';
import { platformDb } from '../db/platformDb.js';
import { cardDatabase } from './cardDatabase.js';
import { formatRegistry, parseYdkContent } from './formatRegistry.js';

const ICONIC_COVER_CANONICALS = [
  46986414, // Dark Magician (Yugi)
  89631139, // Blue-Eyes White Dragon (Kaiba)
  74677422, // Red-Eyes Black Dragon (Joey)
  64631466, // Relinquished (Pegasus)
];

const STARTER_SORT_ORDER = ['yugi', 'kaiba', 'joey', 'pegasus'];

export function getLocalDateInfo(now: Date = new Date()): { todayDate: string; msUntilMidnight: number } {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const todayDate = `${y}-${m}-${d}`;
  const nextMidnight = new Date(y, now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  const msUntilMidnight = Math.max(0, nextMidnight.getTime() - now.getTime());
  return { todayDate, msUntilMidnight };
}

export function getWeeklyKeyAndNextReset(now: Date = new Date()): { weekKey: string; nextResetAt: string } {
  const day = now.getDay(); // 0=Dom, 1=Lun, ...
  const diffToMonday = (day + 6) % 7;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
  const nextMonday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7, 0, 0, 0, 0);
  const y = monday.getFullYear();
  const m = String(monday.getMonth() + 1).padStart(2, '0');
  const d = String(monday.getDate()).padStart(2, '0');
  return {
    weekKey: `${y}-${m}-${d}`,
    nextResetAt: nextMonday.toISOString(),
  };
}

interface ParsedStarterDeck {
  id: string;
  name: string;
  fileName: string;
  main: number[];
  extra: number[];
  side: number[];
  coverVisualId: number;
  previewCards: CardSummary[];
}

export class ChampionService {
  private raritiesByCode = new Map<number, CardRarity>();
  private goatPoolByRarity: Record<CardRarity, number[]> = {
    N: [],
    R: [],
    SR: [],
    UR: [],
  };
  private initialized = false;

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    cardDatabase.init();
    formatRegistry.init();

    if (fs.existsSync(MD_RARITIES_PATH)) {
      const raw = JSON.parse(fs.readFileSync(MD_RARITIES_PATH, 'utf8')) as Record<string, string>;
      const norm: Record<string, CardRarity> = {
        N: 'N',
        Common: 'N',
        R: 'R',
        Rare: 'R',
        SR: 'SR',
        'Super Rare': 'SR',
        UR: 'UR',
        'Ultra Rare': 'UR',
      };
      for (const [k, val] of Object.entries(raw)) {
        const code = Number(k);
        const mapped = norm[val];
        if (Number.isInteger(code) && code > 0 && mapped) {
          this.raritiesByCode.set(code, mapped);
        }
      }
    }

    // Guarantee the 3 classic Egyptian Gods are always UR and available in UR packs/trade-ups
    for (const godId of [10000000, 10000010, 10000020]) {
      this.raritiesByCode.set(godId, 'UR');
    }

    // Build deduplicated legal GOAT card pools by rarity (banLimit > 0, no Tokens)
    const goatFmt = formatRegistry.getFormat('goat');
    const seenCanonical = new Set<number>();

    for (const [rawCode, banLimit] of goatFmt.banlist.limits.entries()) {
      if (banLimit <= 0) continue;
      const goatCode = formatRegistry.normalizeCardCodeForFormat('goat', rawCode);
      const card = cardDatabase.getCard(goatCode);
      if (!card || (card.type & CARD_TYPE.TOKEN) !== 0) continue;

      const canonical = cardDatabase.resolveCanonicalCode(card.id);
      if (seenCanonical.has(canonical)) continue;
      seenCanonical.add(canonical);

      const rarity = this.getCardRarity(card.id);
      this.goatPoolByRarity[rarity].push(card.id);
    }

    this.initialized = true;
  }

  getCardRarity(code: number): CardRarity {
    this.init();
    const direct = this.raritiesByCode.get(code);
    if (direct) return direct;
    const card = cardDatabase.getCard(code);
    if (card) {
      if (this.raritiesByCode.has(card.visualId)) return this.raritiesByCode.get(card.visualId)!;
      if (card.alias > 0 && this.raritiesByCode.has(card.alias)) return this.raritiesByCode.get(card.alias)!;
    }
    const canonical = cardDatabase.resolveCanonicalCode(code);
    return this.raritiesByCode.get(canonical) ?? 'R';
  }

  private loadStarterDecksFromDisk(dir: string = STARTER_DECKS_DIR): ParsedStarterDeck[] {
    this.init();
    if (!fs.existsSync(dir)) return [];

    const files = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.ydk'))
      .sort((a, b) => {
        const aLower = a.toLowerCase();
        const bLower = b.toLowerCase();
        const idxA = STARTER_SORT_ORDER.findIndex((k) => aLower.includes(k));
        const idxB = STARTER_SORT_ORDER.findIndex((k) => bLower.includes(k));
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.localeCompare(b);
      });

    const starters: ParsedStarterDeck[] = [];
    for (const fileName of files) {
      const fullPath = path.join(dir, fileName);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = parseYdkContent(raw);

      const main: number[] = [];
      const extra: number[] = [];
      const side: number[] = [];

      for (const code of parsed.main) {
        const norm = formatRegistry.normalizeCardCodeForFormat('goat', code);
        const c = cardDatabase.getCard(norm);
        if (!c || (c.type & CARD_TYPE.TOKEN) !== 0) continue;
        if (formatRegistry.isExtraDeckCard(c.type)) extra.push(norm);
        else main.push(norm);
      }
      for (const code of parsed.extra) {
        const norm = formatRegistry.normalizeCardCodeForFormat('goat', code);
        const c = cardDatabase.getCard(norm);
        if (c && formatRegistry.isExtraDeckCard(c.type)) extra.push(norm);
      }
      for (const code of parsed.side) {
        const norm = formatRegistry.normalizeCardCodeForFormat('goat', code);
        const c = cardDatabase.getCard(norm);
        if (c && (c.type & CARD_TYPE.TOKEN) === 0) side.push(norm);
      }

      if (main.length === 0) continue;

      const baseName = path.basename(fileName, path.extname(fileName));
      const slug = baseName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');

      // Pick signature cover monster (iconic Yugi/Kaiba/Joey/Pegasus ace first, else highest ATK monster)
      const allCodes = [...main, ...extra];
      let coverCode = allCodes[0];
      const iconicHit = allCodes.find((c) => ICONIC_COVER_CANONICALS.includes(cardDatabase.resolveCanonicalCode(c)));
      if (iconicHit) {
        coverCode = iconicHit;
      } else {
        let bestAtk = -1;
        for (const c of allCodes) {
          const rec = cardDatabase.getCard(c);
          if (rec && (rec.type & CARD_TYPE.MONSTER) !== 0 && rec.atk > bestAtk) {
            bestAtk = rec.atk;
            coverCode = c;
          }
        }
      }

      // Build up to 6 distinct preview cards highlighting the deck's boss monsters & key spells
      const uniquePreview: CardSummary[] = [];
      const seenPreview = new Set<number>();
      const sortedForPreview = [...allCodes].sort((x, y) => {
        const cx = cardDatabase.resolveCanonicalCode(x);
        const cy = cardDatabase.resolveCanonicalCode(y);
        if (x === coverCode && y !== coverCode) return -1;
        if (y === coverCode && x !== coverCode) return 1;
        const rx = cardDatabase.getCard(x);
        const ry = cardDatabase.getCard(y);
        const rarScore = (r: CardRarity) => (r === 'UR' ? 4000 : r === 'SR' ? 2800 : r === 'R' ? 1400 : 0);
        const sx = rarScore(this.getCardRarity(cx)) + (rx?.atk ?? 0);
        const sy = rarScore(this.getCardRarity(cy)) + (ry?.atk ?? 0);
        return sy - sx;
      });

      for (const code of sortedForPreview) {
        if (uniquePreview.length >= 6) break;
        const can = cardDatabase.resolveCanonicalCode(code);
        if (seenPreview.has(can)) continue;
        const rec = cardDatabase.getCard(code);
        if (!rec) continue;
        seenPreview.add(can);
        uniquePreview.push(cardDatabase.toSummary(rec, formatRegistry.getCardLimit('goat', rec.id)));
      }

      starters.push({
        id: slug,
        name: baseName,
        fileName,
        main,
        extra,
        side,
        coverVisualId: cardDatabase.resolveVisualId(coverCode),
        previewCards: uniquePreview,
      });
    }

    return starters;
  }

  listStarterDeckOptions(dir: string = STARTER_DECKS_DIR): StarterDeckOption[] {
    return this.loadStarterDecksFromDisk(dir).map((s) => ({
      id: s.id,
      name: s.name,
      fileName: s.fileName,
      coverVisualId: s.coverVisualId,
      mainCount: s.main.length,
      extraCount: s.extra.length,
      previewCards: s.previewCards,
    }));
  }

  getRandomStarterDeckForBot(dir: string = STARTER_DECKS_DIR): { name: string; main: number[]; extra: number[]; side: number[] } | null {
    const starters = this.loadStarterDecksFromDisk(dir);
    if (starters.length === 0) return null;
    const picked = starters[crypto.randomInt(0, starters.length)];
    return {
      name: picked.name,
      main: picked.main.filter((c) => formatRegistry.getCardLimit('goat', c) > 0),
      extra: picked.extra.filter((c) => formatRegistry.getCardLimit('goat', c) > 0),
      side: picked.side.filter((c) => formatRegistry.getCardLimit('goat', c) > 0),
    };
  }

  getStatus(userId: number, now: Date = new Date()): ChampionStatus {
    this.init();
    const { todayDate, msUntilMidnight } = getLocalDateInfo(now);
    const { weekKey } = getWeeklyKeyAndNextReset(now);
    platformDb.settleWeeklyRankingIfNeeded(weekKey);
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      return {
        initialized: false,
        duelPoints: 0,
        duelsPlayed: 0,
        rewardPacks: 0,
        packsOpened: 0,
        canClaimDailyPack: false,
        lastDailyPackDate: null,
        serverTodayDate: todayDate,
        msUntilMidnight,
        uniqueOwnedCards: 0,
        totalOwnedCards: 0,
      };
    }

    const coll = platformDb.getChampionCollectionRaw(userId);
    const totalOwnedCards = coll.reduce((acc, item) => acc + item.count, 0);
    const canClaimDailyPack = profile.lastDailyPackDate !== todayDate;

    return {
      initialized: true,
      starterDeckId: profile.starterDeckId,
      starterDeckName: profile.starterDeckName,
      duelPoints: profile.duelPoints,
      duelsPlayed: profile.duelsPlayed,
      rewardPacks: profile.rewardPacks,
      packsOpened: profile.packsOpened,
      canClaimDailyPack,
      lastDailyPackDate: profile.lastDailyPackDate,
      serverTodayDate: todayDate,
      msUntilMidnight,
      uniqueOwnedCards: coll.length,
      totalOwnedCards,
    };
  }

  getWeeklyRanking(userId: number, now: Date = new Date()): ChampionWeeklyRanking {
    this.init();
    const { weekKey, nextResetAt } = getWeeklyKeyAndNextReset(now);
    const data = platformDb.getChampionWeeklyRanking(weekKey, userId, 10);
    return {
      weekKey,
      nextResetAt,
      entries: data.entries,
      myWins: data.myWins,
      myRank: data.myRank,
    };
  }

  /**
   * Rolls 5 GOAT cards according to the exact Camino del Campeón rules:
   * - Slots 1, 2, 3: 100% N
   * - Slot 4: 95% N, 5% R
   * - Slot 5: 75% R, 20% SR, 5% UR
   */
  rollPackCards(): Array<{ slot: number; cardCode: number; canonicalCode: number; rarity: CardRarity }> {
    this.init();
    const slotRarities: CardRarity[] = [
      'N',
      'N',
      'N',
      crypto.randomInt(0, 100) < 95 ? 'N' : 'R',
      (() => {
        const r = crypto.randomInt(0, 100);
        if (r < 75) return 'R';
        if (r < 95) return 'SR';
        return 'UR';
      })(),
    ];

    const pickedCanonicals = new Set<number>();
    const pulls: Array<{ slot: number; cardCode: number; canonicalCode: number; rarity: CardRarity }> = [];

    for (let i = 0; i < slotRarities.length; i++) {
      const rarity = slotRarities[i];
      const pool = this.goatPoolByRarity[rarity].length > 0 ? this.goatPoolByRarity[rarity] : this.goatPoolByRarity.N;

      let chosenCode = pool[crypto.randomInt(0, pool.length)];
      for (let attempt = 0; attempt < 12; attempt++) {
        const cand = pool[crypto.randomInt(0, pool.length)];
        const can = cardDatabase.resolveCanonicalCode(cand);
        if (!pickedCanonicals.has(can)) {
          chosenCode = cand;
          break;
        }
      }

      const canonicalCode = cardDatabase.resolveCanonicalCode(chosenCode);
      pickedCanonicals.add(canonicalCode);
      pulls.push({
        slot: i + 1,
        cardCode: chosenCode,
        canonicalCode,
        rarity,
      });
    }

    return pulls;
  }

  private grantPackToUser(userId: number): PackCardReveal[] {
    const pulls = this.rollPackCards();
    const countsMap = platformDb.addChampionCards(
      userId,
      pulls.map((p) => ({
        cardCode: p.cardCode,
        canonicalCode: p.canonicalCode,
        addCount: 1,
      }))
    );

    return pulls.map((p) => {
      const rec = cardDatabase.getCard(p.cardCode)!;
      const limit = formatRegistry.getCardLimit('goat', rec.id);
      const tracked = countsMap.get(p.canonicalCode) ?? { prevCount: 0, newCount: 1 };
      return {
        slot: p.slot,
        card: cardDatabase.toSummary(rec, limit),
        rarity: p.rarity,
        isNew: tracked.prevCount === 0,
        ownedAfter: tracked.newCount,
      };
    });
  }

  chooseStarterAndClaimWelcomePack(
    userId: number,
    starterDeckId: string,
    now: Date = new Date(),
    dir: string = STARTER_DECKS_DIR
  ): {
    status: ChampionStatus;
    deck: DeckData;
    welcomePack: PackCardReveal[];
  } {
    this.init();
    const existing = platformDb.getChampionProfile(userId);
    if (existing) {
      throw new Error('Ya elegiste tu mazo inicial en Camino del Campeón.');
    }

    const starters = this.loadStarterDecksFromDisk(dir);
    if (starters.length === 0) {
      throw new Error('No se encontraron mazos iniciales en decks/StarterDecks.');
    }

    const chosen = starters.find((s) => s.id === starterDeckId);
    if (!chosen) {
      throw new Error('El mazo inicial seleccionado no es válido.');
    }

    const { todayDate } = getLocalDateInfo(now);

    // Aggregate starter deck card quantities; initial playable deck strictly obeys 2005.04 GOAT banlist
    const countsByCanonical = new Map<number, { cardCode: number; count: number }>();

    for (const code of [...chosen.main, ...chosen.extra, ...chosen.side]) {
      const canonical = cardDatabase.resolveCanonicalCode(code);
      const cur = countsByCanonical.get(canonical);
      if (cur) cur.count += 1;
      else countsByCanonical.set(canonical, { cardCode: code, count: 1 });
    }

    platformDb.createChampionProfile({
      userId,
      starterDeckId: chosen.id,
      starterDeckName: chosen.name,
      starterForbiddenCanonicals: [],
      lastDailyPackDate: todayDate,
    });

    platformDb.addChampionCards(
      userId,
      Array.from(countsByCanonical.entries()).map(([canonicalCode, v]) => ({
        cardCode: v.cardCode,
        canonicalCode,
        addCount: v.count,
      }))
    );

    const legalStarterMain = chosen.main.filter((c) => formatRegistry.getCardLimit('goat', c) > 0);
    const legalStarterExtra = chosen.extra.filter((c) => formatRegistry.getCardLimit('goat', c) > 0);
    const legalStarterSide = chosen.side.filter((c) => formatRegistry.getCardLimit('goat', c) > 0);

    const savedDeck = platformDb.saveDeck(userId, {
      name: chosen.name,
      format: 'goat',
      gameMode: 'champion',
      main: legalStarterMain,
      extra: legalStarterExtra,
      side: legalStarterSide,
    });

    const welcomePack = this.grantPackToUser(userId);

    return {
      status: this.getStatus(userId, now),
      deck: savedDeck,
      welcomePack,
    };
  }

  claimDailyPack(
    userId: number,
    now: Date = new Date()
  ): {
    status: ChampionStatus;
    pack: PackCardReveal[];
  } {
    this.init();
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
    }

    const { todayDate } = getLocalDateInfo(now);
    if (profile.lastDailyPackDate === todayDate) {
      throw new Error('Ya reclamaste tu sobre diario de hoy. Se reinicia a las 00:00.');
    }

    platformDb.markChampionDailyPackClaimed(userId, todayDate);
    const pack = this.grantPackToUser(userId);

    return {
      status: this.getStatus(userId, now),
      pack,
    };
  }

  buyPackWithDuelPoints(
    userId: number,
    now: Date = new Date()
  ): {
    status: ChampionStatus;
    pack: PackCardReveal[];
  } {
    this.init();
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
    }
    if (profile.duelPoints < 5) {
      throw new Error(`Necesitas 5 Puntos de Duelo para canjear un sobre (tienes ${profile.duelPoints}).`);
    }

    platformDb.adjustChampionDuelPoints(userId, -5, true);
    const pack = this.grantPackToUser(userId);

    return {
      status: this.getStatus(userId, now),
      pack,
    };
  }

  claimRewardPack(
    userId: number,
    now: Date = new Date()
  ): {
    status: ChampionStatus;
    pack: PackCardReveal[];
  } {
    this.init();
    const { weekKey } = getWeeklyKeyAndNextReset(now);
    platformDb.settleWeeklyRankingIfNeeded(weekKey);
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
    }
    platformDb.consumeChampionRewardPack(userId);
    const pack = this.grantPackToUser(userId);
    return {
      status: this.getStatus(userId, now),
      pack,
    };
  }

  computeMaxInDeckByCanonical(userId: number): Map<number, number> {
    this.init();
    const savedDecks = platformDb.listDecks(userId, 'champion');
    const maxMap = new Map<number, number>();

    for (const d of savedDecks) {
      const perDeck = new Map<number, number>();
      for (const rawCode of [...d.main, ...d.extra, ...d.side]) {
        const can = cardDatabase.resolveCanonicalCode(rawCode);
        perDeck.set(can, (perDeck.get(can) ?? 0) + 1);
      }
      for (const [can, cnt] of perDeck.entries()) {
        if (cnt > (maxMap.get(can) ?? 0)) {
          maxMap.set(can, cnt);
        }
      }
    }
    return maxMap;
  }

  destroyCardForPoints(
    userId: number,
    codeOrCanonical: number,
    quantity = 1,
    now: Date = new Date()
  ): {
    status: ChampionStatus;
    collection: ChampionCollectionItem[];
  } {
    this.init();
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
    }
    const qty = Math.max(1, Math.trunc(quantity));
    const canonicalCode = cardDatabase.resolveCanonicalCode(codeOrCanonical);
    const maxInDecks = this.computeMaxInDeckByCanonical(userId).get(canonicalCode) ?? 0;

    platformDb.destroyChampionCardsForPoints(userId, canonicalCode, maxInDecks, qty);

    return {
      status: this.getStatus(userId, now),
      collection: this.getCollection(userId),
    };
  }

  tradeUpRarity(
    userId: number,
    fromRarity: CardRarity,
    selectedCardCodes: number[],
    now: Date = new Date()
  ): {
    status: ChampionStatus;
    collection: ChampionCollectionItem[];
    receivedCard: PackCardReveal;
  } {
    this.init();
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
    }

    const nextRarityMap: Partial<Record<CardRarity, CardRarity>> = {
      N: 'R',
      R: 'SR',
      SR: 'UR',
    };
    const nextRarity = nextRarityMap[fromRarity];
    if (!nextRarity) {
      throw new Error('Las cartas UR ya son la rareza máxima y no se pueden canjear.');
    }

    if (!Array.isArray(selectedCardCodes) || selectedCardCodes.length !== 5) {
      throw new Error('Debes seleccionar exactamente 5 cartas para el canje.');
    }

    const spendByCanonical = new Map<number, number>();
    for (const rawCode of selectedCardCodes) {
      const code = Number(rawCode);
      if (!Number.isInteger(code) || code <= 0) {
        throw new Error('Una o más cartas seleccionadas son inválidas.');
      }
      const canonical = cardDatabase.resolveCanonicalCode(code);
      const cardRarity = this.getCardRarity(canonical);
      if (cardRarity !== fromRarity) {
        throw new Error(`Todas las cartas deben ser de rareza ${fromRarity}.`);
      }
      spendByCanonical.set(canonical, (spendByCanonical.get(canonical) ?? 0) + 1);
    }

    const maxInDeckMap = this.computeMaxInDeckByCanonical(userId);
    platformDb.exchangeChampionCards(userId, spendByCanonical, maxInDeckMap);

    const pool = this.goatPoolByRarity[nextRarity];
    if (!pool || pool.length === 0) {
      throw new Error(`No hay cartas disponibles para la rareza ${nextRarity}.`);
    }
    const pulledCode = pool[crypto.randomInt(pool.length)];
    const pulledCanonical = cardDatabase.resolveCanonicalCode(pulledCode);
    const countsMap = platformDb.addChampionCards(userId, [
      { cardCode: pulledCode, canonicalCode: pulledCanonical, addCount: 1 },
    ]);
    const tracked = countsMap.get(pulledCanonical) ?? { prevCount: 0, newCount: 1 };
    const rec = cardDatabase.getCard(pulledCode)!;
    const limit = formatRegistry.getCardLimit('goat', rec.id);

    return {
      status: this.getStatus(userId, now),
      collection: this.getCollection(userId),
      receivedCard: {
        slot: 1,
        card: cardDatabase.toSummary(rec, limit),
        rarity: nextRarity,
        isNew: tracked.prevCount === 0,
        ownedAfter: tracked.newCount,
      },
    };
  }

  getCollection(userId: number): ChampionCollectionItem[] {
    this.init();
    const raw = platformDb.getChampionCollectionRaw(userId);
    const maxInDeckMap = this.computeMaxInDeckByCanonical(userId);

    const items: ChampionCollectionItem[] = [];
    for (const entry of raw) {
      if (entry.count <= 0) continue;
      const goatCode = formatRegistry.normalizeCardCodeForFormat('goat', entry.cardCode);
      const rec = cardDatabase.getCard(goatCode) ?? cardDatabase.getCard(entry.cardCode);
      if (!rec || (rec.type & CARD_TYPE.TOKEN) !== 0) continue;

      const goatLimit = formatRegistry.getCardLimit('goat', rec.id);
      const effectiveLimit = Math.min(goatLimit, entry.count);
      const inDeckCount = maxInDeckMap.get(entry.canonicalCode) ?? 0;
      const destroyableCount = Math.max(0, entry.count - inDeckCount);

      items.push({
        card: cardDatabase.toSummary(rec, goatLimit),
        canonicalCode: entry.canonicalCode,
        rarity: this.getCardRarity(rec.id),
        ownedCount: entry.count,
        effectiveLimit,
        inDeckCount,
        destroyableCount,
        obtainedAt: entry.obtainedAt,
      });
    }

    items.sort((a, b) => a.card.name.localeCompare(b.card.name));
    return items;
  }

  validateChampionDeck(
    userId: number,
    deck: { main: number[]; extra: number[]; side: number[] }
  ): DeckValidationResult {
    this.init();
    const profile = platformDb.getChampionProfile(userId);
    if (!profile) {
      return {
        valid: false,
        errors: ['Debes iniciar primero en Camino del Campeón y elegir un mazo inicial.'],
        normalizedDeck: { main: [], extra: [], side: [] },
      };
    }

    const fmt = formatRegistry.getFormat('goat');
    const errors: string[] = [];
    const main: number[] = [];
    const extra: number[] = [];
    const side: number[] = [];

    for (const rawCode of deck.main) {
      const code = formatRegistry.normalizeCardCodeForFormat('goat', rawCode);
      const card = cardDatabase.getCard(code);
      if (!card) {
        errors.push(`Carta desconocida: ${rawCode}`);
        continue;
      }
      if (formatRegistry.isExtraDeckCard(card.type)) extra.push(code);
      else main.push(code);
    }

    for (const rawCode of deck.extra) {
      const code = formatRegistry.normalizeCardCodeForFormat('goat', rawCode);
      const card = cardDatabase.getCard(code);
      if (!card) {
        errors.push(`Carta Extra desconocida: ${rawCode}`);
        continue;
      }
      extra.push(code);
    }

    for (const rawCode of deck.side) {
      const code = formatRegistry.normalizeCardCodeForFormat('goat', rawCode);
      const card = cardDatabase.getCard(code);
      if (!card) {
        errors.push(`Carta Side desconocida: ${rawCode}`);
        continue;
      }
      side.push(code);
    }

    if (main.length < fmt.mainDeckMin || main.length > fmt.mainDeckMax) {
      errors.push(`Main Deck debe tener entre ${fmt.mainDeckMin} y ${fmt.mainDeckMax} cartas (actual: ${main.length}).`);
    }
    if (extra.length > fmt.extraDeckMax) {
      errors.push(`Fusion Deck excede el máximo de ${fmt.extraDeckMax} cartas (actual: ${extra.length}).`);
    }
    if (side.length > fmt.sideDeckMax) {
      errors.push(`Side Deck excede el máximo de ${fmt.sideDeckMax} cartas (actual: ${side.length}).`);
    }

    for (const code of extra) {
      const card = cardDatabase.getCard(code);
      if (card && !formatRegistry.isExtraDeckCard(card.type)) {
        errors.push(`${card.name} no pertenece al Fusion Deck.`);
      }
    }

    const ownedMap = new Map<number, number>();
    for (const item of platformDb.getChampionCollectionRaw(userId)) {
      ownedMap.set(item.canonicalCode, item.count);
    }

    const countsByCanonical = new Map<number, { count: number; sampleCode: number }>();
    for (const code of [...main, ...extra, ...side]) {
      const card = cardDatabase.getCard(code);
      if (!card) continue;
      if ((card.type & CARD_TYPE.TOKEN) !== 0) {
        errors.push(`No se permiten Tokens en el mazo (${card.name}).`);
        continue;
      }
      if ((card.type & fmt.forbiddenCardTypesMask) !== 0) {
        errors.push(`"${card.name}" no existe en formato GOAT.`);
        continue;
      }
      const canonical = cardDatabase.resolveCanonicalCode(card.id);
      const entry = countsByCanonical.get(canonical) ?? { count: 0, sampleCode: code };
      entry.count += 1;
      countsByCanonical.set(canonical, entry);
    }

    for (const [canonical, { count, sampleCode }] of countsByCanonical) {
      const card = cardDatabase.getCard(sampleCode)!;
      const owned = ownedMap.get(canonical) ?? 0;
      if (owned === 0) {
        errors.push(`No has desbloqueado "${card.name}" en Camino del Campeón.`);
        continue;
      }
      if (count > owned) {
        errors.push(`Solo posees ${owned} copia(s) de "${card.name}" en tu colección (intentas usar ${count}).`);
        continue;
      }

      const allowedLimit = formatRegistry.getCardLimit('goat', sampleCode);
      if (allowedLimit === 0) {
        errors.push(`"${card.name}" está prohibida en la banlist 2005.04 (GOAT).`);
      } else if (count > allowedLimit) {
        errors.push(`"${card.name}" supera el límite de ${allowedLimit} copia(s) permitidas en 2005.04 (usas ${count}).`);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      normalizedDeck: { main, extra, side },
    };
  }
}

export const championService = new ChampionService();
