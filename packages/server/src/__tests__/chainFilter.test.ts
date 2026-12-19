import { describe, expect, it } from 'vitest';
import {
  CARD_TYPE,
  LOCATION,
  PHASE,
  POS,
  getEffectiveChainSetting,
  shouldAutoPassSelectChain,
  type DuelBoardState,
  type DuelPrompt,
  type FieldCardView,
  type SelectableCardOption,
} from '@yugi/shared';

function makeFieldCard(
  code: number,
  seat: 0 | 1,
  location: number,
  sequence: number,
  position: number = POS.FACEUP_ATTACK
): FieldCardView {
  return {
    code,
    visualId: code,
    controller: seat,
    location,
    sequence,
    position,
  };
}

function makeEmptyBoard(overrides: Partial<DuelBoardState> = {}): DuelBoardState {
  return {
    turnCount: 1,
    turnPlayer: 0,
    phase: PHASE.MAIN1,
    format: 'tcg',
    players: [
      {
        seat: 0,
        nickname: 'P1',
        lp: 8000,
        deckCount: 35,
        extraCount: 15,
        extraFaceupCount: 0,
        hand: [],
        mzone: Array(7).fill(null),
        szone: Array(8).fill(null),
        grave: [],
        banished: [],
      },
      {
        seat: 1,
        nickname: 'P2',
        lp: 8000,
        deckCount: 35,
        extraCount: 15,
        extraFaceupCount: 0,
        hand: [],
        mzone: Array(7).fill(null),
        szone: Array(8).fill(null),
        grave: [],
        banished: [],
      },
    ],
    activeChains: [],
    logs: [],
    ...overrides,
  };
}

function makeChainPrompt(cards: SelectableCardOption[], forced = false): DuelPrompt {
  return {
    type: 'select_chain',
    player: 0,
    forced,
    speCount: cards.length,
    cards,
  };
}

const mstOption: SelectableCardOption = {
  index: 0,
  code: 5318639,
  visualId: 5318639,
  name: 'Mystical Space Typhoon',
  controller: 0,
  location: LOCATION.SZONE,
  sequence: 0,
  category: '2',
  cardDesc: 'Target 1 Spell/Trap on the field; destroy that target.',
};

const compulseOption: SelectableCardOption = {
  index: 0,
  code: 94192409,
  visualId: 94192409,
  name: 'Compulsory Evacuation Device',
  controller: 0,
  location: LOCATION.SZONE,
  sequence: 1,
  category: '32',
  cardDesc: 'Target 1 monster on the field; return that target to the hand.',
};

const rushOption: SelectableCardOption = {
  index: 0,
  code: 70046172,
  visualId: 70046172,
  name: 'Rush Recklessly',
  controller: 0,
  location: LOCATION.SZONE,
  sequence: 2,
  category: '0',
  cardDesc: 'Target 1 face-up monster on the field; it gains 700 ATK until the end of this turn.',
};

const lanceOption: SelectableCardOption = {
  index: 1,
  code: 27243130,
  visualId: 27243130,
  name: 'Forbidden Lance',
  controller: 0,
  location: LOCATION.HAND,
  sequence: 0,
  category: '0',
  cardDesc:
    'Target 1 face-up monster on the field; until the end of this turn, that target loses 800 ATK, but is unaffected by the effects of other Spells/Traps.',
};

describe('Smart Chaining UX & MSG_SELECT_CHAIN Interceptor', () => {
  it('resolves priority modes and temporary hold overrides correctly', () => {
    expect(getEffectiveChainSetting('auto', false, false)).toBe('auto');
    expect(getEffectiveChainSetting('auto', false, true)).toBe('on');
    expect(getEffectiveChainSetting('off', false, true)).toBe('on');
    expect(getEffectiveChainSetting('on', true, false)).toBe('off');
    expect(getEffectiveChainSetting('auto', true, true)).toBe('off');
  });

  it('never suppresses forced effects even in OFF or Draw Phase', () => {
    const board = makeEmptyBoard({ phase: PHASE.DRAW });
    const prompt = makeChainPrompt([mstOption], true);
    expect(shouldAutoPassSelectChain(prompt, board, 0, 'off')).toBe(false);
    expect(shouldAutoPassSelectChain(prompt, board, 0, 'auto')).toBe(false);
  });

  it('auto-passes in OFF and always shows in ON for non-forced prompts', () => {
    const board = makeEmptyBoard({ phase: PHASE.MAIN1 });
    const prompt = makeChainPrompt([lanceOption], false);
    expect(shouldAutoPassSelectChain(prompt, board, 0, 'off')).toBe(true);
    expect(shouldAutoPassSelectChain(prompt, board, 0, 'on')).toBe(false);
  });

  it('Rule (a): skips dead Draw/Standby phases when chain is empty and opponent did not act', () => {
    const board = makeEmptyBoard({ phase: PHASE.STANDBY, turnPlayer: 1 });
    const prompt = makeChainPrompt([lanceOption], false);
    expect(shouldAutoPassSelectChain(prompt, board, 0, 'auto')).toBe(true);

    const afterOppAction = makeEmptyBoard({
      phase: PHASE.STANDBY,
      turnPlayer: 1,
      lastPhaseAction: { seat: 1, kind: 'summon' },
    });
    expect(shouldAutoPassSelectChain(prompt, afterOppAction, 0, 'auto')).toBe(false);
  });

  it('Rule (b): skips destructive/control cards when only self field cards exist and are unthreatened', () => {
    const boardSelfOnly = makeEmptyBoard({ phase: PHASE.MAIN1 });
    boardSelfOnly.players[0].szone[0] = makeFieldCard(5318639, 0, LOCATION.SZONE, 0, POS.FACEDOWN_DEFENSE);
    boardSelfOnly.players[0].mzone[0] = makeFieldCard(1000, 0, LOCATION.MZONE, 0);

    expect(shouldAutoPassSelectChain(makeChainPrompt([mstOption]), boardSelfOnly, 0, 'auto')).toBe(true);
    expect(shouldAutoPassSelectChain(makeChainPrompt([compulseOption]), boardSelfOnly, 0, 'auto')).toBe(true);

    // Opponent adds S/T -> MST becomes relevant
    const boardWithOppST = makeEmptyBoard({ phase: PHASE.MAIN1 });
    boardWithOppST.players[0].szone[0] = makeFieldCard(5318639, 0, LOCATION.SZONE, 0, POS.FACEDOWN_DEFENSE);
    boardWithOppST.players[1].szone[0] = makeFieldCard(44095762, 1, LOCATION.SZONE, 0, POS.FACEDOWN_DEFENSE);
    expect(shouldAutoPassSelectChain(makeChainPrompt([mstOption]), boardWithOppST, 0, 'auto')).toBe(false);

    // Own monster is being attacked -> Compulsory becomes relevant to dodge attack
    const boardAttacked = makeEmptyBoard({
      phase: PHASE.BATTLE_STEP,
      lastAttack: {
        attackerSeat: 1,
        attackerSeq: 0,
        attackerVisualId: 89631139,
        defenderSeat: 0,
        defenderSeq: 0,
        atk: 3000,
        status: 'declared',
        timestamp: Date.now(),
      },
    });
    boardAttacked.players[0].mzone[0] = makeFieldCard(1000, 0, LOCATION.MZONE, 0);
    expect(shouldAutoPassSelectChain(makeChainPrompt([compulseOption]), boardAttacked, 0, 'auto')).toBe(false);

    // Own S/T is targeted by opponent effect -> MST becomes relevant
    const boardTargeted = makeEmptyBoard({
      phase: PHASE.MAIN1,
      activeChains: [
        {
          chainIndex: 1,
          triggeringPlayer: 1,
          code: 5318639,
          visualId: 5318639,
          location: LOCATION.SZONE,
          sequence: 0,
        },
      ],
      targetedCards: [{ controller: 0, location: LOCATION.SZONE, sequence: 0 }],
    });
    boardTargeted.players[0].szone[0] = makeFieldCard(5318639, 0, LOCATION.SZONE, 0, POS.FACEDOWN_DEFENSE);
    expect(shouldAutoPassSelectChain(makeChainPrompt([mstOption]), boardTargeted, 0, 'auto')).toBe(false);
  });

  it('Rule (c): skips pure ATK/DEF modifiers outside Battle/Damage without opponent chain', () => {
    const mainBoard = makeEmptyBoard({ phase: PHASE.MAIN1 });
    expect(shouldAutoPassSelectChain(makeChainPrompt([rushOption]), mainBoard, 0, 'auto')).toBe(true);

    // Non-pure ATK modifier (Forbidden Lance protects from S/T) stays interactive
    expect(shouldAutoPassSelectChain(makeChainPrompt([rushOption, lanceOption]), mainBoard, 0, 'auto')).toBe(false);

    // Inside Battle Step or Damage Step -> shows prompt
    const battleBoard = makeEmptyBoard({ phase: PHASE.DAMAGE });
    expect(shouldAutoPassSelectChain(makeChainPrompt([rushOption]), battleBoard, 0, 'auto')).toBe(false);

    // Main Phase with active opponent chain -> shows prompt
    const chainedBoard = makeEmptyBoard({
      phase: PHASE.MAIN1,
      activeChains: [
        {
          chainIndex: 1,
          triggeringPlayer: 1,
          code: 5318639,
          visualId: 5318639,
          location: LOCATION.SZONE,
          sequence: 0,
        },
      ],
    });
    expect(shouldAutoPassSelectChain(makeChainPrompt([rushOption]), chainedBoard, 0, 'auto')).toBe(false);
  });

  it('Rule (d): skips non-Quick Effect monsters in hand (Thunder Dragon) when chain is empty', () => {
    const thunderDragonOption: SelectableCardOption = {
      index: 0,
      code: 31786629,
      visualId: 31786629,
      name: 'Thunder Dragon',
      controller: 0,
      location: LOCATION.HAND,
      sequence: 0,
      cardType: CARD_TYPE.MONSTER | CARD_TYPE.EFFECT,
      cardDesc: 'You can discard this card; add up to 2 "Thunder Dragon" from your Deck to your hand.',
    };

    const mainBoard = makeEmptyBoard({ phase: PHASE.MAIN1, turnPlayer: 0 });
    expect(shouldAutoPassSelectChain(makeChainPrompt([thunderDragonOption]), mainBoard, 0, 'auto')).toBe(true);
  });

  it('Rule (e): Jar of Greed skips on own turn unless responding to an effect activation, and asks on opponent turn', () => {
    const jarOfGreedOption: SelectableCardOption = {
      index: 0,
      code: 83968380,
      visualId: 83968380,
      name: 'Jar of Greed',
      controller: 0,
      location: LOCATION.SZONE,
      sequence: 0,
      cardType: CARD_TYPE.TRAP,
      category: String(0x100), // CATEGORY_DRAW
      cardDesc: 'Draw 1 card.',
    };

    // Own turn, no chain -> auto-pass across Main1, Battle, End
    expect(
      shouldAutoPassSelectChain(makeChainPrompt([jarOfGreedOption]), makeEmptyBoard({ turnPlayer: 0, phase: PHASE.MAIN1 }), 0, 'auto')
    ).toBe(true);
    expect(
      shouldAutoPassSelectChain(makeChainPrompt([jarOfGreedOption]), makeEmptyBoard({ turnPlayer: 0, phase: PHASE.BATTLE }), 0, 'auto')
    ).toBe(true);
    expect(
      shouldAutoPassSelectChain(makeChainPrompt([jarOfGreedOption]), makeEmptyBoard({ turnPlayer: 0, phase: PHASE.END }), 0, 'auto')
    ).toBe(true);

    // Own turn, responding to an effect activation on chain -> ASK player!
    const ownTurnResponding = makeEmptyBoard({
      turnPlayer: 0,
      phase: PHASE.MAIN1,
      activeChains: [
        {
          chainIndex: 1,
          triggeringPlayer: 1,
          code: 5318639,
          visualId: 5318639,
          location: LOCATION.SZONE,
          sequence: 0,
        },
      ],
    });
    expect(shouldAutoPassSelectChain(makeChainPrompt([jarOfGreedOption]), ownTurnResponding, 0, 'auto')).toBe(false);

    // Opponent turn -> ASK player normally!
    const oppTurnMain = makeEmptyBoard({ turnPlayer: 1, phase: PHASE.MAIN1 });
    expect(shouldAutoPassSelectChain(makeChainPrompt([jarOfGreedOption]), oppTurnMain, 0, 'auto')).toBe(false);
    const oppTurnEnd = makeEmptyBoard({ turnPlayer: 1, phase: PHASE.END });
    expect(shouldAutoPassSelectChain(makeChainPrompt([jarOfGreedOption]), oppTurnEnd, 0, 'auto')).toBe(false);
  });

  it('never auto-cancels Sinister Serpent during Standby Phase in AUTO mode', () => {
    const serpentOption: SelectableCardOption = {
      index: 0,
      code: 511000818,
      visualId: 8131171,
      name: 'Sinister Serpent',
      controller: 0,
      location: LOCATION.GRAVE,
      sequence: 0,
      cardType: CARD_TYPE.MONSTER | CARD_TYPE.EFFECT,
    };
    const standbyBoard = makeEmptyBoard({ turnPlayer: 0, phase: PHASE.STANDBY });
    expect(shouldAutoPassSelectChain(makeChainPrompt([serpentOption]), standbyBoard, 0, 'auto')).toBe(false);
  });
});
