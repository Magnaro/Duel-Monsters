import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CARD_TYPE, LOCATION, PHASE, POS, type DuelBoardState, type DuelPrompt } from '@yugi/shared';
import { LOGS_DIR } from '../config/paths.js';
import {
  filterMoveForBot,
  filterShuffleForBot,
  framePacket,
  MSG_ID,
  reencodeLocationQuery,
  shouldDeliverHintToBot,
  WINDBOT_QUERY_FLAGS,
} from '../engine/windbotBridge.js';
import {
  analyzeDuelLogWithLlmAsync,
  buildAndSaveCompactDuelLog,
  chooseLlmResponse,
  clearLlmPlan,
  consumeDuelLlmInvalidEntries,
  consumeLastLlmInvalid,
  extractReasoningTextFromLmStudioResponse,
  extractTextFromLmStudioResponse,
  isLlmAnalysisEnabled,
  isLlmBotEnabled,
  parseJsonFromLlmText,
  recordAiFallbackTrace,
  recordHeuristicActionCompact,
  resetLlmBotCooldown,
} from '../engine/llmBotDecider.js';

function makeQueryCard(chunks: Array<{ flag: number; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  for (const c of chunks) {
    const h = Buffer.alloc(6);
    h.writeUInt16LE(4 + c.data.length, 0);
    h.writeUInt32LE(c.flag >>> 0, 2);
    parts.push(h, c.data);
  }
  const end = Buffer.alloc(6);
  end.writeUInt16LE(4, 0);
  end.writeUInt32LE(0x80000000, 2);
  parts.push(end);
  return Buffer.concat(parts);
}

function u32Buf(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

describe('windbotBridge protocol helpers', () => {
  it('frames STOC packets with 2-byte length header', () => {
    const pkt = framePacket(0x12, Buffer.from([1, 2, 3]));
    expect(pkt.readUInt16LE(0)).toBe(4);
    expect(pkt[2]).toBe(0x12);
    expect(Array.from(pkt.subarray(3))).toEqual([1, 2, 3]);
  });

  it('reencodeLocationQuery hides opponent facedown cards and drops unknown chunks like COUNTERS/IS_PUBLIC', () => {
    const cardBuf = makeQueryCard([
      { flag: 0x01, data: u32Buf(55144522) }, // CODE
      { flag: 0x02, data: u32Buf(POS.FACEDOWN_DEFENSE) }, // POSITION
      { flag: 0x20000, data: Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]) }, // COUNTERS (desconocido para WindBot)
      { flag: 0x100000, data: Buffer.from([0]) }, // IS_PUBLIC
    ]);
    const raw = Buffer.alloc(4 + cardBuf.length + 2);
    raw.writeUInt32LE(cardBuf.length + 2, 0);
    cardBuf.copy(raw, 4);
    // segundo slot vacio (2 bytes en 0)

    const oppEncoded = reencodeLocationQuery(raw, { location: LOCATION.MZONE, ownedByBot: false });
    // Debe normalizar a 7 ranuras y ocultar code -> 0
    expect(oppEncoded.readUInt32LE(0)).toBe(oppEncoded.length - 4);
    // Primer chunk del primer slot debe ser CODE = 0
    expect(oppEncoded.readUInt32LE(6)).toBe(0x01);
    expect(oppEncoded.readUInt32LE(10)).toBe(0);

    const selfEncoded = reencodeLocationQuery(raw, { location: LOCATION.MZONE, ownedByBot: true });
    // Propias cartas boca abajo mantienen su codigo, pero sin chunks desconocidos
    expect(selfEncoded.readUInt32LE(10)).toBe(55144522);
    expect(WINDBOT_QUERY_FLAGS & 0x20000).toBe(0);
  });

  it('filterMoveForBot hides opponent hand/deck/facedown moves and preserves public ones', () => {
    const makeMove = (destCon: number, destLoc: number, destPos: number) => {
      const b = Buffer.alloc(1 + 4 + 10 + 10 + 4);
      b[0] = MSG_ID.MOVE;
      b.writeUInt32LE(123456, 1);
      b[1 + 4 + 10] = destCon;
      b[1 + 4 + 10 + 1] = destLoc;
      b.writeUInt32LE(destPos, 1 + 4 + 10 + 6);
      return b;
    };

    const oppDraw = makeMove(1, LOCATION.HAND, POS.FACEDOWN);
    expect(filterMoveForBot(oppDraw, 0).readUInt32LE(1)).toBe(0);

    const oppGrave = makeMove(1, LOCATION.GRAVE, POS.FACEUP);
    expect(filterMoveForBot(oppGrave, 0).readUInt32LE(1)).toBe(123456);

    const selfDraw = makeMove(0, LOCATION.HAND, POS.FACEDOWN);
    expect(filterMoveForBot(selfDraw, 0).readUInt32LE(1)).toBe(123456);
  });

  it('filterShuffleForBot zeroes opponent codes', () => {
    const msg = Buffer.alloc(6 + 8);
    msg[0] = MSG_ID.SHUFFLE_HAND;
    msg[1] = 1;
    msg.writeUInt32LE(2, 2);
    msg.writeUInt32LE(111, 6);
    msg.writeUInt32LE(222, 10);

    const forBot0 = filterShuffleForBot(msg, 0);
    expect(forBot0.readUInt32LE(6)).toBe(0);
    expect(forBot0.readUInt32LE(10)).toBe(0);

    const forBot1 = filterShuffleForBot(msg, 1);
    expect(forBot1.readUInt32LE(6)).toBe(111);
  });

  it('shouldDeliverHintToBot respects player-scoped hint rules', () => {
    const makeHint = (type: number, player: number) => Buffer.from([MSG_ID.HINT, type, player]);
    expect(shouldDeliverHintToBot(makeHint(3, 0), 0)).toBe(true); // HINT_SELECTMSG para bot
    expect(shouldDeliverHintToBot(makeHint(3, 1), 0)).toBe(false); // HINT_SELECTMSG del rival
    expect(shouldDeliverHintToBot(makeHint(4, 1), 0)).toBe(true); // HINT_OPSELECTED del rival
    expect(shouldDeliverHintToBot(makeHint(4, 0), 0)).toBe(false);
  });

  it('extracts and parses JSON from LM Studio v1 chat response formats', () => {
    const outFormat = { output: [{ type: 'message', content: '```json\n{"choice": 2}\n```' }] };
    const text1 = extractTextFromLmStudioResponse(outFormat);
    expect(parseJsonFromLlmText(text1)).toEqual({ choice: 2 });

    const choicesFormat = { choices: [{ message: { content: 'Respuesta: {"indices": [1], "cancel": false}' } }] };
    const text2 = extractTextFromLmStudioResponse(choicesFormat);
    expect(parseJsonFromLlmText(text2)).toEqual({ indices: [1], cancel: false });

    // Caso real de LM Studio con bloque reasoning previo que incluye llaves rotas / ejemplos JSON
    const withReasoning = {
      output: [
        {
          type: 'reasoning',
          content: 'Thinking Process:\n1. Analyze {0, 1, 2} or {"choices":[99]}...\nLet us pick 0 and 1.',
        },
        {
          type: 'message',
          content: '```json\n{\n  "choices": [0, 1]\n}\n```',
        },
      ],
    };
    const text3 = extractTextFromLmStudioResponse(withReasoning);
    expect(parseJsonFromLlmText(text3)).toEqual({ choices: [0, 1] });

    // Texto con llaves previas en prosa sin bloques markdown
    expect(parseJsonFromLlmText('Opciones {0, 1}. Mi decisión final es {"choices": [2, 3]}')).toEqual({
      choices: [2, 3],
    });
  });

  beforeAll(() => {
    process.env.LM_STUDIO_ENABLED = '1';
  });

  afterAll(() => {
    delete process.env.LM_STUDIO_ENABLED;
  });

  it('chains multiple actions from a single LLM {"choices":[...]} reply without extra HTTP calls', async () => {
    resetLlmBotCooldown();
    clearLlmPlan('test-chain');

    const makePlayer = (seat: 0 | 1) => ({
      seat,
      nickname: `P${seat}`,
      lp: 8000,
      deckCount: 35,
      extraCount: 0,
      extraFaceupCount: 0,
      graveCount: 0,
      handCount: 3,
      hand: [],
      mzone: [null, null, null, null, null, null, null],
      szone: [null, null, null, null, null, null, null, null],
      grave: [],
      banished: [],
    });
    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 2,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [makePlayer(0), makePlayer(1)],
    };

    const optSummon = { index: 0, code: 97590747, visualId: 97590747, name: 'La Jinn', controller: 0 as const, location: LOCATION.HAND, sequence: 0 };
    const optSet1 = { index: 0, code: 44095762, visualId: 44095762, name: 'Mirror Force', controller: 0 as const, location: LOCATION.HAND, sequence: 1 };
    const optSet2 = { index: 1, code: 60082869, visualId: 60082869, name: 'Dust Tornado', controller: 0 as const, location: LOCATION.HAND, sequence: 2 };

    const prompt1: DuelPrompt = {
      type: 'idle_cmd',
      player: 0,
      actions: {
        summon: [optSummon],
        spsummon: [],
        repos: [],
        mset: [],
        sset: [optSet1, optSet2],
        activate: [],
        toBattlePhase: true,
        toEndPhase: true,
      },
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ output: [{ type: 'message', content: '{"choices":[0, 1, 2, 3]}' }] }),
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const r1 = await chooseLlmResponse(prompt1, board, 0, 'test-chain');
      expect(r1).toEqual({ type: 'idle_cmd', actionType: 0, index: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Siguiente idle_cmd: La Jinn ya fue invocada, quedan los 2 sets (indices reordenados a 0 y 1)
      const prompt2: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [optSet1, optSet2],
          activate: [],
          toBattlePhase: true,
          toEndPhase: true,
        },
      };
      const r2 = await chooseLlmResponse(prompt2, board, 0, 'test-chain');
      expect(r2).toEqual({ type: 'idle_cmd', actionType: 4, index: 0 });

      const prompt3: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [{ ...optSet2, index: 0 }],
          activate: [],
          toBattlePhase: true,
          toEndPhase: true,
        },
      };
      const r3 = await chooseLlmResponse(prompt3, board, 0, 'test-chain');
      expect(r3).toEqual({ type: 'idle_cmd', actionType: 4, index: 0 });

      const prompt4: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [],
          activate: [],
          toBattlePhase: true,
          toEndPhase: true,
        },
      };
      const r4 = await chooseLlmResponse(prompt4, board, 0, 'test-chain');
      expect(r4).toEqual({ type: 'idle_cmd', actionType: 6, index: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(1); // ¡Solo 1 llamada al LLM para las 4 acciones!
    } finally {
      globalThis.fetch = prevFetch;
      clearLlmPlan('test-chain');
    }
  });

  it('preserves chained plan across intermediate select_place and optional self select_chain prompts', async () => {
    resetLlmBotCooldown();
    clearLlmPlan('test-subprompts');

    const makePlayer = (seat: 0 | 1) => ({
      seat,
      nickname: `P${seat}`,
      lp: 8000,
      deckCount: 35,
      extraCount: 0,
      extraFaceupCount: 0,
      graveCount: 0,
      handCount: 3,
      hand: [],
      mzone: [null, null, null, null, null, null, null],
      szone: [null, null, null, null, null, null, null, null],
      grave: [],
      banished: [],
    });
    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 3,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [makePlayer(0), makePlayer(1)],
    };

    const optSet1 = { index: 0, code: 44095762, visualId: 44095762, name: 'Mirror Force', controller: 0 as const, location: LOCATION.HAND, sequence: 0 };
    const optSet2 = { index: 1, code: 60082869, visualId: 60082869, name: 'Dust Tornado', controller: 0 as const, location: LOCATION.HAND, sequence: 1 };
    const optAct = { index: 0, code: 55144522, visualId: 55144522, name: 'Pot of Greed', controller: 0 as const, location: LOCATION.HAND, sequence: 2 };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        output: [
          { type: 'reasoning', content: 'Thinking Process: set 2 traps and activate Pot of Greed {"choices":[99]}' },
          { type: 'message', content: '{"choices":[1, 2, 0]}' },
        ],
      }),
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      // options order in idle_cmd: 0=activate(Pot of Greed), 1=sset(Mirror Force), 2=sset(Dust Tornado), 3=toEndPhase
      const idle1: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [optSet1, optSet2],
          activate: [optAct],
          toBattlePhase: false,
          toEndPhase: true,
        },
      };
      const r1 = await chooseLlmResponse(idle1, board, 0, 'test-subprompts');
      expect(r1).toEqual({ type: 'idle_cmd', actionType: 4, index: 0 }); // Set Mirror Force
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Sub-prompt select_place para Mirror Force (zonas S/T propias libres: bits 8..12 = 0)
      const placePrompt: DuelPrompt = {
        type: 'select_place',
        player: 0,
        count: 1,
        fieldMask: ~0x1f00 >>> 0,
      };
      const rPlace1 = await chooseLlmResponse(placePrompt, board, 0, 'test-subprompts');
      expect(rPlace1).toEqual({
        type: 'select_place',
        places: [{ player: 0, location: LOCATION.SZONE, sequence: 2 }],
      });

      // Siguiente idle_cmd: debe ejecutar Set Dust Tornado de la cola sin volver a llamar a fetch
      const idle2: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [{ ...optSet2, index: 0 }],
          activate: [optAct],
          toBattlePhase: false,
          toEndPhase: true,
        },
      };
      const r2 = await chooseLlmResponse(idle2, board, 0, 'test-subprompts');
      expect(r2).toEqual({ type: 'idle_cmd', actionType: 4, index: 0 }); // Set Dust Tornado

      // Otro select_place + un select_chain opcional propio
      const rPlace2 = await chooseLlmResponse(placePrompt, board, 0, 'test-subprompts');
      expect(rPlace2?.type).toBe('select_place');

      const selfChainPrompt: DuelPrompt = {
        type: 'select_chain',
        player: 0,
        forced: false,
        speCount: 1,
        cards: [{ index: 0, code: 5318639, visualId: 5318639, name: 'Mystical Space Typhoon', controller: 0, location: LOCATION.HAND, sequence: 0 }],
      };
      const rChain = await chooseLlmResponse(selfChainPrompt, board, 0, 'test-subprompts');
      expect(rChain).toEqual({ type: 'select_chain', index: -1 });

      // Tercer idle_cmd: debe activar Pot of Greed de la cola sin haber llamado a fetch de nuevo
      const idle3: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [],
          activate: [optAct],
          toBattlePhase: false,
          toEndPhase: true,
        },
      };
      const r3 = await chooseLlmResponse(idle3, board, 0, 'test-subprompts');
      expect(r3).toEqual({ type: 'idle_cmd', actionType: 5, index: 0 }); // Activar Pot of Greed
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = prevFetch;
      clearLlmPlan('test-subprompts');
    }
  });

  it('accepts flexible JSON keys on select_card and logs invalid LLM responses cleanly', async () => {
    resetLlmBotCooldown();
    consumeDuelLlmInvalidEntries('test-flex');

    const makePlayer = (seat: 0 | 1) => ({
      seat,
      nickname: `P${seat}`,
      lp: 8000,
      deckCount: 35,
      extraCount: 0,
      extraFaceupCount: 0,
      graveCount: 0,
      handCount: 2,
      hand: [],
      mzone: [null, null, null, null, null, null, null],
      szone: [null, null, null, null, null, null, null, null],
      grave: [],
      banished: [],
    });
    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 4,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [makePlayer(0), makePlayer(1)],
    };
    const selectCardPrompt: DuelPrompt = {
      type: 'select_card',
      player: 0,
      cancelable: false,
      min: 1,
      max: 1,
      hintMsg: 502,
      cards: [
        { index: 0, code: 1, visualId: 1, name: 'Card A', controller: 1, location: LOCATION.MZONE, sequence: 0 },
        { index: 1, code: 2, visualId: 2, name: 'Card B', controller: 1, location: LOCATION.MZONE, sequence: 1 },
      ],
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ output: [{ type: 'message', content: '{"choices":[1]}' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ output: [{ type: 'message', content: '{"choices":[99]}' }] }),
      });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      // 1) {"choices":[1]} en select_card debe aceptarse aunque la clave sugerida sea "indices"
      const okResp = await chooseLlmResponse(selectCardPrompt, board, 0, 'test-flex-1');
      expect(okResp).toEqual({ type: 'select_card', indices: [1] });
      expect(consumeLastLlmInvalid('test-flex-1')).toBeNull();

      // 2) {"choices":[99]} fuera de rango debe devolver null y registrar LLM-INVALID
      const badResp = await chooseLlmResponse(selectCardPrompt, board, 0, 'test-flex-1');
      expect(badResp).toBeNull();
      const lastInv = consumeLastLlmInvalid('test-flex-1');
      expect(lastInv).not.toBeNull();
      expect(lastInv?.reason).toBe('INVALID_CHOICE');
      const duelInvs = consumeDuelLlmInvalidEntries('test-flex');
      expect(duelInvs.length).toBe(1);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('sends reasoning="on" and resolves JSON from message or reasoning fallback', async () => {
    resetLlmBotCooldown();
    clearLlmPlan('test-reasoning-fallback');

    // parseJsonFromLlmText fallback inside unclosed/only <think>
    expect(parseJsonFromLlmText('<think>Analizo opciones... {"choices":[1]}')).toEqual({ choices: [1] });
    expect(extractReasoningTextFromLmStudioResponse({ output: [{ type: 'reasoning', content: 'Paso 1: {"choices":[0]}' }] })).toContain(
      '{"choices":[0]}'
    );

    const makePlayer = (seat: 0 | 1) => ({
      seat,
      nickname: seat === 0 ? 'Bot' : 'Opp',
      lp: 8000,
      deckCount: 35,
      extraCount: 0,
      extraFaceupCount: 0,
      handCount: 3,
      hand: [],
      mzone: [],
      szone: [],
      grave: [],
      banished: [],
    });
    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 3,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [makePlayer(0), makePlayer(1)],
    };
    const selectCardPrompt: DuelPrompt = {
      type: 'select_card',
      player: 0,
      cancelable: false,
      min: 1,
      max: 1,
      hintMsg: 502,
      cards: [
        { index: 0, code: 1, visualId: 1, name: 'Card A', controller: 1, location: LOCATION.MZONE, sequence: 0 },
        { index: 1, code: 2, visualId: 2, name: 'Card B', controller: 1, location: LOCATION.MZONE, sequence: 1 },
      ],
    };

    const fetchMock = vi
      .fn()
      // 1) Respuesta con reasoning + message normal
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          output: [
            { type: 'reasoning', content: 'Thinking: Card B is better.' },
            { type: 'message', content: '```json\n{"choices":[1]}\n```' },
          ],
        }),
      })
      // 2) Respuesta solo con bloque reasoning (sin message) conteniendo JSON final
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          output: [
            {
              type: 'reasoning',
              content: 'Ejemplo {"choices":[<idx>]} -> analizamos y elegimos la opcion 0.\nFinal: {"choices":[0]}',
            },
          ],
        }),
      });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const r1 = await chooseLlmResponse(selectCardPrompt, board, 0, 'test-reasoning-fallback');
      expect(r1).toEqual({ type: 'select_card', indices: [1] });
      const sentBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
      expect(sentBody.reasoning).toBe('on');

      const r2 = await chooseLlmResponse(selectCardPrompt, board, 0, 'test-reasoning-fallback');
      expect(r2).toEqual({ type: 'select_card', indices: [0] });
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('writes human-readable AI combat report with strategy, queue, fallbacks and errors', async () => {
    resetLlmBotCooldown();
    const label = 'test-report-duel-s0';
    clearLlmPlan(label);

    const makePlayer = (seat: 0 | 1) => ({
      seat,
      nickname: seat === 0 ? 'BotIA' : 'Rival',
      lp: 8000,
      deckCount: 35,
      extraCount: 0,
      extraFaceupCount: 0,
      handCount: 3,
      hand: [],
      mzone: [],
      szone: [],
      grave: [],
      banished: [],
    });
    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 1,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [makePlayer(0), makePlayer(1)],
    };
    const optSummon = { index: 0, code: 97590747, visualId: 97590747, name: 'La Jinn', controller: 0 as const, location: LOCATION.HAND, sequence: 0 };
    const idle1: DuelPrompt = {
      type: 'idle_cmd',
      player: 0,
      actions: {
        summon: [optSummon],
        spsummon: [],
        repos: [],
        mset: [],
        sset: [],
        activate: [],
        toBattlePhase: false,
        toEndPhase: true,
      },
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          output: [
            { type: 'reasoning', content: 'Conviene invocar a La Jinn para presionar y luego terminar el turno.' },
            { type: 'message', content: '{"choices":[0, 1]}' },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          output: [{ type: 'message', content: 'texto no json sin llaves' }],
        }),
      });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const testDuelId = 'unit_ai_report_test';
    const reportPath = path.join(LOGS_DIR, 'ai-duels', `combate_${testDuelId}.md`);
    const compactPath = path.join(LOGS_DIR, 'Logs de IA sin procesar', `duel_${testDuelId}.txt`);

    try {
      await chooseLlmResponse(idle1, board, 0, label); // 1. Consulta LLM y encola [summon, end]
      await chooseLlmResponse(idle1, board, 0, label); // 2. Consume paso de cola (end)
      await chooseLlmResponse(idle1, board, 0, label); // 3. Nueva consulta -> NON_JSON error
      recordAiFallbackTrace({
        label,
        turn: 1,
        phase: PHASE.MAIN1,
        promptType: 'idle_cmd',
        engine: 'WindBot',
        detail: 'Fallback de prueba tras NON_JSON.',
      });

      buildAndSaveCompactDuelLog({
        duelId: testDuelId,
        p0Name: 'BotIA',
        p0Deck: 'GoatBeat',
        p1Name: 'Rival',
        p1Deck: 'Starter',
        winnerText: 'BotIA',
        finalBoard: board,
        llmLabelPrefix: 'test-report-duel',
      });

      expect(fs.existsSync(reportPath)).toBe(true);
      const md = fs.readFileSync(reportPath, 'utf8');
      expect(md).toContain('# Informe de Combate IA');
      expect(md).toContain('Estrategia / Razonamiento del bot');
      expect(md).toContain('Conviene invocar a La Jinn para presionar');
      expect(md).toContain('Cola de acciones pendiente');
      expect(md).toContain('Errores detectados');
      expect(md).toContain('La respuesta no se pudo parsear como JSON válido');
      expect(md).toContain('Resuelto por WindBot');
    } finally {
      globalThis.fetch = prevFetch;
      clearLlmPlan(label);
      if (fs.existsSync(reportPath)) fs.unlinkSync(reportPath);
      if (fs.existsSync(compactPath)) fs.unlinkSync(compactPath);
    }
  });

  it('skips LLM calls on identical select_card options, idle Battle entry, and clearly winning face-up attacks', async () => {
    resetLlmBotCooldown();
    clearLlmPlan('test-shortcuts-fast');
    const fetchMock = vi.fn();
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const boardWithAtk: DuelBoardState = {
        format: 'goat',
        turnCount: 3,
        turnPlayer: 0,
        phase: PHASE.MAIN1,
        activeChains: [],
        logs: [],
        players: [
          {
            seat: 0,
            nickname: 'Bot',
            lp: 8000,
            deckCount: 30,
            extraCount: 0,
            extraFaceupCount: 0,
            hand: [],
            mzone: [
              null,
              null,
              {
                code: 5000001,
                visualId: 5000001,
                name: 'Behemoth',
                position: POS.FACEUP_ATTACK,
                atk: 2700,
                def: 1500,
                level: 7,
                race: 0,
                attribute: 0,
                type: 0,
                controller: 0,
                location: LOCATION.MZONE,
                sequence: 2,
                counters: 0,
              },
              null,
              null,
              null,
              null,
            ],
            szone: [],
            grave: [],
            banished: [],
          },
          {
            seat: 1,
            nickname: 'Opp',
            lp: 450,
            deckCount: 30,
            extraCount: 0,
            extraFaceupCount: 0,
            hand: [],
            mzone: [
              null,
              null,
              {
                code: 5000002,
                visualId: 5000002,
                name: 'Vampire Lord',
                position: POS.FACEUP_ATTACK,
                atk: 2000,
                def: 1500,
                level: 5,
                race: 0,
                attribute: 0,
                type: 0,
                controller: 1,
                location: LOCATION.MZONE,
                sequence: 2,
                counters: 0,
              },
              null,
              null,
              null,
              null,
            ],
            szone: [],
            grave: [],
            banished: [],
          },
        ],
      };

      // 1) Identical Deck options (Thunder Dragon) -> shortcut selects max
      const tdPrompt: DuelPrompt = {
        type: 'select_card',
        player: 0,
        cancelable: false,
        min: 0,
        max: 2,
        hintMsg: 506,
        cards: [
          { index: 0, code: 31786629, visualId: 31786629, name: 'Thunder Dragon', controller: 0, location: LOCATION.DECK, sequence: 0 },
          { index: 1, code: 31786629, visualId: 31786629, name: 'Thunder Dragon', controller: 0, location: LOCATION.DECK, sequence: 1 },
        ],
      };
      expect(await chooseLlmResponse(tdPrompt, boardWithAtk, 0, 'test-shortcuts-fast')).toEqual({
        type: 'select_card',
        indices: [0, 1],
      });

      // 2) idle_cmd with only repos + toBattlePhase + toEndPhase -> enters Battle Phase automatically
      const idleOnlyRepos: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [{ index: 0, code: 5000001, visualId: 5000001, name: 'Behemoth', controller: 0, location: LOCATION.MZONE, sequence: 2 }],
          mset: [],
          sset: [],
          activate: [],
          toBattlePhase: true,
          toEndPhase: true,
        },
      };
      expect(await chooseLlmResponse(idleOnlyRepos, boardWithAtk, 0, 'test-shortcuts-fast')).toEqual({
        type: 'idle_cmd',
        actionType: 6,
        index: 0,
      });

      // 3) battle_cmd with 2700 ATK vs 2000 ATK face-up -> attacks automatically
      const battlePrompt: DuelPrompt = {
        type: 'battle_cmd',
        player: 0,
        actions: {
          attack: [{ index: 0, code: 5000001, visualId: 5000001, name: 'Behemoth', controller: 0, location: LOCATION.MZONE, sequence: 2 }],
          activate: [],
          toMainPhase2: true,
          toEndPhase: true,
        },
      };
      expect(await chooseLlmResponse(battlePrompt, boardWithAtk, 0, 'test-shortcuts-fast')).toEqual({
        type: 'battle_cmd',
        actionType: 1,
        index: 0,
      });

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('prevents truncated reasoning false-positives, suicidal activations, Creature Swap blunders, wasted battle buffs, and skipped Battle Phases', async () => {
    resetLlmBotCooldown();
    const label = 'test-duel-log-regressions';
    clearLlmPlan(label);

    const makeMon = (code: number, name: string, controller: 0 | 1, sequence: number, atk: number, def = 1000) => ({
      code,
      visualId: code,
      name,
      position: POS.FACEUP_ATTACK,
      atk,
      def,
      level: 4,
      race: 0,
      attribute: 0,
      type: 0,
      controller,
      location: LOCATION.MZONE,
      sequence,
      counters: 0,
    });

    const boardEmptyOpp: DuelBoardState = {
      format: 'goat',
      turnCount: 4,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [
        {
          seat: 0,
          nickname: 'Bot',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [
            makeMon(1, 'Swarm of Scarabs', 0, 0, 500, 1000),
            makeMon(33184167, 'Tribe-Infecting Virus', 0, 1, 1600, 1000),
            makeMon(35052053, 'Insect Knight', 0, 2, 1900, 1500),
            null,
            null,
            null,
            null,
          ],
          szone: [],
          grave: [],
          banished: [],
        },
        {
          seat: 1,
          nickname: 'Opp',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [null, null, null, null, null, null, null],
          szone: [],
          grave: [],
          banished: [],
        },
      ],
    };

    const fetchMock = vi
      .fn()
      // 1) Truncated reasoning with quoted {"cancel": true} early in thought -> must NOT resolve to cancel: true
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          output: [
            {
              type: 'reasoning',
              content:
                '1. Analyze Selection: prompt mentioned {"cancel": true} earlier. ' +
                '2. Evaluating board state carefully across many sentences so the early example is far behind the 180-char tail window and never matched by mistake when generation cuts off mid-word in step 6: I will choose index 0 targeti',
            },
          ],
        }),
      })
      // 2) Main Phase 1 with winning attack on board where LLM mistakenly chains [Set Trap, End Phase] -> End Phase upgraded to Battle Phase!
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          output: [{ type: 'message', content: '{"choices":[0, 2]}' }],
        }),
      });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      // A) select_chain without active plan delegates directly to WindBot (null, 0 HTTP calls)
      const chainPrompt: DuelPrompt = {
        type: 'select_chain',
        player: 0,
        forced: false,
        speCount: 1,
        cards: [{ index: 0, code: 12607053, visualId: 12607053, name: 'Waboku', controller: 0, location: LOCATION.SZONE, sequence: 0 }],
      };
      expect(await chooseLlmResponse(chainPrompt, boardEmptyOpp, 0, label)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();

      // B) Truncated reasoning on cancelable select_card returns null (NON_JSON) instead of false {"cancel": true}, and sends max_output_tokens=1400
      const cancelableSelect: DuelPrompt = {
        type: 'select_card',
        player: 0,
        cancelable: true,
        min: 1,
        max: 1,
        hintMsg: 502,
        cards: [
          { index: 0, code: 10, visualId: 10, name: 'Beta', controller: 1, location: LOCATION.MZONE, sequence: 0 },
          { index: 1, code: 11, visualId: 11, name: 'Alpha', controller: 1, location: LOCATION.MZONE, sequence: 1 },
        ],
      };
      expect(await chooseLlmResponse(cancelableSelect, boardEmptyOpp, 0, label)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sentBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
      expect(sentBody.max_output_tokens).toBe(1400);
      consumeLastLlmInvalid(label);

      // C) idle_cmd with Tribe-Infecting Virus + Heavy Storm against empty opponent board filters both out,
      //    leaving only Trap set (0), Battle (1), End (2); LLM's [0, 2] upgrades trailing End -> Battle!
      const idlePrompt: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [{ index: 0, code: 44095762, visualId: 44095762, name: 'Mirror Force', controller: 0, location: LOCATION.HAND, sequence: 0 }],
          activate: [
            { index: 0, code: 33184167, visualId: 33184167, name: 'Tribe-Infecting Virus', controller: 0, location: LOCATION.MZONE, sequence: 1 },
            { index: 1, code: 19613556, visualId: 19613556, name: 'Heavy Storm', controller: 0, location: LOCATION.HAND, sequence: 1 },
          ],
          toBattlePhase: true,
          toEndPhase: true,
        },
      };
      const firstAction = await chooseLlmResponse(idlePrompt, boardEmptyOpp, 0, label);
      expect(firstAction).toEqual({ type: 'idle_cmd', actionType: 4, index: 0 }); // Set Mirror Force
      const idleBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string) as Record<string, unknown>;
      expect(String(idleBody.input)).not.toContain('Activar carta/efecto: Tribe-Infecting Virus');
      expect(String(idleBody.input)).not.toContain('Activar carta/efecto: Heavy Storm');

      // Next step from queue must be upgraded to Battle Phase (actionType 6) instead of End Phase (actionType 7)!
      const secondAction = await chooseLlmResponse({ ...idlePrompt, actions: { ...idlePrompt.actions, sset: [] } }, boardEmptyOpp, 0, label);
      expect(secondAction).toEqual({ type: 'idle_cmd', actionType: 6, index: 0 });

      // D) battle_cmd with 0 attackers left and only Reinforcements (+500 ATK buff) in activate transitions to Main2 without wasting Reinforcements
      const battleWithOnlyBuff: DuelPrompt = {
        type: 'battle_cmd',
        player: 0,
        actions: {
          attack: [],
          activate: [{ index: 0, code: 17814387, visualId: 17814387, name: 'Reinforcements', controller: 0, location: LOCATION.SZONE, sequence: 0 }],
          toMainPhase2: true,
          toEndPhase: true,
        },
      };
      expect(await chooseLlmResponse(battleWithOnlyBuff, boardEmptyOpp, 0, label)).toEqual({
        type: 'battle_cmd',
        actionType: 2,
        index: 0,
      });

      // E) Creature Swap activation followed by own-monster selection picks lowest ATK monster (Swarm of Scarabs, index 0, 500 ATK)
      const boardWithOppMon: DuelBoardState = {
        ...boardEmptyOpp,
        players: [
          boardEmptyOpp.players[0],
          {
            ...boardEmptyOpp.players[1],
            mzone: [null, null, makeMon(99, 'Boss Dragon', 1, 2, 2400, 2000), null, null, null, null],
          },
        ],
      };
      // Trigger Creature Swap via shortcut (single option) or plan? Here test select_card after activating Creature Swap:
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ output: [{ type: 'message', content: '{"choices":[0]}' }] }),
      });
      const activateSwapIdle: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [],
          activate: [{ index: 0, code: 31036355, visualId: 31036355, name: 'Creature Swap', controller: 0, location: LOCATION.HAND, sequence: 0 }],
          toBattlePhase: false,
          toEndPhase: true,
        },
      };
      await chooseLlmResponse(activateSwapIdle, boardWithOppMon, 0, label);

      const swapPickPrompt: DuelPrompt = {
        type: 'select_card',
        player: 0,
        cancelable: false,
        min: 1,
        max: 1,
        hintMsg: 509,
        cards: [
          { index: 0, code: 35052053, visualId: 35052053, name: 'Insect Knight', controller: 0, location: LOCATION.MZONE, sequence: 2 },
          { index: 1, code: 1, visualId: 1, name: 'Swarm of Scarabs', controller: 0, location: LOCATION.MZONE, sequence: 0 },
        ],
      };
      // Swarm of Scarabs is at index 1 in swapPickPrompt.cards (sequence 0 on board with 500 ATK) -> must pick [1]!
      expect(await chooseLlmResponse(swapPickPrompt, boardWithOppMon, 0, label)).toEqual({
        type: 'select_card',
        indices: [1],
      });
    } finally {
      globalThis.fetch = prevFetch;
      clearLlmPlan(label);
      consumeDuelLlmInvalidEntries(label);
    }
  });

  it('blocks trap activations across LLM and BotPlayer while Jinzo or Royal Decree is face-up on field', async () => {
    resetLlmBotCooldown();
    const label = 'test-trap-negator';
    clearLlmPlan(label);

    const { isTrapNegatedOnField } = await import('@yugi/shared');
    const { cardDatabase } = await import('../cards/cardDatabase.js');
    const { BotPlayer } = await import('../engine/botPlayer.js');
    cardDatabase.init();

    const boardWithDecree: DuelBoardState = {
      format: 'goat',
      turnCount: 6,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [
        {
          seat: 0,
          nickname: 'Bot',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [],
          szone: [],
          grave: [],
          banished: [],
        },
        {
          seat: 1,
          nickname: 'Opp',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [],
          szone: [
            null,
            null,
            {
              code: 51452091,
              visualId: 51452091,
              name: 'Royal Decree',
              position: POS.FACEUP_ATTACK,
              atk: 0,
              def: 0,
              level: 0,
              race: 0,
              attribute: 0,
              type: 4,
              controller: 1,
              location: LOCATION.SZONE,
              sequence: 2,
              counters: 0,
            },
          ],
          grave: [],
          banished: [],
        },
      ],
    };

    expect(isTrapNegatedOnField(boardWithDecree)).toBe(true);

    // 1) LLM idle_cmd must filter out Trap activations (e.g. Call of the Haunted 97077563) and skip LLM call when only End Phase remains
    const fetchMock = vi.fn();
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const idleOnlyTrap: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [],
          activate: [
            { index: 0, code: 97077563, visualId: 97077563, name: 'Call of the Haunted', controller: 0, location: LOCATION.SZONE, sequence: 0 },
          ],
          toBattlePhase: false,
          toEndPhase: true,
        },
      };
      // Since Call of the Haunted is filtered out in buildPromptConversion, check prompt text does not include it;
      // and in battle_cmd it shortcuts directly to Main2/End without calling fetch!
      const battleWithTrap: DuelPrompt = {
        type: 'battle_cmd',
        player: 0,
        actions: {
          attack: [],
          activate: [
            { index: 0, code: 12607053, visualId: 12607053, name: 'Waboku', controller: 0, location: LOCATION.SZONE, sequence: 1 },
          ],
          toMainPhase2: true,
          toEndPhase: true,
        },
      };
      expect(await chooseLlmResponse(battleWithTrap, boardWithDecree, 0, label)).toEqual({
        type: 'battle_cmd',
        actionType: 2,
        index: 0,
      });
      expect(fetchMock).not.toHaveBeenCalled();

      // 2) select_effectyn for a Trap returns false immediately
      const trapEffPrompt: DuelPrompt = {
        type: 'select_effectyn',
        player: 0,
        code: 12607053,
        visualId: 12607053,
        name: 'Waboku',
        desc: 0,
      };
      expect(await chooseLlmResponse(trapEffPrompt, boardWithDecree, 0, label)).toEqual({
        type: 'select_yesno',
        yes: false,
      });

      // 3) BotPlayer select_chain passes (-1) instead of chaining Waboku under Royal Decree
      const bot = new BotPlayer();
      const chainResp = bot.chooseResponse(
        {
          type: 'select_chain',
          player: 0,
          forced: false,
          speCount: 1,
          cards: [{ index: 0, code: 12607053, visualId: 12607053, name: 'Waboku', controller: 0, location: LOCATION.SZONE, sequence: 1 }],
        },
        6,
        { ...boardWithDecree, turnPlayer: 1, phase: PHASE.END }
      );
      expect(chainResp).toEqual({ type: 'select_chain', index: -1 });

      // 4) idleOnlyTrap filters out Call of the Haunted, leaving only End Phase -> shortcuts in 0 HTTP calls
      expect(await chooseLlmResponse(idleOnlyTrap, boardWithDecree, 0, label)).toEqual({
        type: 'idle_cmd',
        actionType: 7,
        index: 0,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = prevFetch;
      clearLlmPlan(label);
    }
  });

  it('prevents sacrificing DMoC for Shapesnatch, empty Dimension Fusion, 0-left Thunder Dragon discards, bad Special Summon positions, and skipped pure-upside triggers', async () => {
    resetLlmBotCooldown();
    const label = 'test-c60141-regressions';
    clearLlmPlan(label);

    const { cardDatabase } = await import('../cards/cardDatabase.js');
    const { BotPlayer } = await import('../engine/botPlayer.js');
    cardDatabase.init();

    const dmocOnField = {
      code: 40737112,
      visualId: 40737112,
      name: 'Dark Magician of Chaos',
      position: POS.FACEUP_ATTACK,
      atk: 2800,
      def: 2600,
      level: 8,
      race: 0,
      attribute: 0,
      type: CARD_TYPE.MONSTER | CARD_TYPE.EFFECT,
      controller: 0 as const,
      location: LOCATION.MZONE,
      sequence: 2,
      counters: 0,
    };

    const tdCard = {
      code: 31786629,
      visualId: 31786629,
      name: 'Thunder Dragon',
      position: 0,
      atk: 1600,
      def: 1500,
      level: 5,
      race: 0,
      attribute: 0,
      type: CARD_TYPE.MONSTER | CARD_TYPE.EFFECT,
      controller: 0 as const,
      location: LOCATION.HAND,
      sequence: 0,
      counters: 0,
    };

    const oppBanishedMon = {
      code: 90908427,
      visualId: 90908427,
      name: 'Steel Ogre Grotto #2',
      position: 0,
      atk: 1900,
      def: 2200,
      level: 6,
      race: 0,
      attribute: 0,
      type: CARD_TYPE.MONSTER,
      controller: 1 as const,
      location: LOCATION.REMOVED,
      sequence: 0,
      counters: 0,
    };

    const boardTurn1: DuelBoardState = {
      format: 'goat',
      turnCount: 1,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [
        {
          seat: 0,
          nickname: 'Bot',
          lp: 5000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [tdCard, { ...tdCard, sequence: 1 }],
          mzone: [null, null, dmocOnField, null, null, null, null],
          szone: [],
          grave: [{ ...tdCard, location: LOCATION.GRAVE }],
          banished: [],
        },
        {
          seat: 1,
          nickname: 'Opp',
          lp: 7100,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [null, null, null, null, null, null, null],
          szone: [],
          grave: [],
          banished: [oppBanishedMon],
        },
      ],
    };

    const fetchMock = vi.fn();
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      // 1) Shapesnatch (4035199, Lv5, 1200 ATK) summon/set, Dimension Fusion (23557835, 0 own banished vs 1 opp banished),
      //    and Thunder Dragon (31786629, 1 in GY + 2 in hand = 0 in Deck) are ALL blocked -> only End Phase remains (0 HTTP calls!)
      const badIdle: DuelPrompt = {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [{ index: 0, code: 4035199, visualId: 4035199, name: 'Shapesnatch', controller: 0, location: LOCATION.HAND, sequence: 2 }],
          spsummon: [],
          repos: [],
          mset: [{ index: 0, code: 4035199, visualId: 4035199, name: 'Shapesnatch', controller: 0, location: LOCATION.HAND, sequence: 2 }],
          sset: [],
          activate: [
            { index: 0, code: 23557835, visualId: 23557835, name: 'Dimension Fusion', controller: 0, location: LOCATION.HAND, sequence: 3 },
            { index: 1, code: 31786629, visualId: 31786629, name: 'Thunder Dragon', controller: 0, location: LOCATION.HAND, sequence: 0 },
          ],
          toBattlePhase: false,
          toEndPhase: true,
        },
      };
      expect(await chooseLlmResponse(badIdle, boardTurn1, 0, label)).toEqual({
        type: 'idle_cmd',
        actionType: 7,
        index: 0,
      });

      // 2) BotPlayer also refuses to sacrifice DMoC (2800 ATK) for Shapesnatch (1200 ATK)
      const bot = new BotPlayer();
      expect(bot.chooseResponse(badIdle, 1, boardTurn1)).toEqual({
        type: 'idle_cmd',
        actionType: 7,
        index: 0,
      });

      // 3) select_position: DMoC (2800/2600) in Main Phase 1 -> FACEUP_ATTACK; D.D. Warrior Lady (1500/1600) in Main Phase 2 -> FACEUP_DEFENSE
      expect(
        await chooseLlmResponse(
          {
            type: 'select_position',
            player: 0,
            code: 40737112,
            visualId: 40737112,
            name: 'Dark Magician of Chaos',
            positions: POS.FACEUP_ATTACK | POS.FACEUP_DEFENSE,
          },
          { ...boardTurn1, turnCount: 7, phase: PHASE.MAIN1 },
          0,
          label
        )
      ).toEqual({ type: 'select_position', position: POS.FACEUP_ATTACK });

      expect(
        await chooseLlmResponse(
          {
            type: 'select_position',
            player: 0,
            code: 37043180,
            visualId: 37043180,
            name: 'D.D. Warrior Lady',
            positions: POS.FACEUP_ATTACK | POS.FACEUP_DEFENSE,
          },
          { ...boardTurn1, turnCount: 3, phase: PHASE.MAIN2 },
          0,
          label
        )
      ).toEqual({ type: 'select_position', position: POS.FACEUP_DEFENSE });

      // 4) select_effectyn: DMoC auto-accepts even with raw "%ls" effectHint
      expect(
        await chooseLlmResponse(
          {
            type: 'select_effectyn',
            player: 0,
            code: 40737112,
            visualId: 40737112,
            name: 'Dark Magician of Chaos',
            desc: 0,
            effectHint: '¿Activar el Efecto Disparado de "%ls" en [%ls]?',
          },
          boardTurn1,
          0,
          label
        )
      ).toEqual({ type: 'select_yesno', yes: true });

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = prevFetch;
      clearLlmPlan(label);
    }
  });

  it('disables in-duel LLM decisions by default while keeping post-duel LLM analysis enabled', async () => {
    const prev = process.env.LM_STUDIO_ENABLED;
    const prevAnalysis = process.env.LM_STUDIO_ANALYSIS_ENABLED;
    delete process.env.LM_STUDIO_ENABLED;
    delete process.env.LM_STUDIO_ANALYSIS_ENABLED;
    try {
      expect(isLlmBotEnabled()).toBe(false);
      expect(isLlmAnalysisEnabled()).toBe(true);
    } finally {
      if (prev !== undefined) process.env.LM_STUDIO_ENABLED = prev;
      else delete process.env.LM_STUDIO_ENABLED;
      if (prevAnalysis !== undefined) process.env.LM_STUDIO_ANALYSIS_ENABLED = prevAnalysis;
      else delete process.env.LM_STUDIO_ANALYSIS_ENABLED;
    }
  });

  it('logs WindBot and classic plays into "Logs de IA sin procesar", generates LLM report, and moves log to "Logs de IA procesados"', async () => {
    resetLlmBotCooldown();
    const label = 'test-heur-pipe-s0';
    const testDuelId = 'unit_heur_pipeline_test';
    const unprocPath = path.join(LOGS_DIR, 'Logs de IA sin procesar', `duel_${testDuelId}.txt`);
    const procPath = path.join(LOGS_DIR, 'Logs de IA procesados', `duel_${testDuelId}.txt`);
    const reportPath = path.join(LOGS_DIR, 'ai-analysis', `analysis_${testDuelId}.md`);
    const duelMdPath = path.join(LOGS_DIR, 'ai-duels', `combate_${testDuelId}.md`);

    const makePlayer = (seat: 0 | 1) => ({
      seat,
      nickname: seat === 0 ? 'BOT' : 'Rival',
      lp: seat === 0 ? 8000 : 0,
      deckCount: 30,
      extraCount: 0,
      extraFaceupCount: 0,
      handCount: 1,
      hand: [],
      mzone: [],
      szone: [],
      grave: [],
      banished: [],
    });
    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 3,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      events: [
        { id: 1, type: 'turn_change', turnCount: 1, turnPlayer: 0 },
        { id: 2, type: 'phase_change', phase: PHASE.MAIN1 },
        { id: 3, type: 'summon', summonKind: 'normal', seat: 0, loc: LOCATION.MZONE, seq: 2, pos: POS.FACEUP_ATTACK, code: 97590747, visualId: 97590747, name: 'La Jinn', atk: 1800 },
        { id: 4, type: 'attack_declare', attackerSeat: 0, attackerSeq: 2, attackerVisualId: 97590747, defenderSeat: 1, defenderSeq: -1, atk: 1800 },
        { id: 5, type: 'lp_change', seat: 1, delta: -1800, lpAfter: 6200, reason: 'damage' },
      ],
      players: [makePlayer(0), makePlayer(1)],
    };
    const idlePrompt: DuelPrompt = {
      type: 'idle_cmd',
      player: 0,
      actions: {
        summon: [{ index: 0, code: 97590747, visualId: 97590747, name: 'La Jinn', controller: 0, location: LOCATION.HAND, sequence: 0 }],
        spsummon: [],
        repos: [],
        mset: [],
        sset: [{ index: 0, code: 44095762, visualId: 44095762, name: 'Mirror Force', controller: 0, location: LOCATION.HAND, sequence: 1 }],
        activate: [],
        toBattlePhase: false,
        toEndPhase: true,
      },
    };
    const selPrompt: DuelPrompt = {
      type: 'select_card',
      player: 0,
      cancelable: false,
      min: 1,
      max: 1,
      hintMsg: 502,
      cards: [
        { index: 0, code: 53804307, visualId: 53804307, name: 'Vampire Lord', controller: 1, location: LOCATION.MZONE, sequence: 2 },
      ],
    };

    const wbBuf = Buffer.alloc(4);
    wbBuf.writeUInt32LE(0 | (0 << 16), 0); // Normal Summon index 0 (La Jinn)
    recordHeuristicActionCompact({
      label,
      turn: 1,
      phase: PHASE.MAIN1,
      engine: 'WB',
      prompt: idlePrompt,
      rawResp: wbBuf,
    });
    // EdoPro v11 select_card format: [int32(0), uint32(1), uint32(0)]
    const selBuf = Buffer.alloc(12);
    selBuf.writeInt32LE(0, 0);
    selBuf.writeUInt32LE(1, 4);
    selBuf.writeUInt32LE(0, 8);
    recordHeuristicActionCompact({
      label,
      turn: 1,
      phase: PHASE.MAIN1,
      engine: 'WB',
      prompt: selPrompt,
      rawResp: selBuf,
    });
    recordHeuristicActionCompact({
      label,
      turn: 1,
      phase: PHASE.MAIN1,
      engine: 'CL',
      prompt: idlePrompt,
      payload: { type: 'idle_cmd', actionType: 4, index: 0 }, // SetST
    });

    const compact = buildAndSaveCompactDuelLog({
      duelId: testDuelId,
      p0Name: 'BOT',
      p0Deck: 'GoatBeat',
      p1Name: 'Rival',
      p1Deck: 'Starter',
      winnerText: 'BOT',
      finalBoard: board,
      llmLabelPrefix: 'test-heur-pipe',
    });

    expect(compact).toContain('ATK:BOT:La Jinn(1800)->DIR');
    expect(compact).toContain('LP:Rival-1800(=6200,damage)');
    expect(compact).toContain('JUGADAS_IA:');
    expect(compact).toContain('T1M1[WB]:Inv:La Jinn');
    expect(compact).toContain('T1M1[WB]:Sel:Rival/M:Vampire Lord');
    expect(compact).toContain('T1M1[CL]:SetST');
    expect(fs.existsSync(unprocPath)).toBe(true);

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        output: [{ type: 'message', content: '- Turno 1: Sin errores graves detectados.' }],
      }),
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      analyzeDuelLogWithLlmAsync(testDuelId, compact);
      // Wait briefly for the background async analyzer to write analysis & move file
      for (let i = 0; i < 40; i++) {
        if (fs.existsSync(procPath) && fs.existsSync(reportPath)) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(fs.existsSync(unprocPath)).toBe(false);
      expect(fs.existsSync(procPath)).toBe(true);
      expect(fs.existsSync(reportPath)).toBe(true);
      expect(fs.readFileSync(reportPath, 'utf8')).toContain('Sin errores graves detectados.');
    } finally {
      globalThis.fetch = prevFetch;
      for (const p of [unprocPath, procPath, reportPath, duelMdPath]) {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  });

  it('protects Exodia pieces from being summoned/set and prioritizes missing pieces when searching Deck', async () => {
    const { cardDatabase } = await import('../cards/cardDatabase.js');
    const { BotPlayer } = await import('../engine/botPlayer.js');
    cardDatabase.init();

    const leftLeg = 8124921;
    const rightLeg = 44519536;
    const head = 33396948;

    const board: DuelBoardState = {
      format: 'goat',
      turnCount: 1,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [],
      logs: [],
      players: [
        {
          seat: 0,
          nickname: 'BOT',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [
            {
              code: leftLeg,
              visualId: leftLeg,
              name: 'Left Leg of the Forbidden One',
              position: 0,
              atk: 200,
              def: 300,
              level: 1,
              race: 0,
              attribute: 0,
              type: CARD_TYPE.MONSTER | CARD_TYPE.NORMAL,
              controller: 0,
              location: LOCATION.HAND,
              sequence: 0,
              counters: 0,
            },
          ],
          mzone: [],
          szone: [],
          grave: [],
          banished: [],
        },
        {
          seat: 1,
          nickname: 'Rival',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [],
          szone: [],
          grave: [],
          banished: [],
        },
      ],
    };

    const bot = new BotPlayer();

    // 1) Never Normal Summon or Set an Exodia piece onto the field -> pass to End Phase
    const idleRes = bot.chooseResponse(
      {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [{ index: 0, code: leftLeg, visualId: leftLeg, name: 'Left Leg', controller: 0, location: LOCATION.HAND, sequence: 0 }],
          spsummon: [],
          repos: [],
          mset: [{ index: 0, code: leftLeg, visualId: leftLeg, name: 'Left Leg', controller: 0, location: LOCATION.HAND, sequence: 0 }],
          sset: [],
          activate: [],
          toBattlePhase: false,
          toEndPhase: true,
        },
      },
      1,
      board
    );
    expect(idleRes).toEqual({ type: 'idle_cmd', actionType: 7, index: 0 });

    // 2) Searching Deck with Left Leg already in hand -> picks missing piece (Right Leg or Head), NOT duplicate Left Leg
    const searchRes = bot.chooseResponse(
      {
        type: 'select_card',
        player: 0,
        cancelable: false,
        min: 1,
        max: 1,
        hintMsg: 506,
        cards: [
          { index: 0, code: leftLeg, visualId: leftLeg, name: 'Left Leg', controller: 0, location: LOCATION.DECK, sequence: 0 },
          { index: 1, code: rightLeg, visualId: rightLeg, name: 'Right Leg', controller: 0, location: LOCATION.DECK, sequence: 1 },
          { index: 2, code: head, visualId: head, name: 'Exodia Head', controller: 0, location: LOCATION.DECK, sequence: 2 },
        ],
      },
      1,
      board
    );
    expect(searchRes).toEqual({ type: 'select_card', indices: [1] });
  });
});
