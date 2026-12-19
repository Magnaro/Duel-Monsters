import fs from 'node:fs';
import path from 'node:path';
import {
  CARD_TYPE,
  DUEL_MODE_GOAT,
  DUEL_MODE_MR2,
  DUEL_MODE_MR5,
  DUEL_MODE_RUSH,
  DUEL_MODE_SPEED,
  type CardSummary,
  type DeckValidationResult,
  type FormatId,
  type FormatInfo,
} from '@yugi/shared';
import { LFLISTS_DIR } from '../config/paths.js';
import { CardDatabase, cardDatabase } from './cardDatabase.js';

export interface ParsedBanlist {
  name: string;
  whitelist: boolean;
  limits: Map<number, number>; // cardId -> 0 | 1 | 2 | 3
  aliasToEntryId: Map<number, number>; // official Konami code -> format-specific code (e.g. GOAT 504700xxx)
}

export interface FormatDefinition extends FormatInfo {
  duelFlags: bigint;
  forbiddenCardTypesMask: number;
  banlist: ParsedBanlist;
}

export class FormatRegistry {
  private formats = new Map<FormatId, FormatDefinition>();
  private initialized = false;

  init(db: CardDatabase = cardDatabase, lflistDir: string = LFLISTS_DIR): void {
    if (this.initialized) return;

    const goatBanlist = this.parseFirstBanlist(path.join(lflistDir, 'GOAT.lflist.conf'), db);
    const tcgBanlist = this.parseFirstBanlist(path.join(lflistDir, '0TCG.lflist.conf'), db);
    const ocgBanlist = this.parseFirstBanlist(path.join(lflistDir, 'OCG.lflist.conf'), db);
    const tradBanlist = this.parseFirstBanlist(path.join(lflistDir, 'Traditional.lflist.conf'), db);
    const speedBanlist = this.parseFirstBanlist(path.join(lflistDir, 'Speed.lflist.conf'), db);
    const rushBanlist = this.parseFirstBanlist(path.join(lflistDir, 'Rush.lflist.conf'), db);

    const defs: FormatDefinition[] = [
      {
        id: 'goat',
        name: 'GOAT (2005.04)',
        descriptionEs: 'Formato clásico Abril 2005 con prioridad de ignición, erratas originales y reglas MR1/GOAT.',
        descriptionEn: 'Classic April 2005 Goat Format with ignition priority, pre-errata cards, and GOAT rules.',
        startingLP: 8000,
        startingDrawCount: 5,
        drawCountPerTurn: 1,
        mainDeckMin: 40,
        mainDeckMax: 80, // Classic 2005 allowed >60, usually 40-60
        extraDeckMax: 30, // Classic Fusion Deck had no 15-card cap in 2005
        sideDeckMax: 15,
        hasExtraMonsterZones: false,
        hasPendulumZones: false,
        columns: 5,
        banlistName: goatBanlist.name,
        duelFlags: DUEL_MODE_GOAT,
        forbiddenCardTypesMask: CARD_TYPE.SYNCHRO | CARD_TYPE.XYZ | CARD_TYPE.PENDULUM | CARD_TYPE.LINK,
        banlist: goatBanlist,
      },
      {
        id: 'tcg',
        name: 'TCG Estándar (MR5)',
        descriptionEs: 'Formato avanzado actual TCG bajo Master Rule 5.',
        descriptionEn: 'Current Advanced TCG format under Master Rule 5.',
        startingLP: 8000,
        startingDrawCount: 5,
        drawCountPerTurn: 1,
        mainDeckMin: 40,
        mainDeckMax: 60,
        extraDeckMax: 15,
        sideDeckMax: 15,
        hasExtraMonsterZones: true,
        hasPendulumZones: true,
        columns: 5,
        banlistName: tcgBanlist.name,
        duelFlags: DUEL_MODE_MR5,
        forbiddenCardTypesMask: 0,
        banlist: tcgBanlist,
      },
      {
        id: 'ocg',
        name: 'OCG Estándar (MR5)',
        descriptionEs: 'Formato avanzado actual OCG bajo Master Rule 5.',
        descriptionEn: 'Current Advanced OCG format under Master Rule 5.',
        startingLP: 8000,
        startingDrawCount: 5,
        drawCountPerTurn: 1,
        mainDeckMin: 40,
        mainDeckMax: 60,
        extraDeckMax: 15,
        sideDeckMax: 15,
        hasExtraMonsterZones: true,
        hasPendulumZones: true,
        columns: 5,
        banlistName: ocgBanlist.name,
        duelFlags: DUEL_MODE_MR5,
        forbiddenCardTypesMask: 0,
        banlist: ocgBanlist,
      },
      {
        id: 'traditional',
        name: 'Tradicional (MR5)',
        descriptionEs: 'Todas las cartas prohibidas pasan a estar limitadas a 1 copia.',
        descriptionEn: 'All Forbidden cards become Limited to 1 copy.',
        startingLP: 8000,
        startingDrawCount: 5,
        drawCountPerTurn: 1,
        mainDeckMin: 40,
        mainDeckMax: 60,
        extraDeckMax: 15,
        sideDeckMax: 15,
        hasExtraMonsterZones: true,
        hasPendulumZones: true,
        columns: 5,
        banlistName: tradBanlist.name,
        duelFlags: DUEL_MODE_MR5,
        forbiddenCardTypesMask: 0,
        banlist: tradBanlist,
      },
      {
        id: 'edison',
        name: 'Clásico Sincronía (MR2 / 2010)',
        descriptionEs: 'Reglas Master Rule 2 (robo en turno 1, 2 campos activos posibles, sin Xyz/Péndulo/Link).',
        descriptionEn: 'Master Rule 2 ruleset (turn 1 draw, separate field spells, pre-Xyz/Pendulum/Link).',
        startingLP: 8000,
        startingDrawCount: 5,
        drawCountPerTurn: 1,
        mainDeckMin: 40,
        mainDeckMax: 60,
        extraDeckMax: 15,
        sideDeckMax: 15,
        hasExtraMonsterZones: false,
        hasPendulumZones: false,
        columns: 5,
        banlistName: 'MR2 Open Pool',
        duelFlags: DUEL_MODE_MR2,
        forbiddenCardTypesMask: CARD_TYPE.XYZ | CARD_TYPE.PENDULUM | CARD_TYPE.LINK,
        banlist: { name: 'MR2 Open Pool', whitelist: false, limits: new Map(), aliasToEntryId: new Map() },
      },
      {
        id: 'speed',
        name: 'Speed Duel',
        descriptionEs: 'Tablero de 3 columnas, 4000 LP, mano inicial de 4 cartas y sin Main Phase 2.',
        descriptionEn: '3-column field, 4000 LP, 4-card starting hand, and no Main Phase 2.',
        startingLP: 4000,
        startingDrawCount: 4,
        drawCountPerTurn: 1,
        mainDeckMin: 20,
        mainDeckMax: 30,
        extraDeckMax: 8,
        sideDeckMax: 8,
        hasExtraMonsterZones: false,
        hasPendulumZones: false,
        columns: 3,
        banlistName: speedBanlist.name,
        duelFlags: DUEL_MODE_SPEED,
        forbiddenCardTypesMask: CARD_TYPE.PENDULUM | CARD_TYPE.LINK,
        banlist: speedBanlist,
      },
      {
        id: 'rush',
        name: 'Rush Duel',
        descriptionEs: 'Invocaciones Normales ilimitadas y robo hasta tener 5 cartas cada turno.',
        descriptionEn: 'Unlimited Normal Summons and draw up to 5 cards every turn.',
        startingLP: 8000,
        startingDrawCount: 4,
        drawCountPerTurn: 1,
        mainDeckMin: 40,
        mainDeckMax: 60,
        extraDeckMax: 15,
        sideDeckMax: 15,
        hasExtraMonsterZones: false,
        hasPendulumZones: false,
        columns: 3,
        banlistName: rushBanlist.name,
        duelFlags: DUEL_MODE_RUSH,
        forbiddenCardTypesMask: 0,
        banlist: rushBanlist,
      },
    ];

    for (const def of defs) {
      this.formats.set(def.id, def);
    }
    this.initialized = true;
  }

  private parseFirstBanlist(filePath: string, db: CardDatabase): ParsedBanlist {
    if (!fs.existsSync(filePath)) {
      return { name: path.basename(filePath), whitelist: false, limits: new Map(), aliasToEntryId: new Map() };
    }
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    let name = path.basename(filePath, '.lflist.conf');
    let whitelist = false;
    let started = false;
    const limits = new Map<number, number>();
    const aliasToEntryId = new Map<number, number>();

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('!')) {
        if (started) break; // Only parse the first (latest) section in the file
        name = line.slice(1).trim();
        started = true;
        continue;
      }
      if (!started) started = true;
      if (line.startsWith('$whitelist')) {
        whitelist = true;
        continue;
      }
      const match = /^(\d+)\s+(-?\d+)/.exec(line);
      if (match) {
        const code = Number(match[1]);
        const limit = Math.max(0, Math.min(3, Number(match[2])));
        limits.set(code, limit);

        const card = db.getCard(code);
        if (card && card.alias > 0 && code >= 100_000_000) {
          aliasToEntryId.set(card.alias, code);
        }
      }
    }

    // Always allow the 3 classic Egyptian God cards across formats (including whitelist banlists like GOAT).
    const egyptianGodIds = [10000000, 10000010, 10000020];
    for (const godId of egyptianGodIds) {
      if (db.getCard(godId)) {
        limits.set(godId, 3);
      }
    }

    return { name, whitelist, limits, aliasToEntryId };
  }

  getFormat(id: FormatId): FormatDefinition {
    const fmt = this.formats.get(id);
    if (!fmt) throw new Error(`Unknown format: ${id}`);
    return fmt;
  }

  listFormats(): FormatInfo[] {
    return Array.from(this.formats.values()).map(({ duelFlags: _df, forbiddenCardTypesMask: _fm, banlist: _bl, ...info }) => info);
  }

  getCardLimit(formatId: FormatId, code: number, db: CardDatabase = cardDatabase): number {
    const fmt = this.getFormat(formatId);
    const mappedCode = this.normalizeCardCodeForFormat(formatId, code, db);
    const card = db.getCard(mappedCode);
    if (!card) return 0;
    if ((card.type & fmt.forbiddenCardTypesMask) !== 0) return 0;

    if (fmt.banlist.limits.has(mappedCode)) {
      return fmt.banlist.limits.get(mappedCode)!;
    }
    if (card.alias > 0 && fmt.banlist.limits.has(card.alias)) {
      return fmt.banlist.limits.get(card.alias)!;
    }
    return fmt.banlist.whitelist ? 0 : 3;
  }

  normalizeCardCodeForFormat(formatId: FormatId, code: number, db: CardDatabase = cardDatabase): number {
    const fmt = this.getFormat(formatId);
    const direct = fmt.banlist.aliasToEntryId.get(code);
    if (direct !== undefined) return direct;
    const card = db.getCard(code);
    if (card && card.alias > 0) {
      return fmt.banlist.aliasToEntryId.get(card.alias) ?? code;
    }
    return code;
  }

  isExtraDeckCard(type: number): boolean {
    return (type & (CARD_TYPE.FUSION | CARD_TYPE.SYNCHRO | CARD_TYPE.XYZ | CARD_TYPE.LINK)) !== 0;
  }

  validateAndNormalizeDeck(
    formatId: FormatId,
    deck: { main: number[]; extra: number[]; side: number[] },
    db: CardDatabase = cardDatabase
  ): DeckValidationResult {
    const fmt = this.getFormat(formatId);
    const errors: string[] = [];

    const main: number[] = [];
    const extra: number[] = [];

    // Normalize codes (e.g. map official Sangan 26202165 -> GOAT Sangan 504700178) and auto-route Extra Deck cards if placed in main
    for (const rawCode of deck.main) {
      const code = this.normalizeCardCodeForFormat(formatId, rawCode);
      const card = db.getCard(code);
      if (!card) {
        errors.push(`Carta desconocida: ${rawCode}`);
        continue;
      }
      if (this.isExtraDeckCard(card.type)) {
        extra.push(code);
      } else {
        main.push(code);
      }
    }

    for (const rawCode of deck.extra) {
      const code = this.normalizeCardCodeForFormat(formatId, rawCode);
      const card = db.getCard(code);
      if (!card) {
        errors.push(`Carta Extra desconocida: ${rawCode}`);
        continue;
      }
      extra.push(code);
    }

    const side: number[] = [];
    for (const rawCode of deck.side) {
      const code = this.normalizeCardCodeForFormat(formatId, rawCode);
      const card = db.getCard(code);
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
      errors.push(`Extra Deck excede el máximo de ${fmt.extraDeckMax} cartas (actual: ${extra.length}).`);
    }
    if (side.length > fmt.sideDeckMax) {
      errors.push(`Side Deck excede el máximo de ${fmt.sideDeckMax} cartas (actual: ${side.length}).`);
    }

    for (const code of extra) {
      const card = db.getCard(code);
      if (card && !this.isExtraDeckCard(card.type)) {
        errors.push(`${card.name} no pertenece al Extra Deck.`);
      }
    }

    // Count copies across Main + Extra + Side grouped by canonical Konami passcode/alias
    const countsByCanonical = new Map<number, { count: number; sampleCode: number }>();
    for (const code of [...main, ...extra, ...side]) {
      const card = db.getCard(code);
      if (!card) continue;
      if ((card.type & CARD_TYPE.TOKEN) !== 0) {
        errors.push(`No se permiten Tokens en el mazo (${card.name}).`);
        continue;
      }
      const canonical = card.alias > 0 ? card.alias : card.id;
      const entry = countsByCanonical.get(canonical) ?? { count: 0, sampleCode: code };
      entry.count += 1;
      countsByCanonical.set(canonical, entry);
    }

    for (const [, { count, sampleCode }] of countsByCanonical) {
      const card = db.getCard(sampleCode)!;
      const allowed = this.getCardLimit(formatId, sampleCode, db);
      if (allowed === 0) {
        errors.push(`"${card.name}" no está permitida en ${fmt.name}.`);
      } else if (count > allowed) {
        errors.push(`"${card.name}" supera el límite de ${allowed} copia(s) en ${fmt.name} (tienes ${count}).`);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      normalizedDeck: { main, extra, side },
    };
  }

  searchCards(
    params: {
      query?: string;
      format?: FormatId;
      typeMask?: number;
      attribute?: number;
      level?: number;
      limit?: number;
      offset?: number;
    },
    db: CardDatabase = cardDatabase
  ): { total: number; cards: CardSummary[] } {
    const q = (params.query ?? '').trim().toLowerCase();
    const formatId = params.format;
    const fmt = formatId ? this.getFormat(formatId) : undefined;
    const maxResults = Math.min(params.limit ?? 60, 120);
    const offset = Math.max(0, params.offset ?? 0);

    const seenCanonical = new Set<number>();
    const matched: CardSummary[] = [];

    // When searching for a whitelist format like GOAT, iterate directly over legal whitelist entries for instant & exact results!
    if (fmt && fmt.banlist.whitelist) {
      for (const [code, banLimit] of fmt.banlist.limits.entries()) {
        if (banLimit <= 0 && !q) continue; // Hide forbidden unless explicitly searching
        const card = db.getCard(code);
        if (!card || (card.type & CARD_TYPE.TOKEN) !== 0) continue;
        const canonical = card.alias > 0 ? card.alias : card.id;
        if (seenCanonical.has(canonical)) continue;

        if (q && !card.nameLower.includes(q) && !card.descLower.includes(q) && String(card.visualId) !== q) continue;
        if (params.typeMask && (card.type & params.typeMask) === 0) continue;
        if (params.attribute && card.attribute !== params.attribute) continue;
        if (params.level && card.level !== params.level) continue;

        seenCanonical.add(canonical);
        matched.push(db.toSummary(card, banLimit));
      }
    } else {
      for (const card of db.getAllCards()) {
        // Avoid showing GOAT/Unofficial duplicates when browsing general formats
        if (card.id >= 100_000_000 && fmt?.id !== 'rush' && fmt?.id !== 'speed') continue;
        if (fmt?.id === 'rush' && (card.ot & 0x200) === 0 && card.id < 160_000_000) continue;
        if (fmt && (card.type & fmt.forbiddenCardTypesMask) !== 0) continue;

        const canonical = card.alias > 0 ? card.alias : card.id;
        if (seenCanonical.has(canonical)) continue;

        if (q && !card.nameLower.includes(q) && !card.descLower.includes(q) && String(card.id) !== q) continue;
        if (params.typeMask && (card.type & params.typeMask) === 0) continue;
        if (params.attribute && card.attribute !== params.attribute) continue;
        if (params.level && card.level !== params.level) continue;

        const cardLimit = fmt ? this.getCardLimit(fmt.id, card.id, db) : 3;
        seenCanonical.add(canonical);
        matched.push(db.toSummary(card, cardLimit));
      }
    }

    matched.sort((a, b) => a.name.localeCompare(b.name));
    return {
      total: matched.length,
      cards: matched.slice(offset, offset + maxResults),
    };
  }
}

export function parseYdkContent(ydk: string): { main: number[]; extra: number[]; side: number[] } {
  const main: number[] = [];
  const extra: number[] = [];
  const side: number[] = [];
  let section: 'main' | 'extra' | 'side' = 'main';

  for (const raw of ydk.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#main')) {
      section = 'main';
      continue;
    }
    if (line.startsWith('#extra')) {
      section = 'extra';
      continue;
    }
    if (line.startsWith('!side') || line.startsWith('#side')) {
      section = 'side';
      continue;
    }
    if (line.startsWith('#') || line.startsWith('!')) continue;
    const code = Number(line);
    if (Number.isInteger(code) && code > 0) {
      if (section === 'main') main.push(code);
      else if (section === 'extra') extra.push(code);
      else side.push(code);
    }
  }
  return { main, extra, side };
}

export function serializeToYdk(deck: { name?: string; main: number[]; extra: number[]; side: number[] }): string {
  return [
    `#created by Yugi Duel Platform${deck.name ? ` - ${deck.name}` : ''}`,
    '#main',
    ...deck.main.map(String),
    '#extra',
    ...deck.extra.map(String),
    '!side',
    ...deck.side.map(String),
    '',
  ].join('\n');
}

export const formatRegistry = new FormatRegistry();
