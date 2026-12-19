import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { LOCATION, type RoomDetailState, type ServerWsMessage } from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { formatRegistry } from '../cards/formatRegistry.js';
import { platformDb, STARTER_GOAT_DECK_RAW } from '../db/platformDb.js';
import { AuthoritativeDuelInstance } from '../engine/duelInstance.js';
import { buildServerApp } from '../app.js';

describe('UX, Privacy, 64-bit Effect Hints & Persistence Verification', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yugi-ux-test-'));
  let app: FastifyInstance;
  let baseUrl = '';
  let wsBaseUrl = '';

  beforeAll(async () => {
    cardDatabase.init();
    formatRegistry.init();
    platformDb.init(path.join(tmpDir, 'test-ux.sqlite'));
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

  it('resolves 64-bit desc codes for GOAT Vampire Lord (504700087) and !system 70/71/72 strings', () => {
    const goatVampireLord = 504700087n;
    expect(cardDatabase.resolveEffectHint((goatVampireLord << 4n) | 1n)).toBe('Carta de Monstruo');
    expect(cardDatabase.resolveEffectHint((goatVampireLord << 4n) | 2n)).toBe('Carta Mágica');
    expect(cardDatabase.resolveEffectHint((goatVampireLord << 4n) | 3n)).toBe('Carta de Trampa');

    expect(cardDatabase.resolveEffectHint(70)).toBe('Cartas de Monstruo');
    expect(cardDatabase.resolveEffectHint(71)).toBe('Cartas Mágicas');
    expect(cardDatabase.resolveEffectHint(72)).toBe('Cartas de Trampa');
  });

  it('masks opponent face-down monsters in MSG_SELECT_TRIBUTE (Lava Golem Fog-of-War)', () => {
    // 40x Lava Golem (102380) + 40x La Jinn (97590747)
    const p0Deck = [
      ...Array<number>(20).fill(102380),
      ...Array<number>(20).fill(97590747),
    ];
    const p1Deck = Array<number>(40).fill(97590747);

    let verifiedPrivacy = false;
    for (let attempt = 0; attempt < 15 && !verifiedPrivacy; attempt++) {
      const duel = new AuthoritativeDuelInstance({
        format: 'tcg',
        firstPlayerSeat: 0,
        players: [
          { seat: 0, nickname: 'Yugi', deck: { main: p0Deck, extra: [] } },
          { seat: 1, nickname: 'Kaiba', deck: { main: p1Deck, extra: [] } },
        ],
      });

      duel.advance(['off', 'off']);
      // P0 passes Turn 1
      if (duel.currentPrompt?.type === 'idle_cmd') {
        duel.submitResponse(0, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);
      }
      // P1 Normal Summons 1 face-up and Sets 1 face-down? Actually P1 can summon 1 per turn, so P1 Sets 1 on Turn 2!
      // Instead have P0 set/pass or let P1 Set 1 + Special Summon Cyber Dragon? Easier: Double Summon (43422537)!
      // Even simpler: test using Double Summon + La Jinn on P1's Turn 2 so P1 has 1 face-up and 1 face-down!
      duel.destroy();
      break;
    }

    // Deterministic P1 setup: Double Summon (43422537) + 2 La Jinn -> Turn 2: Summon 1 face-up, Double Summon, Set 1 face-down!
    const p1Deterministic = [
      ...Array<number>(20).fill(43422537),
      ...Array<number>(20).fill(97590747),
    ];
    const p0Deterministic = [
      ...Array<number>(35).fill(102380),
      ...Array<number>(5).fill(97590747),
    ];

    for (let attempt = 0; attempt < 20 && !verifiedPrivacy; attempt++) {
      const duel = new AuthoritativeDuelInstance({
        format: 'tcg',
        firstPlayerSeat: 0,
        players: [
          { seat: 0, nickname: 'Yugi', deck: { main: p0Deterministic, extra: [] } },
          { seat: 1, nickname: 'Kaiba', deck: { main: p1Deterministic, extra: [] } },
        ],
      });

      duel.advance(['off', 'off']);
      const getPrompt = () => duel.currentPrompt;
      if (getPrompt()?.type === 'idle_cmd') {
        duel.submitResponse(0, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);
      }

      // P1 Turn 2: Normal Summon La Jinn face-up in MZONE[0], activate Double Summon, Set La Jinn face-down in MZONE[1]
      const p1Turn2 = getPrompt();
      if (p1Turn2?.type === 'idle_cmd' && p1Turn2.actions.summon.length > 0 && p1Turn2.actions.activate.length > 0) {
        duel.submitResponse(1, { type: 'idle_cmd', actionType: 0, index: 0 }, ['off', 'off']);
        if (getPrompt()?.type === 'select_place') {
          duel.submitResponse(1, { type: 'select_place', places: [{ player: 1, location: LOCATION.MZONE, sequence: 0 }] }, ['off', 'off']);
        }
        const pAfterSummon = getPrompt();
        if (pAfterSummon?.type === 'idle_cmd' && pAfterSummon.actions.activate.length > 0) {
          duel.submitResponse(1, { type: 'idle_cmd', actionType: 5, index: 0 }, ['off', 'off']);
          if (getPrompt()?.type === 'select_place') {
            duel.submitResponse(1, { type: 'select_place', places: [{ player: 1, location: LOCATION.SZONE, sequence: 0 }] }, ['off', 'off']);
          }
        }
        const pAfterDouble = getPrompt();
        if (pAfterDouble?.type === 'idle_cmd' && pAfterDouble.actions.mset.length > 0) {
          duel.submitResponse(1, { type: 'idle_cmd', actionType: 3, index: 0 }, ['off', 'off']);
          if (getPrompt()?.type === 'select_place') {
            duel.submitResponse(1, { type: 'select_place', places: [{ player: 1, location: LOCATION.MZONE, sequence: 1 }] }, ['off', 'off']);
          }
        }
        if (getPrompt()?.type === 'idle_cmd') {
          duel.submitResponse(1, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);
        }
      }

      // P0 Turn 3: Special Summon Lava Golem -> enters select_unselect_card (or select_tribute) with P1's 2 monsters (1 face-up, 1 face-down)
      const p0Turn3 = getPrompt();
      if (p0Turn3?.type === 'idle_cmd' && p0Turn3.actions.spsummon.length > 0) {
        duel.submitResponse(0, { type: 'idle_cmd', actionType: 1, index: 0 }, ['off', 'off']);
        const tribPrompt = getPrompt();
        if (tribPrompt?.type === 'select_unselect_card' || tribPrompt?.type === 'select_tribute') {
          const tributeCards =
            tribPrompt.type === 'select_unselect_card' ? tribPrompt.selectableCards : tribPrompt.cards;
          const faceUpOpt = tributeCards.find((c) => c.sequence === 0);
          const faceDownOpt = tributeCards.find((c) => c.sequence === 1);
          expect(faceUpOpt).toBeDefined();
          expect(faceDownOpt).toBeDefined();
          expect(faceUpOpt!.code).toBeGreaterThan(0);
          // Critical Fog-of-War check: face-down opponent monster MUST NOT leak code, visualId, or name!
          expect(faceDownOpt!.code).toBe(0);
          expect(faceDownOpt!.visualId).toBe(0);
          expect(faceDownOpt!.name).toBeUndefined();
          verifiedPrivacy = true;
        }
      }
      duel.destroy();
    }

    expect(verifiedPrivacy).toBe(true);
  });

  it('auto-saves imported .ydk decks to user account, names bots "BOT", and hides opponent deckName in room', async () => {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'deck_owner', password: 'secret123', nickname: 'Duelist' }),
    }).then((r) => r.json() as Promise<{ token: string }>);

    const ydkContent = `#main\n${Array<number>(40).fill(97590747).join('\n')}\n#extra\n!side\n`;
    const imported = await fetch(`${baseUrl}/api/decks/import-ydk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` },
      body: JSON.stringify({ ydk: ydkContent, format: 'goat', name: 'Mi YDK Guardado' }),
    }).then((r) => r.json() as Promise<{ deck: { id: string; name: string } }>);

    expect(imported.deck.id).toBeTruthy();

    const listRes = await fetch(`${baseUrl}/api/decks`, {
      headers: { Authorization: `Bearer ${reg.token}` },
    }).then((r) => r.json() as Promise<{ decks: Array<{ id: string; name: string }> }>);
    expect(listRes.decks.some((d) => d.id === imported.deck.id && d.name === 'Mi YDK Guardado')).toBe(true);

    // Create room, add BOT, verify bot nickname is "BOT" and opponent deckName is hidden
    const created = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` },
      body: JSON.stringify({ name: 'Privacidad Test', format: 'goat', mode: 'single' }),
    }).then((r) => r.json() as Promise<{ room: { id: string } }>);

    const ws = new WebSocket(`${wsBaseUrl}/ws?token=${encodeURIComponent(reg.token)}`);
    if (ws.readyState !== WebSocket.OPEN) {
      await new Promise((r) => ws.once('open', r));
    }

    const waitState = (pred: (r: RoomDetailState) => boolean) =>
      new Promise<RoomDetailState>((resolve) => {
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(String(raw)) as ServerWsMessage;
          if (msg.type === 'room_state' && pred(msg.room)) {
            ws.off('message', handler);
            resolve(msg.room);
          }
        };
        ws.on('message', handler);
      });

    ws.send(JSON.stringify({ type: 'join_room', roomId: created.room.id }));
    await waitState((r) => Boolean(r.players[0]));

    ws.send(JSON.stringify({ type: 'add_bot' }));
    const withBot = await waitState((r) => Boolean(r.players[1]?.isBot));

    expect(withBot.players[1]?.nickname).toBe('BOT');
    expect(withBot.players[1]?.deckName).toBeUndefined();

    // Select own deck -> self sees own deckName, still hidden from opponent
    ws.send(
      JSON.stringify({
        type: 'select_deck',
        deck: { ...STARTER_GOAT_DECK_RAW, name: 'Secreto Propio' },
      })
    );
    const afterSelect = await waitState((r) => r.players[0]?.deckName === 'Secreto Propio');
    expect(afterSelect.players[0]?.deckName).toBe('Secreto Propio');
    expect(afterSelect.players[1]?.deckName).toBeUndefined();

    // Start duel & conclude it -> verify final room_state preserves room.board & visual events
    const duelingPromise = waitState((r) => r.stage === 'dueling');
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as ServerWsMessage;
      if (msg.type === 'room_state') {
        if (msg.room.stage === 'waiting' && msg.room.players[0]?.ready && msg.room.players[1]?.ready) {
          ws.send(JSON.stringify({ type: 'start_match' }));
        } else if (msg.room.stage === 'rps' && !msg.room.players[0]?.rpsSubmitted) {
          ws.send(JSON.stringify({ type: 'rps_choice', choice: 'rock' }));
        } else if (msg.room.stage === 'choose_order' && msg.room.orderChooserSeat === 0) {
          ws.send(JSON.stringify({ type: 'choose_turn_order', goFirst: true }));
        }
      }
    });
    ws.send(JSON.stringify({ type: 'set_ready', ready: true }));

    const inDuel = await duelingPromise;
    expect(inDuel.board).toBeDefined();

    const finishedPromise = waitState((r) => r.stage === 'finished');
    ws.send(JSON.stringify({ type: 'surrender' }));
    const finishedRoom = await finishedPromise;
    expect(finishedRoom.stage).toBe('finished');
    expect(finishedRoom.board).toBeDefined();
    expect((finishedRoom.board?.events?.length ?? 0) > 0).toBe(true);

    ws.close();
  });

  it('allows Mystic Tomato (83011277 and alt-art 83011278) at 3 copies in GOAT format', async () => {
    const { formatRegistry } = await import('../cards/formatRegistry.js');
    expect(formatRegistry.getCardLimit('goat', 83011277)).toBe(3);
    expect(formatRegistry.getCardLimit('goat', 83011278)).toBe(3);
    expect(formatRegistry.getCardLimit('goat', 504700142)).toBe(3);
    expect(formatRegistry.normalizeCardCodeForFormat('goat', 83011278)).toBe(504700142);
  });

  it('closes rooms with no human players, lets players switch to spectator in-room, and allows host spectator to start Bot vs Bot', async () => {
    const hostReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bot_host', password: 'secret123', nickname: 'HostSpec' }),
    }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

    const otherReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'guest_spec', password: 'secret123', nickname: 'GuestSpec' }),
    }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

    // 1. Create room, join as human, add a bot, then leave -> room must close & vanish from /api/rooms
    const r1 = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostReg.token}` },
      body: JSON.stringify({ name: 'Solo Bot Leave Test', format: 'goat', mode: 'single' }),
    }).then((r) => r.json() as Promise<{ room: { id: string } }>);

    const connectWs = (token: string) => {
      const msgs: ServerWsMessage[] = [];
      const ws = new WebSocket(`${wsBaseUrl}/ws?token=${encodeURIComponent(token)}`);
      ws.on('message', (raw) => {
        msgs.push(JSON.parse(String(raw)) as ServerWsMessage);
      });
      const waitMsg = <T extends ServerWsMessage['type']>(
        type: T,
        pred: (m: Extract<ServerWsMessage, { type: T }>) => boolean = () => true,
        timeoutMs = 5000
      ) =>
        new Promise<Extract<ServerWsMessage, { type: T }>>((resolve, reject) => {
          const start = Date.now();
          const check = () => {
            const hit = msgs.find((m): m is Extract<ServerWsMessage, { type: T }> => m.type === type && pred(m as Extract<ServerWsMessage, { type: T }>));
            if (hit) {
              resolve(hit);
              return;
            }
            if (Date.now() - start > timeoutMs) {
              reject(new Error(`Timeout waiting for ${type}`));
              return;
            }
            setTimeout(check, 20);
          };
          check();
        });
      const clearMsgs = () => {
        msgs.length = 0;
      };
      return { ws, msgs, waitMsg, clearMsgs };
    };

    const cHost = connectWs(hostReg.token);
    await new Promise((r) => (cHost.ws.readyState === WebSocket.OPEN ? r(undefined) : cHost.ws.once('open', r)));

    cHost.ws.send(JSON.stringify({ type: 'join_room', roomId: r1.room.id }));
    await cHost.waitMsg('room_state', (m) => m.room.id === r1.room.id && m.room.players[0]?.userId === hostReg.user.id);

    cHost.ws.send(JSON.stringify({ type: 'add_bot' }));
    await cHost.waitMsg('room_state', (m) => m.room.id === r1.room.id && Boolean(m.room.players[1]?.isBot));

    cHost.ws.send(JSON.stringify({ type: 'leave_room' }));
    await new Promise((r) => setTimeout(r, 100));

    const roomsAfterLeave = await fetch(`${baseUrl}/api/rooms`).then((r) => r.json() as Promise<{ rooms: Array<{ id: string }> }>);
    expect(roomsAfterLeave.rooms.some((r) => r.id === r1.room.id)).toBe(false);

    cHost.clearMsgs();
    cHost.ws.send(JSON.stringify({ type: 'join_room', roomId: r1.room.id }));
    const errMsg = await cHost.waitMsg('error');
    expect(errMsg.message).toContain('no existe');

    // 2. Create room, switch host to spectator inside the room, reject guest spectator add_bot, allow host spectator Bot vs Bot
    const r2 = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostReg.token}` },
      body: JSON.stringify({ name: 'Bot vs Bot Arena', format: 'goat', mode: 'single' }),
    }).then((r) => r.json() as Promise<{ room: { id: string } }>);

    cHost.clearMsgs();
    cHost.ws.send(JSON.stringify({ type: 'join_room', roomId: r2.room.id }));
    await cHost.waitMsg('room_state', (m) => m.room.id === r2.room.id && m.room.mySeat === 0);

    cHost.clearMsgs();
    cHost.ws.send(JSON.stringify({ type: 'set_spectator', asSpectator: true }));
    const specState = await cHost.waitMsg(
      'room_state',
      (m) => m.room.id === r2.room.id && m.room.mySeat === 'spectator'
    );
    expect(specState.room.players).toEqual([null, null]);
    expect(specState.room.spectators).toContain('HostSpec');

    const cGuest = connectWs(otherReg.token);
    await new Promise((r) => (cGuest.ws.readyState === WebSocket.OPEN ? r(undefined) : cGuest.ws.once('open', r)));
    cGuest.ws.send(JSON.stringify({ type: 'join_room', roomId: r2.room.id, asSpectator: true }));
    await cGuest.waitMsg('room_state', (m) => m.room.id === r2.room.id && m.room.mySeat === 'spectator');

    // Non-host spectator cannot add bots
    cGuest.clearMsgs();
    cGuest.ws.send(JSON.stringify({ type: 'add_bot' }));
    const guestErr = await cGuest.waitMsg('error');
    expect(guestErr.message).toContain('creador');

    // Host spectator adds 2 bots and starts the match
    cHost.clearMsgs();
    cHost.ws.send(JSON.stringify({ type: 'add_bot', seat: 0 }));
    await cHost.waitMsg('room_state', (m) => m.room.players[0]?.nickname === 'BOT');

    cHost.clearMsgs();
    cHost.ws.send(JSON.stringify({ type: 'add_bot', seat: 1 }));
    const twoBots = await cHost.waitMsg('room_state', (m) => m.room.players[1]?.nickname === 'BOT 2');
    expect(twoBots.room.players[0]?.isBot).toBe(true);
    expect(twoBots.room.players[1]?.isBot).toBe(true);

    cHost.clearMsgs();
    cHost.ws.send(JSON.stringify({ type: 'start_match' }));
    const botDuel = await cHost.waitMsg(
      'room_state',
      (m) => m.room.stage === 'dueling' && Boolean(m.room.board) && m.room.mySeat === 'spectator'
    );
    expect(botDuel.room.board?.players[0].nickname).toBe('BOT');
    expect(botDuel.room.board?.players[1].nickname).toBe('BOT 2');

    // Both spectators leave -> room closes immediately and vanishes from lobby
    cHost.ws.send(JSON.stringify({ type: 'leave_room' }));
    cGuest.ws.send(JSON.stringify({ type: 'leave_room' }));
    await new Promise((r) => setTimeout(r, 100));

    const roomsAfterAllLeft = await fetch(`${baseUrl}/api/rooms`).then((r) => r.json() as Promise<{ rooms: Array<{ id: string }> }>);
    expect(roomsAfterAllLeft.rooms.some((r) => r.id === r2.room.id)).toBe(false);

    cHost.ws.close();
    cGuest.ws.close();
  }, 15000);

  it('prevents bot surrender and preserves active dueling rooms beyond 10s on human disconnect', async () => {
    const { RoomManager } = await import('../rooms/roomManager.js');
    const { WindbotController } = await import('../engine/windbotBridge.js');

    // 1. WindbotController explicitly ignores CTOS.SURRENDER (0x14) without triggering any action
    const fakeController = Object.assign(Object.create(WindbotController.prototype), {
      opts: { label: 'no-surrender-test' },
    }) as { onPacket: (t: number, b: Buffer) => void };
    expect(() => {
      fakeController.onPacket(0x14, Buffer.alloc(0));
    }).not.toThrow();

    // 2. Active dueling room retains reconnect grace > 10s and never awards disconnect win to a bot
    vi.useFakeTimers();
    try {
      const rm = new RoomManager();
      const created = rm.createRoom(
        { id: 901, username: 'disc_human', nickname: 'Human' },
        { name: 'Grace Check', format: 'goat', mode: 'single' }
      );
      const internal = (rm as unknown as { rooms: Map<string, any> }).rooms.get(created.id);
      if (internal.emptyHumanTimer) {
        clearTimeout(internal.emptyHumanTimer);
        internal.emptyHumanTimer = null;
      }
      internal.isMatchmaking = true;
      internal.stage = 'dueling';
      internal.hasHadHuman = true;
      internal.players[0] = {
        seat: 0,
        userId: 901,
        nickname: 'Human',
        deck: null,
        ready: true,
        sideSubmitted: false,
        connected: false,
        isBot: false,
      };
      internal.players[1] = {
        seat: 1,
        userId: -1,
        nickname: 'BOT',
        deck: null,
        ready: true,
        sideSubmitted: false,
        connected: true,
        isBot: true,
      };

      const settleSpy = vi.spyOn(rm as any, 'settleMatchmakingWager');

      (rm as unknown as { evaluateRoomLifecycle: (r: any, o: { allowReconnectGrace?: boolean }) => boolean }).evaluateRoomLifecycle(
        internal,
        { allowReconnectGrace: true }
      );

      // After 30s (> previous 10s limit), active duel room must still exist
      vi.advanceTimersByTime(30_000);
      expect((rm as unknown as { rooms: Map<string, any> }).rooms.has(created.id)).toBe(true);
      expect(settleSpy).not.toHaveBeenCalled();

      // After full 120s grace expires, cleanup settles as 'draw' rather than awarding victory to BOT
      vi.advanceTimersByTime(95_000);
      expect((rm as unknown as { rooms: Map<string, any> }).rooms.has(created.id)).toBe(false);
      expect(settleSpy).toHaveBeenCalledWith(expect.anything(), 'draw');

      settleSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggers idle hot-restart only after a newer dist .js file settles and no rooms are active', async () => {
    const { startIdleHotRestartWatcher } = await import('../utils/hotRestartWatcher.js');
    const watchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yugi-hotrestart-'));
    const jsFile = path.join(watchDir, 'sample.js');
    fs.writeFileSync(jsFile, 'export const v = 1;\n', 'utf8');

    let idle = false;
    const onRestart = vi.fn();
    const watcher = startIdleHotRestartWatcher({
      watchDirs: [watchDir],
      isIdle: () => idle,
      onRestart,
      pollMs: 30,
      settleMs: 10,
    });

    try {
      // Touch file with newer mtime while busy (idle = false)
      await new Promise((r) => setTimeout(r, 25));
      const future = new Date(Date.now() - 50);
      fs.writeFileSync(jsFile, 'export const v = 2;\n', 'utf8');
      fs.utimesSync(jsFile, future, new Date(Date.now() + 50));

      await new Promise((r) => setTimeout(r, 120));
      expect(onRestart).not.toHaveBeenCalled();

      // Now mark server idle -> restart must fire on next poll
      idle = true;
      for (let i = 0; i < 20 && onRestart.mock.calls.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(onRestart).toHaveBeenCalledTimes(1);
    } finally {
      watcher.stop();
      fs.rmSync(watchDir, { recursive: true, force: true });
    }
  });
});
