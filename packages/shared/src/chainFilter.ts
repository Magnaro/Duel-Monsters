import { CARD_TYPE, LOCATION, PHASE } from './constants.js';
import type { ChainSetting, DuelBoardState, DuelPrompt, FieldCardView, SelectableCardOption } from './types.js';

const POS_FACEUP_MASK = 0x5;
const SINISTER_SERPENT_CODES = new Set<number>([8131171, 511000818]);

function isNeverAutoCancelCard(option: SelectableCardOption): boolean {
  return SINISTER_SERPENT_CODES.has(option.code) || SINISTER_SERPENT_CODES.has(option.visualId);
}

/**
 * Resolves the effective chain priority mode combining the player's HUD setting
 * and temporary keyboard/mouse hold overrides.
 * Holding Right-Click / Alt / Ctrl forces 'off'.
 * Holding Left-Click on an empty board zone / Shift forces 'on'.
 */
export function getEffectiveChainSetting(
  baseSetting: ChainSetting,
  holdForceOff: boolean,
  holdForceOn: boolean
): ChainSetting {
  if (holdForceOff) return 'off';
  if (holdForceOn) return 'on';
  return baseSetting;
}

function parseCategory(raw?: string): bigint {
  if (!raw) return 0n;
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
}

function isSpellTrapOnlyTargetDesc(desc: string): boolean {
  return /\bspell\/trap\b|\bspell or trap\b|\bspell card\b|\btrap card\b/i.test(desc) && !/\bmonster\b/i.test(desc);
}

function isMonsterOnlyTargetDesc(desc: string): boolean {
  return /\bmonster\b/i.test(desc) && !/\bspell\b|\btrap\b|\bcard on the field\b/i.test(desc);
}

function isGenericFieldTargetDesc(desc: string): boolean {
  return /\bcard(s)? on the field\b|\b1 face-up card\b/i.test(desc);
}

/**
 * Returns true if the card primarily modifies ATK/DEF without providing secondary
 * protective, negation, removal, draw, or summon effects.
 */
export function isAtkDefOnlyModifier(option: SelectableCardOption): boolean {
  const desc = option.cardDesc?.trim();
  if (!desc) return false;

  const altersStats =
    /\b(gain|gains|lose|loses|increase|increases|decrease|decreases)\b[^.;]*\b(atk|def)\b|\b(atk|def)\b[^.;]*\b(becomes?|halved|doubled|half|double)\b|\bswitch\b[^.;]*\batk\b[^.;]*\bdef\b/i.test(
      desc
    );
  if (!altersStats) return false;

  const hasOtherUtility =
    /\b(negate|unaffected|cannot be destroyed|destroy|banish|special summon|normal summon|draw\b|add\b[^.;]*from\b|inflict|damage|recover|gain\b[^.;]*lp|battle position|take control|send\b[^.;]*to the|return\b[^.;]*to the|attack directly|tribute)\b/i.test(
      desc
    );
  return !hasOtherUtility;
}

/**
 * Returns true if the card is a non-Quick Effect monster in hand (e.g. Thunder Dragon)
 * that should never prompt as a chain reaction when no chain is active.
 */
export function isNonQuickHandMonster(option: SelectableCardOption): boolean {
  const cType = option.cardType ?? 0;
  if ((cType & CARD_TYPE.MONSTER) === 0 || option.location !== LOCATION.HAND) {
    return false;
  }
  const desc = option.cardDesc?.trim() ?? '';
  if (!desc) return false;
  const isQuickOrTrigger =
    /\b(quick effect|during either player's turn|during your opponent's|when\b|if\b[^.;]*\b(summon|attack|destroy|inflict|damage|declar|activat|target))\b/i.test(
      desc
    );
  return !isQuickOrTrigger;
}

/**
 * Returns true if the card is a Trap or Quick-Play Spell whose effect is purely drawing cards
 * (e.g. Jar of Greed, Legacy of Yata-Garasu, Good Goblin Housekeeping, Reckless Greed)
 * without negation, removal, targeting, summon, or battle modulation.
 */
export function isDrawOnlyTrapOrQuickSpell(option: SelectableCardOption): boolean {
  const cType = option.cardType ?? 0;
  const isTrapOrQuick = (cType & CARD_TYPE.TRAP) !== 0 || (cType & CARD_TYPE.QUICKPLAY) !== 0;
  if (!isTrapOrQuick) return false;

  const cat = parseCategory(option.category);
  const desc = option.cardDesc?.trim() ?? '';
  // CATEGORY_DRAW = 0x100n
  const hasDraw = (cat & 0x100n) !== 0n || /\bdraw\s+\d+\s+card/i.test(desc);
  if (!hasDraw) return false;

  const hasOtherReactiveEffect =
    /\b(negate|unaffected|cannot be destroyed|destroy|banish|special summon|normal summon|target\b|inflict|damage|attack|battle|take control|return\b[^.;]*to the\s+hand|opponent\s+discards)\b/i.test(
      desc
    );
  return !hasOtherReactiveEffect;
}

/**
 * Classifies whether a card is a field destructive/removal/control effect and which
 * field zone types it can target. Returns null if the card has broader utility.
 */
export function getDestructiveOrControlTargetScope(
  option: SelectableCardOption
): 'monster' | 'monster_faceup' | 'szone' | 'field' | null {
  const desc = option.cardDesc?.trim() ?? '';
  const cat = parseCategory(option.category);

  // Never filter cards with proactive / protective / negation / summon / search / draw utility
  if (
    /\b(negate|unaffected|cannot be destroyed|draw\b|add\b[^.;]*from\b|special summon|normal summon|fusion summon|ritual summon|synchro summon|xyz summon|link summon|token|recover|gain\b[^.;]*lp|from your gy|from your graveyard|from either gy|from either graveyard|from the graveyard)\b/i.test(
      desc
    )
  ) {
    return null;
  }

  // Datas category bits in BabelCDB: 0x1 = destroy monster, 0x2 = destroy S/T, 0x20 = bounce, 0x40000000 = control
  const hasDestructiveCat = (cat & (0x1n | 0x2n | 0x20n | 0x40000000n)) !== 0n;
  const hasDestructiveDesc =
    /\b(destroy|take control|control of|return\b[^.;]*to the hand|return\b[^.;]*to the deck|shuffle\b[^.;]*into the deck|banish|send\b[^.;]*to the gy)\b/i.test(
      desc
    );

  if (!hasDestructiveCat && !hasDestructiveDesc) {
    return null;
  }

  // Must actually target a card on the field
  const mentionsFieldTarget =
    /\btarget\b/i.test(desc) &&
    (/\bon the field\b|\byour opponent controls\b|\beither player controls\b/i.test(desc) || hasDestructiveCat);
  if (!mentionsFieldTarget) {
    return null;
  }

  if (isSpellTrapOnlyTargetDesc(desc) || ((cat & 0x2n) !== 0n && (cat & 0x1n) === 0n && !/\bmonster\b/i.test(desc))) {
    return 'szone';
  }

  if (
    isMonsterOnlyTargetDesc(desc) ||
    ((cat & (0x1n | 0x40000000n)) !== 0n && (cat & 0x2n) === 0n && !/\bspell\b|\btrap\b/i.test(desc))
  ) {
    return /\bface-up monster\b/i.test(desc) ? 'monster_faceup' : 'monster';
  }

  if (isGenericFieldTargetDesc(desc) || (cat & 0x3n) === 0x3n) {
    return 'field';
  }

  return null;
}

function countCards(slots: Array<FieldCardView | null>, faceUpOnly = false): number {
  let count = 0;
  for (const c of slots) {
    if (!c) continue;
    if (faceUpOnly && (c.position & POS_FACEUP_MASK) === 0) continue;
    count++;
  }
  return count;
}

/**
 * Smart MSG_SELECT_CHAIN interceptor run on the client before opening DuelPromptModal.
 * Returns true if the client should immediately auto-cancel (-1) without showing the modal.
 */
export function shouldAutoPassSelectChain(
  prompt: DuelPrompt,
  board: DuelBoardState,
  mySeat: 0 | 1,
  effectiveMode: ChainSetting
): boolean {
  if (prompt.type !== 'select_chain') return false;
  if (prompt.forced) return false;
  if (effectiveMode === 'off') return true;
  if (effectiveMode === 'on') return false;

  // effectiveMode === 'auto'
  if (prompt.cards.length === 0) return true;

  // Never auto-cancel high-priority recurring triggers like Sinister Serpent
  if (prompt.cards.some((c) => isNeverAutoCancelCard(c))) {
    return false;
  }

  const oppSeat: 0 | 1 = mySeat === 0 ? 1 : 0;
  const oppPlayer = board.players[oppSeat];
  const selfPlayer = board.players[mySeat];

  // Rule (a): Dead phases (Draw / Standby) with empty chain and no recent opponent action
  const isDeadPhase =
    (board.phase === PHASE.DRAW || board.phase === PHASE.STANDBY) &&
    board.activeChains.length === 0 &&
    board.lastPhaseAction?.seat !== oppSeat;
  if (isDeadPhase) {
    return true;
  }

  const isBattleOrDamagePhase =
    board.phase === PHASE.BATTLE_START ||
    board.phase === PHASE.BATTLE_STEP ||
    board.phase === PHASE.DAMAGE ||
    board.phase === PHASE.DAMAGE_CAL ||
    board.phase === PHASE.BATTLE;

  const hasOpponentChain = board.activeChains.some((c) => c.triggeringPlayer === oppSeat);
  const selfBeingAttacked = board.lastAttack?.status === 'declared' && board.lastAttack.defenderSeat === mySeat;
  const selfTargetedByOpponent = Boolean(
    hasOpponentChain && board.targetedCards?.some((t) => t.controller === mySeat)
  );

  const oppMonsters = countCards(oppPlayer.mzone, false);
  const oppFaceUpMonsters = countCards(oppPlayer.mzone, true);
  const oppSpellsTraps = countCards(oppPlayer.szone, false);
  const selfMonsters = countCards(selfPlayer.mzone, false);
  const selfFaceUpMonsters = countCards(selfPlayer.mzone, true);
  const selfSpellsTraps = countCards(selfPlayer.szone, false);

  return prompt.cards.every((card) => {
    // Rule (d): Non-Quick Effect monsters in hand (e.g. Thunder Dragon) when no chain is active
    if (board.activeChains.length === 0 && isNonQuickHandMonster(card)) {
      return true;
    }

    // Rule (e): Pure draw Traps / Quick-Play Spells (e.g. Jar of Greed) on own turn:
    // ONLY ask when responding to an effect activation on the chain; ask normally on opponent's turn.
    if (board.turnPlayer === mySeat && board.activeChains.length === 0 && isDrawOnlyTrapOrQuickSpell(card)) {
      return true;
    }

    // Rule (c): ATK/DEF-only modifiers outside Battle/Damage phases with no active opponent chain
    if (isAtkDefOnlyModifier(card) && !isBattleOrDamagePhase && !hasOpponentChain) {
      return true;
    }

    // Rule (b): Destructive / control effects whose only valid field target belongs to self,
    // while self is neither being attacked nor targeted by an opponent effect.
    if (!selfBeingAttacked && !selfTargetedByOpponent) {
      const scope = getDestructiveOrControlTargetScope(card);
      if (scope === 'szone') {
        if (oppSpellsTraps === 0 && selfSpellsTraps > 0) return true;
      } else if (scope === 'monster_faceup') {
        if (oppFaceUpMonsters === 0 && selfFaceUpMonsters > 0) return true;
      } else if (scope === 'monster') {
        if (oppMonsters === 0 && selfMonsters > 0) return true;
      } else if (scope === 'field') {
        if (oppMonsters + oppSpellsTraps === 0 && selfMonsters + selfSpellsTraps > 0) return true;
      }
    }

    return false;
  });
}

const TRAP_NEGATOR_CANONICAL_CODES = new Set<number>([
  77585513, // Jinzo
  51452091, // Royal Decree
  59616123, // Trap Stun
  3280747,  // Jinzo - Lord
]);

const TRAP_NEGATOR_NAMES = new Set<string>([
  'jinzo',
  'jinzo - lord',
  'royal decree',
  'decreto real',
  'trap stun',
  'aturdimiento de trampas',
]);

/**
 * Returns true if a face-up trap-negating card (Jinzo, Royal Decree, Trap Stun, etc.)
 * is already active on the field (excluding cards still resolving on activeChains).
 */
export function isTrapNegatedOnField(
  board: DuelBoardState | undefined,
  resolveCanonical?: (code: number) => number
): boolean {
  if (!board) return false;
  for (const seat of [0, 1] as const) {
    const p = board.players[seat];
    for (const zoneList of [p.mzone, p.szone]) {
      for (const c of zoneList) {
        if (!c || (c.position & POS_FACEUP_MASK) === 0) continue;
        const canon = resolveCanonical ? resolveCanonical(c.code) : c.code;
        const nameNorm = (c.name || '').trim().toLowerCase().replace(/\s*\(goat\)\s*$/i, '').replace(/\s*\(pre-errata\)\s*$/i, '');
        const isNegator = TRAP_NEGATOR_CANONICAL_CODES.has(canon) || TRAP_NEGATOR_NAMES.has(nameNorm);
        if (!isNegator) continue;
        // If this card is currently still resolving on the active chain (e.g. Royal Decree just activated as CL1),
        // players can still chain to it before it resolves.
        const stillResolvingInChain = board.activeChains.some(
          (ch) => ch.triggeringPlayer === seat && ch.code === c.code
        );
        if (!stillResolvingInChain) return true;
      }
    }
  }
  return false;
}
