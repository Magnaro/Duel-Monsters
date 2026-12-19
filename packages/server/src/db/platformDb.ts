import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AuthUser, DeckData, FormatId, GameMode } from '@yugi/shared';
import { PLATFORM_DB_PATH } from '../config/paths.js';
import { formatRegistry } from '../cards/formatRegistry.js';

// Classic competitive April 2005 Goat Control starter deck (auto-normalized to GOAT IDs!)
export const STARTER_GOAT_DECK_RAW = {
  name: 'Goat Control Clásico (2005)',
  format: 'goat' as FormatId,
  main: [
    72989439, // Black Luster Soldier - Envoy of the Beginning
    51351302, // Airknight Parshath
    77585513, // Jinzo
    71413901, // Breaker the Magical Warrior
    33184167, // Tribe-Infecting Virus
    8131171,  // Sinister Serpent
    26202165, // Sangan
    7572887,  // D.D. Warrior Lady
    31560081, // Magician of Faith
    31560081, // Magician of Faith
    87621407, // Dekoichi the Battlechanted Locomotive
    87621407, // Dekoichi the Battlechanted Locomotive
    34853266, // Tsukuyomi
    34853266, // Tsukuyomi
    95956346, // Shining Angel
    95956346, // Shining Angel
    74131780, // Exiled Force
    2851070,  // Reflect Bounder
    55144522, // Pot of Greed
    79571449, // Graceful Charity
    44763025, // Delinquent Duo
    19613556, // Heavy Storm
    5318639,  // Mystical Space Typhoon
    45986603, // Snatch Steal
    70828912, // Premature Burial
    72302403, // Swords of Revealing Light
    73915051, // Scapegoat
    73915051, // Scapegoat
    73915051, // Scapegoat
    84257639, // Metamorphosis
    84257639, // Metamorphosis
    14087893, // Book of Moon
    14087893, // Book of Moon
    71044499, // Nobleman of Crossout
    71044499, // Nobleman of Crossout
    44095762, // Mirror Force
    53582587, // Torrential Tribute
    83555666, // Ring of Destruction
    97077563, // Call of the Haunted
    56120475, // Sakuretsu Armor
  ],
  extra: [
    63519819, // Thousand-Eyes Restrict
    63519819, // Thousand-Eyes Restrict
    63519819, // Thousand-Eyes Restrict
    80071763, // Dark Balter the Terrible
    80071763, // Dark Balter the Terrible
    49868263, // Ryu Senshi
    49868263, // Ryu Senshi
    86805855, // Dark Blade the Dragon Knight
    66235877, // Fiend Skull Dragon
    87751584, // Gatling Dragon
    13756293, // King Dragun
  ],
  side: [
    4929256,  // Mobius the Frost Monarch
    4929256,  // Mobius the Frost Monarch
    88240808, // Kycoo the Ghost Destroyer
    88240808, // Kycoo the Ghost Destroyer
    24317029, // Gravekeeper's Spy
    24317029, // Gravekeeper's Spy
    83011277, // Mystic Tomato
    60082869, // Dust Tornado
    60082869, // Dust Tornado
    41420027, // Solemn Judgment
    41420027, // Solemn Judgment
    41420027, // Solemn Judgment
    56120475, // Sakuretsu Armor
    56120475, // Sakuretsu Armor
    36468556, // Ceasefire
  ],
};

export class PlatformDatabase {
  private db!: DatabaseSync;
  private initialized = false;

  init(dbPath: string = PLATFORM_DB_PATH): void {
    if (this.initialized) return;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        nickname TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS decks (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        format TEXT NOT NULL DEFAULT 'goat',
        game_mode TEXT NOT NULL DEFAULT 'standard',
        main_json TEXT NOT NULL,
        extra_json TEXT NOT NULL,
        side_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS champion_profiles (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        starter_deck_id TEXT NOT NULL,
        starter_deck_name TEXT NOT NULL,
        starter_forbidden_json TEXT NOT NULL DEFAULT '[]',
        duel_points INTEGER NOT NULL DEFAULT 1,
        duels_played INTEGER NOT NULL DEFAULT 0,
        reward_packs INTEGER NOT NULL DEFAULT 0,
        last_daily_pack_date TEXT,
        packs_opened INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS champion_cards (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        card_code INTEGER NOT NULL,
        canonical_code INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        obtained_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, canonical_code)
      );

      CREATE TABLE IF NOT EXISTS champion_weekly_wins (
        week_key TEXT NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        wins INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (week_key, user_id)
      );

      CREATE TABLE IF NOT EXISTS champion_weekly_settlements (
        week_key TEXT PRIMARY KEY,
        settled_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    // Backfill game_mode and duel_points columns for pre-existing platform.sqlite files
    const deckCols = this.db.prepare(`PRAGMA table_info(decks)`).all() as Array<{ name: string }>;
    if (!deckCols.some((c) => c.name === 'game_mode')) {
      this.db.exec(`ALTER TABLE decks ADD COLUMN game_mode TEXT NOT NULL DEFAULT 'standard'`);
    }
    const profCols = this.db.prepare(`PRAGMA table_info(champion_profiles)`).all() as Array<{ name: string }>;
    if (!profCols.some((c) => c.name === 'duel_points')) {
      this.db.exec(`ALTER TABLE champion_profiles ADD COLUMN duel_points INTEGER NOT NULL DEFAULT 1`);
    }
    if (!profCols.some((c) => c.name === 'duels_played')) {
      this.db.exec(`ALTER TABLE champion_profiles ADD COLUMN duels_played INTEGER NOT NULL DEFAULT 0`);
    }
    if (!profCols.some((c) => c.name === 'reward_packs')) {
      this.db.exec(`ALTER TABLE champion_profiles ADD COLUMN reward_packs INTEGER NOT NULL DEFAULT 0`);
    }

    this.initialized = true;
  }

  private hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPassword(password: string, stored: string): boolean {
    const [salt, hashHex] = stored.split(':');
    if (!salt || !hashHex) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  registerUser(username: string, password: string, nickname: string): AuthUser {
    this.init();
    const cleanUser = username.trim();
    const cleanNick = nickname.trim();
    if (cleanUser.length < 3 || cleanUser.length > 32) {
      throw new Error('El usuario debe tener entre 3 y 32 caracteres.');
    }
    if (password.length < 4 || password.length > 128) {
      throw new Error('La contraseña debe tener al menos 4 caracteres.');
    }
    if (cleanNick.length < 2 || cleanNick.length > 24) {
      throw new Error('El nick debe tener entre 2 y 24 caracteres.');
    }

    const existing = this.db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
    if (existing) {
      throw new Error('Ese nombre de usuario ya está registrado.');
    }

    const passwordHash = this.hashPassword(password);
    const res = this.db
      .prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?, ?, ?)')
      .run(cleanUser, passwordHash, cleanNick);
    const userId = Number(res.lastInsertRowid);

    // Seed a valid GOAT starter deck so the user can jump straight into GOAT Single or Match Bo3
    try {
      formatRegistry.init();
      const validated = formatRegistry.validateAndNormalizeDeck('goat', {
        main: STARTER_GOAT_DECK_RAW.main,
        extra: STARTER_GOAT_DECK_RAW.extra,
        side: STARTER_GOAT_DECK_RAW.side,
      });
      this.saveDeck(userId, {
        name: STARTER_GOAT_DECK_RAW.name,
        format: 'goat',
        main: validated.normalizedDeck.main,
        extra: validated.normalizedDeck.extra,
        side: validated.normalizedDeck.side,
      });
    } catch {
      // Ignore starter deck seed failure if CDB not loaded in isolated unit tests
    }

    return { id: userId, username: cleanUser, nickname: cleanNick };
  }

  authenticateUser(username: string, password: string): AuthUser {
    this.init();
    const row = this.db
      .prepare('SELECT id, username, password_hash, nickname FROM users WHERE username = ?')
      .get(username.trim()) as { id: number; username: string; password_hash: string; nickname: string } | undefined;

    if (!row || !this.verifyPassword(password, row.password_hash)) {
      throw new Error('Usuario o contraseña incorrectos.');
    }
    return {
      id: Number(row.id),
      username: row.username,
      nickname: row.nickname,
    };
  }

  getUserById(id: number): AuthUser | undefined {
    this.init();
    const row = this.db
      .prepare('SELECT id, username, nickname FROM users WHERE id = ?')
      .get(id) as { id: number; username: string; nickname: string } | undefined;
    if (!row) return undefined;
    return { id: Number(row.id), username: row.username, nickname: row.nickname };
  }

  listDecks(userId: number, gameMode: GameMode = 'standard'): DeckData[] {
    this.init();
    const rows = this.db
      .prepare(
        `SELECT id, name, format, game_mode, main_json, extra_json, side_json, updated_at
         FROM decks
         WHERE user_id = ? AND game_mode = ?
         ORDER BY updated_at DESC`
      )
      .all(userId, gameMode) as Array<{
      id: string;
      name: string;
      format: FormatId;
      game_mode: GameMode;
      main_json: string;
      extra_json: string;
      side_json: string;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      format: r.format,
      gameMode: r.game_mode || 'standard',
      main: JSON.parse(r.main_json) as number[],
      extra: JSON.parse(r.extra_json) as number[],
      side: JSON.parse(r.side_json) as number[],
      updatedAt: r.updated_at,
    }));
  }

  saveDeck(userId: number, deck: DeckData): DeckData {
    this.init();
    const id = deck.id || crypto.randomUUID();
    const gameMode: GameMode = deck.gameMode === 'champion' ? 'champion' : 'standard';
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id FROM decks WHERE id = ? AND user_id = ? AND game_mode = ?')
      .get(id, userId, gameMode);

    if (existing) {
      this.db
        .prepare(
          `UPDATE decks
           SET name = ?, format = ?, main_json = ?, extra_json = ?, side_json = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND game_mode = ?`
        )
        .run(
          deck.name.trim() || 'Mi Mazo',
          deck.format,
          JSON.stringify(deck.main),
          JSON.stringify(deck.extra),
          JSON.stringify(deck.side),
          now,
          id,
          userId,
          gameMode
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO decks (id, user_id, name, format, game_mode, main_json, extra_json, side_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          userId,
          deck.name.trim() || 'Mi Mazo',
          deck.format,
          gameMode,
          JSON.stringify(deck.main),
          JSON.stringify(deck.extra),
          JSON.stringify(deck.side),
          now
        );
    }

    return {
      id,
      name: deck.name.trim() || 'Mi Mazo',
      format: deck.format,
      gameMode,
      main: deck.main,
      extra: deck.extra,
      side: deck.side,
      updatedAt: now,
    };
  }

  deleteDeck(userId: number, deckId: string, gameMode?: GameMode): boolean {
    this.init();
    const res = gameMode
      ? this.db.prepare('DELETE FROM decks WHERE id = ? AND user_id = ? AND game_mode = ?').run(deckId, userId, gameMode)
      : this.db.prepare('DELETE FROM decks WHERE id = ? AND user_id = ?').run(deckId, userId);
    return Number(res.changes) > 0;
  }

  getChampionProfile(userId: number): {
    userId: number;
    starterDeckId: string;
    starterDeckName: string;
    starterForbiddenCanonicals: number[];
    duelPoints: number;
    duelsPlayed: number;
    rewardPacks: number;
    lastDailyPackDate: string | null;
    packsOpened: number;
  } | null {
    this.init();
    const row = this.db
      .prepare(
        `SELECT user_id, starter_deck_id, starter_deck_name, starter_forbidden_json, duel_points, duels_played, reward_packs, last_daily_pack_date, packs_opened
         FROM champion_profiles WHERE user_id = ?`
      )
      .get(userId) as
      | {
          user_id: number;
          starter_deck_id: string;
          starter_deck_name: string;
          starter_forbidden_json: string;
          duel_points: number;
          duels_played: number;
          reward_packs: number;
          last_daily_pack_date: string | null;
          packs_opened: number;
        }
      | undefined;
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      starterDeckId: row.starter_deck_id,
      starterDeckName: row.starter_deck_name,
      starterForbiddenCanonicals: JSON.parse(row.starter_forbidden_json || '[]') as number[],
      duelPoints: Number(row.duel_points ?? 0),
      duelsPlayed: Number(row.duels_played ?? 0),
      rewardPacks: Number(row.reward_packs ?? 0),
      lastDailyPackDate: row.last_daily_pack_date,
      packsOpened: Number(row.packs_opened),
    };
  }

  incrementChampionDuelsPlayed(userId: number): void {
    this.init();
    this.db
      .prepare(`UPDATE champion_profiles SET duels_played = duels_played + 1 WHERE user_id = ?`)
      .run(userId);
  }

  recordChampionWeeklyWin(userId: number, weekKey: string): void {
    this.init();
    this.db
      .prepare(
        `INSERT INTO champion_weekly_wins (week_key, user_id, wins, updated_at)
         VALUES (?, ?, 1, datetime('now'))
         ON CONFLICT(week_key, user_id) DO UPDATE SET
           wins = champion_weekly_wins.wins + 1,
           updated_at = datetime('now')`
      )
      .run(weekKey, userId);
  }

  settleWeeklyRankingIfNeeded(currentWeekKey: string): void {
    this.init();
    const pendingWeeks = this.db
      .prepare(
        `SELECT DISTINCT w.week_key
         FROM champion_weekly_wins w
         LEFT JOIN champion_weekly_settlements s ON s.week_key = w.week_key
         WHERE w.week_key < ? AND s.week_key IS NULL
         ORDER BY w.week_key ASC`
      )
      .all(currentWeekKey) as Array<{ week_key: string }>;

    if (pendingWeeks.length === 0) return;

    const rewardsByRank = [3, 2, 1];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const { week_key: wk } of pendingWeeks) {
        const already = this.db
          .prepare(`SELECT 1 FROM champion_weekly_settlements WHERE week_key = ?`)
          .get(wk);
        if (already) continue;

        const top3 = this.db
          .prepare(
            `SELECT user_id
             FROM champion_weekly_wins
             WHERE week_key = ? AND wins > 0
             ORDER BY wins DESC, updated_at ASC, user_id ASC
             LIMIT 3`
          )
          .all(wk) as Array<{ user_id: number }>;

        top3.forEach((row, idx) => {
          const packs = rewardsByRank[idx] ?? 0;
          if (packs > 0) {
            this.db
              .prepare(`UPDATE champion_profiles SET reward_packs = reward_packs + ? WHERE user_id = ?`)
              .run(packs, row.user_id);
          }
        });

        this.db
          .prepare(`INSERT INTO champion_weekly_settlements (week_key, settled_at) VALUES (?, datetime('now'))`)
          .run(wk);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getChampionWeeklyRanking(
    weekKey: string,
    viewerUserId: number,
    limit = 10
  ): {
    entries: Array<{ rank: number; userId: number; nickname: string; wins: number }>;
    myWins: number;
    myRank: number | null;
  } {
    this.init();
    this.settleWeeklyRankingIfNeeded(weekKey);

    const rows = this.db
      .prepare(
        `SELECT w.user_id, u.nickname, w.wins
         FROM champion_weekly_wins w
         INNER JOIN users u ON u.id = w.user_id
         WHERE w.week_key = ? AND w.wins > 0
         ORDER BY w.wins DESC, w.updated_at ASC, w.user_id ASC`
      )
      .all(weekKey) as Array<{ user_id: number; nickname: string; wins: number }>;

    const entries = rows.slice(0, limit).map((r, idx) => ({
      rank: idx + 1,
      userId: Number(r.user_id),
      nickname: r.nickname,
      wins: Number(r.wins),
    }));

    const viewerIdx = rows.findIndex((r) => Number(r.user_id) === viewerUserId);
    return {
      entries,
      myWins: viewerIdx >= 0 ? Number(rows[viewerIdx].wins) : 0,
      myRank: viewerIdx >= 0 ? viewerIdx + 1 : null,
    };
  }

  consumeChampionRewardPack(userId: number): number {
    this.init();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(`SELECT reward_packs FROM champion_profiles WHERE user_id = ?`)
        .get(userId) as { reward_packs: number } | undefined;
      if (!row || Number(row.reward_packs) < 1) {
        throw new Error('No tienes sobres de premio disponibles.');
      }
      this.db
        .prepare(
          `UPDATE champion_profiles
           SET reward_packs = reward_packs - 1, packs_opened = packs_opened + 1
           WHERE user_id = ?`
        )
        .run(userId);
      const updated = this.db
        .prepare(`SELECT reward_packs FROM champion_profiles WHERE user_id = ?`)
        .get(userId) as { reward_packs: number };
      this.db.exec('COMMIT');
      return Number(updated.reward_packs ?? 0);
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  createChampionProfile(params: {
    userId: number;
    starterDeckId: string;
    starterDeckName: string;
    starterForbiddenCanonicals: number[];
    lastDailyPackDate: string;
    initialDuelPoints?: number;
  }): void {
    this.init();
    this.db
      .prepare(
        `INSERT INTO champion_profiles (user_id, starter_deck_id, starter_deck_name, starter_forbidden_json, duel_points, last_daily_pack_date, packs_opened)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        params.userId,
        params.starterDeckId,
        params.starterDeckName,
        JSON.stringify(params.starterForbiddenCanonicals),
        params.initialDuelPoints ?? 1,
        params.lastDailyPackDate
      );
  }

  adjustChampionDuelPoints(userId: number, delta: number, incrementPacksOpened = false): number {
    this.init();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(`SELECT duel_points FROM champion_profiles WHERE user_id = ?`)
        .get(userId) as { duel_points: number } | undefined;
      if (!row) {
        throw new Error('Primero debes elegir tu mazo inicial en Camino del Campeón.');
      }
      const next = Number(row.duel_points ?? 0) + delta;
      if (next < 0) {
        throw new Error(`No tienes suficientes Puntos de Duelo (tienes ${row.duel_points}, necesitas ${-delta}).`);
      }
      if (incrementPacksOpened) {
        this.db
          .prepare(`UPDATE champion_profiles SET duel_points = ?, packs_opened = packs_opened + 1 WHERE user_id = ?`)
          .run(next, userId);
      } else {
        this.db.prepare(`UPDATE champion_profiles SET duel_points = ? WHERE user_id = ?`).run(next, userId);
      }
      this.db.exec('COMMIT');
      return next;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  destroyChampionCardsForPoints(userId: number, canonicalCode: number, minKeepCount: number, destroyQty: number): {
    remainingCount: number;
    duelPoints: number;
  } {
    this.init();
    if (destroyQty <= 0) {
      throw new Error('Cantidad inválida para destruir.');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cardRow = this.db
        .prepare(`SELECT count FROM champion_cards WHERE user_id = ? AND canonical_code = ?`)
        .get(userId, canonicalCode) as { count: number } | undefined;
      const owned = cardRow ? Number(cardRow.count) : 0;
      const available = Math.max(0, owned - minKeepCount);
      if (owned <= 0 || available < destroyQty) {
        throw new Error(
          minKeepCount > 0
            ? 'No puedes destruir una carta que forma parte de alguno de tus mazos guardados.'
            : 'No tienes copias disponibles de esta carta para destruir.'
        );
      }

      const remaining = owned - destroyQty;
      if (remaining <= 0) {
        this.db
          .prepare(`DELETE FROM champion_cards WHERE user_id = ? AND canonical_code = ?`)
          .run(userId, canonicalCode);
      } else {
        this.db
          .prepare(`UPDATE champion_cards SET count = ? WHERE user_id = ? AND canonical_code = ?`)
          .run(remaining, userId, canonicalCode);
      }

      this.db
        .prepare(`UPDATE champion_profiles SET duel_points = duel_points + ? WHERE user_id = ?`)
        .run(destroyQty, userId);

      const profRow = this.db
        .prepare(`SELECT duel_points FROM champion_profiles WHERE user_id = ?`)
        .get(userId) as { duel_points: number } | undefined;

      this.db.exec('COMMIT');
      return {
        remainingCount: Math.max(0, remaining),
        duelPoints: Number(profRow?.duel_points ?? 0),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  markChampionDailyPackClaimed(userId: number, todayDate: string): void {
    this.init();
    this.db
      .prepare(
        `UPDATE champion_profiles
         SET last_daily_pack_date = ?, packs_opened = packs_opened + 1
         WHERE user_id = ?`
      )
      .run(todayDate, userId);
  }

  getChampionCollectionRaw(
    userId: number
  ): Array<{ cardCode: number; canonicalCode: number; count: number; obtainedAt: string }> {
    this.init();
    const rows = this.db
      .prepare(`SELECT card_code, canonical_code, count, obtained_at FROM champion_cards WHERE user_id = ?`)
      .all(userId) as Array<{ card_code: number; canonical_code: number; count: number; obtained_at: string }>;
    return rows.map((r) => ({
      cardCode: Number(r.card_code),
      canonicalCode: Number(r.canonical_code),
      count: Number(r.count),
      obtainedAt: String(r.obtained_at || ''),
    }));
  }

  exchangeChampionCards(
    userId: number,
    spendByCanonical: Map<number, number>,
    minKeepByCanonical: Map<number, number>
  ): void {
    this.init();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const selectStmt = this.db.prepare(
        `SELECT count FROM champion_cards WHERE user_id = ? AND canonical_code = ?`
      );
      const deleteStmt = this.db.prepare(
        `DELETE FROM champion_cards WHERE user_id = ? AND canonical_code = ?`
      );
      const updateStmt = this.db.prepare(
        `UPDATE champion_cards SET count = ? WHERE user_id = ? AND canonical_code = ?`
      );

      for (const [canonicalCode, spendQty] of spendByCanonical.entries()) {
        if (spendQty <= 0) continue;
        const row = selectStmt.get(userId, canonicalCode) as { count: number } | undefined;
        const owned = row ? Number(row.count) : 0;
        const minKeep = minKeepByCanonical.get(canonicalCode) ?? 0;
        const available = Math.max(0, owned - minKeep);
        if (available < spendQty) {
          throw new Error(
            minKeep > 0
              ? 'Alguna de las cartas seleccionadas forma parte de un mazo guardado o no tiene copias sobrantes suficientes.'
              : 'No tienes copias suficientes de una o más cartas seleccionadas.'
          );
        }
        const remaining = owned - spendQty;
        if (remaining <= 0) {
          deleteStmt.run(userId, canonicalCode);
        } else {
          updateStmt.run(remaining, userId, canonicalCode);
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  addChampionCards(
    userId: number,
    items: Array<{ cardCode: number; canonicalCode: number; addCount: number }>
  ): Map<number, { prevCount: number; newCount: number }> {
    this.init();
    const result = new Map<number, { prevCount: number; newCount: number }>();
    const selectStmt = this.db.prepare(
      `SELECT count FROM champion_cards WHERE user_id = ? AND canonical_code = ?`
    );
    const upsertStmt = this.db.prepare(
      `INSERT INTO champion_cards (user_id, card_code, canonical_code, count, obtained_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, canonical_code) DO UPDATE SET
         count = champion_cards.count + excluded.count,
         obtained_at = datetime('now')`
    );

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        if (item.addCount <= 0) continue;
        const existing = selectStmt.get(userId, item.canonicalCode) as { count: number } | undefined;
        const prev = existing ? Number(existing.count) : 0;
        upsertStmt.run(userId, item.cardCode, item.canonicalCode, item.addCount);
        const after = prev + item.addCount;
        const tracked = result.get(item.canonicalCode);
        result.set(item.canonicalCode, {
          prevCount: tracked ? tracked.prevCount : prev,
          newCount: after,
        });
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return result;
  }

  close(): void {
    if (this.initialized) {
      this.db.close();
      this.initialized = false;
    }
  }
}

export const platformDb = new PlatformDatabase();
