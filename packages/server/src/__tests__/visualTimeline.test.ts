import { beforeAll, describe, expect, it } from 'vitest';
import { LOCATION, PHASE, POS, type DuelBoardState } from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { formatRegistry } from '../cards/formatRegistry.js';
import { BotPlayer } from '../engine/botPlayer.js';
import { AuthoritativeDuelInstance } from '../engine/duelInstance.js';

describe('Ordered DuelVisualEvent Timeline & Tribute Choreography', () => {
  beforeAll(() => {
    cardDatabase.init();
    formatRegistry.init();
  });

  it('emits strictly ordered Turn -> Draw Phase -> Draw -> Standby -> Main1 events without skipping phases', () => {
    // 40 copies of La Jinn (97590747, Lv4 1800 ATK) for deterministic Normal Summon + Turn transitions
    const deck40 = Array<number>(40).fill(97590747);
    const duel = new AuthoritativeDuelInstance({
      format: 'goat',
      firstPlayerSeat: 0,
      players: [
        { seat: 0, nickname: 'Yugi', deck: { main: deck40, extra: [] } },
        { seat: 1, nickname: 'Kaiba', deck: { main: deck40, extra: [] } },
      ],
    });

    duel.advance(['auto', 'auto']);
    const view = duel.buildBoardViewForViewer(0);
    const events = view.events ?? [];

    const types = events.map((e) => (e.type === 'phase_change' ? `phase:${e.phase}` : e.type));
    const dpIdx = types.indexOf(`phase:${PHASE.DRAW}`);
    const drawIdx = types.indexOf('draw');
    const spIdx = types.indexOf(`phase:${PHASE.STANDBY}`);
    const m1Idx = types.indexOf(`phase:${PHASE.MAIN1}`);

    expect(dpIdx).toBeGreaterThanOrEqual(0);
    expect(drawIdx).toBeGreaterThan(dpIdx);
    expect(spIdx).toBeGreaterThan(drawIdx);
    expect(m1Idx).toBeGreaterThan(spIdx);
  });

  it('emits Tribute -> Graveyard move events BEFORE Tribute Summon event, Normal Summon, and Battle sequence', () => {
    // Deck of 20 La Jinn (Lv4, 97590747) + 20 Summoned Skull (Lv6 1-Tribute, 70781052)
    // Wait: construct a deterministic 40-card deck where both Lv4 and Lv6 appear reliably:
    // Alternate 30x La Jinn (97590747) + 10x Summoned Skull (70781052)
    const mixedDeck = [
      ...Array<number>(30).fill(97590747),
      ...Array<number>(10).fill(70781052),
    ];

    let foundTributeSequence = false;
    for (let attempt = 0; attempt < 15 && !foundTributeSequence; attempt++) {
      const duel = new AuthoritativeDuelInstance({
        format: 'tcg',
        firstPlayerSeat: 0,
        players: [
          { seat: 0, nickname: 'Yugi', deck: { main: mixedDeck, extra: [] } },
          { seat: 1, nickname: 'Kaiba', deck: { main: Array<number>(40).fill(97590747), extra: [] } },
        ],
      });

      duel.advance(['off', 'off']);
      const getPrompt = () => duel.currentPrompt;

      // Turn 1 (P0): Normal Summon a Lv4 monster if available, then End Turn
      const pTurn1 = getPrompt();
      if (pTurn1?.type === 'idle_cmd') {
        const lv4Idx = pTurn1.actions.summon.findIndex((c) => c.code === 97590747);
        if (lv4Idx === -1) {
          duel.destroy();
          continue;
        }
        duel.submitResponse(0, { type: 'idle_cmd', actionType: 0, index: lv4Idx }, ['off', 'off']);
        if (getPrompt()?.type === 'select_place') {
          duel.submitResponse(
            0,
            { type: 'select_place', places: [{ player: 0, location: LOCATION.MZONE, sequence: 2 }] },
            ['off', 'off']
          );
        }

        // Verify Normal Summon visual event was emitted!
        const afterNormalEvents = duel.buildBoardViewForViewer(0).events ?? [];
        expect(
          afterNormalEvents.some(
            (e) => e.type === 'summon' && e.summonKind === 'normal' && e.code === 97590747
          )
        ).toBe(true);

        // End Turn 1
        if (getPrompt()?.type === 'idle_cmd') {
          duel.submitResponse(0, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);
        }
      }

      // Turn 2 (P1): Set a monster face-down so P0's monster survives to Turn 3 AND Fog-of-War can be verified
      const pTurn2 = getPrompt();
      if (pTurn2?.type === 'idle_cmd' && pTurn2.actions.mset.length > 0) {
        duel.submitResponse(1, { type: 'idle_cmd', actionType: 3, index: 0 }, ['off', 'off']);
        if (getPrompt()?.type === 'select_place') {
          duel.submitResponse(
            1,
            { type: 'select_place', places: [{ player: 1, location: LOCATION.MZONE, sequence: 2 }] },
            ['off', 'off']
          );
        }
        // Verify set_card event was emitted with pos and does not leak monster code to opponent or spectator
        const p0ViewAfterSet = duel.buildBoardViewForViewer(0);
        const p1ViewAfterSet = duel.buildBoardViewForViewer(1);
        const specViewAfterSet = duel.buildBoardViewForViewer('spectator');
        const p0SetEv = (p0ViewAfterSet.events ?? []).find((e) => e.type === 'set_card' && e.seat === 1);
        const p1SetEv = (p1ViewAfterSet.events ?? []).find((e) => e.type === 'set_card' && e.seat === 1);
        const specSetEv = (specViewAfterSet.events ?? []).find((e) => e.type === 'set_card' && e.seat === 1);
        expect(p0SetEv).toBeDefined();
        if (p0SetEv?.type === 'set_card') {
          expect(p0SetEv.code).toBe(0);
          expect(p0SetEv.visualId).toBe(0);
          expect(p0SetEv.pos).toBeGreaterThan(0);
        }
        if (p1SetEv?.type === 'set_card') {
          expect(p1SetEv.code).toBeGreaterThan(0);
          expect(p1SetEv.visualId).toBeGreaterThan(0);
        }
        if (specSetEv?.type === 'set_card') {
          expect(specSetEv.code).toBe(0);
          expect(specSetEv.visualId).toBe(0);
        }

        // End Turn 2
        if (getPrompt()?.type === 'idle_cmd') {
          duel.submitResponse(1, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);
        }
      }

      // Turn 3 (P0): Tribute Summon Summoned Skull (70781052) using La Jinn on MZONE[2]!
      const pTurn3 = getPrompt();
      if (pTurn3?.type === 'idle_cmd') {
        const skullIdx = pTurn3.actions.summon.findIndex((c) => c.code === 70781052);
        if (skullIdx !== -1) {
          const prevMaxEventId = (duel.buildBoardViewForViewer(0).events ?? []).at(-1)?.id ?? 0;
          duel.submitResponse(0, { type: 'idle_cmd', actionType: 0, index: skullIdx }, ['off', 'off']);

          if (getPrompt()?.type === 'select_tribute') {
            duel.submitResponse(0, { type: 'select_tribute', indices: [0] }, ['off', 'off']);
          }
          if (getPrompt()?.type === 'select_place') {
            duel.submitResponse(
              0,
              { type: 'select_place', places: [{ player: 0, location: LOCATION.MZONE, sequence: 2 }] },
              ['off', 'off']
            );
          }

          const newEvents = (duel.buildBoardViewForViewer(0).events ?? []).filter((e) => e.id > prevMaxEventId);
          const tributeEvIdx = newEvents.findIndex(
            (e) => e.type === 'move' && e.moveKind === 'tribute' && e.toLoc === LOCATION.GRAVE
          );
          const summonEvIdx = newEvents.findIndex(
            (e) => e.type === 'summon' && e.summonKind === 'tribute' && e.code === 70781052
          );

          expect(tributeEvIdx).toBeGreaterThanOrEqual(0);
          expect(summonEvIdx).toBeGreaterThan(tributeEvIdx);

          // Enter Battle Phase and attack P1's set monster -> verify attack_declare -> pos_change -> attack_impact -> destroy_battle
          const pPreBp = getPrompt();
          if (pPreBp?.type === 'idle_cmd' && pPreBp.actions.toBattlePhase) {
            duel.submitResponse(0, { type: 'idle_cmd', actionType: 6, index: 0 }, ['off', 'off']);
            const pBp = getPrompt();
            if (pBp?.type === 'battle_cmd' && pBp.actions.attack.length > 0) {
              const preAtkId = (duel.buildBoardViewForViewer(0).events ?? []).at(-1)?.id ?? 0;
              duel.submitResponse(0, { type: 'battle_cmd', actionType: 1, index: 0 }, ['off', 'off']);
              if (getPrompt()?.type === 'select_card') {
                duel.submitResponse(0, { type: 'select_card', indices: [0] }, ['off', 'off']);
              }
              const battleEvents = (duel.buildBoardViewForViewer(0).events ?? []).filter((e) => e.id > preAtkId);
              const atkDeclIdx = battleEvents.findIndex((e) => e.type === 'attack_declare');
              const atkImpIdx = battleEvents.findIndex((e) => e.type === 'attack_impact');
              const battleDestIdx = battleEvents.findIndex(
                (e) => e.type === 'move' && e.moveKind === 'destroy_battle'
              );
              expect(atkDeclIdx).toBeGreaterThanOrEqual(0);
              expect(atkImpIdx).toBeGreaterThan(atkDeclIdx);
              expect(battleDestIdx).toBeGreaterThan(atkImpIdx);
            }
          }

          foundTributeSequence = true;
        }
      }

      duel.destroy();
    }

    expect(foundTributeSequence).toBe(true);
  });

  it('sets defenderSeat to the opponent (not self) when Seat 0 declares a direct attack', () => {
    const laJinnDeck = Array<number>(40).fill(97590747); // La Jinn (1800 ATK)
    const duel = new AuthoritativeDuelInstance({
      format: 'goat',
      firstPlayerSeat: 0,
      players: [
        { seat: 0, nickname: 'P0', deck: { main: laJinnDeck, extra: [] } },
        { seat: 1, nickname: 'P1', deck: { main: laJinnDeck, extra: [] } },
      ],
    });
    duel.advance(['off', 'off']);

    // Turn 1 (P0): Summon La Jinn and end turn
    duel.submitResponse(0, { type: 'idle_cmd', actionType: 0, index: 0 }, ['off', 'off']);
    if (duel.currentPrompt?.type === 'select_place') {
      duel.submitResponse(
        0,
        { type: 'select_place', places: [{ player: 0, location: LOCATION.MZONE, sequence: 2 }] },
        ['off', 'off']
      );
    }
    duel.submitResponse(0, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);

    // Turn 2 (P1): End turn leaving field empty
    duel.submitResponse(1, { type: 'idle_cmd', actionType: 7, index: 0 }, ['off', 'off']);

    // Turn 3 (P0): Enter Battle Phase and declare direct attack!
    const preAtkId = (duel.buildBoardViewForViewer(0).events ?? []).at(-1)?.id ?? 0;
    duel.submitResponse(0, { type: 'idle_cmd', actionType: 6, index: 0 }, ['off', 'off']);
    duel.submitResponse(0, { type: 'battle_cmd', actionType: 1, index: 0 }, ['off', 'off']);

    const directEvents = (duel.buildBoardViewForViewer(0).events ?? []).filter((e) => e.id > preAtkId);
    const decl = directEvents.find((e) => e.type === 'attack_declare');
    const imp = directEvents.find((e) => e.type === 'attack_impact');

    expect(decl).toBeDefined();
    expect(imp).toBeDefined();
    if (decl?.type === 'attack_declare') {
      expect(decl.attackerSeat).toBe(0);
      expect(decl.defenderSeat).toBe(1);
      expect(decl.defenderSeq).toBe(255);
    }
    if (imp?.type === 'attack_impact') {
      expect(imp.attackerSeat).toBe(0);
      expect(imp.defenderSeat).toBe(1);
      expect(imp.defenderSeq).toBe(255);
    }

    duel.destroy();
  });

  it('emits shuffle(hand) codes for the owner and masks them to 0 for opponent and spectator', () => {
    // 20x Reinforcement of the Army (32807846) + 20x Dark Blade (11321183, Lv4 Warrior)
    const deck = [...Array<number>(20).fill(32807846), ...Array<number>(20).fill(11321183)];
    let verifiedShuffle = false;

    for (let attempt = 0; attempt < 15 && !verifiedShuffle; attempt++) {
      const duel = new AuthoritativeDuelInstance({
        format: 'tcg',
        firstPlayerSeat: 0,
        players: [
          { seat: 0, nickname: 'P0', deck: { main: deck, extra: [] } },
          { seat: 1, nickname: 'P1', deck: { main: deck, extra: [] } },
        ],
      });
      duel.advance(['off', 'off']);

      const prompt = duel.currentPrompt;
      if (prompt?.type === 'idle_cmd') {
        const rotaIdx = prompt.actions.activate.findIndex((c) => c.code === 32807846);
        if (rotaIdx !== -1) {
          duel.submitResponse(0, { type: 'idle_cmd', actionType: 5, index: rotaIdx }, ['off', 'off']);
          if (duel.currentPrompt?.type === 'select_place') {
            duel.submitResponse(
              0,
              { type: 'select_place', places: [{ player: 0, location: LOCATION.SZONE, sequence: 0 }] },
              ['off', 'off']
            );
          }
          if (duel.currentPrompt?.type === 'select_card') {
            duel.submitResponse(0, { type: 'select_card', indices: [0] }, ['off', 'off']);
          }

          const p0View = duel.buildBoardViewForViewer(0);
          const p1View = duel.buildBoardViewForViewer(1);
          const specView = duel.buildBoardViewForViewer('spectator');
          const p0Shuffle = (p0View.events ?? []).find((e) => e.type === 'shuffle' && e.target === 'hand' && e.seat === 0);
          const p1Shuffle = (p1View.events ?? []).find((e) => e.type === 'shuffle' && e.target === 'hand' && e.seat === 0);
          const specShuffle = (specView.events ?? []).find((e) => e.type === 'shuffle' && e.target === 'hand' && e.seat === 0);

          if (p0Shuffle?.type === 'shuffle') {
            expect(p0Shuffle.codes?.length).toBe(p0View.players[0].hand.length);
            expect(p0Shuffle.codes?.every((c) => c > 0)).toBe(true);
            if (p1Shuffle?.type === 'shuffle') {
              expect(p1Shuffle.codes?.every((c) => c === 0)).toBe(true);
            }
            if (specShuffle?.type === 'shuffle') {
              expect(specShuffle.codes?.every((c) => c === 0)).toBe(true);
            }
            verifiedShuffle = true;
          }
        }
      }

      duel.destroy();
    }

    expect(verifiedShuffle).toBe(true);
  });

  it('exposes own Fusion/Extra Deck cards to the owner while masking them for opponent and spectator', () => {
    const deck40 = Array<number>(40).fill(97590747);
    const fusionExtra = [63519819, 23995346]; // Thousand-Eyes Restrict, Blue-Eyes Ultimate Dragon
    const duel = new AuthoritativeDuelInstance({
      format: 'goat',
      firstPlayerSeat: 0,
      players: [
        { seat: 0, nickname: 'Yugi', deck: { main: deck40, extra: fusionExtra } },
        { seat: 1, nickname: 'Kaiba', deck: { main: deck40, extra: [23995346] } },
      ],
    });
    duel.advance(['off', 'off']);

    const p0View = duel.buildBoardViewForViewer(0);
    const p1View = duel.buildBoardViewForViewer(1);
    const specView = duel.buildBoardViewForViewer('spectator');

    expect(p0View.players[0].extra?.map((c) => c.code)).toEqual(fusionExtra);
    expect(p0View.players[1].extra?.every((c) => c.code === 0 && c.visualId === 0)).toBe(true);
    expect(p1View.players[1].extra?.map((c) => c.code)).toEqual([23995346]);
    expect(p1View.players[0].extra?.every((c) => c.code === 0 && c.visualId === 0)).toBe(true);
    expect(specView.players[0].extra?.every((c) => c.code === 0)).toBe(true);

    duel.destroy();
  });

  it('emits exodia_win visual event with all 5 Exodia pieces when Exodia wins the duel', () => {
    const exodia5 = [33396948, 70903634, 7902349, 8124921, 44519536];
    const p1Deck = Array<number>(40).fill(97590747);
    const duel = new AuthoritativeDuelInstance({
      format: 'goat',
      firstPlayerSeat: 0,
      players: [
        { seat: 0, nickname: 'Yugi', deck: { main: exodia5, extra: [] } },
        { seat: 1, nickname: 'Kaiba', deck: { main: p1Deck, extra: [] } },
      ],
    });
    duel.advance(['off', 'off']);

    expect(duel.ended).toBe(true);
    expect(duel.winnerSeat).toBe(0);
    expect(duel.winReason).toBe('reason_16');

    const p0Board = duel.buildBoardViewForViewer(0);
    const p1Board = duel.buildBoardViewForViewer(1);
    const exodiaEv0 = (p0Board.events ?? []).find((e) => e.type === 'exodia_win');
    const exodiaEv1 = (p1Board.events ?? []).find((e) => e.type === 'exodia_win');

    expect(exodiaEv0).toBeDefined();
    expect(exodiaEv1).toBeDefined();
    if (exodiaEv0?.type === 'exodia_win') {
      expect(exodiaEv0.winnerSeat).toBe(0);
      expect(exodiaEv0.pieces).toEqual([8124921, 44519536, 70903634, 7902349, 33396948]);
    }

    duel.destroy();
  });

  it('prevents BotPlayer self-sabotage on targeting, discards, tributes, and suicidal attacks', () => {
    const bot = new BotPlayer();
    const mockBoard: DuelBoardState = {
      turnCount: 3,
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      format: 'goat',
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
            {
              code: 77585513,
              visualId: 77585513,
              name: 'Jinzo',
              controller: 0,
              location: LOCATION.MZONE,
              sequence: 0,
              position: POS.FACEUP_ATTACK,
              atk: 2400,
              def: 1500,
            },
            {
              code: 73915052,
              visualId: 73915052,
              name: 'Sheep Token',
              controller: 0,
              location: LOCATION.MZONE,
              sequence: 1,
              position: POS.FACEUP_DEFENSE,
              atk: 0,
              def: 0,
            },
            null,
            null,
            null,
            null,
            null,
          ],
          szone: [
            {
              code: 44095762,
              visualId: 44095762,
              controller: 0,
              location: LOCATION.SZONE,
              sequence: 0,
              position: POS.FACEDOWN_ATTACK,
            },
            null,
            null,
            null,
            null,
            null,
            null,
            null,
          ],
          grave: [],
          banished: [],
        },
        {
          seat: 1,
          nickname: 'Human',
          lp: 8000,
          deckCount: 30,
          extraCount: 0,
          extraFaceupCount: 0,
          hand: [],
          mzone: [
            {
              code: 89631139,
              visualId: 89631139,
              name: 'Blue-Eyes White Dragon',
              controller: 1,
              location: LOCATION.MZONE,
              sequence: 0,
              position: POS.FACEUP_ATTACK,
              atk: 3000,
              def: 2500,
            },
            null,
            null,
            null,
            null,
            null,
            null,
          ],
          szone: [null, null, null, null, null, null, null, null],
          grave: [],
          banished: [],
        },
      ],
      activeChains: [],
      logs: [],
    };

    // 1. Should NOT activate MST in Main Phase when opponent has 0 backrow (would destroy own Mirror Force!)
    const idleResp = bot.chooseResponse(
      {
        type: 'idle_cmd',
        player: 0,
        actions: {
          summon: [],
          spsummon: [],
          repos: [],
          mset: [],
          sset: [],
          activate: [
            { index: 0, code: 5318639, visualId: 5318639, controller: 0, location: LOCATION.HAND, sequence: 0 },
          ],
          toBattlePhase: false,
          toEndPhase: true,
        },
      },
      3,
      mockBoard
    );
    expect(idleResp).toEqual({ type: 'idle_cmd', actionType: 7, index: 0 });

    // 2. Mixed-controller removal select_card: must target opponent's card (index 1), not own Mirror Force (index 0)
    const targetResp = bot.chooseResponse(
      {
        type: 'select_card',
        player: 0,
        cancelable: false,
        min: 1,
        max: 1,
        cards: [
          { index: 0, code: 44095762, visualId: 44095762, controller: 0, location: LOCATION.SZONE, sequence: 0 },
          { index: 1, code: 89631139, visualId: 89631139, controller: 1, location: LOCATION.MZONE, sequence: 0 },
        ],
      },
      3,
      mockBoard
    );
    expect(targetResp).toEqual({ type: 'select_card', indices: [1] });

    // 3. Hand discard select_card: must discard Sinister Serpent (index 1) instead of Pot of Greed (index 0)
    const discardResp = bot.chooseResponse(
      {
        type: 'select_card',
        player: 0,
        cancelable: false,
        min: 1,
        max: 1,
        hintMsg: 501,
        cards: [
          { index: 0, code: 55144522, visualId: 55144522, controller: 0, location: LOCATION.HAND, sequence: 0 },
          { index: 1, code: 511000818, visualId: 8131171, controller: 0, location: LOCATION.HAND, sequence: 1 },
        ],
      },
      3,
      mockBoard
    );
    expect(discardResp).toEqual({ type: 'select_card', indices: [1] });

    // 4. Tribute selection: must sacrifice Sheep Token (index 1) instead of Jinzo (index 0)
    const tribResp = bot.chooseResponse(
      {
        type: 'select_tribute',
        player: 0,
        cancelable: false,
        min: 1,
        max: 1,
        cards: [
          {
            index: 0,
            code: 77585513,
            visualId: 77585513,
            controller: 0,
            location: LOCATION.MZONE,
            sequence: 0,
            releaseParam: 1,
          },
          {
            index: 1,
            code: 73915052,
            visualId: 73915052,
            controller: 0,
            location: LOCATION.MZONE,
            sequence: 1,
            releaseParam: 1,
          },
        ],
      },
      3,
      mockBoard
    );
    expect(tribResp).toEqual({ type: 'select_tribute', indices: [1] });

    // 5. Battle Phase: must NOT ram 2400 ATK Jinzo into opponent's 3000 ATK Blue-Eyes
    const battleBoard: DuelBoardState = { ...mockBoard, phase: PHASE.BATTLE_STEP };
    const battleResp = bot.chooseResponse(
      {
        type: 'battle_cmd',
        player: 0,
        actions: {
          activate: [],
          attack: [
            { index: 0, code: 77585513, visualId: 77585513, controller: 0, location: LOCATION.MZONE, sequence: 0 },
          ],
          toMainPhase2: true,
          toEndPhase: true,
        },
      },
      3,
      battleBoard
    );
    expect(battleResp).toEqual({ type: 'battle_cmd', actionType: 2, index: 0 });
  });
});
