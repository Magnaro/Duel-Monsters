export type FormatId = 'goat' | 'tcg' | 'ocg' | 'traditional' | 'edison' | 'speed' | 'rush';

export type GameMode = 'standard' | 'champion';

export type CardRarity = 'N' | 'R' | 'SR' | 'UR';

export type MatchMode = 'single' | 'match';

export type ChainSetting = 'auto' | 'on' | 'off';

export type RpsChoice = 'rock' | 'paper' | 'scissors';

export interface FormatInfo {
  id: FormatId;
  name: string;
  descriptionEs: string;
  descriptionEn: string;
  startingLP: number;
  startingDrawCount: number;
  drawCountPerTurn: number;
  mainDeckMin: number;
  mainDeckMax: number;
  extraDeckMax: number;
  sideDeckMax: number;
  hasExtraMonsterZones: boolean;
  hasPendulumZones: boolean;
  columns: 3 | 5;
  banlistName: string;
}

export interface AuthUser {
  id: number;
  username: string;
  nickname: string;
}

export interface CardSummary {
  id: number;
  visualId: number; // Official Konami passcode used to fetch image from YGOPRODeck
  alias: number;
  name: string;
  desc: string;
  type: number;
  atk: number;
  def: number;
  level: number;
  race: number;
  attribute: number;
  lscale: number;
  rscale: number;
  linkMarker: number;
  ot: number;
  limit?: number; // 0 = forbidden, 1 = limited, 2 = semi-limited, 3 = unlimited
}

export interface DeckData {
  id?: string;
  name: string;
  format: FormatId;
  gameMode?: GameMode;
  main: number[];
  extra: number[];
  side: number[];
  updatedAt?: string;
}

export interface StarterDeckOption {
  id: string;
  name: string;
  fileName: string;
  coverVisualId: number;
  mainCount: number;
  extraCount: number;
  previewCards: CardSummary[];
}

export interface PackCardReveal {
  slot: number; // 1..5
  card: CardSummary;
  rarity: CardRarity;
  isNew: boolean;
  ownedAfter: number;
}

export interface ChampionCollectionItem {
  card: CardSummary;
  canonicalCode: number;
  rarity: CardRarity;
  ownedCount: number;
  effectiveLimit: number;
  inDeckCount: number;
  destroyableCount: number;
  obtainedAt?: string;
}

export interface ChampionWeeklyRankingEntry {
  rank: number;
  userId: number;
  nickname: string;
  wins: number;
}

export interface ChampionWeeklyRanking {
  weekKey: string;
  nextResetAt: string;
  entries: ChampionWeeklyRankingEntry[];
  myWins: number;
  myRank: number | null;
}

export interface ChampionStatus {
  initialized: boolean;
  starterDeckId?: string;
  starterDeckName?: string;
  duelPoints: number;
  duelsPlayed?: number;
  rewardPacks?: number;
  packsOpened: number;
  canClaimDailyPack: boolean;
  lastDailyPackDate?: string | null;
  serverTodayDate: string;
  msUntilMidnight: number;
  uniqueOwnedCards: number;
  totalOwnedCards: number;
}

export interface DeckValidationResult {
  valid: boolean;
  errors: string[];
  normalizedDeck: {
    main: number[];
    extra: number[];
    side: number[];
  };
}

export interface FieldCardView {
  code: number; // 0 if face-down / private to this viewer
  visualId: number; // Resolved Konami ID if visible, 0 if hidden
  name?: string;
  effectiveName?: string; // If EFFECT_CHANGE_CODE changed card's name
  controller: 0 | 1;
  location: number;
  sequence: number;
  position: number;
  atk?: number;
  baseAtk?: number;
  def?: number;
  baseDef?: number;
  level?: number;
  rank?: number;
  linkRating?: number;
  type?: number;
  baseType?: number;
  attribute?: number;
  baseAttribute?: number;
  race?: number;
  baseRace?: number;
  lscale?: number;
  rscale?: number;
  counters?: number;
  negated?: boolean;
  overlayCards?: Array<{ code: number; visualId: number; name?: string }>;
}

export interface PlayerBoardView {
  seat: 0 | 1;
  nickname: string;
  lp: number;
  deckCount: number;
  deckTopCard?: FieldCardView | null;
  extraCount: number;
  extraFaceupCount: number;
  extra?: FieldCardView[];
  hand: FieldCardView[];
  mzone: Array<FieldCardView | null>; // indices 0..6 (5 main + 2 EMZ)
  szone: Array<FieldCardView | null>; // indices 0..7 (5 S/T + field(5) + left/right pend)
  grave: FieldCardView[];
  banished: FieldCardView[];
}

export interface ChainLinkView {
  chainIndex: number;
  triggeringPlayer: 0 | 1;
  code: number;
  visualId: number;
  name?: string;
  location: number;
  sequence: number;
}

export interface DuelBoardState {
  turnCount: number;
  turnPlayer: 0 | 1;
  phase: number;
  format: FormatId;
  deckReversed?: boolean;
  players: [PlayerBoardView, PlayerBoardView];
  activeChains: ChainLinkView[];
  logs: DuelLogEntry[];
  lastAttack?: {
    attackerSeat: 0 | 1;
    attackerSeq: number;
    attackerVisualId: number;
    defenderSeat: 0 | 1;
    defenderSeq: number; // 255 = direct attack
    atk: number;
    status: 'declared' | 'impact' | 'cancelled';
    timestamp: number;
  };
  lastActivation?: {
    code: number;
    visualId: number;
    name?: string;
    player: 0 | 1;
    timestamp: number;
  };
  lastShuffle?: {
    target: 'deck' | 'hand';
    seat: 0 | 1;
    timestamp: number;
  };
  lastMove?: {
    visualId: number;
    fromSeat: 0 | 1;
    fromLoc: number;
    toSeat: 0 | 1;
    toLoc: number;
    destroyed?: boolean;
    timestamp: number;
  };
  lastNegated?: {
    visualId: number;
    name?: string;
    timestamp: number;
  };
  lastBossSummon?: {
    seat: 0 | 1;
    seq: number;
    atk: number;
    timestamp: number;
  };
  lastDraw?: {
    seat: 0 | 1;
    count: number;
    timestamp: number;
  };
  lastCoinDice?: {
    kind: 'coin' | 'dice';
    results: number[]; // coin: 1=heads,0=tails; dice: 1..6
    timestamp: number;
  };
  lastReveal?: {
    cards: Array<{
      code: number;
      visualId: number;
      name?: string;
      controller?: 0 | 1;
      location?: number;
      sequence?: number;
    }>;
    timestamp: number;
  };
  lastPhaseAction?: {
    seat: 0 | 1;
    kind: string;
  };
  targetedCards?: Array<{
    controller: 0 | 1;
    location: number;
    sequence: number;
  }>;
  events?: DuelVisualEvent[];
}

export type DuelMoveKind =
  | 'tribute'
  | 'material'
  | 'destroy_battle'
  | 'destroy_effect'
  | 'discard'
  | 'to_grave'
  | 'banish'
  | 'to_hand'
  | 'add_to_hand'
  | 'to_deck'
  | 'to_extra'
  | 'to_field'
  | 'control_change';

export type DuelSummonKind =
  | 'normal'
  | 'tribute'
  | 'special'
  | 'fusion'
  | 'ritual'
  | 'synchro'
  | 'xyz'
  | 'link'
  | 'flip';

export type DuelVisualEvent =
  | { id: number; type: 'turn_change'; turnCount: number; turnPlayer: 0 | 1 }
  | { id: number; type: 'phase_change'; phase: number }
  | { id: number; type: 'draw'; seat: 0 | 1; count: number }
  | {
      id: number;
      type: 'move';
      moveKind: DuelMoveKind;
      code: number;
      visualId: number;
      name?: string;
      fromSeat: 0 | 1;
      fromLoc: number;
      fromSeq: number;
      fromPos: number;
      toSeat: 0 | 1;
      toLoc: number;
      toSeq: number;
      toPos: number;
    }
  | {
      id: number;
      type: 'summon';
      summonKind: DuelSummonKind;
      seat: 0 | 1;
      loc: number;
      seq: number;
      pos: number;
      code: number;
      visualId: number;
      name?: string;
      atk: number;
    }
  | {
      id: number;
      type: 'set_card';
      seat: 0 | 1;
      loc: number;
      seq: number;
      pos?: number;
      code?: number;
      visualId?: number;
    }
  | {
      id: number;
      type: 'pos_change';
      seat: 0 | 1;
      loc: number;
      seq: number;
      prevPos: number;
      newPos: number;
      code: number;
      visualId: number;
    }
  | {
      id: number;
      type: 'activate';
      seat: 0 | 1;
      loc: number;
      seq: number;
      code: number;
      visualId: number;
      name?: string;
      chainIndex: number;
      isFieldSpell?: boolean;
      isEquip?: boolean;
    }
  | {
      id: number;
      type: 'target';
      targets: Array<{ seat: 0 | 1; loc: number; seq: number }>;
    }
  | {
      id: number;
      type: 'equip';
      from: { seat: 0 | 1; loc: number; seq: number };
      to: { seat: 0 | 1; loc: number; seq: number };
    }
  | {
      id: number;
      type: 'counter';
      seat: 0 | 1;
      loc: number;
      seq: number;
      delta: number;
    }
  | {
      id: number;
      type: 'negated';
      code: number;
      visualId: number;
      name?: string;
    }
  | {
      id: number;
      type: 'attack_declare';
      attackerSeat: 0 | 1;
      attackerSeq: number;
      attackerVisualId: number;
      defenderSeat: 0 | 1;
      defenderSeq: number;
      atk: number;
    }
  | {
      id: number;
      type: 'attack_impact';
      attackerSeat: 0 | 1;
      attackerSeq: number;
      attackerVisualId: number;
      defenderSeat: 0 | 1;
      defenderSeq: number;
      atk: number;
    }
  | { id: number; type: 'attack_cancel' }
  | {
      id: number;
      type: 'lp_change';
      seat: 0 | 1;
      delta: number;
      lpAfter: number;
      reason: 'damage' | 'recover' | 'cost' | 'set';
    }
  | {
      id: number;
      type: 'shuffle';
      target: 'deck' | 'hand' | 'set_cards';
      seat: 0 | 1;
      codes?: number[];
    }
  | {
      id: number;
      type: 'coin_dice';
      kind: 'coin' | 'dice';
      results: number[];
      cardVisualId?: number;
    }
  | {
      id: number;
      type: 'reveal';
      cards: Array<{
        code: number;
        visualId: number;
        name?: string;
        controller?: 0 | 1;
        location?: number;
        sequence?: number;
      }>;
    }
  | {
      id: number;
      type: 'exodia_win';
      winnerSeat: 0 | 1 | 'draw';
      pieces: number[];
    };

export interface DuelLogEntry {
  id: number;
  timestamp: number;
  key: string;
  params?: Record<string, string | number>;
}

export interface SelectableCardOption {
  index: number;
  code: number;
  visualId: number;
  name?: string;
  controller: 0 | 1;
  location: number;
  sequence: number;
  position?: number;
  desc?: number;
  effectHint?: string;
  category?: string;
  cardType?: number;
  cardDesc?: string;
}

export interface IdleActionGroup {
  summon: SelectableCardOption[];
  spsummon: SelectableCardOption[];
  repos: SelectableCardOption[];
  mset: SelectableCardOption[];
  sset: SelectableCardOption[];
  activate: SelectableCardOption[];
  toBattlePhase: boolean;
  toEndPhase: boolean;
}

export interface BattleActionGroup {
  activate: SelectableCardOption[];
  attack: SelectableCardOption[];
  toMainPhase2: boolean;
  toEndPhase: boolean;
}

export type DuelPrompt =
  | {
      type: 'idle_cmd';
      player: 0 | 1;
      actions: IdleActionGroup;
    }
  | {
      type: 'battle_cmd';
      player: 0 | 1;
      actions: BattleActionGroup;
    }
  | {
      type: 'select_card';
      player: 0 | 1;
      cancelable: boolean;
      min: number;
      max: number;
      hintMsg?: number;
      cards: SelectableCardOption[];
    }
  | {
      type: 'select_unselect_card';
      player: 0 | 1;
      finishable: boolean;
      cancelable: boolean;
      min: number;
      max: number;
      selectableCards: SelectableCardOption[];
      selectedCards: SelectableCardOption[];
    }
  | {
      type: 'select_chain';
      player: 0 | 1;
      forced: boolean;
      speCount: number;
      cards: SelectableCardOption[];
    }
  | {
      type: 'select_effectyn';
      player: 0 | 1;
      code: number;
      visualId: number;
      name?: string;
      desc: number;
      effectHint?: string;
    }
  | {
      type: 'select_yesno';
      player: 0 | 1;
      desc: number;
      hintText?: string;
    }
  | {
      type: 'select_option';
      player: 0 | 1;
      options: Array<{ index: number; desc: number; label?: string }>;
    }
  | {
      type: 'select_position';
      player: 0 | 1;
      code: number;
      visualId: number;
      name?: string;
      positions: number; // bitmask of POS_*
    }
  | {
      type: 'select_place';
      player: 0 | 1;
      count: number;
      fieldMask: number; // bitmask of Disfield (0 bits are selectable!)
    }
  | {
      type: 'select_tribute';
      player: 0 | 1;
      cancelable: boolean;
      min: number;
      max: number;
      cards: Array<SelectableCardOption & { releaseParam: number }>;
    }
  | {
      type: 'select_sum';
      player: 0 | 1;
      selectMax: number;
      targetSum: number;
      min: number;
      max: number;
      mustCards: Array<SelectableCardOption & { opParam: number }>;
      selectableCards: Array<SelectableCardOption & { opParam: number }>;
    }
  | {
      type: 'sort_card';
      player: 0 | 1;
      isChain: boolean;
      cards: SelectableCardOption[];
    }
  | {
      type: 'announce_attrib';
      player: 0 | 1;
      count: number;
      availableMask: number;
    }
  | {
      type: 'announce_race';
      player: 0 | 1;
      count: number;
      availableMask: string; // BigInt hex/decimal string
    }
  | {
      type: 'announce_number';
      player: 0 | 1;
      options: number[];
    }
  | {
      type: 'announce_card';
      player: 0 | 1;
      opcodes: string[];
    };

export type DuelResponsePayload =
  | { type: 'idle_cmd'; actionType: number; index: number }
  | { type: 'battle_cmd'; actionType: number; index: number }
  | { type: 'select_card'; cancel?: boolean; indices: number[] }
  | { type: 'select_unselect_card'; cancelOrFinish?: boolean; index?: number }
  | { type: 'select_chain'; index: number } // -1 to cancel/pass
  | { type: 'select_yesno'; yes: boolean }
  | { type: 'select_option'; index: number }
  | { type: 'select_position'; position: number }
  | { type: 'select_place'; places: Array<{ player: 0 | 1; location: number; sequence: number }> }
  | { type: 'select_tribute'; cancel?: boolean; indices: number[] }
  | { type: 'select_sum'; indices: number[] }
  | { type: 'sort_card'; order: number[] } // empty for auto order
  | { type: 'announce_attrib'; mask: number }
  | { type: 'announce_race'; mask: string }
  | { type: 'announce_number'; index: number }
  | { type: 'announce_card'; code: number };

export type RoomStage = 'waiting' | 'rps' | 'choose_order' | 'dueling' | 'siding' | 'finished';

export interface RoomPlayerInfo {
  userId: number;
  nickname: string;
  seat: 0 | 1;
  isBot?: boolean;
  ready: boolean;
  connected: boolean;
  deckName?: string;
  matchWins: number;
  sideSubmitted?: boolean;
  rpsSubmitted?: boolean;
  chainSetting: ChainSetting;
  timeRemainingSec: number;
}

export interface RoomSummary {
  id: string;
  name: string;
  format: FormatId;
  gameMode?: GameMode;
  isMatchmaking?: boolean;
  mode: MatchMode;
  hasPassword: boolean;
  stage: RoomStage;
  players: Array<{ nickname: string; seat: 0 | 1 }>;
  spectatorCount: number;
  createdAt: string;
}

export interface RoomDetailState {
  id: string;
  name: string;
  hostUserId: number;
  format: FormatId;
  gameMode?: GameMode;
  isMatchmaking?: boolean;
  wagerPoints?: number;
  wagerOutcome?: {
    potAwarded: number;
    myNetDelta: number;
    duelPointsAfter?: number;
  };
  mode: MatchMode;
  hasPassword: boolean;
  stage: RoomStage;
  duelNumber: number;
  players: [RoomPlayerInfo | null, RoomPlayerInfo | null];
  spectators: string[];
  orderChooserSeat?: 0 | 1;
  winnerSeat?: 0 | 1 | null;
  winReason?: string;
  mySeat: 0 | 1 | 'spectator';
  myCurrentDeck?: {
    main: number[];
    extra: number[];
    side: number[];
  };
  board?: DuelBoardState;
  pendingPrompt?: DuelPrompt | null;
  awaitingSeat?: 0 | 1 | null;
}

export type ClientWsMessage =
  | { type: 'join_room'; roomId: string; password?: string; asSpectator?: boolean; expectedGameMode?: GameMode }
  | { type: 'leave_room' }
  | { type: 'add_bot'; seat?: 0 | 1 }
  | { type: 'remove_bot'; seat: 0 | 1 }
  | { type: 'set_spectator'; asSpectator: boolean; seat?: 0 | 1 }
  | { type: 'select_deck'; deck: { name: string; main: number[]; extra: number[]; side: number[] } }
  | { type: 'set_ready'; ready: boolean }
  | { type: 'start_match' }
  | { type: 'rps_choice'; choice: RpsChoice }
  | { type: 'choose_turn_order'; goFirst: boolean }
  | { type: 'duel_response'; response: DuelResponsePayload }
  | { type: 'set_chain_setting'; setting: ChainSetting }
  | { type: 'set_chain_override'; setting: ChainSetting | null }
  | { type: 'surrender' }
  | { type: 'submit_side_deck'; deck: { main: number[]; extra: number[]; side: number[] } }
  | { type: 'join_matchmaking'; deck: { name: string; main: number[]; extra: number[]; side: number[] } }
  | { type: 'cancel_matchmaking' }
  | { type: 'chat'; text: string };

export type ServerWsMessage =
  | { type: 'lobby_rooms'; rooms: RoomSummary[] }
  | { type: 'room_state'; room: RoomDetailState }
  | { type: 'timer_sync'; times: [number, number]; awaitingSeat: 0 | 1 | null }
  | { type: 'rps_result'; p0: RpsChoice; p1: RpsChoice; winnerSeat: 0 | 1 | 'tie' }
  | { type: 'duel_event'; event: string; payload?: Record<string, unknown> }
  | { type: 'chat_message'; sender: string; text: string; timestamp: number }
  | { type: 'room_closed'; reason?: string }
  | { type: 'matchmaking_status'; searching: boolean; timeoutSec?: number }
  | { type: 'duel_points_sync'; duelPoints: number }
  | { type: 'error'; message: string };
