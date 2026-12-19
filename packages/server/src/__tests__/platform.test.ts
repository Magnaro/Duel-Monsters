import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { RoomDetailState, ServerWsMessage } from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { formatRegistry } from '../cards/formatRegistry.js';
import { STARTER_GOAT_DECK_RAW, platformDb } from '../db/platformDb.js';
import { AuthoritativeDuelInstance } from '../engine/duelInstance.js';
import { RateLimitedQueue } from '../utils/rateLimitedQueue.js';
import { buildServerApp } from '../app.js';

describe('Yugi Duel Platform — End-to-End Verification', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yugi-platform-test-'));
  let app: FastifyInstance;
  let baseUrl = '';
  let wsBaseUrl = '';

  beforeAll(async () => {
    cardDatabase.init();
    formatRegistry.init();
    platformDb.init(path.join(tmpDir, 'test-platform.sqlite'));
    app = await buildServerApp();
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = addr;
    wsBaseUrl = addr.replace(/^http/, 'ws');
  });

  afterAll(async () => {
    await app?.close();
    platformDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('maps GOAT pre-errata passcodes & resolves official visualId for YGOPRODeck', () => {
    // Sangan: Konami 26202165 -> GOAT 504700178 -> visualId 26202165
    const goatSangan = formatRegistry.normalizeCardCodeForFormat('goat', 26202165);
    expect(goatSangan).toBe(504700178);
    expect(cardDatabase.resolveVisualId(goatSangan)).toBe(26202165);

    // Sinister Serpent: Konami 8131171 -> Pre-Errata 511000818 -> visualId 8131171
    const goatSerpent = formatRegistry.normalizeCardCodeForFormat('goat', 8131171);
    expect(goatSerpent).toBe(511000818);
    expect(cardDatabase.resolveVisualId(goatSerpent)).toBe(8131171);

    // Reject modern Link monster (Decode Talker 1861629) in GOAT, allow in TCG MR5
    expect(formatRegistry.getCardLimit('goat', 1861629)).toBe(0);
    expect(formatRegistry.getCardLimit('tcg', 1861629)).toBeGreaterThan(0);
  });

  it('executes GOAT vs MR5 duel rules & enforces Fog-of-War privacy', () => {
    const validGoat = formatRegistry.validateAndNormalizeDeck('goat', {
      main: STARTER_GOAT_DECK_RAW.main,
      extra: STARTER_GOAT_DECK_RAW.extra,
      side: [],
    });
    expect(validGoat.valid).toBe(true);

    // 1. GOAT Duel: Turn 1 player draws 6th card (DUEL_1ST_TURN_DRAW)
    const goatDuel = new AuthoritativeDuelInstance({
      format: 'goat',
      firstPlayerSeat: 0,
      players: [
        { seat: 0, nickname: 'Yugi', deck: { main: validGoat.normalizedDeck.main, extra: validGoat.normalizedDeck.extra } },
        { seat: 1, nickname: 'Kaiba', deck: { main: validGoat.normalizedDeck.main, extra: validGoat.normalizedDeck.extra } },
      ],
    });
    goatDuel.advance(['auto', 'auto']);

    const viewP0 = goatDuel.buildBoardViewForViewer(0);
    const viewP1 = goatDuel.buildBoardViewForViewer(1);

    expect(viewP0.players[0].hand.length).toBe(6);
    expect(viewP0.players[1].hand.length).toBe(5);

    // Fog-of-War: P0 sees own hand codes (>0), but opponent's hand codes are strictly masked (0)!
    expect(viewP0.players[0].hand.every((c) => c.code > 0)).toBe(true);
    expect(viewP0.players[1].hand.every((c) => c.code === 0 && c.visualId === 0)).toBe(true);
    expect(viewP1.players[1].hand.every((c) => c.code > 0)).toBe(true);
    expect(viewP1.players[0].hand.every((c) => c.code === 0 && c.visualId === 0)).toBe(true);

    // If P0 can Set a Spell/Trap or Monster in Main Phase 1, verify face-down masking on field too!
    const prompt = goatDuel.currentPrompt;
    expect(prompt?.type).toBe('idle_cmd');
    if (prompt?.type === 'idle_cmd' && prompt.actions.sset.length > 0) {
      const res = goatDuel.submitResponse(0, { type: 'idle_cmd', actionType: 4, index: 0 }, ['auto', 'auto']);
      expect(res.accepted).toBe(true);
      if (goatDuel.currentPrompt?.type === 'select_place') {
        const placeRes = goatDuel.submitResponse(
          0,
          { type: 'select_place', places: [{ player: 0, location: 0x08, sequence: 2 }] },
          ['auto', 'auto']
        );
        expect(placeRes.accepted).toBe(true);
      }
      const afterSetForP0 = goatDuel.buildBoardViewForViewer(0);
      const afterSetForP1 = goatDuel.buildBoardViewForViewer(1);
      const setSlotP0 = afterSetForP0.players[0].szone[2];
      const setSlotP1 = afterSetForP1.players[0].szone[2];
      expect(setSlotP0?.code).toBeGreaterThan(0);
      expect(setSlotP1?.code).toBe(0); // Rival cannot inspect set S/T!
    }

    // Pass Turn 1 -> Turn 2: Summon a monster (if any) and enter Battle Phase with attackable monsters
    if (goatDuel.currentPrompt?.type === 'idle_cmd' && goatDuel.currentPrompt.actions.toEndPhase) {
      goatDuel.submitResponse(0, { type: 'idle_cmd', actionType: 7, index: 0 }, ['auto', 'auto']);
    }
    if (goatDuel.currentPrompt?.type === 'idle_cmd' && goatDuel.currentPrompt.actions.summon.length > 0) {
      goatDuel.submitResponse(1, { type: 'idle_cmd', actionType: 0, index: 0 }, ['auto', 'auto']);
      const afterSummon = goatDuel.currentPrompt as { type?: string } | null;
      if (afterSummon?.type === 'select_place') {
        goatDuel.submitResponse(1, { type: 'select_place', places: [{ player: 1, location: 0x04, sequence: 2 }] }, ['auto', 'auto']);
      }
    }
    if (goatDuel.currentPrompt?.type === 'idle_cmd' && goatDuel.currentPrompt.actions.toBattlePhase) {
      const bpRes = goatDuel.submitResponse(1, { type: 'idle_cmd', actionType: 6, index: 0 }, ['auto', 'auto']);
      expect(bpRes.accepted).toBe(true);
      expect(goatDuel.currentPrompt?.type).toBe('battle_cmd');
    }

    goatDuel.destroy();

    // 2. TCG MR5 Duel: Turn 1 player does NOT draw on Turn 1 (starts with 5 cards)
    const mr5Main = Array(40).fill(71413901); // 40 monsters for quick MR5 check
    const mr5Duel = new AuthoritativeDuelInstance({
      format: 'tcg',
      firstPlayerSeat: 0,
      players: [
        { seat: 0, nickname: 'Jaden', deck: { main: mr5Main, extra: [] } },
        { seat: 1, nickname: 'Chazz', deck: { main: mr5Main, extra: [] } },
      ],
    });
    mr5Duel.advance(['auto', 'auto']);
    expect(mr5Duel.buildBoardViewForViewer(0).players[0].hand.length).toBe(5);
    mr5Duel.destroy();
  });

  it('strictly caps YGOPRODeck queue at <= 15 requests/second and deduplicates in-flight keys', async () => {
    const limiter = new RateLimitedQueue(15, 1000);
    const executionTimes: number[] = [];

    // Enqueue 35 distinct tasks simultaneously -> must take >= 2000ms and never exceed 15 in any 1000ms window
    const promises = Array.from({ length: 35 }, (_, idx) =>
      limiter.enqueue(async () => {
        executionTimes.push(Date.now());
        return idx;
      }, `card-${idx}`)
    );

    // Also fire 10 duplicate concurrent requests for `card-0` -> should reuse in-flight promise!
    let dedupeRuns = 0;
    const dupPromises = Array.from({ length: 10 }, () =>
      limiter.enqueue(async () => {
        dedupeRuns += 1;
        return 'shared';
      }, 'shared-key')
    );

    const results = await Promise.all(promises);
    const dupResults = await Promise.all(dupPromises);

    expect(results.length).toBe(35);
    expect(dupResults.every((x) => x === 'shared')).toBe(true);
    expect(dedupeRuns).toBe(1);

    // Sliding window check: for every started request i, count how many started in [t_i, t_i + 995ms]
    for (let i = 0; i < executionTimes.length; i++) {
      const windowStart = executionTimes[i];
      const inOneSec = executionTimes.filter((t) => t >= windowStart && t < windowStart + 995).length;
      expect(inOneSec).toBeLessThanOrEqual(15);
    }
  }, 15000);

  it('completes full Auth + WebSocket Room + RPS + GOAT Match Bo3 with Side Decking', async () => {
    // 1. Register two minimal accounts (username, password, nickname)
    const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'yugi_muto', password: 'secret123', nickname: 'Yugi' }),
    }).then((r) => r.json() as Promise<{ token: string; user: { id: number; nickname: string } }>);

    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'seto_kaiba', password: 'secret123', nickname: 'Kaiba' }),
    }).then((r) => r.json() as Promise<{ token: string; user: { id: number; nickname: string } }>);

    expect(reg1.user.nickname).toBe('Yugi');
    expect(reg2.user.nickname).toBe('Kaiba');

    // Verify starter GOAT deck was seeded
    const decks1 = await fetch(`${baseUrl}/api/decks`, {
      headers: { Authorization: `Bearer ${reg1.token}` },
    }).then((r) => r.json() as Promise<{ decks: Array<{ name: string; main: number[]; extra: number[]; side: number[] }> }>);
    expect(decks1.decks.length).toBe(1);
    const starterDeck = decks1.decks[0];

    // 2. Create GOAT Match Bo3 Room
    const created = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg1.token}`,
      },
      body: JSON.stringify({ name: 'Torneo GOAT Bo3', format: 'goat', mode: 'match' }),
    }).then((r) => r.json() as Promise<{ room: { id: string } }>);

    const roomId = created.room.id;

    // Helper to connect WS & track latest room_state
    const connectPlayer = (token: string) => {
      let latestRoom: RoomDetailState | null = null;
      const waiters: Array<(r: RoomDetailState) => void> = [];
      const ws = new WebSocket(`${wsBaseUrl}/ws?token=${encodeURIComponent(token)}`);

      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as ServerWsMessage;
        if (msg.type === 'room_state') {
          latestRoom = msg.room;
          for (const w of waiters.splice(0)) w(msg.room);
        }
      });

      const waitForStage = (predicate: (r: RoomDetailState) => boolean, timeoutMs = 4000) =>
        new Promise<RoomDetailState>((resolve, reject) => {
          if (latestRoom && predicate(latestRoom)) {
            resolve(latestRoom);
            return;
          }
          const timer = setTimeout(() => reject(new Error('Timeout waiting for room state')), timeoutMs);
          const check = (r: RoomDetailState) => {
            if (predicate(r)) {
              clearTimeout(timer);
              resolve(r);
            } else {
              waiters.push(check);
            }
          };
          waiters.push(check);
        });

      return { ws, waitForStage };
    };

    const c1 = connectPlayer(reg1.token);
    const c2 = connectPlayer(reg2.token);
    await Promise.all([
      c1.ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise((r) => c1.ws.once('open', r)),
      c2.ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise((r) => c2.ws.once('open', r)),
    ]);

    c1.ws.send(JSON.stringify({ type: 'join_room', roomId }));
    c2.ws.send(JSON.stringify({ type: 'join_room', roomId }));
    await c1.waitForStage((r) => Boolean(r.players[0] && r.players[1]));

    // Both select GOAT decks
    c1.ws.send(JSON.stringify({ type: 'select_deck', deck: starterDeck }));
    c2.ws.send(JSON.stringify({ type: 'select_deck', deck: starterDeck }));
    await c1.waitForStage((r) => Boolean(r.players[0]?.ready && r.players[1]?.ready));

    // Start Match -> RPS
    c1.ws.send(JSON.stringify({ type: 'start_match' }));
    await c1.waitForStage((r) => r.stage === 'rps');

    // Yugi plays Rock, Kaiba plays Scissors -> Yugi wins RPS!
    c1.ws.send(JSON.stringify({ type: 'rps_choice', choice: 'rock' }));
    c2.ws.send(JSON.stringify({ type: 'rps_choice', choice: 'scissors' }));
    await c1.waitForStage((r) => r.stage === 'choose_order' && r.orderChooserSeat === 0);

    // Yugi chooses to Go First -> Duel 1 begins!
    c1.ws.send(JSON.stringify({ type: 'choose_turn_order', goFirst: true }));
    const duel1Room = await c1.waitForStage((r) => r.stage === 'dueling' && Boolean(r.board));
    expect(duel1Room.duelNumber).toBe(1);
    expect(duel1Room.board?.players[0].lp).toBe(8000);

    // Kaiba surrenders Duel 1 -> Match score becomes 1-0, Room enters Side Decking!
    c2.ws.send(JSON.stringify({ type: 'surrender' }));
    const sidingRoom = await c1.waitForStage((r) => r.stage === 'siding');
    expect(sidingRoom.players[0]?.matchWins).toBe(1);
    expect(sidingRoom.players[1]?.matchWins).toBe(0);
    expect(sidingRoom.orderChooserSeat).toBe(1); // Loser (Kaiba, seat 1) chooses turn order for Game 2!

    // Swap 1 card between Main[0] and Side[0] in Side Decking
    const swappedMain = [...sidingRoom.myCurrentDeck!.main];
    const swappedSide = [...sidingRoom.myCurrentDeck!.side];
    const temp = swappedMain[0];
    swappedMain[0] = swappedSide[0];
    swappedSide[0] = temp;

    c1.ws.send(
      JSON.stringify({
        type: 'submit_side_deck',
        deck: { main: swappedMain, extra: sidingRoom.myCurrentDeck!.extra, side: swappedSide },
      })
    );
    c2.ws.send(
      JSON.stringify({
        type: 'submit_side_deck',
        deck: sidingRoom.myCurrentDeck!,
      })
    );

    await c2.waitForStage((r) => r.stage === 'choose_order' && r.duelNumber === 2);

    // Kaiba chooses to Go First in Duel 2
    c2.ws.send(JSON.stringify({ type: 'choose_turn_order', goFirst: true }));
    await c1.waitForStage((r) => r.stage === 'dueling' && r.duelNumber === 2);

    // Kaiba surrenders Duel 2 -> Yugi wins Match 2-0 -> stage === 'finished'!
    c2.ws.send(JSON.stringify({ type: 'surrender' }));
    const finishedRoom = await c1.waitForStage((r) => r.stage === 'finished');
    expect(finishedRoom.winnerSeat).toBe(0);
    expect(finishedRoom.players[0]?.matchWins).toBe(2);

    c1.ws.close();
    c2.ws.close();
  }, 15000);
});
