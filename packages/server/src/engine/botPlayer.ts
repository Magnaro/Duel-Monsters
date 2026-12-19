import {
  CARD_TYPE,
  isTrapNegatedOnField,
  LOCATION,
  PHASE,
  POS,
  type DuelBoardState,
  type DuelPrompt,
  type DuelResponsePayload,
  type FieldCardView,
  type SelectableCardOption,
} from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';

// Canonical Konami passcodes for common tactical cards (pre-errata / GOAT aliases resolve here)
const CODE = {
  POT_OF_GREED: 55144522,
  GRACEFUL_CHARITY: 79571449,
  UPSTART_GOBLIN: 70368879,
  DELINQUENT_DUO: 44763025,
  ROTA: 32807846,
  CARD_DESTRUCTION: 72892473,
  DARK_HOLE: 53129443,
  RAIGEKI: 12580477,
  LIGHTNING_VORTEX: 69162969,
  TORRENTIAL_TRIBUTE: 53582587,
  MIRROR_FORCE: 44095762,
  NEEDLE_CEILING: 38411870,
  HEAVY_STORM: 19613556,
  GIANT_TRUNADE: 42703248,
  FEATHER_DUSTER_1: 18144506,
  FEATHER_DUSTER_2: 18144507,
  MST: 5318639,
  DUST_TORNADO: 60082869,
  RAIGEKI_BREAK: 4178474,
  BOOK_OF_MOON: 14087893,
  COMPULSORY: 94192409,
  RING_OF_DESTRUCTION: 83555666,
  SNATCH_STEAL: 45986603,
  NOBLEMAN_OF_CROSSOUT: 71044499,
  EXILED_FORCE: 74131780,
  TRIBE_INFECTING_VIRUS: 33184167,
  BREAKER: 71413901,
  CREATURE_SWAP: 31036355,
  SCAPEGOAT: 73915051,
  SWORDS_REVEALING_LIGHT: 72302403,
  PREMATURE_BURIAL: 70828912,
  CALL_OF_THE_HAUNTED: 97077563,
  UNITED_WE_STAND: 56747793,
  MAGE_POWER: 83746708,
  METAMORPHOSIS: 46411259,
  THOUSAND_EYES_RESTRICT: 63519819,
  RECKLESS_GREED: 37576645,
  JAR_OF_GREED: 83968380,
  SINISTER_SERPENT: 8131171,
  NIGHT_ASSAILANT_1: 16226786,
  NIGHT_ASSAILANT_2: 16226796,
  THUNDER_DRAGON: 31786629,
  MOBIUS: 4929256,
  LEVEL_LIMIT_AREA_B: 3136426,
  GRAVITY_BIND: 85742772,
} as const;

const EXODIA_PIECES = new Set<number>([33396948, 70903634, 7902349, 8124921, 44519536]);

const DRAW_OR_SEARCH_CODES = new Set<number>([
  CODE.POT_OF_GREED,
  CODE.GRACEFUL_CHARITY,
  CODE.UPSTART_GOBLIN,
  CODE.DELINQUENT_DUO,
  CODE.ROTA,
  CODE.THUNDER_DRAGON,
]);

const HIGH_VALUE_SPELLS_TRAPS = new Set<number>([
  CODE.POT_OF_GREED,
  CODE.GRACEFUL_CHARITY,
  CODE.DELINQUENT_DUO,
  CODE.SNATCH_STEAL,
  CODE.HEAVY_STORM,
  CODE.MIRROR_FORCE,
  CODE.RING_OF_DESTRUCTION,
  CODE.PREMATURE_BURIAL,
  CODE.CALL_OF_THE_HAUNTED,
  CODE.TORRENTIAL_TRIBUTE,
  CODE.MST,
  CODE.BOOK_OF_MOON,
  CODE.NOBLEMAN_OF_CROSSOUT,
  CODE.ROTA,
]);

// Standard YGOPro select_card hint messages
const HINTMSG = {
  RELEASE: 500,
  DISCARD: 501,
  DESTROY: 502,
  REMOVE: 503,
  TOGRAVE: 504,
  TODECK: 505,
  ATOHAND: 506,
  SUMMON: 507,
  SPSUMMON: 509,
  EQUIP: 518,
} as const;

function canonicalOf(rawCode: number): number {
  if (!rawCode || rawCode <= 0) return 0;
  return cardDatabase.resolveCanonicalCode(rawCode);
}

interface BoardSnapshot {
  selfSeat: 0 | 1;
  oppSeat: 0 | 1;
  selfLp: number;
  oppLp: number;
  selfMonsters: FieldCardView[];
  oppMonsters: FieldCardView[];
  selfBackrowCount: number;
  oppBackrowCount: number;
  oppHasFieldSpell: boolean;
  maxSelfAtk: number;
  maxOppAtk: number;
  totalSelfAtk: number;
  totalOppAtk: number;
  oppHasFaceDownMonster: boolean;
  oppHasFaceUpMonster: boolean;
}

function analyzeBoard(board: DuelBoardState | undefined, selfSeat: 0 | 1): BoardSnapshot {
  const oppSeat: 0 | 1 = selfSeat === 0 ? 1 : 0;
  if (!board) {
    return {
      selfSeat,
      oppSeat,
      selfLp: 8000,
      oppLp: 8000,
      selfMonsters: [],
      oppMonsters: [],
      selfBackrowCount: 0,
      oppBackrowCount: 0,
      oppHasFieldSpell: false,
      maxSelfAtk: 0,
      maxOppAtk: 0,
      totalSelfAtk: 0,
      totalOppAtk: 0,
      oppHasFaceDownMonster: false,
      oppHasFaceUpMonster: false,
    };
  }

  const selfP = board.players[selfSeat];
  const oppP = board.players[oppSeat];
  const selfMonsters = selfP.mzone.filter((m): m is FieldCardView => m !== null);
  const oppMonsters = oppP.mzone.filter((m): m is FieldCardView => m !== null);

  let selfBackrowCount = 0;
  for (let i = 0; i < 5; i++) {
    if (selfP.szone[i]) selfBackrowCount++;
  }
  let oppBackrowCount = 0;
  for (let i = 0; i < 5; i++) {
    if (oppP.szone[i]) oppBackrowCount++;
  }

  let maxSelfAtk = 0;
  let totalSelfAtk = 0;
  for (const m of selfMonsters) {
    const atk = (m.position & POS.FACEUP) !== 0 ? (m.atk ?? 0) : (m.baseAtk ?? 0);
    if (atk > maxSelfAtk) maxSelfAtk = atk;
    if ((m.position & POS.FACEUP) !== 0) totalSelfAtk += m.atk ?? 0;
  }

  let maxOppAtk = 0;
  let totalOppAtk = 0;
  let oppHasFaceDownMonster = false;
  let oppHasFaceUpMonster = false;
  for (const m of oppMonsters) {
    if ((m.position & POS.FACEDOWN) !== 0) {
      oppHasFaceDownMonster = true;
    } else {
      oppHasFaceUpMonster = true;
      const atk = m.atk ?? 0;
      const effectiveStat = (m.position & POS.DEFENSE) !== 0 ? Math.max(atk, m.def ?? 0) : atk;
      if (effectiveStat > maxOppAtk) maxOppAtk = effectiveStat;
      totalOppAtk += atk;
    }
  }

  return {
    selfSeat,
    oppSeat,
    selfLp: selfP.lp,
    oppLp: oppP.lp,
    selfMonsters,
    oppMonsters,
    selfBackrowCount,
    oppBackrowCount,
    oppHasFieldSpell: oppP.szone[5] !== null,
    maxSelfAtk,
    maxOppAtk,
    totalSelfAtk,
    totalOppAtk,
    oppHasFaceDownMonster,
    oppHasFaceUpMonster,
  };
}

export class BotPlayer {
  private lastTurnSeen = -1;
  private actionsThisTurn = 0;
  private reposUsedSeqs = new Set<number>();
  private yesNoCountThisTurn = 0;
  private chainCountThisTurn = 0;
  private lastActivatedCanonical = 0;
  private lastSelectedAttackerAtk = 0;

  chooseResponse(prompt: DuelPrompt, currentTurn: number, board?: DuelBoardState): DuelResponsePayload {
    if (currentTurn !== this.lastTurnSeen) {
      this.lastTurnSeen = currentTurn;
      this.actionsThisTurn = 0;
      this.reposUsedSeqs.clear();
      this.yesNoCountThisTurn = 0;
      this.chainCountThisTurn = 0;
      this.lastActivatedCanonical = 0;
      this.lastSelectedAttackerAtk = 0;
    }
    this.actionsThisTurn += 1;
    const panicSkip = this.actionsThisTurn > 45;
    const snap = analyzeBoard(board, prompt.player);

    switch (prompt.type) {
      case 'idle_cmd':
        return this.chooseIdleAction(prompt.actions, currentTurn, board, snap, panicSkip);

      case 'battle_cmd':
        return this.chooseBattleAction(prompt.actions, board, snap, panicSkip);

      case 'select_effectyn':
        return this.chooseEffectYesNo(prompt.code, snap, panicSkip);

      case 'select_yesno': {
        this.yesNoCountThisTurn += 1;
        // Avoid draining LP on optional maintenance costs when LP is low
        if (panicSkip || this.yesNoCountThisTurn > 8 || snap.selfLp <= 2000) {
          return { type: 'select_yesno', yes: false };
        }
        return { type: 'select_yesno', yes: true };
      }

      case 'select_chain':
        return this.chooseChainResponse(prompt, board, snap, panicSkip);

      case 'select_option': {
        return { type: 'select_option', index: prompt.options[0]?.index ?? 0 };
      }

      case 'select_position':
        return this.choosePosition(prompt.code, prompt.positions, snap);

      case 'select_place':
        return this.choosePlace(prompt);

      case 'select_card':
        return this.chooseCards(prompt, board, snap, panicSkip);

      case 'select_unselect_card':
        return this.chooseUnselectCard(prompt, snap, panicSkip);

      case 'select_tribute':
        return this.chooseTributes(prompt, board, snap, panicSkip);

      case 'select_sum': {
        const mustSum = prompt.mustCards.reduce((s, c) => s + (c.opParam & 0xffff), 0);
        const remaining = Math.max(0, prompt.targetSum - mustSum);
        const sortedSelectable = [...prompt.selectableCards].sort(
          (a, b) => this.estimateSacrificeCost(a, board, snap.selfSeat) - this.estimateSacrificeCost(b, board, snap.selfSeat)
        );
        const found = findSumSubset(
          sortedSelectable.map((c) => ({ index: c.index, opParam: c.opParam })),
          remaining,
          prompt.min,
          prompt.max
        );
        return {
          type: 'select_sum',
          indices: found ?? sortedSelectable.slice(0, Math.max(1, prompt.min)).map((c) => c.index),
        };
      }

      case 'sort_card': {
        return { type: 'sort_card', order: [] };
      }

      case 'announce_attrib':
        return this.chooseAnnounceAttrib(prompt.availableMask, board, snap);

      case 'announce_race':
        return this.chooseAnnounceRace(prompt.availableMask, board, snap);

      case 'announce_number': {
        // Often level declaration (e.g. Reasoning -> declare Lv 4 or highest option index)
        const lv4Idx = prompt.options.indexOf(4);
        return { type: 'announce_number', index: lv4Idx >= 0 ? lv4Idx : 0 };
      }

      case 'announce_card': {
        return { type: 'announce_card', code: CODE.POT_OF_GREED };
      }
    }
  }

  private chooseIdleAction(
    a: Extract<DuelPrompt, { type: 'idle_cmd' }>['actions'],
    currentTurn: number,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot,
    panicSkip: boolean
  ): DuelResponsePayload {
    if (!panicSkip) {
      // 1. Activate pure draw / search / hand-disruption cards FIRST before committing Normal Summon
      if (this.actionsThisTurn < 24 && a.activate.length > 0) {
        const drawFirst = a.activate.find(
          (opt) => DRAW_OR_SEARCH_CODES.has(canonicalOf(opt.code)) && this.shouldActivateInMainPhase(opt, board, snap)
        );
        if (drawFirst) {
          this.lastActivatedCanonical = canonicalOf(drawFirst.code);
          return { type: 'idle_cmd', actionType: 5, index: drawFirst.index };
        }
      }

      // 2. Special Summons (BLS, Chaos Sorcerer, Cyber Dragon, etc.) — highest ATK first
      if (a.spsummon.length > 0) {
        const bestSp = [...a.spsummon].sort((x, y) => this.getCardAtk(y.code) - this.getCardAtk(x.code))[0];
        this.lastActivatedCanonical = canonicalOf(bestSp.code);
        return { type: 'idle_cmd', actionType: 1, index: bestSp.index };
      }

      // 3. Beneficial Spell / Monster Ignition effects (filtered to prevent self-sabotage!)
      if (this.actionsThisTurn < 24 && a.activate.length > 0) {
        const goodAct = a.activate.find((opt) => this.shouldActivateInMainPhase(opt, board, snap));
        if (goodAct) {
          this.lastActivatedCanonical = canonicalOf(goodAct.code);
          return { type: 'idle_cmd', actionType: 5, index: goodAct.index };
        }
      }

      // 4. Smart Monster Position Changes (Flip Summons or Offense/Defense switches)
      if (a.repos.length > 0) {
        const smartRepos = a.repos.find((opt) => this.shouldRepositionMonster(opt, currentTurn, board, snap));
        if (smartRepos) {
          this.reposUsedSeqs.add(smartRepos.sequence);
          return { type: 'idle_cmd', actionType: 2, index: smartRepos.index };
        }
      }

      // 5. Normal Summon vs Monster Set
      if (a.summon.length > 0 || a.mset.length > 0) {
        const summonDecision = this.chooseSummonOrSet(a.summon, a.mset, currentTurn, snap);
        if (summonDecision) return summonDecision;
      }

      // 6. Enter Battle Phase in MP1 ONLY if at least one monster has a worthwhile attack
      if (a.toBattlePhase && this.hasWorthwhileAttackOnBoard(snap)) {
        return { type: 'idle_cmd', actionType: 6, index: 0 };
      }

      // 7. Set Spells/Traps (mainly in MP2, or in MP1 when skipping Battle Phase; avoid clogging all 5 S/T zones with bluffs)
      if (a.sset.length > 0 && snap.selfBackrowCount < 4) {
        const trapOrQuick = this.pickBestBackrowToSet(a.sset);
        if (trapOrQuick) {
          return { type: 'idle_cmd', actionType: 4, index: trapOrQuick.index };
        }
      }
    }

    if (a.toEndPhase) return { type: 'idle_cmd', actionType: 7, index: 0 };
    if (a.toBattlePhase) return { type: 'idle_cmd', actionType: 6, index: 0 };
    if (a.activate.length > 0) return { type: 'idle_cmd', actionType: 5, index: a.activate[0].index };
    return { type: 'idle_cmd', actionType: 7, index: 0 };
  }

  private chooseSummonOrSet(
    summonList: SelectableCardOption[],
    msetList: SelectableCardOption[],
    currentTurn: number,
    snap: BoardSnapshot
  ): DuelResponsePayload | null {
    // Filter out bad tribute summons & tribute sets (never sacrifice a stronger monster for a weaker one!)
    const isViableTribute = (code: number, isSet: boolean): boolean => {
      // Never summon or set Exodia pieces onto the field (keep them protected in hand!)
      if (EXODIA_PIECES.has(canonicalOf(code))) return false;
      const dbCard = cardDatabase.getCard(code);
      if (!dbCard) return true;
      if (canonicalOf(code) === 51630558) return true; // Fusilier Dragon
      if (dbCard.level >= 7) {
        if (isSet) return false;
        const sortedOwn = [...snap.selfMonsters].sort((a, b) => (a.atk ?? 0) - (b.atk ?? 0));
        const maxSac = Math.max(sortedOwn[0]?.atk ?? 0, sortedOwn[1]?.atk ?? 0);
        const sacSum = (sortedOwn[0]?.atk ?? 0) + (sortedOwn[1]?.atk ?? 0);
        return dbCard.atk >= maxSac && dbCard.atk >= Math.max(2200, sacSum - 300);
      }
      if (dbCard.level >= 5) {
        const weakestAtk = [...snap.selfMonsters].sort((a, b) => (a.atk ?? 0) - (b.atk ?? 0))[0]?.atk ?? 0;
        if (isSet) return dbCard.def >= 2400 && weakestAtk <= 800;
        if (dbCard.atk < weakestAtk) return false;
        if (dbCard.atk === weakestAtk && (dbCard.type & CARD_TYPE.EFFECT) === 0) return false;
        return true;
      }
      return true;
    };
    const viableSummons = summonList.filter((opt) => isViableTribute(opt.code, false));
    const viableSets = msetList.filter((opt) => isViableTribute(opt.code, true));

    const sortedSummons = [...viableSummons].sort((x, y) => this.scoreSummonCandidate(y.code) - this.scoreSummonCandidate(x.code));
    const bestSummon = sortedSummons[0];

    if (bestSummon) {
      const dbCard = cardDatabase.getCard(bestSummon.code);
      const atk = dbCard?.atk ?? 0;
      const def = dbCard?.def ?? 0;
      const isFlip = Boolean(dbCard && (dbCard.type & CARD_TYPE.FLIP) !== 0);
      const canSetSame = viableSets.find((m) => m.code === bestSummon.code && m.sequence === bestSummon.sequence);

      // Set face-down instead of Normal Summoning in face-up Attack if:
      // - It's a FLIP monster (Magician of Faith, Dekoichi, Morphing Jar, Cyber Jar, Spy, Night Assailant)
      // - Or it's a low-ATK monster (< 1300) that cannot beat opponent's board or it's Turn 1 (can't attack anyway!)
      const preferSet =
        isFlip ||
        (atk < 1300 && (currentTurn <= 1 || snap.maxOppAtk >= atk || snap.oppHasFaceDownMonster)) ||
        (snap.maxOppAtk > atk && def >= atk);

      if (preferSet && canSetSame) {
        return { type: 'idle_cmd', actionType: 3, index: canSetSame.index };
      }

      // If even our strongest Normal Summon loses badly to opponent's monster, prefer setting a defensive/flip monster from hand
      if (snap.maxOppAtk > atk && viableSets.length > 0) {
        const bestSet = this.pickBestMonsterToSet(viableSets);
        return { type: 'idle_cmd', actionType: 3, index: bestSet.index };
      }

      return { type: 'idle_cmd', actionType: 0, index: bestSummon.index };
    }

    if (viableSets.length > 0) {
      const bestSet = this.pickBestMonsterToSet(viableSets);
      return { type: 'idle_cmd', actionType: 3, index: bestSet.index };
    }

    return null;
  }

  private scoreSummonCandidate(code: number): number {
    const c = cardDatabase.getCard(code);
    if (!c) return 0;
    const canon = canonicalOf(code);
    let score = c.atk;
    if (canon === CODE.BREAKER) score += 450; // Gets +300 counter (1900 ATK) or pops S/T
    if (canon === CODE.TRIBE_INFECTING_VIRUS && c.atk >= 1600) score += 250;
    if ((c.type & CARD_TYPE.FLIP) !== 0) score -= 900; // Prefer setting FLIP monsters
    return score;
  }

  private pickBestMonsterToSet(msetList: SelectableCardOption[]): SelectableCardOption {
    return [...msetList].sort((a, b) => {
      const ca = cardDatabase.getCard(a.code);
      const cb = cardDatabase.getCard(b.code);
      const score = (c: typeof ca) => {
        if (!c) return 0;
        let s = c.def;
        if ((c.type & CARD_TYPE.FLIP) !== 0) s += 1200; // Huge priority to set FLIP effects
        if (canonicalOf(c.id) === CODE.SINISTER_SERPENT) s += 500;
        if (c.level <= 4 && c.atk >= 1800) s -= 400; // Save beatsticks for Normal Summon
        return s;
      };
      return score(cb) - score(ca);
    })[0];
  }

  private pickBestBackrowToSet(ssetList: SelectableCardOption[]): SelectableCardOption | null {
    // Only set Traps and Quick-Play Spells (avoid setting Normal Spells as useless bluffs that clog our own S/T zones)
    const realBackrow = ssetList.filter((opt) => {
      const c = cardDatabase.getCard(opt.code);
      if (!c) return true;
      if ((c.type & CARD_TYPE.TRAP) !== 0) return true;
      if ((c.type & CARD_TYPE.QUICKPLAY) !== 0) {
        const canon = canonicalOf(opt.code);
        // Keep MST in hand during own turn if opponent has 0 backrow, or set it for opponent's turn
        return canon === CODE.SCAPEGOAT || canon === CODE.BOOK_OF_MOON || canon === CODE.MST;
      }
      return false;
    });
    return realBackrow[0] ?? null;
  }

  private shouldActivateInMainPhase(
    opt: SelectableCardOption,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot
  ): boolean {
    const canon = canonicalOf(opt.code);
    const dbCard = cardDatabase.getCard(opt.code);
    if (dbCard && (dbCard.type & CARD_TYPE.TRAP) !== 0 && isTrapNegatedOnField(board, canonicalOf)) {
      return false;
    }
    if (canon === 36280194 || canon === 90928333 || canon === 74848038 || canon === 674561) {
      // Backup Soldier / Dark Factory of Mass Production / Monster Reincarnation / Dark Eruption
      const gy = board?.players[snap.selfSeat].grave ?? [];
      if (gy.some((c) => EXODIA_PIECES.has(canonicalOf(c.code)))) return true;
      if (canon === 36280194) return false;
    }
    if (canon === 58272005) return false; // Soul Demolition: no quemar 500 LP en fase abierta
    if (canon === 23557835) {
      // Dimension Fusion
      const myBan = (board?.players[snap.selfSeat].banished ?? []).filter((c) => ((c.type ?? 0) & CARD_TYPE.MONSTER) !== 0).length;
      const oppBan = (board?.players[snap.oppSeat].banished ?? []).filter((c) => ((c.type ?? 0) & CARD_TYPE.MONSTER) !== 0).length;
      return snap.selfLp > 2000 && myBan > 0 && myBan >= oppBan && !(board?.phase === PHASE.MAIN2 && oppBan > 0);
    }
    if (canon === 27174286) {
      // Return from the Different Dimension
      const myBan = (board?.players[snap.selfSeat].banished ?? []).filter((c) => ((c.type ?? 0) & CARD_TYPE.MONSTER) !== 0).length;
      return myBan > 0 && board?.phase !== PHASE.MAIN2 && board?.phase !== PHASE.END;
    }
    if (canon === 31786629 && board) {
      // Thunder Dragon: no descartar las copias buscadas cuando quedan 0 en Deck
      const p = board.players[snap.selfSeat];
      const inGyBan = p.grave.filter((c) => canonicalOf(c.code) === 31786629).length + p.banished.filter((c) => canonicalOf(c.code) === 31786629).length;
      const inHand = p.hand.filter((c) => canonicalOf(c.code) === 31786629).length;
      if (inGyBan >= 1 && inGyBan + inHand >= 3) return false;
    }
    const handCount = board?.players[snap.selfSeat].hand.length ?? 0;
    const oppTotalBackrow = snap.oppBackrowCount + (snap.oppHasFieldSpell ? 1 : 0);

    switch (canon) {
      // Never waste Scapegoat in our own Main Phase (blocks summons & clogs board)
      case CODE.SCAPEGOAT:
        return false;

      case CODE.CARD_DESTRUCTION:
        // Don't discard Exodia pieces or big good hands
        if (board?.players[snap.selfSeat].hand.some((c) => EXODIA_PIECES.has(canonicalOf(c.code)))) return false;
        return handCount <= 2;

      case CODE.DARK_HOLE:
      case CODE.TORRENTIAL_TRIBUTE:
      case CODE.NEEDLE_CEILING:
        if (snap.oppMonsters.length === 0) return false;
        return (
          snap.oppMonsters.length > snap.selfMonsters.length ||
          (snap.totalOppAtk > snap.totalSelfAtk + 300 && snap.maxOppAtk > snap.maxSelfAtk)
        );

      case CODE.RAIGEKI:
      case CODE.MIRROR_FORCE:
        return snap.oppMonsters.length > 0;

      case CODE.LIGHTNING_VORTEX:
        if (!snap.oppHasFaceUpMonster) return false;
        return snap.oppMonsters.length >= 2 || snap.maxOppAtk > snap.maxSelfAtk;

      case CODE.HEAVY_STORM:
        return oppTotalBackrow > 0 && oppTotalBackrow >= snap.selfBackrowCount;

      case CODE.GIANT_TRUNADE:
      case CODE.FEATHER_DUSTER_1:
      case CODE.FEATHER_DUSTER_2:
        return oppTotalBackrow > 0;

      case CODE.MST:
      case CODE.DUST_TORNADO:
      case CODE.BREAKER:
        // Never activate S/T destruction when opponent has 0 S/T (prevents blowing up own backrow!)
        return oppTotalBackrow > 0;

      case CODE.BOOK_OF_MOON:
        // In our own Main Phase, only use Book of Moon offensively if opponent has a strong face-up monster with low DEF
        return snap.oppMonsters.some(
          (m) =>
            (m.position & POS.FACEUP_ATTACK) !== 0 &&
            (m.atk ?? 0) >= snap.maxSelfAtk &&
            (m.def ?? 0) < snap.maxSelfAtk
        );

      case CODE.SNATCH_STEAL:
      case CODE.THOUSAND_EYES_RESTRICT:
        return snap.oppHasFaceUpMonster || snap.oppMonsters.length > 0;

      case CODE.NOBLEMAN_OF_CROSSOUT:
        return snap.oppHasFaceDownMonster;

      case CODE.EXILED_FORCE:
        return snap.oppMonsters.length > 0 && (snap.maxOppAtk > snap.maxSelfAtk || snap.oppHasFaceDownMonster);

      case CODE.TRIBE_INFECTING_VIRUS: {
        if (!snap.oppHasFaceUpMonster) return false;
        // Only activate if opponent has a race we don't lose more ATK on
        const bestRace = this.findBestOppRaceToDestroy(board, snap);
        return bestRace !== null;
      }

      case CODE.CREATURE_SWAP: {
        if (snap.selfMonsters.length === 0 || snap.oppMonsters.length === 0) return false;
        const weakestSelf = Math.min(...snap.selfMonsters.map((m) => m.atk ?? 0));
        return weakestSelf <= 1200 && (snap.maxOppAtk >= 1600 || snap.oppMonsters.length === 1);
      }

      case CODE.RING_OF_DESTRUCTION:
      case CODE.COMPULSORY:
      case CODE.RAIGEKI_BREAK:
        // Save traps for opponent's turn unless opponent blocks lethal/board
        if (opt.location === LOCATION.HAND) return false;
        return snap.oppMonsters.length > 0 && snap.maxOppAtk > snap.maxSelfAtk;

      case CODE.SWORDS_REVEALING_LIGHT:
      case CODE.LEVEL_LIMIT_AREA_B:
      case CODE.GRAVITY_BIND:
        return snap.oppMonsters.length > 0 && snap.maxOppAtk >= snap.maxSelfAtk;

      case CODE.UNITED_WE_STAND:
      case CODE.MAGE_POWER:
        return snap.selfMonsters.some((m) => (m.position & POS.FACEUP) !== 0);

      case CODE.PREMATURE_BURIAL:
      case CODE.CALL_OF_THE_HAUNTED: {
        if (canon === CODE.PREMATURE_BURIAL && snap.selfLp <= 1000) return false;
        const gy = board?.players[snap.selfSeat].grave ?? [];
        return gy.some((c) => ((c.type ?? 0) & CARD_TYPE.MONSTER) !== 0 && (c.atk ?? c.baseAtk ?? 0) >= 1400);
      }

      case CODE.METAMORPHOSIS: {
        // Great on Lv 1 (Goat Token / Sinister Serpent / MoF -> Thousand-Eyes Restrict)
        return snap.selfMonsters.some((m) => (m.level ?? 0) === 1 && (m.atk ?? 0) <= 500);
      }

      default: {
        // Generic Equip Spells: only activate when we control a face-up monster (unless it steals like Snatch Steal)
        if (dbCard && (dbCard.type & CARD_TYPE.EQUIP) !== 0) {
          return snap.selfMonsters.some((m) => (m.position & POS.FACEUP) !== 0);
        }
        // Keep Quick-Play spells set/in-hand if they look reactive and opponent field is empty
        if (dbCard && (dbCard.type & CARD_TYPE.TRAP) !== 0 && snap.oppMonsters.length === 0 && oppTotalBackrow === 0) {
          return canon === CODE.JAR_OF_GREED || canon === CODE.RECKLESS_GREED;
        }
        return true;
      }
    }
  }

  private shouldRepositionMonster(
    opt: SelectableCardOption,
    currentTurn: number,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot
  ): boolean {
    if (this.reposUsedSeqs.has(opt.sequence)) return false;
    const fieldCard = board?.players[snap.selfSeat].mzone[opt.sequence];
    const dbCard = cardDatabase.getCard(opt.code);
    if (!fieldCard) return false;

    const atk = fieldCard.atk ?? dbCard?.atk ?? 0;
    const def = fieldCard.def ?? dbCard?.def ?? 0;
    const isFlip = Boolean(dbCard && (dbCard.type & CARD_TYPE.FLIP) !== 0);

    // 1. Face-down Defense -> Flip Summon to Face-Up Attack
    if ((fieldCard.position & POS.FACEDOWN) !== 0) {
      if (isFlip) return true; // Always trigger our FLIP effect!
      if (currentTurn > 1 && this.canAtkWinAnyBattle(atk, snap)) return true;
      return atk >= Math.max(1500, snap.maxOppAtk);
    }

    // 2. Face-up Defense -> Switch to Face-Up Attack
    if ((fieldCard.position & POS.DEFENSE) !== 0) {
      if (atk <= 500) return false; // Never turn Goat Tokens / 0 ATK walls into Attack mode!
      return currentTurn > 1 && atk >= def && this.canAtkWinAnyBattle(atk, snap);
    }

    // 3. Face-up Attack -> Switch to Face-Up Defense
    if ((fieldCard.position & POS.ATTACK) !== 0) {
      // Only switch to Defense if outmatched by opponent's board AND DEF is strictly better (or 0 ATK utility monster like MoF)
      if (atk <= 600 && (snap.oppMonsters.length > 0 || currentTurn === 1)) return true;
      return snap.maxOppAtk > atk && def > atk;
    }

    return false;
  }

  private canAtkWinAnyBattle(myAtk: number, snap: BoardSnapshot): boolean {
    if (snap.oppMonsters.length === 0) return myAtk > 0;
    for (const opp of snap.oppMonsters) {
      if ((opp.position & POS.FACEDOWN) !== 0) {
        if (myAtk >= 1300 || snap.selfMonsters.length >= 2) return true;
      } else if ((opp.position & POS.ATTACK) !== 0) {
        const oppAtk = opp.atk ?? 0;
        if (myAtk > oppAtk || (myAtk === oppAtk && myAtk >= 1600)) return true;
      } else {
        const oppDef = opp.def ?? 0;
        if (myAtk > oppDef) return true;
      }
    }
    return false;
  }

  private hasWorthwhileAttackOnBoard(snap: BoardSnapshot): boolean {
    for (const m of snap.selfMonsters) {
      if ((m.position & POS.FACEUP_ATTACK) === POS.FACEUP_ATTACK) {
        if (this.canAtkWinAnyBattle(m.atk ?? 0, snap)) return true;
      }
    }
    return false;
  }

  private chooseBattleAction(
    a: Extract<DuelPrompt, { type: 'battle_cmd' }>['actions'],
    board: DuelBoardState | undefined,
    snap: BoardSnapshot,
    panicSkip: boolean
  ): DuelResponsePayload {
    if (!panicSkip && a.attack.length > 0) {
      const attackersWithAtk = a.attack.map((opt) => {
        const fieldCard = board?.players[snap.selfSeat].mzone[opt.sequence];
        const atk = fieldCard?.atk ?? this.getCardAtk(opt.code);
        return { opt, atk };
      });

      const validAttackers = attackersWithAtk.filter(({ atk }) => this.canAtkWinAnyBattle(atk, snap));
      if (validAttackers.length > 0) {
        // When attacking directly, attack with lowest ATK first to test traps safely;
        // when clearing monsters, attack with an appropriate attacker (lowest ATK that still beats a monster, or highest ATK).
        if (snap.oppMonsters.length === 0) {
          validAttackers.sort((x, y) => x.atk - y.atk);
        } else {
          validAttackers.sort((x, y) => y.atk - x.atk);
        }
        const chosen = validAttackers[0];
        this.lastSelectedAttackerAtk = chosen.atk;
        return { type: 'battle_cmd', actionType: 1, index: chosen.opt.index };
      }
    }

    if (!panicSkip && a.activate.length > 0 && this.actionsThisTurn < 28) {
      const goodAct = a.activate.find((opt) => this.shouldChainOrQuickActivate(opt, board, snap));
      if (goodAct) {
        this.lastActivatedCanonical = canonicalOf(goodAct.code);
        return { type: 'battle_cmd', actionType: 0, index: goodAct.index };
      }
    }

    if (a.toMainPhase2) return { type: 'battle_cmd', actionType: 2, index: 0 };
    if (a.toEndPhase) return { type: 'battle_cmd', actionType: 3, index: 0 };
    return { type: 'battle_cmd', actionType: 3, index: 0 };
  }

  private chooseEffectYesNo(code: number, snap: BoardSnapshot, panicSkip: boolean): DuelResponsePayload {
    this.yesNoCountThisTurn += 1;
    if (panicSkip || this.yesNoCountThisTurn > 12) {
      return { type: 'select_yesno', yes: false };
    }
    const canon = canonicalOf(code);
    // Mobius the Frost Monarch: optional trigger — do NOT activate if opponent has 0 Spell/Traps!
    if (canon === CODE.MOBIUS) {
      return { type: 'select_yesno', yes: snap.oppBackrowCount > 0 || snap.oppHasFieldSpell };
    }
    return { type: 'select_yesno', yes: true };
  }

  private chooseChainResponse(
    prompt: Extract<DuelPrompt, { type: 'select_chain' }>,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot,
    panicSkip: boolean
  ): DuelResponsePayload {
    if (prompt.forced) {
      const picked = prompt.cards[0];
      if (picked) this.lastActivatedCanonical = canonicalOf(picked.code);
      return { type: 'select_chain', index: picked?.index ?? 0 };
    }
    if (panicSkip || prompt.cards.length === 0 || this.chainCountThisTurn >= 8) {
      return { type: 'select_chain', index: -1 };
    }

    // Do NOT chain disruptive traps onto our own chain link!
    const topChain = board?.activeChains[board.activeChains.length - 1];
    if (topChain && topChain.triggeringPlayer === snap.selfSeat) {
      return { type: 'select_chain', index: -1 };
    }

    const trapNegated = isTrapNegatedOnField(board, canonicalOf);
    for (const opt of prompt.cards) {
      const dbOpt = cardDatabase.getCard(opt.code);
      if (trapNegated && dbOpt && (dbOpt.type & CARD_TYPE.TRAP) !== 0) continue;
      if (this.shouldChainOrQuickActivate(opt, board, snap)) {
        this.chainCountThisTurn += 1;
        this.lastActivatedCanonical = canonicalOf(opt.code);
        return { type: 'select_chain', index: opt.index };
      }
    }

    return { type: 'select_chain', index: -1 };
  }

  private shouldChainOrQuickActivate(
    opt: SelectableCardOption,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot
  ): boolean {
    const canon = canonicalOf(opt.code);
    const isOppTurn = board ? board.turnPlayer !== snap.selfSeat : true;
    const phase = board?.phase ?? 0;
    const isBattlePhase = (phase & (PHASE.BATTLE_START | PHASE.BATTLE_STEP | PHASE.DAMAGE | PHASE.DAMAGE_CAL | PHASE.BATTLE)) !== 0;
    const isEndPhase = (phase & PHASE.END) !== 0;
    const oppTotalBackrow = snap.oppBackrowCount + (snap.oppHasFieldSpell ? 1 : 0);
    const isThisCardTargeted = Boolean(
      board?.targetedCards?.some(
        (t) => t.controller === opt.controller && t.location === opt.location && t.sequence === opt.sequence
      )
    );

    switch (canon) {
      case CODE.SCAPEGOAT:
        // Chain Scapegoat if targeted, or on opponent's turn (in Battle Phase when under threat, or End Phase!)
        if (isThisCardTargeted) return snap.selfMonsters.length <= 1;
        return isOppTurn && snap.selfMonsters.length <= 1 && (isBattlePhase || isEndPhase);

      case CODE.TORRENTIAL_TRIBUTE:
      case CODE.NEEDLE_CEILING:
        return (
          snap.oppMonsters.length > 0 &&
          (snap.oppMonsters.length > snap.selfMonsters.length || snap.totalOppAtk > snap.totalSelfAtk + 300)
        );

      case CODE.MIRROR_FORCE:
        return isOppTurn && snap.oppMonsters.some((m) => (m.position & POS.ATTACK) !== 0);

      case CODE.RING_OF_DESTRUCTION: {
        if (!snap.oppHasFaceUpMonster) return false;
        const bestTarget = [...snap.oppMonsters]
          .filter((m) => (m.position & POS.FACEUP) !== 0)
          .sort((a, b) => (b.atk ?? 0) - (a.atk ?? 0))[0];
        if (!bestTarget) return false;
        const dmg = bestTarget.atk ?? 0;
        // Win the game or destroy a threat >= 1600 without killing ourselves
        if (dmg >= snap.oppLp && dmg < snap.selfLp) return true;
        return isOppTurn && dmg >= 1500 && dmg < snap.selfLp;
      }

      case CODE.MST:
      case CODE.DUST_TORNADO:
        return oppTotalBackrow > 0 && (isOppTurn || isThisCardTargeted);

      case CODE.BOOK_OF_MOON:
      case CODE.COMPULSORY:
      case CODE.RAIGEKI_BREAK:
        if (isThisCardTargeted && (oppTotalBackrow > 0 || snap.oppMonsters.length > 0)) return true;
        return isOppTurn && (isBattlePhase || (board?.activeChains.length ?? 0) > 0) && snap.oppMonsters.length > 0;

      case CODE.CALL_OF_THE_HAUNTED: {
        const gy = board?.players[snap.selfSeat].grave ?? [];
        const hasStrong = gy.some((c) => ((c.type ?? 0) & CARD_TYPE.MONSTER) !== 0 && (c.atk ?? c.baseAtk ?? 0) >= 1500);
        return hasStrong && (isOppTurn || isBattlePhase);
      }

      case CODE.JAR_OF_GREED:
      case CODE.RECKLESS_GREED:
        return isOppTurn || isThisCardTargeted;

      default:
        // In general, prefer chaining traps/quick-plays during opponent's turn, Battle Phase, or in response to opponent's chain
        return isOppTurn || isBattlePhase || (board?.activeChains.length ?? 0) > 0;
    }
  }

  private choosePosition(code: number, positions: number, snap: BoardSnapshot): DuelResponsePayload {
    const dbCard = cardDatabase.getCard(code);
    const atk = dbCard?.atk ?? 0;
    const def = dbCard?.def ?? 0;
    const isFlip = Boolean(dbCard && (dbCard.type & CARD_TYPE.FLIP) !== 0);
    const isToken = Boolean(dbCard && (dbCard.type & CARD_TYPE.TOKEN) !== 0);

    // FLIP monsters prefer Face-Down Defense when allowed
    if (isFlip && (positions & POS.FACEDOWN_DEFENSE) !== 0) {
      return { type: 'select_position', position: POS.FACEDOWN_DEFENSE };
    }

    // Tokens (Scapegoat, etc.) and weak defensive monsters ALWAYS go in Defense!
    const preferDefense = isToken || atk <= 800 || (def > atk && atk < snap.maxOppAtk);
    const order = preferDefense
      ? [POS.FACEUP_DEFENSE, POS.FACEDOWN_DEFENSE, POS.FACEUP_ATTACK, POS.FACEDOWN_ATTACK]
      : [POS.FACEUP_ATTACK, POS.FACEUP_DEFENSE, POS.FACEDOWN_DEFENSE, POS.FACEDOWN_ATTACK];

    for (const p of order) {
      if ((positions & p) !== 0) {
        return { type: 'select_position', position: p };
      }
    }
    return { type: 'select_position', position: POS.FACEUP_ATTACK };
  }

  private choosePlace(prompt: Extract<DuelPrompt, { type: 'select_place' }>): DuelResponsePayload {
    const selfSeat = prompt.player;
    const oppSeat = (selfSeat === 0 ? 1 : 0) as 0 | 1;
    const places: Array<{ player: 0 | 1; location: number; sequence: number }> = [];

    const scanOrder = (seat: 0 | 1, loc: number, bitOffset: number, seqOrder: number[]) => {
      for (const seq of seqOrder) {
        if (places.length >= prompt.count) break;
        if (((prompt.fieldMask >>> (bitOffset + seq)) & 1) === 0) {
          places.push({ player: seat, location: loc, sequence: seq });
        }
      }
    };

    // Prefer center zones first (2, 1, 3, 0, 4, 5, 6)
    scanOrder(selfSeat, LOCATION.MZONE, 0, [2, 1, 3, 0, 4, 5, 6]);
    scanOrder(selfSeat, LOCATION.SZONE, 8, [2, 1, 3, 0, 4, 5, 6, 7]);
    scanOrder(oppSeat, LOCATION.MZONE, 16, [2, 1, 3, 0, 4, 5, 6]);
    scanOrder(oppSeat, LOCATION.SZONE, 24, [2, 1, 3, 0, 4, 5, 6, 7]);

    return { type: 'select_place', places };
  }

  private chooseCards(
    prompt: Extract<DuelPrompt, { type: 'select_card' }>,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot,
    panicSkip: boolean
  ): DuelResponsePayload {
    if (prompt.cancelable && (panicSkip || prompt.min === 0)) {
      // Only take optional min===0 selections if there are clearly beneficial opponent targets
      const hasOppCards = prompt.cards.some((c) => c.controller !== snap.selfSeat);
      if (panicSkip || !hasOppCards) {
        return { type: 'select_card', cancel: true, indices: [] };
      }
    }

    const count = Math.max(1, Math.max(prompt.min, Math.min(prompt.min || 1, prompt.cards.length)));
    const selfCards = prompt.cards.filter((c) => c.controller === snap.selfSeat);
    const oppCards = prompt.cards.filter((c) => c.controller !== snap.selfSeat);

    // 1. Battle attack target selection (all options are opponent's MZONE monsters during Battle Phase)
    const isBattlePhase =
      board !== undefined &&
      (board.phase & (PHASE.BATTLE_START | PHASE.BATTLE_STEP | PHASE.DAMAGE | PHASE.DAMAGE_CAL | PHASE.BATTLE)) !== 0;
    if (
      isBattlePhase &&
      oppCards.length === prompt.cards.length &&
      oppCards.every((c) => c.location === LOCATION.MZONE) &&
      (board?.activeChains.length ?? 0) === 0
    ) {
      const myAtk = this.lastSelectedAttackerAtk || snap.maxSelfAtk;
      const rankedTargets = [...oppCards].sort(
        (a, b) => this.scoreAttackTarget(b, myAtk, board) - this.scoreAttackTarget(a, myAtk, board)
      );
      return {
        type: 'select_card',
        indices: rankedTargets.slice(0, Math.min(count, rankedTargets.length)).map((c) => c.index),
      };
    }

    // 2. Mixed controllers (e.g. MST, Book of Moon, Raigeki Break, Equip Spell, Snatch Steal, Compulsory)
    if (selfCards.length > 0 && oppCards.length > 0) {
      const lastCard = cardDatabase.getCard(this.lastActivatedCanonical);
      const isFriendlyBuffTrapOrQuick =
        this.lastActivatedCanonical === 70046145 || // Rush Recklessly
        this.lastActivatedCanonical === 17814387 || // Reinforcements
        this.lastActivatedCanonical === 44209392 || // Castle Walls
        this.lastActivatedCanonical === 23171610; // Limiter Removal
      const isFriendlyEquip =
        isFriendlyBuffTrapOrQuick ||
        ((prompt.hintMsg === HINTMSG.EQUIP || Boolean(lastCard && (lastCard.type & CARD_TYPE.EQUIP) !== 0)) &&
          this.lastActivatedCanonical !== CODE.SNATCH_STEAL);

      if (isFriendlyEquip) {
        const bestOwn = [...selfCards].sort(
          (a, b) => this.scoreOwnBeneficialTarget(b, board) - this.scoreOwnBeneficialTarget(a, board)
        );
        return {
          type: 'select_card',
          indices: bestOwn.slice(0, count).map((c) => c.index),
        };
      }

      // Offensive / removal / steal effect -> target opponent's cards first!
      const rankedOpp = [...oppCards].sort(
        (a, b) => this.scoreOppRemovalTarget(b, board) - this.scoreOppRemovalTarget(a, board)
      );
      const fallbackSelf = [...selfCards].sort(
        (a, b) => this.estimateSacrificeCost(a, board, snap.selfSeat) - this.estimateSacrificeCost(b, board, snap.selfSeat)
      );
      const combined = [...rankedOpp, ...fallbackSelf];
      return {
        type: 'select_card',
        indices: combined.slice(0, count).map((c) => c.index),
      };
    }

    // 3. Only opponent cards selectable -> target highest threat
    if (oppCards.length > 0) {
      const wantsMultipleFree =
        prompt.max > count && (prompt.hintMsg === HINTMSG.DESTROY || prompt.hintMsg === HINTMSG.REMOVE);
      const takeCount = wantsMultipleFree ? Math.min(prompt.max, oppCards.length) : count;
      const rankedOpp = [...oppCards].sort(
        (a, b) => this.scoreOppRemovalTarget(b, board) - this.scoreOppRemovalTarget(a, board)
      );
      return {
        type: 'select_card',
        indices: rankedOpp.slice(0, takeCount).map((c) => c.index),
      };
    }

    // 4. Only OWN cards selectable
    // 4a. Selecting from OWN HAND
    if (selfCards.every((c) => c.location === LOCATION.HAND)) {
      const isSummonFromHand = prompt.hintMsg === HINTMSG.SPSUMMON || prompt.hintMsg === HINTMSG.SUMMON;
      const ranked = [...selfCards].sort((a, b) =>
        isSummonFromHand
          ? this.getCardAtk(b.code) - this.getCardAtk(a.code)
          : this.scoreHandDiscardPriority(b, selfCards) - this.scoreHandDiscardPriority(a, selfCards)
      );
      return {
        type: 'select_card',
        indices: ranked.slice(0, count).map((c) => c.index),
      };
    }

    // 4b. Selecting from OWN GRAVEYARD (Banish cost like BLS/Chaos vs Revive/Recover like Premature/MoF)
    if (selfCards.every((c) => c.location === LOCATION.GRAVE)) {
      const isBanishCost = prompt.hintMsg === HINTMSG.REMOVE || prompt.hintMsg === HINTMSG.TODECK;
      const ranked = [...selfCards].sort((a, b) =>
        isBanishCost
          ? this.scoreGraveKeepValue(a.code) - this.scoreGraveKeepValue(b.code)
          : this.scoreGraveKeepValue(b.code) - this.scoreGraveKeepValue(a.code)
      );
      return {
        type: 'select_card',
        indices: ranked.slice(0, count).map((c) => c.index),
      };
    }

    // 4c. Selecting from OWN DECK or EXTRA DECK (Search / Recruit / Metamorphosis)
    if (selfCards.every((c) => c.location === LOCATION.DECK || c.location === LOCATION.EXTRA)) {
      const handCodes = new Set((board?.players[snap.selfSeat].hand ?? []).map((c) => canonicalOf(c.code)));
      const ranked = [...selfCards].sort(
        (a, b) => this.scoreSearchTarget(b.code, handCodes) - this.scoreSearchTarget(a.code, handCodes)
      );
      return {
        type: 'select_card',
        indices: ranked.slice(0, count).map((c) => c.index),
      };
    }

    // 4d. Selecting from OWN FIELD (Creature Swap / Cost / Tribute vs Buff)
    const isNegativeOnOwnField =
      this.lastActivatedCanonical === CODE.CREATURE_SWAP ||
      this.lastActivatedCanonical === CODE.METAMORPHOSIS ||
      prompt.hintMsg === HINTMSG.RELEASE ||
      prompt.hintMsg === HINTMSG.TOGRAVE ||
      prompt.hintMsg === HINTMSG.DESTROY;

    if (isNegativeOnOwnField && prompt.cancelable && prompt.min === 0) {
      return { type: 'select_card', cancel: true, indices: [] };
    }

    const rankedOwn = [...selfCards].sort((a, b) =>
      isNegativeOnOwnField
        ? this.estimateSacrificeCost(a, board, snap.selfSeat) - this.estimateSacrificeCost(b, board, snap.selfSeat)
        : this.scoreOwnBeneficialTarget(b, board) - this.scoreOwnBeneficialTarget(a, board)
    );
    return {
      type: 'select_card',
      indices: rankedOwn.slice(0, count).map((c) => c.index),
    };
  }

  private chooseUnselectCard(
    prompt: Extract<DuelPrompt, { type: 'select_unselect_card' }>,
    snap: BoardSnapshot,
    panicSkip: boolean
  ): DuelResponsePayload {
    const oppChoices = prompt.selectableCards.filter((c) => c.controller !== snap.selfSeat);
    if (prompt.finishable) {
      // Keep selecting ONLY if there are still opponent cards we can hit for free and haven't hit max
      if (!panicSkip && oppChoices.length > 0 && prompt.selectedCards.length < (prompt.max || 1)) {
        return { type: 'select_unselect_card', index: oppChoices[0].index };
      }
      return { type: 'select_unselect_card', cancelOrFinish: true };
    }
    if (oppChoices.length > 0) {
      return { type: 'select_unselect_card', index: oppChoices[0].index };
    }
    if (prompt.selectableCards.length > 0) {
      const weakest = [...prompt.selectableCards].sort((a, b) => this.getCardAtk(a.code) - this.getCardAtk(b.code))[0];
      return { type: 'select_unselect_card', index: weakest.index };
    }
    return { type: 'select_unselect_card', cancelOrFinish: true };
  }

  private chooseTributes(
    prompt: Extract<DuelPrompt, { type: 'select_tribute' }>,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot,
    panicSkip: boolean
  ): DuelResponsePayload {
    if (prompt.cancelable && panicSkip) {
      return { type: 'select_tribute', cancel: true, indices: [] };
    }
    const sorted = [...prompt.cards].sort(
      (a, b) => this.estimateSacrificeCost(a, board, snap.selfSeat) - this.estimateSacrificeCost(b, board, snap.selfSeat)
    );
    const indices: number[] = [];
    let acc = 0;
    for (const c of sorted) {
      if (acc >= prompt.min && indices.length >= 1) break;
      if (indices.length >= prompt.max) break;
      indices.push(c.index);
      acc += Math.max(1, c.releaseParam);
    }
    return { type: 'select_tribute', indices };
  }

  private chooseAnnounceAttrib(
    availableMask: number,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot
  ): DuelResponsePayload {
    // Score attributes by presence on opponent's field / GY
    let bestBit = 0;
    let bestScore = -9999;
    for (let b = 0; b < 7; b++) {
      const bit = 1 << b;
      if ((availableMask & bit) === 0) continue;
      let score = 0;
      for (const m of snap.oppMonsters) {
        if ((m.position & POS.FACEUP) !== 0 && ((m.attribute ?? 0) & bit) !== 0) {
          score += 1000 + (m.atk ?? 0);
        }
      }
      for (const g of board?.players[snap.oppSeat].grave ?? []) {
        if (((g.attribute ?? 0) & bit) !== 0) score += 100;
      }
      if (score > bestScore) {
        bestScore = score;
        bestBit = bit;
      }
    }
    return { type: 'announce_attrib', mask: bestBit || (availableMask & -availableMask) || 1 };
  }

  private chooseAnnounceRace(
    availableMaskStr: string,
    board: DuelBoardState | undefined,
    snap: BoardSnapshot
  ): DuelResponsePayload {
    const avail = BigInt(availableMaskStr);
    const bestOpp = this.findBestOppRaceToDestroy(board, snap, avail);
    if (bestOpp !== null) {
      return { type: 'announce_race', mask: bestOpp.toString() };
    }
    for (let b = 0n; b < 32n; b++) {
      const bit = 1n << b;
      if ((avail & bit) !== 0n) {
        return { type: 'announce_race', mask: bit.toString() };
      }
    }
    return { type: 'announce_race', mask: '1' };
  }

  private findBestOppRaceToDestroy(
    _board: DuelBoardState | undefined,
    snap: BoardSnapshot,
    availMask?: bigint
  ): bigint | null {
    let bestBit: bigint | null = null;
    let bestNetGain = 0;

    for (let b = 0n; b < 26n; b++) {
      const bit = 1n << b;
      if (availMask !== undefined && (availMask & bit) === 0n) continue;
      const bitNum = Number(bit);

      let oppValue = 0;
      let oppHits = 0;
      for (const m of snap.oppMonsters) {
        if ((m.position & POS.FACEUP) !== 0 && ((m.race ?? 0) & bitNum) !== 0) {
          oppHits++;
          oppValue += 1000 + (m.atk ?? 0);
        }
      }
      if (oppHits === 0) continue;

      let selfLoss = 0;
      for (const m of snap.selfMonsters) {
        if ((m.position & POS.FACEUP) !== 0 && ((m.race ?? 0) & bitNum) !== 0) {
          selfLoss += 1000 + (m.atk ?? 0);
        }
      }

      const net = oppValue - selfLoss;
      if (net > bestNetGain) {
        bestNetGain = net;
        bestBit = bit;
      }
    }
    return bestBit;
  }

  private scoreAttackTarget(opt: SelectableCardOption, myAtk: number, board?: DuelBoardState): number {
    const m = board?.players[opt.controller].mzone[opt.sequence];
    if (!m || (m.position & POS.FACEDOWN) !== 0) {
      // Face-down monster: decent target if we can't cleanly kill a known face-up threat
      return myAtk >= 1400 ? 1500 : -500;
    }
    if ((m.position & POS.ATTACK) !== 0) {
      const oppAtk = m.atk ?? 0;
      if (myAtk > oppAtk) return 3000 + oppAtk; // Destroy threat AND deal battle damage!
      if (myAtk === oppAtk) return myAtk >= 1600 ? 1200 : -200;
      return -5000 - (oppAtk - myAtk); // Avoid suicide!
    }
    const oppDef = m.def ?? 0;
    if (myAtk > oppDef) return 2000 + oppDef;
    if (myAtk === oppDef) return -400; // Stalemate, no damage
    return -4000 - (oppDef - myAtk); // Avoid recoil damage!
  }

  private scoreOppRemovalTarget(opt: SelectableCardOption, board?: DuelBoardState): number {
    if (opt.location === LOCATION.MZONE) {
      const m = board?.players[opt.controller].mzone[opt.sequence];
      if (m && (m.position & POS.FACEUP) !== 0) {
        return 3000 + (m.atk ?? 0);
      }
      return 2200; // Face-down opponent monster
    }
    if (opt.location === LOCATION.SZONE) {
      const s = board?.players[opt.controller].szone[opt.sequence];
      // Face-up Floodgates / Equips / Field spells are high-priority S/T targets, followed by set backrow
      if (s && (s.position & POS.FACEUP) !== 0) return 2400;
      return 2000;
    }
    if (opt.location === LOCATION.GRAVE) {
      return 1000 + this.scoreGraveKeepValue(opt.code);
    }
    return 1500;
  }

  private scoreOwnBeneficialTarget(opt: SelectableCardOption, board?: DuelBoardState): number {
    const m = opt.location === LOCATION.MZONE ? board?.players[opt.controller].mzone[opt.sequence] : null;
    const dbCard = cardDatabase.getCard(opt.code);
    if (m) {
      const isToken = Boolean(dbCard && (dbCard.type & CARD_TYPE.TOKEN) !== 0);
      return (m.atk ?? 0) + (isToken ? -500 : 500);
    }
    return this.getCardAtk(opt.code);
  }

  private estimateSacrificeCost(opt: SelectableCardOption, board: DuelBoardState | undefined, selfSeat: 0 | 1): number {
    const canon = canonicalOf(opt.code);
    if (canon === CODE.SINISTER_SERPENT) return -500;
    const dbCard = cardDatabase.getCard(opt.code);
    if (dbCard && (dbCard.type & CARD_TYPE.TOKEN) !== 0) return -300; // Always sacrifice Tokens first!
    if (opt.controller !== selfSeat) return -1000; // Opponent monster (e.g. Soul Exchange!)
    if (opt.location === LOCATION.MZONE) {
      const m = board?.players[opt.controller].mzone[opt.sequence];
      return m?.atk ?? dbCard?.atk ?? 500;
    }
    return dbCard?.atk ?? 1000;
  }

  private scoreHandDiscardPriority(opt: SelectableCardOption, allHandOpts: SelectableCardOption[]): number {
    const canon = canonicalOf(opt.code);
    if (EXODIA_PIECES.has(canon)) return -10000; // Never discard Exodia pieces!
    if (canon === CODE.SINISTER_SERPENT) return 5000; // Free recursion every Standby Phase!
    if (canon === CODE.NIGHT_ASSAILANT_1 || canon === CODE.NIGHT_ASSAILANT_2) return 3500;
    if (canon === CODE.THUNDER_DRAGON) return 2500;

    if (HIGH_VALUE_SPELLS_TRAPS.has(canon)) return -2500;

    const dbCard = cardDatabase.getCard(opt.code);
    if (!dbCard) return 0;

    let priority = 0;
    // Duplicate copies in hand are safer to discard
    const copies = allHandOpts.filter((h) => canonicalOf(h.code) === canon).length;
    if (copies >= 2) priority += 700;

    // Dead high-level tribute monsters in hand are better discard fodder than staple spells/Lv4 beaters
    if ((dbCard.type & CARD_TYPE.MONSTER) !== 0) {
      if (dbCard.level >= 7 && canon !== 72989439 /* BLS */) priority += 600;
      else if (dbCard.level >= 5) priority += 350;
      else priority += Math.max(0, 1700 - dbCard.atk) / 4;
    } else if ((dbCard.type & CARD_TYPE.NORMAL) !== 0) {
      priority += 200;
    }

    return priority;
  }

  private scoreGraveKeepValue(code: number): number {
    const canon = canonicalOf(code);
    if (canon === CODE.SINISTER_SERPENT) return 4000; // Never banish own Sinister Serpent for Chaos cost!
    if (HIGH_VALUE_SPELLS_TRAPS.has(canon)) return 3200; // Great Magician of Faith target
    const c = cardDatabase.getCard(code);
    if (!c) return 0;
    if ((c.type & CARD_TYPE.MONSTER) !== 0) {
      return c.atk + ((c.type & CARD_TYPE.EFFECT) !== 0 ? 250 : 0);
    }
    return 800;
  }

  private scoreSearchTarget(code: number, handCodes?: Set<number>): number {
    const canon = canonicalOf(code);
    if (EXODIA_PIECES.has(canon)) {
      return handCodes && handCodes.has(canon) ? 8000 : 12000;
    }
    if (canon === CODE.THOUSAND_EYES_RESTRICT) return 5000;
    if (canon === CODE.POT_OF_GREED || canon === CODE.GRACEFUL_CHARITY) return 4800;
    if (canon === CODE.SINISTER_SERPENT) return 2600;
    if (canon === CODE.BREAKER || canon === CODE.TRIBE_INFECTING_VIRUS) return 2500;
    const c = cardDatabase.getCard(code);
    if (!c) return 0;
    return c.atk + ((c.type & CARD_TYPE.EFFECT) !== 0 ? 400 : 0);
  }

  private getCardAtk(code: number): number {
    return cardDatabase.getCard(code)?.atk ?? 0;
  }
}

function findSumSubset(
  items: Array<{ index: number; opParam: number }>,
  target: number,
  minCount: number,
  maxCount: number
): number[] | null {
  const effectiveMax = maxCount > 0 ? maxCount : items.length;
  const chosen: number[] = [];

  function dfs(pos: number, acc: number): boolean {
    if (acc === target && chosen.length >= minCount && chosen.length <= effectiveMax) {
      return true;
    }
    if (pos >= items.length || chosen.length >= effectiveMax || acc > target) {
      return false;
    }
    const o1 = items[pos].opParam & 0xffff;
    const o2 = items[pos].opParam >>> 16;

    chosen.push(items[pos].index);
    if (o1 > 0 && dfs(pos + 1, acc + o1)) return true;
    if (o2 > 0 && o2 !== o1 && dfs(pos + 1, acc + o2)) return true;
    chosen.pop();

    return dfs(pos + 1, acc);
  }

  return dfs(0, 0) ? chosen : null;
}
