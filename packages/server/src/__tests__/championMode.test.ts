import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { FastifyInstance } from 'fastify';
import type { ServerWsMessage } from '@yugi/shared';
import { buildServerApp } from '../app.js';
import { championService } from '../cards/championService.js';
import { formatRegistry } from '../cards/formatRegistry.js';
import { platformDb } from '../db/platformDb.js';
import { roomManager } from '../rooms/roomManager.js';

describe('Camino del Campeón — Progression Mode, Packs, Collection & Room Isolation', () => {
  let app: FastifyInstance;
  let baseUrl = '';
  let wsBaseUrl = '';
  let tempDbPath = '';

  beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `yugi_champion_test_${Date.now()}.sqlite`);
    platformDb.close();
    platformDb.init(tempDbPath);
    app = await buildServerApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3099;
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await app?.close();
    platformDb.close();
    try {
      fs.unlinkSync(tempDbPath);
    } catch {
      // Ignore cleanup errors
    }
  });

  it('lists the 4 Starter Decks from decks/StarterDecks and enforces pack slot rarity distributions on GOAT pool', () => {
    const starters = championService.listStarterDeckOptions();
    expect(starters.length).toBe(4);
    const names = starters.map((s) => s.name.toLowerCase());
    expect(names.some((n) => n.includes('yugi'))).toBe(true);
    expect(names.some((n) => n.includes('kaiba'))).toBe(true);
    expect(names.some((n) => n.includes('joey'))).toBe(true);
    expect(names.some((n) => n.includes('pegasus'))).toBe(true);

    // Verify 250 simulated packs obey exact slot rarity constraints
    for (let i = 0; i < 250; i++) {
      const pack = championService.rollPackCards();
      expect(pack.length).toBe(5);
      expect(pack[0].rarity).toBe('N');
      expect(pack[1].rarity).toBe('N');
      expect(pack[2].rarity).toBe('N');
      expect(['N', 'R']).toContain(pack[3].rarity);
      expect(['R', 'SR', 'UR']).toContain(pack[4].rarity);
    }
  });

  it('grants starter deck + welcome pack, resets daily pack at 00:00, and restricts decks & rooms by mode', async () => {
    // Register Player 1 (Champion player) & Player 2 (Standard-only player initially)
    const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'champ1', password: 'password123', nickname: 'YugiChamp' }),
    }).then((r) => r.json() as Promise<{ user: { id: number }; token: string }>);

    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'stdplayer', password: 'password123', nickname: 'KaibaFree' }),
    }).then((r) => r.json() as Promise<{ user: { id: number }; token: string }>);

    // 1. Before choosing starter deck, status.initialized is false and creating a Champion room is blocked
    const initStatus = await fetch(`${baseUrl}/api/champion/status`, {
      headers: { Authorization: `Bearer ${reg1.token}` },
    }).then((r) => r.json() as Promise<{ status: { initialized: boolean } }>);
    expect(initStatus.status.initialized).toBe(false);

    const blockedRoomResp = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg1.token}` },
      body: JSON.stringify({ name: 'Sala Campeón', gameMode: 'champion', mode: 'single' }),
    });
    expect(blockedRoomResp.status).toBe(400);

    // 2. Choose Starter Deck Yugi on Day 1 (2026-12-11 23:58:00) and receive Welcome Pack
    const starters = championService.listStarterDeckOptions();
    const day1Late = new Date(2026, 11, 11, 23, 58, 0);
    const chosen = championService.chooseStarterAndClaimWelcomePack(reg1.user.id, starters[0].id, day1Late);

    expect(chosen.status.initialized).toBe(true);
    expect(chosen.status.canClaimDailyPack).toBe(false);
    expect(chosen.welcomePack.length).toBe(5);
    expect(chosen.status.totalOwnedCards).toBe(50 + 5);

    // Starter deck saved in Camino del Campeón strictly obeys the 2005.04 GOAT banlist (no Dark Hole / Monster Reborn / Change of Heart)
    const starterValidation = championService.validateChampionDeck(reg1.user.id, chosen.deck);
    expect(starterValidation.valid).toBe(true);
    const forbiddenValidation = championService.validateChampionDeck(reg1.user.id, {
      main: [53129443, ...chosen.deck.main.slice(0, 39)], // Dark Hole (0 in 2005.04 GOAT)
      extra: [],
      side: [],
    });
    expect(forbiddenValidation.valid).toBe(false);
    expect(forbiddenValidation.errors.some((e) => e.includes('2005.04'))).toBe(true);

    // Cannot claim daily pack before 00:00 on the same day
    expect(() => championService.claimDailyPack(reg1.user.id, new Date(2026, 11, 11, 23, 59, 59))).toThrow();

    // At exact 00:00 next day (2026-12-12 00:00:00), daily pack unlocks!
    const day2Midnight = new Date(2026, 11, 12, 0, 0, 0);
    const statusAtMidnight = championService.getStatus(reg1.user.id, day2Midnight);
    expect(statusAtMidnight.canClaimDailyPack).toBe(true);

    const daily = championService.claimDailyPack(reg1.user.id, day2Midnight);
    expect(daily.pack.length).toBe(5);
    expect(daily.status.canClaimDailyPack).toBe(false);
    expect(daily.status.packsOpened).toBe(2);
    expect(daily.status.totalOwnedCards).toBe(50 + 10);

    // 3. Deck storage & collection ownership validation
    const stdDecks = await fetch(`${baseUrl}/api/decks?gameMode=standard`, {
      headers: { Authorization: `Bearer ${reg1.token}` },
    }).then((r) => r.json() as Promise<{ decks: Array<{ name: string }> }>);
    const champDecks = await fetch(`${baseUrl}/api/decks?gameMode=champion`, {
      headers: { Authorization: `Bearer ${reg1.token}` },
    }).then((r) => r.json() as Promise<{ decks: Array<{ id: string; name: string; main: number[] }> }>);

    expect(stdDecks.decks.length).toBe(1); // Free-play GOAT deck seeded at registration
    expect(champDecks.decks.length).toBe(1); // Chosen starter deck in Camino del Campeón
    expect(champDecks.decks[0].name).toBe(starters[0].name);

    // Attempt to save a Champion deck with 3 copies of Black Luster Soldier (72989439) -> rejected (unowned / > owned)
    const illegalSaveResp = await fetch(`${baseUrl}/api/decks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg1.token}` },
      body: JSON.stringify({
        name: 'Hack Deck',
        format: 'goat',
        gameMode: 'champion',
        main: [72989439, 72989439, 72989439, ...champDecks.decks[0].main.slice(0, 37)],
        extra: [],
        side: [],
      }),
    });
    expect(illegalSaveResp.status).toBe(400);

    // Valid Champion deck using owned cards saves cleanly
    const legalSaveResp = await fetch(`${baseUrl}/api/decks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg1.token}` },
      body: JSON.stringify({
        id: champDecks.decks[0].id,
        name: 'Mi Yugi Evolucionado',
        format: 'goat',
        gameMode: 'champion',
        main: champDecks.decks[0].main,
        extra: [],
        side: [],
      }),
    });
    expect(legalSaveResp.status).toBe(200);
    const legalSaveData = (await legalSaveResp.json()) as { validation: { valid: boolean } };
    expect(legalSaveData.validation.valid).toBe(true);

    // 4. Room isolation: Standard mode player CANNOT join a Camino del Campeón room
    const champRoomResp = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg1.token}` },
      body: JSON.stringify({ name: 'Arena Campeón', gameMode: 'champion', mode: 'single' }),
    }).then((r) => r.json() as Promise<{ room: { id: string; gameMode: string; format: string } }>);

    expect(champRoomResp.room.gameMode).toBe('champion');
    expect(champRoomResp.room.format).toBe('goat');

    const ws2 = new WebSocket(`${wsBaseUrl}/ws?token=${encodeURIComponent(reg2.token)}`);
    const msgs2: ServerWsMessage[] = [];
    ws2.on('message', (raw) => msgs2.push(JSON.parse(String(raw)) as ServerWsMessage));
    await new Promise<void>((resolve) => ws2.once('open', () => resolve()));

    // Standard mode client attempts to join Champion room -> receives error
    ws2.send(
      JSON.stringify({
        type: 'join_room',
        roomId: champRoomResp.room.id,
        expectedGameMode: 'standard',
      })
    );

    const errMsg = await new Promise<Extract<ServerWsMessage, { type: 'error' }>>((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        const hit = msgs2.find((m): m is Extract<ServerWsMessage, { type: 'error' }> => m.type === 'error');
        if (hit) {
          clearInterval(timer);
          resolve(hit);
        } else if (Date.now() - start > 4000) {
          clearInterval(timer);
          reject(new Error('Timed out waiting for mode mismatch error'));
        }
      }, 30);
    });
    expect(errMsg.message).toContain('Camino del Campeón');

    ws2.close();
  });

  it('supports destroying non-deck cards for +1 Duel Point, buying a 5-DP pack, and 1-DP wager Matchmaking with BOT fallback', async () => {
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mm_alpha', password: 'password123', nickname: 'AlphaMM' }),
    }).then((r) => r.json() as Promise<{ user: { id: number }; token: string }>);

    const starters = championService.listStarterDeckOptions();
    const chosen = championService.chooseStarterAndClaimWelcomePack(regA.user.id, starters[0].id);
    // Starts with 1 Duel Point
    expect(chosen.status.duelPoints).toBe(1);

    // 1. Trying to destroy a card that IS used in the saved deck must fail (400)
    const inDeckCode = chosen.deck.main[0];
    const failDestroy = await fetch(`${baseUrl}/api/champion/destroy-card`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ cardCode: inDeckCode, quantity: 1 }),
    });
    expect(failDestroy.status).toBe(400);

    // 2. Grant 4 extra copies of La Jinn (97590747) not in deck, destroy them -> +4 DP (total 5 DP), then redeem 1 pack for 5 DP!
    platformDb.addChampionCards(regA.user.id, [{ cardCode: 97590747, canonicalCode: 97590747, addCount: 4 }]);
    const destroyRes = await fetch(`${baseUrl}/api/champion/destroy-card`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ cardCode: 97590747, quantity: 4 }),
    }).then((r) => r.json() as Promise<{ status: { duelPoints: number } }>);
    expect(destroyRes.status.duelPoints).toBe(5);

    const buyRes = await fetch(`${baseUrl}/api/champion/buy-pack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regA.token}` },
    }).then((r) => r.json() as Promise<{ status: { duelPoints: number; packsOpened: number }; pack: unknown[] }>);
    expect(buyRes.status.duelPoints).toBe(0);
    expect(buyRes.status.packsOpened).toBe(2);
    expect(buyRes.pack.length).toBe(5);

    // 3. Give 1 DP back and test Matchmaking BOT fallback (with short timeout for test speed)
    platformDb.adjustChampionDuelPoints(regA.user.id, 1);
    const prevTimeout = roomManager.matchmakingTimeoutMs;
    roomManager.matchmakingTimeoutMs = 150;

    try {
      const wsA = new WebSocket(`${wsBaseUrl}/ws?token=${encodeURIComponent(regA.token)}`);
      const msgsA: ServerWsMessage[] = [];
      wsA.on('message', (raw) => msgsA.push(JSON.parse(String(raw)) as ServerWsMessage));
      await new Promise<void>((resolve) => wsA.once('open', () => resolve()));

      wsA.send(
        JSON.stringify({
          type: 'join_matchmaking',
          deck: { name: chosen.deck.name, main: chosen.deck.main, extra: chosen.deck.extra, side: chosen.deck.side },
        })
      );

      const matchedRoom = await new Promise<Extract<ServerWsMessage, { type: 'room_state' }>>((resolve, reject) => {
        const start = Date.now();
        const timer = setInterval(() => {
          const hit = msgsA.find(
            (m): m is Extract<ServerWsMessage, { type: 'room_state' }> =>
              m.type === 'room_state' && Boolean(m.room.isMatchmaking)
          );
          if (hit) {
            clearInterval(timer);
            resolve(hit);
          } else if (Date.now() - start > 4000) {
            clearInterval(timer);
            reject(new Error('Timed out waiting for BOT matchmaking room'));
          }
        }, 25);
      });

      expect(matchedRoom.room.isMatchmaking).toBe(true);
      expect(matchedRoom.room.mode).toBe('match');
      expect(matchedRoom.room.players[1]?.isBot).toBe(true);
      // No DP escrowed at match start -> balance stays at 1 DP
      expect(platformDb.getChampionProfile(regA.user.id)?.duelPoints).toBe(1);

      // Progress deterministically through RPS (retrying on tie) & choose_order into dueling, then leave (forfeit Bo3)
      for (let step = 0; step < 25; step++) {
        const latestRoom = [...msgsA]
          .reverse()
          .find((m): m is Extract<ServerWsMessage, { type: 'room_state' }> => m.type === 'room_state');
        const st = latestRoom?.room.stage;
        if (st === 'finished') break;
        if (st === 'dueling') {
          wsA.send(JSON.stringify({ type: 'leave_room' }));
          break;
        } else if (st === 'choose_order' && latestRoom?.room.orderChooserSeat === 0) {
          wsA.send(JSON.stringify({ type: 'choose_turn_order', goFirst: true }));
        } else if (st === 'rps' && !latestRoom?.room.players[0]?.rpsSubmitted) {
          wsA.send(JSON.stringify({ type: 'rps_choice', choice: 'rock' }));
        }
        await new Promise((r) => setTimeout(r, 80));
      }

      await new Promise((r) => setTimeout(r, 120));
      // Losing/forfeiting in matchmaking never deducts Duel Points
      expect(platformDb.getChampionProfile(regA.user.id)?.duelPoints).toBe(1);
      wsA.close();
    } finally {
      roomManager.matchmakingTimeoutMs = prevTimeout;
    }
  });

  it('tracks weekly wins ranking and awards 3/2/1 reward packs to top 3 on Monday reset', async () => {
    const u1 = platformDb.registerUser('rank_u1', 'password123', 'RankOne');
    const u2 = platformDb.registerUser('rank_u2', 'password123', 'RankTwo');
    const u3 = platformDb.registerUser('rank_u3', 'password123', 'RankThree');
    const starters = championService.listStarterDeckOptions();
    championService.chooseStarterAndClaimWelcomePack(u1.id, starters[0].id);
    championService.chooseStarterAndClaimWelcomePack(u2.id, starters[0].id);
    championService.chooseStarterAndClaimWelcomePack(u3.id, starters[0].id);

    const prevWeek = '2026-12-07';
    platformDb.recordChampionWeeklyWin(u1.id, prevWeek);
    platformDb.recordChampionWeeklyWin(u1.id, prevWeek);
    platformDb.recordChampionWeeklyWin(u1.id, prevWeek);
    platformDb.recordChampionWeeklyWin(u2.id, prevWeek);
    platformDb.recordChampionWeeklyWin(u2.id, prevWeek);
    platformDb.recordChampionWeeklyWin(u3.id, prevWeek);

    const newWeekMonday = new Date(2026, 11, 14, 0, 5, 0);
    const r1 = championService.getWeeklyRanking(u1.id, newWeekMonday);
    expect(r1.weekKey).toBe('2026-12-14');
    expect(r1.entries.length).toBe(0);

    expect(platformDb.getChampionProfile(u1.id)?.rewardPacks).toBe(3);
    expect(platformDb.getChampionProfile(u2.id)?.rewardPacks).toBe(2);
    expect(platformDb.getChampionProfile(u3.id)?.rewardPacks).toBe(1);

    const claimed = championService.claimRewardPack(u1.id, newWeekMonday);
    expect(claimed.pack.length).toBe(5);
    expect(claimed.status.rewardPacks).toBe(2);
  });

  it('allows the 3 Egyptian Gods in GOAT format and supports 5-for-1 rarity trade-up (excluding UR)', () => {
    expect(formatRegistry.getCardLimit('goat', 10000000)).toBe(3); // Obelisk
    expect(formatRegistry.getCardLimit('goat', 10000010)).toBe(3); // Ra
    expect(formatRegistry.getCardLimit('goat', 10000020)).toBe(3); // Slifer
    expect(championService.getCardRarity(10000000)).toBe('UR');
    expect(championService.getCardRarity(10000010)).toBe('UR');
    expect(championService.getCardRarity(10000020)).toBe('UR');
    const urPool = (championService as unknown as { goatPoolByRarity: { UR: number[] } }).goatPoolByRarity.UR;
    expect(urPool).toContain(10000000);
    expect(urPool).toContain(10000010);
    expect(urPool).toContain(10000020);

    const u = platformDb.registerUser('tradeup_u1', 'password123', 'TradeUp');
    const starters = championService.listStarterDeckOptions();
    championService.chooseStarterAndClaimWelcomePack(u.id, starters[0].id);

    // Find an N card code from the collection or use a known common card
    const colBefore = championService.getCollection(u.id);
    expect(colBefore.length).toBeGreaterThan(0);
    expect(typeof colBefore[0].obtainedAt).toBe('string');

    // UR cannot be traded up
    expect(() => championService.tradeUpRarity(u.id, 'UR', [1, 2, 3, 4, 5])).toThrow(/UR/);

    // Grant 5 extra copies of an N card from the pool
    const nCard = colBefore.find((c) => c.rarity === 'N') ?? colBefore[0];
    platformDb.addChampionCards(u.id, [{ cardCode: nCard.card.id, canonicalCode: nCard.canonicalCode, addCount: 5 }]);

    const expectedNext = nCard.rarity === 'N' ? 'R' : nCard.rarity === 'R' ? 'SR' : 'UR';
    const tradeRes = championService.tradeUpRarity(u.id, nCard.rarity, [
      nCard.card.id,
      nCard.card.id,
      nCard.card.id,
      nCard.card.id,
      nCard.card.id,
    ]);
    expect(tradeRes.receivedCard.rarity).toBe(expectedNext);
    expect(tradeRes.receivedCard.card.id).toBeGreaterThan(0);
  });
});
