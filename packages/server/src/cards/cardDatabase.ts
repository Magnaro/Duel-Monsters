import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CARD_TYPE, type CardSummary } from '@yugi/shared';
import { BABEL_CDB_DIR, CDB_ESP_DIR } from '../config/paths.js';

export interface InternalCardRecord {
  id: number;
  visualId: number;
  ot: number;
  alias: number;
  setcodes: number[]; // non-zero uint16 values
  type: number;
  atk: number;
  def: number; // 0 for Link monsters in OCG_CardData
  rawDef: number; // link_marker when Link monster
  level: number;
  lscale: number;
  rscale: number;
  linkMarker: number;
  race: bigint;
  attribute: number;
  category: bigint;
  name: string;
  nameLower: string;
  desc: string;
  descLower: string;
  strings: string[];
}

export class CardDatabase {
  private cards = new Map<number, InternalCardRecord>();
  private spanishTexts = new Map<number, { name: string; desc: string; strings: string[] }>();
  private systemStrings = new Map<number, string>();
  private allOfficialCards: InternalCardRecord[] = [];
  private initialized = false;

  init(cdbDir: string = BABEL_CDB_DIR): void {
    if (this.initialized) return;

    const files = fs
      .readdirSync(cdbDir)
      .filter((f) => f.endsWith('.cdb'))
      .sort((a, b) => {
        // Load official cards.cdb first, then release/prerelease/rush/unofficial/goat
        if (a === 'cards.cdb') return -1;
        if (b === 'cards.cdb') return 1;
        return a.localeCompare(b);
      });

    for (const file of files) {
      const fullPath = path.join(cdbDir, file);
      this.loadCdbFile(fullPath);
    }

    this.allOfficialCards = Array.from(this.cards.values()).filter(
      (c) => (c.type & CARD_TYPE.TOKEN) === 0
    );

    if (fs.existsSync(CDB_ESP_DIR)) {
      const espFiles = fs.readdirSync(CDB_ESP_DIR).filter((f) => f.endsWith('.cdb'));
      for (const file of espFiles) {
        this.loadSpanishTextsFile(path.join(CDB_ESP_DIR, file));
      }
      const stringsConfPath = path.join(CDB_ESP_DIR, 'strings.conf');
      if (fs.existsSync(stringsConfPath)) {
        this.loadStringsConf(stringsConfPath);
      }
      console.log(
        `[CardDatabase] Loaded ${this.spanishTexts.size} Spanish card texts (${this.systemStrings.size} system strings) from CDBEsp.`
      );
    }

    this.initialized = true;
    console.log(`[CardDatabase] Loaded ${this.cards.size} cards from ${files.length} CDB files.`);
  }

  private loadStringsConf(filePath: string): void {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const match = rawLine.match(/^!system\s+(0x[0-9a-f]+|\d+)\s+(.+)$/i);
      if (!match) continue;
      const id = match[1].startsWith('0x') ? Number.parseInt(match[1], 16) : Number.parseInt(match[1], 10);
      const text = match[2].trim();
      if (Number.isFinite(id) && text && !this.systemStrings.has(id)) {
        this.systemStrings.set(id, text);
      }
    }
  }

  private loadSpanishTextsFile(filePath: string): void {
    const db = new DatabaseSync(filePath, { open: true, readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT id, name, desc,
            str1, str2, str3, str4, str5, str6, str7, str8,
            str9, str10, str11, str12, str13, str14, str15, str16
           FROM texts`
        )
        .all() as Array<Record<string, string | number | null>>;
      for (const r of rows) {
        const id = Number(r.id);
        const name = String(r.name ?? '');
        if (!this.spanishTexts.has(id) && name) {
          const strings: string[] = [];
          for (let i = 1; i <= 16; i++) {
            strings.push(String(r[`str${i}`] ?? ''));
          }
          this.spanishTexts.set(id, { name, desc: String(r.desc ?? ''), strings });
        }
      }
    } finally {
      db.close();
    }
  }

  getSpanishText(code: number): { name: string; desc: string; strings: string[] } | undefined {
    const direct = this.spanishTexts.get(code);
    if (direct) return direct;
    const visualId = this.resolveVisualId(code);
    if (visualId && visualId !== code) {
      return this.spanishTexts.get(visualId);
    }
    return undefined;
  }

  private loadCdbFile(filePath: string): void {
    const db = new DatabaseSync(filePath, { open: true, readOnly: true });
    try {
      const stmt = db.prepare(`
        SELECT
          d.id, d.ot, d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute, d.category,
          t.name, t.desc,
          t.str1, t.str2, t.str3, t.str4, t.str5, t.str6, t.str7, t.str8,
          t.str9, t.str10, t.str11, t.str12, t.str13, t.str14, t.str15, t.str16
        FROM datas d
        JOIN texts t ON d.id = t.id
      `);
      stmt.setReadBigInts(true);
      const rows = stmt.all() as Array<Record<string, bigint | string | null>>;

      for (const r of rows) {
        const id = Number(r.id);
        const alias = Number(r.alias ?? 0n);
        const type = Number(r.type ?? 0n);
        const rawLevel = Number(r.level ?? 0n);
        const level = rawLevel & 0xffff;
        const lscale = (rawLevel >>> 24) & 0xff;
        const rscale = (rawLevel >>> 16) & 0xff;
        const rawAtk = Number(r.atk ?? 0n);
        const rawDef = Number(r.def ?? 0n);
        const isLink = (type & CARD_TYPE.LINK) !== 0;

        const scBig = BigInt(r.setcode ?? 0n);
        const setcodes: number[] = [];
        for (let shift = 0n; shift < 64n; shift += 16n) {
          const part = Number((scBig >> shift) & 0xffffn);
          if (part !== 0) setcodes.push(part);
        }

        const strings: string[] = [];
        for (let i = 1; i <= 16; i++) {
          strings.push(String(r[`str${i}`] ?? ''));
        }

        const name = String(r.name ?? '');
        const desc = String(r.desc ?? '');
        // Map custom GOAT/Pre-Errata/Prerelease passcodes (>= 100_000_000 or "(Pre-Errata)") to official Konami alias for YGOPRODeck images
        const visualId = alias > 0 && (id >= 100_000_000 || name.toLowerCase().includes('(pre-errata)')) ? alias : id;

        const record: InternalCardRecord = {
          id,
          visualId,
          ot: Number(r.ot ?? 0n),
          alias,
          setcodes,
          type,
          atk: rawAtk,
          def: isLink ? 0 : rawDef,
          rawDef,
          level,
          lscale,
          rscale,
          linkMarker: isLink ? rawDef : 0,
          race: BigInt(r.race ?? 0n) >= 0n ? BigInt(r.race ?? 0n) : BigInt.asUintN(64, BigInt(r.race ?? 0n)),
          attribute: Number(r.attribute ?? 0n),
          category: BigInt.asUintN(64, BigInt(r.category ?? 0n)),
          name,
          nameLower: name.toLowerCase(),
          desc,
          descLower: desc.toLowerCase(),
          strings,
        };

        // Keep official cards.cdb entry if duplicate exists unless current wasn't loaded
        if (!this.cards.has(id)) {
          this.cards.set(id, record);
        }
      }
    } finally {
      db.close();
    }
  }

  getCard(code: number): InternalCardRecord | undefined {
    return this.cards.get(code);
  }

  resolveVisualId(code: number): number {
    if (!code) return 0;
    const card = this.cards.get(code);
    return card ? card.visualId : code;
  }

  resolveCanonicalCode(code: number): number {
    const card = this.cards.get(code);
    if (!card) return code;
    if (card.alias > 0) return card.alias;
    return card.id;
  }

  resolveEffectHint(descCode: number | bigint): string | undefined {
    const big = typeof descCode === 'bigint' ? descCode : BigInt(Math.trunc(descCode || 0));
    if (big <= 0n) return undefined;

    if (big < 10000n) {
      const sys = this.systemStrings.get(Number(big));
      if (sys) return sys;
    }

    const cardCode = Number(big >> 4n);
    const strIdx = Number(big & 0xfn);
    if (cardCode > 0) {
      const esText = this.getSpanishText(cardCode);
      if (esText?.strings[strIdx]) {
        return esText.strings[strIdx];
      }
      const card = this.cards.get(cardCode);
      if (card && card.strings[strIdx]) {
        return card.strings[strIdx];
      }
      // Fallback for pre-errata/alias cards that share str1..str16 with canonical alias
      if (card && card.alias > 0) {
        const esAlias = this.getSpanishText(card.alias);
        if (esAlias?.strings[strIdx]) return esAlias.strings[strIdx];
        const aliasCard = this.cards.get(card.alias);
        if (aliasCard && aliasCard.strings[strIdx]) return aliasCard.strings[strIdx];
      }
    }
    return this.systemStrings.get(Number(big));
  }

  toSummary(card: InternalCardRecord, limit?: number): CardSummary {
    return {
      id: card.id,
      visualId: card.visualId,
      alias: card.alias,
      name: card.name,
      desc: card.desc,
      type: card.type,
      atk: card.atk,
      def: card.rawDef,
      level: card.level,
      race: Number(card.race & 0xffffffffn),
      attribute: card.attribute,
      lscale: card.lscale,
      rscale: card.rscale,
      linkMarker: card.linkMarker,
      ot: card.ot,
      limit,
    };
  }

  getAllCards(): InternalCardRecord[] {
    return this.allOfficialCards;
  }
}

export const cardDatabase = new CardDatabase();
