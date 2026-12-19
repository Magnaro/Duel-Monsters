import fs from 'node:fs';
import path from 'node:path';
import {
  CARD_TYPE,
  isTrapNegatedOnField,
  LOCATION,
  PHASE,
  POS,
  type DuelBoardState,
  type DuelPrompt,
  type DuelResponsePayload,
  type SelectableCardOption,
} from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { LOGS_DIR } from '../config/paths.js';

const LM_STUDIO_URL = process.env.LM_STUDIO_URL || 'http://localhost:1234/api/v1/chat';
const LM_STUDIO_MODEL = process.env.LM_STUDIO_MODEL || 'google/gemma-4-e2b';
const LM_STUDIO_TIMEOUT_MS = Math.max(2000, Number(process.env.LM_STUDIO_TIMEOUT_MS) || 45_000);
const LM_STUDIO_REASONING = (process.env.LM_STUDIO_REASONING ?? 'on').trim();
const COOLDOWN_ON_CONN_ERROR_MS = 15_000;
const WINDBOT_LOG_PATH = path.join(LOGS_DIR, 'windbot.log');
const LLM_INVALID_LOG_PATH = path.join(LOGS_DIR, 'llm-invalid.log');
const AI_DUELS_DIR = path.join(LOGS_DIR, 'ai-duels');

let cooldownUntil = 0;
let consecutiveTimeouts = 0;
let reasoningParamSupported = true;
const lastActivatedCodeByLabel = new Map<string, number>();

export type LlmInvalidReason =
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'CONN_ERROR'
  | 'NON_JSON'
  | 'INVALID_CHOICE'
  | 'ENGINE_REJECTED';

export interface LlmInvalidEntry {
  timestamp: string;
  label: string;
  turn: number;
  promptType: string;
  reason: LlmInvalidReason;
  detail: string;
  rawSnippet?: string;
}

const invalidHistoryByLabel = new Map<string, LlmInvalidEntry[]>();
const lastInvalidByLabel = new Map<string, LlmInvalidEntry>();
export interface AiTraceEntry {
  timestamp: string;
  turn: number;
  phase: string;
  promptType: string;
  kind: 'LLM_DECISION' | 'PLAN_STEP' | 'PLAN_EVENT' | 'SHORTCUT' | 'FALLBACK' | 'ERROR';
  boardSummary?: string;
  options?: string;
  strategy?: string;
  rawResponse?: string;
  actionLabel: string;
  queueAfter?: string[];
  dtMs?: number;
  errorReason?: string;
  errorDetail?: string;
}
const traceHistoryByLabel = new Map<string, AiTraceEntry[]>();
let totalExecutionStats = { llmHttpCalls: 0, llmPlanSteps: 0, llmInvalid: 0 };

export function getLlmStatsSnapshot(): { llmHttpCalls: number; llmPlanSteps: number; llmInvalid: number } {
  return { ...totalExecutionStats };
}

interface PlannedStep {
  action: 'summon' | 'spsummon' | 'mset' | 'sset' | 'activate' | 'repos' | 'battle' | 'attack' | 'attack_all' | 'main2' | 'end';
  card?: string;
  cardCode?: number;
  target?: string;
}
const planQueueByLabel = new Map<string, PlannedStep[]>();
const planTurnByLabel = new Map<string, number>();
const pendingAttackTargetByLabel = new Map<string, string>();

export function clearLlmPlan(label: string): void {
  planQueueByLabel.delete(label);
  planTurnByLabel.delete(label);
  pendingAttackTargetByLabel.delete(label);
}

const SNATCH_STEAL_CODE = 45986603;
const EKIBYO_DRAKMORD_CODE = 69954399;
const TRIBE_INFECTING_VIRUS_CODE = 33184167;
const EXILED_FORCE_CODE = 74131780;
const HEAVY_STORM_CODE = 19613556;
const DARK_HOLE_CODE = 53129443;
const CREATURE_SWAP_CODE = 31036355;
const DIMENSION_FUSION_CODE = 23557835;
const RETURN_FROM_DD_CODE = 27174286;
const THUNDER_DRAGON_CODE = 31786629;
const BOOK_OF_MOON_CODE = 14087893;
const SOUL_DEMOLITION_CODE = 58272005;
const FUSILIER_DRAGON_CODE = 51630558;

const PURE_UPSIDE_TRIGGER_CODES = new Set<number>([
  8131171,  // Sinister Serpent
  511000818, // Sinister Serpent (Pre-Errata)
  40737112, // Dark Magician of Chaos
  83011277, // Mystic Tomato
  97017120, // Giant Rat
  77044671, // Pyramid Turtle
  60806437, // UFO Turtle
  95956346, // Shining Angel
  57839750, // Mother Grizzly
  84834865, // Flying Kamakiri #1
  93107608, // Howling Insect
  9156135,  // Apprentice Magician
  18036057, // Airknight Parshath
  76922029, // Don Zaloog
]);

const HIGH_PRIORITY_BOOK_TARGETS = new Set<number>([
  77585513, // Jinzo
  63519819, // Thousand-Eyes Restrict
  37267041, // Horus LV8
  11224103, // Horus LV6
  84636823, // Spell Canceller
  88240808, // Kycoo the Ghost Destroyer
  83986578, // King Tiger Wanghu
  78527720, // Ryu Senshi
  68073522, // Dark Balter the Terrible
]);

const DELEGATED_TO_WINDBOT_PROMPTS = new Set<DuelPrompt['type']>([
  'select_chain',
  'announce_race',
  'announce_attrib',
  'announce_number',
  'announce_card',
  'sort_card',
  'select_sum',
  'select_unselect_card',
]);

export function isLlmDelegatedPrompt(promptType: DuelPrompt['type']): boolean {
  return DELEGATED_TO_WINDBOT_PROMPTS.has(promptType);
}
const FRIENDLY_BUFF_CODES = new Set<number>([
  40619825, // Axe of Despair
  56747793, // United We Stand
  83746708, // Mage Power
  65169794, // Black Pendant
  64047146, // Horn of the Unicorn
  99597615, // Malevolent Nuzzler
  61127349, // Big Bang Shot
  32022366, // Gravity Axe - Grarl
  19384334, // Twin Swords of Flashing Light - Tryce
  97687912, // Fairy Meteor Crush
  19159413, // Sword of Deep-Seated
  70046145, // Rush Recklessly
  23171610, // Limiter Removal
  17814387, // Reinforcements
  44209392, // Castle Walls
]);

function isFriendlyEquipOrBuff(rawCode?: number): boolean {
  if (!rawCode || rawCode <= 0) return false;
  const canon = cardDatabase.resolveCanonicalCode(rawCode);
  if (canon === SNATCH_STEAL_CODE || canon === EKIBYO_DRAKMORD_CODE) return false;
  if (FRIENDLY_BUFF_CODES.has(canon)) return true;
  const card = cardDatabase.getCard(canon);
  return Boolean(card && (card.type & CARD_TYPE.EQUIP) !== 0);
}

function cardBriefStatsAndDesc(rawCode?: number, includeDesc = true, maxDescLen = 95): string {
  if (!rawCode || rawCode <= 0) return '';
  const card = cardDatabase.getCard(rawCode) ?? cardDatabase.getCard(cardDatabase.resolveCanonicalCode(rawCode));
  if (!card) return '';
  const parts: string[] = [];
  if ((card.type & CARD_TYPE.MONSTER) !== 0) {
    parts.push(`${card.atk}/${card.rawDef}`);
    if ((card.type & CARD_TYPE.EFFECT) === 0) includeDesc = false;
  }
  if (includeDesc && card.desc) {
    const clean = card.desc.replace(/\s+/g, ' ').trim();
    if (clean) {
      parts.push(clean.length > maxDescLen ? `${clean.slice(0, maxDescLen)}...` : clean);
    }
  }
  return parts.length > 0 ? ` [${parts.join(' | ')}]` : '';
}

function canSetSpellOrTrapInGoat(rawCode?: number): boolean {
  if (!rawCode || rawCode <= 0) return true;
  const card = cardDatabase.getCard(rawCode) ?? cardDatabase.getCard(cardDatabase.resolveCanonicalCode(rawCode));
  if (!card) return true;
  // Solo colocar boca abajo Trampas o Magias de Juego Rápido; nunca bloquear zonas colocando Magias Normales/Equipo/Campo
  return (card.type & CARD_TYPE.TRAP) !== 0 || (card.type & CARD_TYPE.QUICKPLAY) !== 0;
}

function isTrapCard(rawCode?: number): boolean {
  if (!rawCode || rawCode <= 0) return false;
  const card = cardDatabase.getCard(rawCode) ?? cardDatabase.getCard(cardDatabase.resolveCanonicalCode(rawCode));
  return Boolean(card && (card.type & CARD_TYPE.TRAP) !== 0);
}

function cleanEffectHint(hint?: string): string {
  if (!hint) return '';
  // Omitir plantillas crudas de strings.conf con %ls / %d sin interpolar que confunden al LLM
  if (/%ls|%d|%s/i.test(hint)) return '';
  return ` (${hint})`;
}

function getRequiredTributesForNormal(rawCode?: number): number {
  if (!rawCode || rawCode <= 0) return 0;
  const canon = cardDatabase.resolveCanonicalCode(rawCode);
  if (canon === FUSILIER_DRAGON_CODE) return 0;
  const card = cardDatabase.getCard(rawCode) ?? cardDatabase.getCard(canon);
  if (!card || (card.type & CARD_TYPE.MONSTER) === 0) return 0;
  if (card.level >= 7) return 2;
  if (card.level >= 5) return 1;
  return 0;
}

function shouldBlockTributeSummonOrSet(
  rawCode: number,
  isSet: boolean,
  board: DuelBoardState,
  botSeat: 0 | 1
): boolean {
  const reqTributes = getRequiredTributesForNormal(rawCode);
  if (reqTributes <= 0) return false;
  const card = cardDatabase.getCard(rawCode) ?? cardDatabase.getCard(cardDatabase.resolveCanonicalCode(rawCode));
  if (!card) return false;
  // Nunca Colocar boca abajo (Tribute Set) monstruos que requieren tributo salvo que tengan >= 2400 DEF y tributemos algo <= 800 ATK
  const ownMonsters = board.players[botSeat].mzone
    .filter((m): m is NonNullable<typeof m> => m !== null)
    .sort((a, b) => (a.atk ?? 0) - (b.atk ?? 0));
  if (ownMonsters.length < reqTributes) return false;
  const sacrificed = ownMonsters.slice(0, reqTributes);
  const maxSacrificedAtk = Math.max(...sacrificed.map((m) => m.atk ?? 0));
  const sumSacrificedAtk = sacrificed.reduce((acc, m) => acc + (m.atk ?? 0), 0);
  if (isSet) {
    return card.rawDef < 2400 || maxSacrificedAtk > 800;
  }
  // Nunca sacrificar un monstruo más fuerte o igual de fuerte (ej. DMoC 2800 por Shapesnatch 1200)
  if (card.atk < maxSacrificedAtk) return true;
  if (card.atk === maxSacrificedAtk && (card.type & CARD_TYPE.EFFECT) === 0) return true;
  if (reqTributes >= 2 && card.atk < sumSacrificedAtk - 400 && card.atk < 2400) return true;
  return false;
}

function countBanishedMonsters(list: DuelBoardState['players'][0]['banished']): number {
  let n = 0;
  for (const c of list) {
    if (!c || c.code <= 0) continue;
    if (c.type !== undefined) {
      if ((c.type & CARD_TYPE.MONSTER) !== 0) n += 1;
      continue;
    }
    const db = cardDatabase.getCard(c.code);
    if (db && (db.type & CARD_TYPE.MONSTER) !== 0) n += 1;
  }
  return n;
}

function shouldBlockMainActivation(rawCode: number, board: DuelBoardState, botSeat: 0 | 1): boolean {
  if (!rawCode || rawCode <= 0) return false;
  if (isTrapCard(rawCode) && isTrapNegatedOnField(board, (c) => cardDatabase.resolveCanonicalCode(c))) {
    return true;
  }
  const canon = cardDatabase.resolveCanonicalCode(rawCode);
  const myPlayer = board.players[botSeat];
  const oppPlayer = board.players[botSeat === 0 ? 1 : 0];
  const myMonsters = myPlayer.mzone.filter((m): m is NonNullable<typeof m> => m !== null);
  const oppMonsters = oppPlayer.mzone.filter((m): m is NonNullable<typeof m> => m !== null);
  const oppFaceupMonsters = oppMonsters.filter((m) => (m.position & POS.FACEUP) !== 0);
  const oppSpellTraps = oppPlayer.szone.filter((s) => s !== null);

  if (canon === TRIBE_INFECTING_VIRUS_CODE && oppFaceupMonsters.length === 0) return true;
  if (canon === EXILED_FORCE_CODE && oppMonsters.length === 0) return true;
  if (canon === HEAVY_STORM_CODE && oppSpellTraps.length === 0) return true;
  if (canon === DARK_HOLE_CODE && oppMonsters.length === 0 && myMonsters.length > 0) return true;
  if (canon === CREATURE_SWAP_CODE && (oppMonsters.length === 0 || myMonsters.length === 0)) return true;
  if (canon === SOUL_DEMOLITION_CODE) return true; // Nunca spamear 500 LP en fase abierta

  // Dimension Fusion: nunca pagar 2000 LP si tenemos 0 monstruos desterrados o menos que el rival, ni en MP2 si le invoca al rival
  if (canon === DIMENSION_FUSION_CODE) {
    const myBanMon = countBanishedMonsters(myPlayer.banished);
    const oppBanMon = countBanishedMonsters(oppPlayer.banished);
    if (myPlayer.lp <= 2000 || myBanMon === 0 || myBanMon < oppBanMon) return true;
    if (board.phase === PHASE.MAIN2 && oppBanMon > 0) return true;
  }

  // Return from the Different Dimension: nunca activarla en Main Phase 2 / End Phase propia (se destierran en End Phase sin atacar)
  if (canon === RETURN_FROM_DD_CODE) {
    const myBanMon = countBanishedMonsters(myPlayer.banished);
    if (myBanMon === 0) return true;
    if (board.turnPlayer === botSeat && (board.phase === PHASE.MAIN2 || board.phase === PHASE.END)) return true;
  }

  // Thunder Dragon: si ya hay >= 1 copia en GY/Desterradas y ya vimos las 3 copias (0 en Deck), no descartar las buscadas por 0 cartas
  if (canon === THUNDER_DRAGON_CODE) {
    const isTd = (code?: number) => Boolean(code && cardDatabase.resolveCanonicalCode(code) === THUNDER_DRAGON_CODE);
    const inGraveOrBan =
      myPlayer.grave.filter((c) => isTd(c.code)).length + myPlayer.banished.filter((c) => isTd(c.code)).length;
    const inHand = myPlayer.hand.filter((c) => isTd(c.code)).length;
    if (inGraveOrBan >= 1 && inGraveOrBan + inHand >= 3) return true;
  }

  // Book of Moon en nuestra propia Main Phase: no desperdiciarlo volteando monstruos que ya están en DEF o que ya superamos fácil en batalla (salvo floodgates)
  if (canon === BOOK_OF_MOON_CODE && board.turnPlayer === botSeat) {
    if (oppFaceupMonsters.length === 0) return true;
    const maxMyAtk = Math.max(
      0,
      ...myMonsters.filter((m) => (m.position & POS.FACEUP_ATTACK) !== 0).map((m) => m.atk ?? 0)
    );
    const hasWorthwhileTarget = oppFaceupMonsters.some((m) => {
      const mCanon = cardDatabase.resolveCanonicalCode(m.code);
      if (HIGH_PRIORITY_BOOK_TARGETS.has(mCanon)) return true;
      const isAtkPos = (m.position & POS.ATTACK) !== 0;
      if (!isAtkPos) return false; // Ya está en Defensa; voltearlo en nuestra Main Phase no reduce su DEF
      return (m.atk ?? 0) >= maxMyAtk && (m.def ?? 0) < maxMyAtk;
    });
    if (!hasWorthwhileTarget) return true;
  }

  return false;
}

function hasFavorableAttackOnBoard(board: DuelBoardState, botSeat: 0 | 1): boolean {
  const myAttackers = board.players[botSeat].mzone.filter(
    (m): m is NonNullable<typeof m> => m !== null && (m.position & POS.FACEUP_ATTACK) !== 0
  );
  if (myAttackers.length === 0) return false;
  const maxMyAtk = Math.max(...myAttackers.map((m) => m.atk ?? 0));
  if (maxMyAtk <= 0) return false;
  const oppMonsters = board.players[botSeat === 0 ? 1 : 0].mzone.filter(
    (m): m is NonNullable<typeof m> => m !== null
  );
  if (oppMonsters.length === 0) return true;
  return oppMonsters.some((m) => {
    if ((m.position & POS.FACEUP) === 0) return maxMyAtk >= 1500;
    const oppStat = (m.position & POS.ATTACK) !== 0 ? (m.atk ?? 0) : (m.def ?? 0);
    return maxMyAtk > oppStat;
  });
}

export function isLlmBotEnabled(): boolean {
  const flag = (process.env.LM_STUDIO_ENABLED ?? '').trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

export function isLlmAnalysisEnabled(): boolean {
  const flag = (process.env.LM_STUDIO_ANALYSIS_ENABLED ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false') return false;
  return true;
}

export function resetLlmBotCooldown(): void {
  cooldownUntil = 0;
  consecutiveTimeouts = 0;
}

function appendLlmLog(line: string): void {
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.appendFileSync(WINDBOT_LOG_PATH, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    /* ignore */
  }
}

function sanitizeSnippet(raw?: string, maxLen = 240): string | undefined {
  if (!raw) return undefined;
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}...` : compact;
}

function pushAiTrace(label: string, entry: Omit<AiTraceEntry, 'timestamp'>): void {
  if (!label) return;
  if (traceHistoryByLabel.size > 200 && !traceHistoryByLabel.has(label)) {
    const oldestKey = traceHistoryByLabel.keys().next().value;
    if (oldestKey) traceHistoryByLabel.delete(oldestKey);
  }
  const arr = traceHistoryByLabel.get(label) ?? [];
  if (arr.length >= 400) return;
  arr.push({ ...entry, timestamp: new Date().toISOString() });
  traceHistoryByLabel.set(label, arr);
}

export function consumeDuelAiTraceEntries(labelPrefix: string): AiTraceEntry[] {
  if (!labelPrefix) return [];
  const collected: AiTraceEntry[] = [];
  for (const [key, list] of traceHistoryByLabel.entries()) {
    if (key === labelPrefix || key.startsWith(labelPrefix)) {
      collected.push(...list);
      traceHistoryByLabel.delete(key);
    }
  }
  collected.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return collected;
}

function humanErrorReason(reason: LlmInvalidReason): string {
  switch (reason) {
    case 'NON_JSON':
      return 'La respuesta no se pudo parsear como JSON válido';
    case 'INVALID_CHOICE':
      return 'La respuesta JSON contiene una opción inválida o fuera de rango';
    case 'TIMEOUT':
      return 'Tiempo de espera agotado esperando a LM Studio';
    case 'HTTP_ERROR':
      return 'Error HTTP devuelto por LM Studio';
    case 'CONN_ERROR':
      return 'Error de conexión con LM Studio';
    case 'ENGINE_REJECTED':
      return 'El motor de reglas (ocgcore) rechazó la jugada elegida';
  }
}

export function recordAiFallbackTrace(params: {
  label: string;
  turn: number;
  phase: number;
  promptType: string;
  engine: 'WindBot' | 'BotClásico';
  detail: string;
}): void {
  pushAiTrace(params.label, {
    turn: params.turn,
    phase: phaseLabel(params.phase),
    promptType: params.promptType,
    kind: 'FALLBACK',
    actionLabel: `Resuelto por ${params.engine}`,
    errorDetail: params.detail,
  });
}

export function recordLlmInvalidResponse(params: Omit<LlmInvalidEntry, 'timestamp'>): LlmInvalidEntry {
  const entry: LlmInvalidEntry = {
    ...params,
    rawSnippet: sanitizeSnippet(params.rawSnippet),
    timestamp: new Date().toISOString(),
  };
  totalExecutionStats.llmInvalid += 1;
  lastInvalidByLabel.set(entry.label, entry);

  if (invalidHistoryByLabel.size > 200 && !invalidHistoryByLabel.has(entry.label)) {
    const oldestKey = invalidHistoryByLabel.keys().next().value;
    if (oldestKey) invalidHistoryByLabel.delete(oldestKey);
  }
  const arr = invalidHistoryByLabel.get(entry.label) ?? [];
  if (arr.length < 100) arr.push(entry);
  invalidHistoryByLabel.set(entry.label, arr);

  pushAiTrace(entry.label, {
    turn: entry.turn,
    phase: '-',
    promptType: entry.promptType,
    kind: 'ERROR',
    actionLabel: `Error LLM (${entry.reason})`,
    errorReason: humanErrorReason(entry.reason),
    errorDetail: entry.detail,
    rawResponse: params.rawSnippet ? sanitizeSnippet(params.rawSnippet, 800) : undefined,
  });

  const summaryLine = `[${entry.label}] LLM-INVALID T${entry.turn} ${entry.promptType} [${entry.reason}] ${entry.detail}${entry.rawSnippet ? ` | raw="${entry.rawSnippet}"` : ''}`;
  appendLlmLog(summaryLine);
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.appendFileSync(LLM_INVALID_LOG_PATH, `[${entry.timestamp}] ${summaryLine}\n`, 'utf8');
  } catch {
    /* ignore */
  }
  return entry;
}

export function consumeLastLlmInvalid(label: string): LlmInvalidEntry | null {
  const found = lastInvalidByLabel.get(label) ?? null;
  lastInvalidByLabel.delete(label);
  return found;
}

export function consumeDuelLlmInvalidEntries(labelPrefix: string): LlmInvalidEntry[] {
  if (!labelPrefix) return [];
  const collected: LlmInvalidEntry[] = [];
  for (const [key, list] of invalidHistoryByLabel.entries()) {
    if (key === labelPrefix || key.startsWith(labelPrefix)) {
      collected.push(...list);
      invalidHistoryByLabel.delete(key);
      lastInvalidByLabel.delete(key);
    }
  }
  return collected;
}

function phaseLabel(phase: number): string {
  switch (phase) {
    case PHASE.DRAW:
      return 'Draw Phase';
    case PHASE.STANDBY:
      return 'Standby Phase';
    case PHASE.MAIN1:
      return 'Main Phase 1';
    case PHASE.BATTLE_START:
    case PHASE.BATTLE_STEP:
    case PHASE.DAMAGE:
    case PHASE.DAMAGE_CAL:
    case PHASE.BATTLE:
      return 'Battle Phase';
    case PHASE.MAIN2:
      return 'Main Phase 2';
    case PHASE.END:
      return 'End Phase';
    default:
      return `Phase ${phase}`;
  }
}

function locLabel(loc: number): string {
  if (loc === LOCATION.HAND) return 'Mano';
  if (loc === LOCATION.MZONE) return 'Zona Monstruos';
  if (loc === LOCATION.SZONE) return 'Zona M/T';
  if (loc === LOCATION.GRAVE) return 'Cementerio';
  if (loc === LOCATION.REMOVED) return 'Desterradas';
  if (loc === LOCATION.DECK) return 'Deck';
  if (loc === LOCATION.EXTRA) return 'Extra Deck';
  return `Loc(${loc})`;
}

function hintLabel(hintMsg?: number): string {
  switch (hintMsg) {
    case 500:
      return 'Tributar / Liberar';
    case 501:
      return 'Descartar de mano';
    case 502:
      return 'Destruir';
    case 503:
      return 'Desterrar';
    case 504:
      return 'Enviar al Cementerio';
    case 505:
      return 'Devolver a la mano';
    case 506:
      return 'Añadir a la mano';
    case 507:
      return 'Devolver al Deck';
    case 508:
      return 'Invocar';
    case 509:
      return 'Invocar Especial';
    case 514:
      return 'Seleccionar carta boca arriba';
    case 515:
      return 'Voltear boca abajo';
    case 518:
      return 'Equipar';
    case 520:
      return 'Tomar control';
    case 528:
      return 'Cambiar posición';
    default:
      return hintMsg ? `Hint(${hintMsg})` : 'Seleccionar objetivo';
  }
}

function summarizeBoard(board: DuelBoardState, botSeat: 0 | 1): string {
  const self = board.players[botSeat];
  const opp = board.players[botSeat === 0 ? 1 : 0];
  const fmtMon = (m: DuelBoardState['players'][0]['mzone'][0], idx: number) => {
    if (!m) return null;
    const isFd = (m.position & POS.FACEDOWN) !== 0;
    const pos = isFd ? 'BocaAbajo' : (m.position & POS.DEFENSE) !== 0 ? 'DEF' : 'ATK';
    const name = m.name || (m.code > 0 ? `#${m.code}` : 'Monstruo Oculto');
    return `[${idx}] ${name} (${pos}${isFd && m.code === 0 ? '' : ` ${m.atk ?? '?'}/${m.def ?? '?'}`})`;
  };
  const fmtSt = (s: DuelBoardState['players'][0]['szone'][0], idx: number) => {
    if (!s) return null;
    const isFd = (s.position & POS.FACEDOWN) !== 0;
    return `[${idx}] ${s.name || (s.code > 0 ? `#${s.code}` : 'Carta Set')} (${isFd ? 'Set' : 'BocaArriba'})`;
  };

  const handList = self.hand.map((c) => c.name || `#${c.code}`).join(', ') || '(vacía)';
  const myMon = self.mzone.map(fmtMon).filter(Boolean).join(', ') || '(ninguno)';
  const mySt = self.szone.map(fmtSt).filter(Boolean).join(', ') || '(ninguna)';
  const oppMon = opp.mzone.map(fmtMon).filter(Boolean).join(', ') || '(ninguno)';
  const oppSt = opp.szone.map(fmtSt).filter(Boolean).join(', ') || '(ninguna)';

  const myBanMon = countBanishedMonsters(self.banished);
  const oppBanMon = countBanishedMonsters(opp.banished);
  return [
    `Turno ${board.turnCount} | ${phaseLabel(board.phase)} | Tu LP: ${self.lp} | Rival LP: ${opp.lp}`,
    `Tu Mano (${self.hand.length}): ${handList}`,
    `Tus Monstruos: ${myMon}`,
    `Tus M/T: ${mySt}`,
    `Monstruos Rival: ${oppMon}`,
    `M/T Rival: ${oppSt}`,
    `Cementerio Tuyo: ${self.grave.length} | Cementerio Rival: ${opp.grave.length} | Desterradas Tuyas: ${self.banished.length} (Monstruos: ${myBanMon}) | Desterradas Rival: ${opp.banished.length} (Monstruos: ${oppBanMon})`,
  ].join('\n');
}

interface PromptConversion {
  promptText: string;
  optionsSummary: string;
  singleOptionPayload?: DuelResponsePayload;
  parseReply: (json: Record<string, unknown>) => DuelResponsePayload | null;
}

function extractIntegerList(json: Record<string, unknown>): number[] | null {
  const candidate = Array.isArray(json.choices)
    ? json.choices
    : Array.isArray(json.indices)
      ? json.indices
      : Array.isArray(json.options)
        ? json.options
        : null;
  if (candidate) {
    const nums = candidate.map((v) => Number(v)).filter((n) => Number.isInteger(n));
    return nums.length > 0 ? nums : null;
  }
  if (json.choice !== undefined && json.choice !== null && json.choice !== '') {
    const n = Number(json.choice);
    if (Number.isInteger(n)) return [n];
  }
  if (json.index !== undefined && json.index !== null && json.index !== '') {
    const n = Number(json.index);
    if (Number.isInteger(n)) return [n];
  }
  return null;
}

function extractSingleInteger(json: Record<string, unknown>): number | null {
  if (json.index !== undefined && json.index !== null && json.index !== '') {
    const n = Number(json.index);
    if (Number.isInteger(n)) return n;
  }
  if (json.choice !== undefined && json.choice !== null && json.choice !== '') {
    const n = Number(json.choice);
    if (Number.isInteger(n)) return n;
  }
  const list = extractIntegerList(json);
  return list && list.length > 0 ? list[0] : null;
}

function extractBooleanChoice(json: Record<string, unknown>): boolean | null {
  for (const key of ['yes', 'activate', 'confirm'] as const) {
    const val = json[key];
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const norm = val.trim().toLowerCase();
      if (norm === 'true' || norm === 'yes' || norm === 'si' || norm === 'sí' || norm === '1') return true;
      if (norm === 'false' || norm === 'no' || norm === '0') return false;
    }
    if (typeof val === 'number') {
      if (val === 1) return true;
      if (val === 0) return false;
    }
  }
  const single = extractSingleInteger(json);
  if (single === 1) return true;
  if (single === 0) return false;
  return null;
}

function sanitizePlannedStepsForTurn(steps: PlannedStep[], turnCount: number, label: string): void {
  const filtered: PlannedStep[] = [];
  let usedNormalSummonOrSet = false;
  for (const step of steps) {
    const isNormal = step.action === 'summon' || step.action === 'mset';
    if (isNormal) {
      if (usedNormalSummonOrSet) continue;
      usedNormalSummonOrSet = true;
    }
    filtered.push(step);
    if (step.action === 'battle' || step.action === 'main2' || step.action === 'end') {
      break;
    }
  }
  if (filtered.length > 0) {
    planQueueByLabel.set(label, filtered);
    planTurnByLabel.set(label, turnCount);
  } else {
    clearLlmPlan(label);
  }
}

function buildPromptConversion(
  prompt: DuelPrompt,
  board: DuelBoardState,
  botSeat: 0 | 1,
  label: string
): PromptConversion | null {
  const hasSelfFaceupMonster = board.players[botSeat].mzone.some(
    (m) => m !== null && (m.position & POS.FACEUP) !== 0
  );

  switch (prompt.type) {
    case 'idle_cmd': {
      const options: Array<{ label: string; payload: DuelResponsePayload; activatedCode?: number; step: PlannedStep }> = [];
      const a = prompt.actions;
      a.summon.forEach((c, i) => {
        if (shouldBlockTributeSummonOrSet(c.code, false, board, botSeat)) return;
        const trib = getRequiredTributesForNormal(c.code);
        const tribNote = trib > 0 ? ` (Requiere sacrificar ${trib} monstruo${trib > 1 ? 's' : ''} tuyo${trib > 1 ? 's' : ''})` : '';
        options.push({
          label: `Invocar Normal en ATK: ${c.name || `#${c.code}`}${tribNote}${cardBriefStatsAndDesc(c.code, true, 80)}`,
          payload: { type: 'idle_cmd', actionType: 0, index: i },
          step: { action: 'summon', cardCode: c.code, card: c.name },
        });
      });
      a.spsummon.forEach((c, i) =>
        options.push({
          label: `Invocar Especial: ${c.name || `#${c.code}`}${cardBriefStatsAndDesc(c.code, true, 80)}`,
          payload: { type: 'idle_cmd', actionType: 1, index: i },
          step: { action: 'spsummon', cardCode: c.code, card: c.name },
        })
      );
      a.mset.forEach((c, i) => {
        if (shouldBlockTributeSummonOrSet(c.code, true, board, botSeat)) return;
        const trib = getRequiredTributesForNormal(c.code);
        const tribNote = trib > 0 ? ` (Requiere sacrificar ${trib})` : '';
        options.push({
          label: `Colocar monstruo boca abajo (DEF): ${c.name || `#${c.code}`}${tribNote}${cardBriefStatsAndDesc(c.code, true, 80)}`,
          payload: { type: 'idle_cmd', actionType: 3, index: i },
          step: { action: 'mset', cardCode: c.code, card: c.name },
        });
      });
      a.activate.forEach((c, i) => {
        if (isFriendlyEquipOrBuff(c.code) && !hasSelfFaceupMonster) return;
        if (shouldBlockMainActivation(c.code, board, botSeat)) return;
        options.push({
          label: `Activar carta/efecto: ${c.name || `#${c.code}`}${cleanEffectHint(c.effectHint)}${cardBriefStatsAndDesc(c.code, true, 90)}`,
          payload: { type: 'idle_cmd', actionType: 5, index: i },
          activatedCode: c.code,
          step: { action: 'activate', cardCode: c.code, card: c.name },
        });
      });
      a.sset.forEach((c, i) => {
        if (!canSetSpellOrTrapInGoat(c.code)) return;
        options.push({
          label: `Colocar Trampa/Rápida boca abajo: ${c.name || `#${c.code}`}`,
          payload: { type: 'idle_cmd', actionType: 4, index: i },
          step: { action: 'sset', cardCode: c.code, card: c.name },
        });
      });
      a.repos.forEach((c, i) =>
        options.push({
          label: `Cambiar posición de: ${c.name || `#${c.code}`}`,
          payload: { type: 'idle_cmd', actionType: 2, index: i },
          step: { action: 'repos', cardCode: c.code, card: c.name },
        })
      );
      if (a.toBattlePhase) {
        options.push({
          label: 'Entrar a Battle Phase',
          payload: { type: 'idle_cmd', actionType: 6, index: 0 },
          step: { action: 'battle' },
        });
      }
      if (a.toEndPhase) {
        options.push({
          label: 'Terminar turno (End Phase)',
          payload: { type: 'idle_cmd', actionType: 7, index: 0 },
          step: { action: 'end' },
        });
      }
      if (options.length === 0) return null;
      const oppHasMonsters = board.players[botSeat === 0 ? 1 : 0].mzone.some((m) => m !== null);
      const shouldPreferBattleOverEnd =
        board.phase === PHASE.MAIN1 &&
        board.turnCount > 1 &&
        a.toBattlePhase &&
        hasFavorableAttackOnBoard(board, botSeat);
      const battleHint =
        !oppHasMonsters && a.toBattlePhase && board.turnCount > 1
          ? ' (NOTA: el rival no tiene monstruos; entrar a Battle Phase permite atacar directo a sus LP).'
          : '';
      return {
        optionsSummary: `0..${options.length - 1} (${options.length} opciones Main)`,
        singleOptionPayload: options.length === 1 ? options[0].payload : undefined,
        promptText: [
          `Menú de opciones en Main Phase.${battleHint} NO elijas todas: selecciona SOLO la opción o combinación útil en orden (no combines Invocar y Colocar el mismo monstruo; si vas a atacar pon Entrar a Battle Phase al final):`,
          ...options.map((o, idx) => `${idx}: ${o.label}`),
          'Responde SOLO JSON: {"choices": [<indices>]}',
        ].join('\n'),
        parseReply: (json) => {
          const rawList = extractIntegerList(json);
          if (rawList && rawList.length > 0) {
            const uniqueValid = Array.from(
              new Set(rawList.filter((n) => Number.isInteger(n) && n >= 0 && n < options.length))
            );
            if (uniqueValid.length > 0) {
              let firstOpt = options[uniqueValid[0]];
              if (firstOpt.step.action === 'end' && shouldPreferBattleOverEnd) {
                const battleOpt = options.find((o) => o.step.action === 'battle');
                if (battleOpt) firstOpt = battleOpt;
              }
              if (firstOpt.activatedCode) lastActivatedCodeByLabel.set(label, firstOpt.activatedCode);
              const firstIsTerminal =
                firstOpt.step.action === 'battle' || firstOpt.step.action === 'end';
              if (!firstIsTerminal && uniqueValid.length > 1) {
                const firstUsedNormal =
                  firstOpt.step.action === 'summon' || firstOpt.step.action === 'mset';
                const restSteps = uniqueValid
                  .slice(1)
                  .map((i) => options[i].step)
                  .filter((st) => !(firstUsedNormal && (st.action === 'summon' || st.action === 'mset')))
                  .map((st) =>
                    st.action === 'end' &&
                    (shouldPreferBattleOverEnd || (board.phase === PHASE.MAIN1 && board.turnCount > 1 && a.toBattlePhase && firstOpt.step.action === 'summon'))
                      ? ({ action: 'battle' } as PlannedStep)
                      : st
                  );
                sanitizePlannedStepsForTurn(restSteps, board.turnCount, label);
              } else {
                clearLlmPlan(label);
              }
              return firstOpt.payload;
            }
          }
          if (Array.isArray(json.plan) && json.plan.length > 0) {
            const steps = normalizePlanSteps(json.plan);
            if (steps.length > 0) {
              const first = resolvePlanStepOnPrompt(steps[0], prompt, board, botSeat, label);
              if (first) {
                if (steps.length > 1) {
                  sanitizePlannedStepsForTurn(steps.slice(1), board.turnCount, label);
                }
                return first;
              }
            }
          }
          return null;
        },
      };
    }

    case 'battle_cmd': {
      const options: Array<{ label: string; payload: DuelResponsePayload; activatedCode?: number; step: PlannedStep }> = [];
      const a = prompt.actions;
      a.attack.forEach((c, i) =>
        options.push({
          label: `Atacar con: ${c.name || `#${c.code}`}${cardBriefStatsAndDesc(c.code, false)}`,
          payload: { type: 'battle_cmd', actionType: 1, index: i },
          step: { action: 'attack', cardCode: c.code, card: c.name },
        })
      );
      a.activate.forEach((c, i) => {
        // No ofrecer buffs de ATK/DEF (Reinforcements, Rush Recklessly, etc.) fuera de un combate activo
        if (isFriendlyEquipOrBuff(c.code)) return;
        if (isTrapCard(c.code) && isTrapNegatedOnField(board, (code) => cardDatabase.resolveCanonicalCode(code))) return;
        options.push({
          label: `Activar efecto en Battle: ${c.name || `#${c.code}`}${cardBriefStatsAndDesc(c.code, true, 80)}`,
          payload: { type: 'battle_cmd', actionType: 0, index: i },
          activatedCode: c.code,
          step: { action: 'activate', cardCode: c.code, card: c.name },
        });
      });
      if (a.toMainPhase2) {
        options.push({
          label: 'Ir a Main Phase 2',
          payload: { type: 'battle_cmd', actionType: 2, index: 0 },
          step: { action: 'main2' },
        });
      }
      if (a.toEndPhase) {
        options.push({
          label: 'Terminar turno (End Phase)',
          payload: { type: 'battle_cmd', actionType: 3, index: 0 },
          step: { action: 'end' },
        });
      }
      if (options.length === 0) return null;
      return {
        optionsSummary: `0..${options.length - 1} (${options.length} opciones Battle)`,
        singleOptionPayload: options.length === 1 ? options[0].payload : undefined,
        promptText: [
          'Acción en Battle Phase (cuidado: atacar un monstruo en DEF con ATK < DEF te inflige daño de rebote). Encadena varios ataques/acciones en orden o elige una sola:',
          ...options.map((o, idx) => `${idx}: ${o.label}`),
          'Responde SOLO JSON: {"choices": [<indices en orden>]}',
        ].join('\n'),
        parseReply: (json) => {
          const rawList = extractIntegerList(json);
          if (rawList && rawList.length > 0) {
            const uniqueValid = Array.from(
              new Set(rawList.filter((n) => Number.isInteger(n) && n >= 0 && n < options.length))
            );
            if (uniqueValid.length > 0) {
              const firstOpt = options[uniqueValid[0]];
              if (firstOpt.activatedCode) lastActivatedCodeByLabel.set(label, firstOpt.activatedCode);
              const firstIsTerminal =
                firstOpt.step.action === 'main2' || firstOpt.step.action === 'end';
              if (!firstIsTerminal && uniqueValid.length > 1) {
                sanitizePlannedStepsForTurn(
                  uniqueValid.slice(1).map((i) => options[i].step),
                  board.turnCount,
                  label
                );
              } else {
                clearLlmPlan(label);
              }
              return firstOpt.payload;
            }
          }
          if (Array.isArray(json.plan) && json.plan.length > 0) {
            const steps = normalizePlanSteps(json.plan);
            if (steps.length > 0) {
              const first = resolvePlanStepOnPrompt(steps[0], prompt, board, botSeat, label);
              if (first) {
                if (steps.length > 1) {
                  sanitizePlannedStepsForTurn(steps.slice(1), board.turnCount, label);
                }
                return first;
              }
            }
          }
          return null;
        },
      };
    }

    case 'select_card':
    case 'select_tribute': {
      const cards: SelectableCardOption[] = prompt.cards;
      if (cards.length === 0) return null;
      const lastAct = lastActivatedCodeByLabel.get(label);
      const isBuffSelection =
        prompt.type === 'select_card' && (prompt.hintMsg === 518 || isFriendlyEquipOrBuff(lastAct));
      const selfIndexed = cards
        .map((c, idx) => ({ c, idx }))
        .filter((x) => x.c.controller === botSeat);

      // Si es equipo o buff propio y existen cartas propias, restringir la eleccion exclusivamente a monstruos propios
      const visibleIndexed =
        isBuffSelection && selfIndexed.length >= prompt.min
          ? selfIndexed
          : cards.map((c, idx) => ({ c, idx }));
      const allowedIdxSet = new Set(visibleIndexed.map((x) => x.idx));

      const hint =
        cardDatabase.resolveCanonicalCode(lastAct || 0) === CREATURE_SWAP_CODE &&
        visibleIndexed.every(({ c }) => c.controller === botSeat)
          ? 'Creature Swap: elige el monstruo TUYO MÁS DÉBIL para entregar al rival'
          : prompt.type === 'select_tribute'
            ? 'Tributar'
            : hintLabel(prompt.hintMsg);
      const reqText =
        prompt.min === prompt.max
          ? `OBLIGATORIO elegir exactamente ${prompt.min}`
          : `elige entre ${prompt.min} y ${prompt.max}`;
      return {
        optionsSummary: `min=${prompt.min} max=${prompt.max} permitidos=[${Array.from(allowedIdxSet).join(',')}]`,
        promptText: [
          `Selección (${hint}) — ${reqText}${prompt.cancelable ? ' (para cancelar usa la clave booleana cancel)' : ' (NO devuelvas [])'}:`,
          ...visibleIndexed.map(
            ({ c, idx }) =>
              `${idx}: [${c.controller === botSeat ? 'TUYA' : 'RIVAL'} | ${locLabel(c.location)}] ${c.name || (c.code > 0 ? `#${c.code}` : 'Carta Oculta')}${cardBriefStatsAndDesc(c.code, false)}`
          ),
          'Responde SOLO JSON: {"indices": [<numeros>]}',
        ].join('\n'),
        parseReply: (json) => {
          if (json.cancel === true && prompt.cancelable) {
            return { type: prompt.type, cancel: true, indices: [] };
          }
          const rawList = extractIntegerList(json);
          if (!rawList) return null;
          const unique = Array.from(new Set(rawList)).filter(
            (n) => Number.isInteger(n) && allowedIdxSet.has(n)
          );
          if (unique.length < prompt.min || unique.length > prompt.max) return null;
          return { type: prompt.type, indices: unique };
        },
      };
    }

    case 'select_effectyn':
      return {
        optionsSummary: 'boolean yes/no',
        promptText: `¿Quieres activar el efecto de "${prompt.name || `#${prompt.code}`}"${cardBriefStatsAndDesc(prompt.code, true, 130)}${cleanEffectHint(prompt.effectHint)}?\nResponde SOLO JSON con booleano: {"yes": <true|false>}`,
        parseReply: (json) => {
          const b = extractBooleanChoice(json);
          return b !== null ? { type: 'select_yesno', yes: b } : null;
        },
      };

    case 'select_yesno':
      return {
        optionsSummary: 'boolean yes/no',
        promptText: `Confirmación (${prompt.hintText || `desc=${prompt.desc}`}).\nResponde SOLO JSON con booleano: {"yes": <true|false>}`,
        parseReply: (json) => {
          const b = extractBooleanChoice(json);
          return b !== null ? { type: 'select_yesno', yes: b } : null;
        },
      };

    case 'select_option':
      return {
        optionsSummary: `options=[${prompt.options.map((o) => o.index).join(',')}]`,
        promptText: [
          'Elige una opción:',
          ...prompt.options.map((o) => `${o.index}: ${o.label || `Opción ${o.index + 1}`}`),
          'Responde SOLO JSON: {"index": <numero>}',
        ].join('\n'),
        parseReply: (json) => {
          const idx = extractSingleInteger(json);
          if (idx === null) return null;
          if (prompt.options.some((o) => o.index === idx)) {
            return { type: 'select_option', index: idx };
          }
          if (idx >= 0 && idx < prompt.options.length) {
            return { type: 'select_option', index: prompt.options[idx].index };
          }
          return null;
        },
      };

    case 'select_chain':
      // Delegar cadenas reactivas y ventanas de prioridad a WindBot (GoatGenericExecutor),
      // evitando que el LLM encadene trampas/efectos propios sin necesidad (ej. MST a Heavy Storm o Waboku en End Phase).
      return null;

    case 'select_position': {
      const avail: Array<{ pos: number; label: string }> = [];
      if ((prompt.positions & POS.FACEUP_ATTACK) !== 0) avail.push({ pos: POS.FACEUP_ATTACK, label: 'Ataque Boca Arriba' });
      if ((prompt.positions & POS.FACEUP_DEFENSE) !== 0) avail.push({ pos: POS.FACEUP_DEFENSE, label: 'Defensa Boca Arriba' });
      if ((prompt.positions & POS.FACEDOWN_DEFENSE) !== 0) avail.push({ pos: POS.FACEDOWN_DEFENSE, label: 'Defensa Boca Abajo' });
      if ((prompt.positions & POS.FACEDOWN_ATTACK) !== 0) avail.push({ pos: POS.FACEDOWN_ATTACK, label: 'Ataque Boca Abajo' });
      if (avail.length === 0) return null;
      return {
        optionsSummary: `0..${avail.length - 1} (${avail.map((a) => a.label).join('/')})`,
        promptText: [
          `Elige posición para ${prompt.name || `#${prompt.code}`}${cardBriefStatsAndDesc(prompt.code, true, 100)}:`,
          ...avail.map((a, i) => `${i}: ${a.label}`),
          'Responde SOLO JSON: {"choice": <numero>}',
        ].join('\n'),
        parseReply: (json) => {
          const idx = extractSingleInteger(json);
          if (idx === null || idx < 0 || idx >= avail.length) return null;
          return { type: 'select_position', position: avail[idx].pos };
        },
      };
    }

    default:
      return null;
  }
}

function stripThinkTags(text: string): string {
  const withoutClosed = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const unclosedIdx = withoutClosed.toLowerCase().indexOf('<think>');
  if (unclosedIdx >= 0) {
    return withoutClosed.slice(0, unclosedIdx).trim();
  }
  return withoutClosed.trim();
}

function collectItemText(obj: Record<string, unknown>): string {
  if (typeof obj.content === 'string') return obj.content;
  if (Array.isArray(obj.content)) {
    const parts: string[] = [];
    for (const part of obj.content) {
      if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
        parts.push((part as Record<string, unknown>).text as string);
      }
    }
    return parts.join('\n');
  }
  return '';
}

export function extractTextFromLmStudioResponse(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const d = data as Record<string, unknown>;
  if (typeof d.response === 'string') return stripThinkTags(d.response);
  if (typeof d.content === 'string') return stripThinkTags(d.content);
  if (d.message && typeof (d.message as Record<string, unknown>).content === 'string') {
    return stripThinkTags((d.message as Record<string, unknown>).content as string);
  }
  if (Array.isArray(d.output)) {
    const messageTexts: string[] = [];
    for (const item of d.output) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (obj.type === 'reasoning') continue;
        const txt = collectItemText(obj);
        if (txt.trim()) messageTexts.push(txt);
      }
    }
    if (messageTexts.length > 0) return stripThinkTags(messageTexts.join('\n'));
    return '';
  }
  if (Array.isArray(d.choices) && d.choices.length > 0) {
    const first = d.choices[0] as Record<string, unknown>;
    if (first?.message && typeof (first.message as Record<string, unknown>).content === 'string') {
      return stripThinkTags((first.message as Record<string, unknown>).content as string);
    }
    if (typeof first?.text === 'string') return stripThinkTags(first.text);
  }
  return '';
}

export function extractReasoningTextFromLmStudioResponse(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const d = data as Record<string, unknown>;
  if (Array.isArray(d.output)) {
    const reasoningTexts: string[] = [];
    for (const item of d.output) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (obj.type === 'reasoning') {
          const txt = collectItemText(obj);
          if (txt.trim()) reasoningTexts.push(txt.trim());
        }
      }
    }
    return reasoningTexts.join('\n');
  }
  return '';
}

function extractDebugSnippetFromLmStudioResponse(data: unknown, extractedMessage: string): string {
  if (extractedMessage) return extractedMessage;
  if (!data || typeof data !== 'object') return '(respuesta vacía)';
  const reasoning = extractReasoningTextFromLmStudioResponse(data);
  if (reasoning) {
    return `(sin bloque message, solo reasoning): ${reasoning}`;
  }
  return JSON.stringify(data);
}

function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          results.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return results;
}

function tryParseLastJsonObject(candidate: string): Record<string, unknown> | null {
  const objects = extractBalancedJsonObjects(candidate);
  for (let i = objects.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(objects[i]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* continue scanning backwards */
    }
  }
  return null;
}

function parseJsonCandidate(text: string): Record<string, unknown> | null {
  if (!text) return null;
  const fences = Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi));
  for (let i = fences.length - 1; i >= 0; i--) {
    const parsed = tryParseLastJsonObject(fences[i][1]);
    if (parsed) return parsed;
  }
  return tryParseLastJsonObject(text);
}

export function parseJsonFromLlmText(rawText: string): Record<string, unknown> | null {
  if (!rawText) return null;
  const cleaned = stripThinkTags(rawText);
  const fromCleaned = parseJsonCandidate(cleaned);
  if (fromCleaned) return fromCleaned;
  // Si el modelo dejó el JSON dentro de <think> o no cerró la etiqueta, buscar en el texto completo
  if (cleaned !== rawText.trim()) {
    return parseJsonCandidate(rawText);
  }
  return null;
}

const SYSTEM_PROMPT = [
  'Eres un experto en Yu-Gi-Oh! GOAT (2005.04).',
  'Reglas: coloca Flip o ATK<1000 boca abajo; NUNCA equipes/mejores monstruos [RIVAL]; ataca directo si el rival no tiene monstruos; no destruyas tus cartas sin motivo.',
  'Piensa en máximo 3 líneas cortas sin repetir reglas y responde SOLO con un único objeto JSON válido.',
].join(' ');

function normalizePlanSteps(raw: unknown[]): PlannedStep[] {
  const validActions = new Set<PlannedStep['action']>([
    'summon',
    'spsummon',
    'mset',
    'sset',
    'activate',
    'repos',
    'battle',
    'attack',
    'attack_all',
    'main2',
    'end',
  ]);
  const out: PlannedStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const action = String(obj.action || '').toLowerCase() as PlannedStep['action'];
    if (!validActions.has(action)) continue;
    out.push({
      action,
      card: typeof obj.card === 'string' ? obj.card : typeof obj.attacker === 'string' ? obj.attacker : undefined,
      target: typeof obj.target === 'string' ? obj.target : undefined,
    });
  }
  return out;
}

function findCardIndexByName(list: SelectableCardOption[], nameQuery?: string): number {
  if (!nameQuery) return 0;
  const q = nameQuery.trim().toLowerCase();
  const exact = list.findIndex((c) => (c.name || '').toLowerCase() === q);
  if (exact >= 0) return exact;
  return list.findIndex((c) => (c.name || '').toLowerCase().includes(q));
}

function findCardIndexByStep(list: SelectableCardOption[], step: PlannedStep): number {
  if (step.cardCode && step.cardCode > 0) {
    const byCode = list.findIndex((c) => c.code === step.cardCode);
    if (byCode >= 0) return byCode;
  }
  return findCardIndexByName(list, step.card);
}

function resolvePlanStepOnPrompt(
  step: PlannedStep,
  prompt: DuelPrompt,
  board: DuelBoardState,
  botSeat: 0 | 1,
  label: string
): DuelResponsePayload | null {
  if (prompt.type === 'idle_cmd') {
    const a = prompt.actions;
    const hasSelfFaceup = board.players[botSeat].mzone.some((m) => m !== null && (m.position & POS.FACEUP) !== 0);
    if (step.action === 'summon' && a.summon.length > 0) {
      const idx = findCardIndexByStep(a.summon, step);
      return idx >= 0 ? { type: 'idle_cmd', actionType: 0, index: idx } : null;
    }
    if (step.action === 'spsummon' && a.spsummon.length > 0) {
      const idx = findCardIndexByStep(a.spsummon, step);
      return idx >= 0 ? { type: 'idle_cmd', actionType: 1, index: idx } : null;
    }
    if (step.action === 'mset' && a.mset.length > 0) {
      const idx = findCardIndexByStep(a.mset, step);
      return idx >= 0 ? { type: 'idle_cmd', actionType: 3, index: idx } : null;
    }
    if (step.action === 'sset' && a.sset.length > 0) {
      const idx = findCardIndexByStep(a.sset, step);
      return idx >= 0 ? { type: 'idle_cmd', actionType: 4, index: idx } : null;
    }
    if (step.action === 'repos' && a.repos.length > 0) {
      const idx = findCardIndexByStep(a.repos, step);
      return idx >= 0 ? { type: 'idle_cmd', actionType: 2, index: idx } : null;
    }
    if (step.action === 'activate' && a.activate.length > 0) {
      const idx = findCardIndexByStep(a.activate, step);
      if (idx < 0) return null;
      const chosen = a.activate[idx];
      if (isFriendlyEquipOrBuff(chosen.code) && !hasSelfFaceup) return null;
      lastActivatedCodeByLabel.set(label, chosen.code);
      return { type: 'idle_cmd', actionType: 5, index: idx };
    }
    if (step.action === 'battle' && a.toBattlePhase) {
      return { type: 'idle_cmd', actionType: 6, index: 0 };
    }
    if (step.action === 'end' && a.toEndPhase) {
      return { type: 'idle_cmd', actionType: 7, index: 0 };
    }
    return null;
  }

  if (prompt.type === 'battle_cmd') {
    const a = prompt.actions;
    if (step.action === 'attack' && a.attack.length > 0) {
      const idx = findCardIndexByStep(a.attack, step);
      if (idx < 0) return null;
      if (step.target) pendingAttackTargetByLabel.set(label, step.target);
      return { type: 'battle_cmd', actionType: 1, index: idx };
    }
    if (step.action === 'attack_all' && a.attack.length > 0) {
      return { type: 'battle_cmd', actionType: 1, index: 0 };
    }
    if (step.action === 'main2' && a.toMainPhase2) {
      return { type: 'battle_cmd', actionType: 2, index: 0 };
    }
    if (step.action === 'end' && a.toEndPhase) {
      return { type: 'battle_cmd', actionType: 3, index: 0 };
    }
    return null;
  }

  return null;
}

function tryShortcutDecision(
  prompt: DuelPrompt,
  board: DuelBoardState,
  botSeat: 0 | 1,
  label: string
): DuelResponsePayload | null {
  if (prompt.type === 'idle_cmd') {
    const a = prompt.actions;
    const hasPlayableActions =
      a.summon.length > 0 ||
      a.spsummon.length > 0 ||
      a.mset.length > 0 ||
      a.sset.length > 0 ||
      a.activate.length > 0;
    if (!hasPlayableActions) {
      const hasAttackMonster = board.players[botSeat].mzone.some(
        (m) => m !== null && (m.position & POS.FACEUP_ATTACK) !== 0
      );
      if (a.toBattlePhase && board.turnCount > 1 && hasAttackMonster) {
        return { type: 'idle_cmd', actionType: 6, index: 0 };
      }
      if (board.phase === PHASE.MAIN2 && a.toEndPhase) {
        return { type: 'idle_cmd', actionType: 7, index: 0 };
      }
      if (a.repos.length === 0 && a.toEndPhase) {
        return { type: 'idle_cmd', actionType: 7, index: 0 };
      }
    }
    return null;
  }

  if (prompt.type === 'battle_cmd') {
    const a = prompt.actions;
    const trapNegated = isTrapNegatedOnField(board, (c) => cardDatabase.resolveCanonicalCode(c));
    const nonBuffActivates = a.activate.filter(
      (c) => !isFriendlyEquipOrBuff(c.code) && !(trapNegated && isTrapCard(c.code))
    );
    const oppMonsters = board.players[botSeat === 0 ? 1 : 0].mzone.filter(
      (m): m is NonNullable<typeof m> => m !== null
    );
    if (a.attack.length === 0 && nonBuffActivates.length === 0) {
      if (a.toMainPhase2) return { type: 'battle_cmd', actionType: 2, index: 0 };
      if (a.toEndPhase) return { type: 'battle_cmd', actionType: 3, index: 0 };
    }
    if (a.attack.length > 0 && nonBuffActivates.length === 0) {
      if (oppMonsters.length === 0) {
        return { type: 'battle_cmd', actionType: 1, index: 0 };
      }
      const allOppFaceup = oppMonsters.every((m) => (m.position & POS.FACEUP) !== 0);
      if (allOppFaceup) {
        const myZones = board.players[botSeat].mzone;
        const oppWeakestStat = Math.min(
          ...oppMonsters.map((m) => ((m.position & POS.ATTACK) !== 0 ? (m.atk ?? 0) : (m.def ?? 0)))
        );
        const safeAttackerIdx = a.attack.findIndex((att) => {
          const z = myZones[att.sequence];
          return (z?.atk ?? 0) > oppWeakestStat;
        });
        if (safeAttackerIdx >= 0) {
          return { type: 'battle_cmd', actionType: 1, index: safeAttackerIdx };
        }
      }
    }
    return null;
  }

  if (prompt.type === 'select_card') {
    const desiredTarget = pendingAttackTargetByLabel.get(label);
    if (desiredTarget) {
      pendingAttackTargetByLabel.delete(label);
      const idx = findCardIndexByName(prompt.cards, desiredTarget);
      if (idx >= 0 && prompt.min <= 1 && prompt.max >= 1) {
        return { type: 'select_card', indices: [idx] };
      }
    }
    if (prompt.min === prompt.max && prompt.cards.length === prompt.min) {
      return { type: 'select_card', indices: prompt.cards.map((_, i) => i) };
    }
    const lastAct = lastActivatedCodeByLabel.get(label);
    if (
      cardDatabase.resolveCanonicalCode(lastAct || 0) === CREATURE_SWAP_CODE &&
      prompt.min === 1 &&
      prompt.max === 1 &&
      prompt.cards.length > 0 &&
      prompt.cards.every((c) => c.controller === botSeat && c.location === LOCATION.MZONE)
    ) {
      const myZones = board.players[botSeat].mzone;
      let weakestIdx = 0;
      let weakestAtk = Infinity;
      prompt.cards.forEach((c, idx) => {
        const zAtk = myZones[c.sequence]?.atk ?? cardDatabase.getCard(c.code)?.atk ?? 99999;
        if (zAtk < weakestAtk) {
          weakestAtk = zAtk;
          weakestIdx = idx;
        }
      });
      return { type: 'select_card', indices: [weakestIdx] };
    }
    const distinctCodes = new Set(prompt.cards.map((c) => c.code).filter((c) => c > 0));
    if (distinctCodes.size === 1 && prompt.cards.length >= prompt.min) {
      const fromDeck = prompt.cards.every((c) => c.location === LOCATION.DECK);
      const count = fromDeck ? Math.min(prompt.max, prompt.cards.length) : prompt.min;
      return { type: 'select_card', indices: Array.from({ length: count }, (_, i) => i) };
    }
    if (prompt.hintMsg === 518 || isFriendlyEquipOrBuff(lastAct)) {
      const selfCards = prompt.cards.map((c, idx) => ({ c, idx })).filter((x) => x.c.controller === botSeat);
      if (selfCards.length === 1 && prompt.min === 1) {
        return { type: 'select_card', indices: [selfCards[0].idx] };
      }
    }
    return null;
  }

  if (prompt.type === 'select_tribute') {
    if (prompt.min === prompt.max && prompt.cards.length === prompt.min) {
      return { type: 'select_tribute', indices: prompt.cards.map((_, i) => i) };
    }
    return null;
  }

  if (prompt.type === 'select_position') {
    const flags = [POS.FACEUP_ATTACK, POS.FACEUP_DEFENSE, POS.FACEDOWN_DEFENSE, POS.FACEDOWN_ATTACK].filter(
      (p) => (prompt.positions & p) !== 0
    );
    if (flags.length === 1) return { type: 'select_position', position: flags[0] };
    const card = cardDatabase.getCard(prompt.code) ?? cardDatabase.getCard(cardDatabase.resolveCanonicalCode(prompt.code));
    if (card) {
      if ((card.type & CARD_TYPE.FLIP) !== 0 && (prompt.positions & POS.FACEDOWN_DEFENSE) !== 0) {
        return { type: 'select_position', position: POS.FACEDOWN_DEFENSE };
      }
      const canStillBattle =
        board.turnPlayer === botSeat &&
        (board.phase === PHASE.DRAW ||
          board.phase === PHASE.STANDBY ||
          board.phase === PHASE.MAIN1 ||
          board.phase === PHASE.BATTLE_START ||
          board.phase === PHASE.BATTLE_STEP ||
          board.phase === PHASE.BATTLE);
      const oppMonsters = board.players[botSeat === 0 ? 1 : 0].mzone.filter(
        (m): m is NonNullable<typeof m> => m !== null
      );
      const maxOppFaceupAtk = Math.max(
        0,
        ...oppMonsters.filter((m) => (m.position & POS.FACEUP_ATTACK) !== 0).map((m) => m.atk ?? 0)
      );
      if (canStillBattle) {
        const wantAtk =
          card.atk >= 1400 && (maxOppFaceupAtk === 0 || card.atk >= maxOppFaceupAtk || card.atk > card.rawDef);
        if (wantAtk && (prompt.positions & POS.FACEUP_ATTACK) !== 0) {
          return { type: 'select_position', position: POS.FACEUP_ATTACK };
        }
        if (!wantAtk && (prompt.positions & POS.FACEUP_DEFENSE) !== 0) {
          return { type: 'select_position', position: POS.FACEUP_DEFENSE };
        }
      } else {
        const wantAtkOutOfBattle =
          card.atk >= 2000 && card.atk > card.rawDef && card.atk >= maxOppFaceupAtk;
        if (wantAtkOutOfBattle && (prompt.positions & POS.FACEUP_ATTACK) !== 0) {
          return { type: 'select_position', position: POS.FACEUP_ATTACK };
        }
        if ((prompt.positions & POS.FACEUP_DEFENSE) !== 0) {
          return { type: 'select_position', position: POS.FACEUP_DEFENSE };
        }
      }
    }
    return null;
  }

  if (prompt.type === 'select_effectyn') {
    if (isTrapCard(prompt.code) && isTrapNegatedOnField(board, (c) => cardDatabase.resolveCanonicalCode(c))) {
      return { type: 'select_yesno', yes: false };
    }
    const canon = cardDatabase.resolveCanonicalCode(prompt.code);
    if (PURE_UPSIDE_TRIGGER_CODES.has(canon) || PURE_UPSIDE_TRIGGER_CODES.has(prompt.code)) {
      return { type: 'select_yesno', yes: true };
    }
    return null;
  }

  if (prompt.type === 'select_place') {
    const selfSeat = prompt.player;
    const oppSeat = (selfSeat === 0 ? 1 : 0) as 0 | 1;
    const places: Array<{ player: 0 | 1; location: number; sequence: number }> = [];
    const targetCount = Math.max(1, prompt.count);

    const scanOrder = (seat: 0 | 1, loc: number, bitOffset: number, seqOrder: number[]) => {
      for (const seq of seqOrder) {
        if (places.length >= targetCount) break;
        if (((prompt.fieldMask >>> (bitOffset + seq)) & 1) === 0) {
          places.push({ player: seat, location: loc, sequence: seq });
        }
      }
    };

    scanOrder(selfSeat, LOCATION.MZONE, 0, [2, 1, 3, 0, 4, 5, 6]);
    scanOrder(selfSeat, LOCATION.SZONE, 8, [2, 1, 3, 0, 4, 5, 6, 7]);
    scanOrder(oppSeat, LOCATION.MZONE, 16, [2, 1, 3, 0, 4, 5, 6]);
    scanOrder(oppSeat, LOCATION.SZONE, 24, [2, 1, 3, 0, 4, 5, 6, 7]);

    return places.length >= targetCount ? { type: 'select_place', places } : null;
  }

  return null;
}

async function postLmStudioChat(
  bodyBase: Record<string, unknown>,
  signal: AbortSignal
): Promise<Response> {
  const sendReq = (includeReasoning: boolean) => {
    const payload =
      includeReasoning && LM_STUDIO_REASONING
        ? { ...bodyBase, reasoning: LM_STUDIO_REASONING }
        : bodyBase;
    return fetch(LM_STUDIO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(payload),
    });
  };

  if (reasoningParamSupported && LM_STUDIO_REASONING) {
    const res = await sendReq(true);
    if (res.status === 400) {
      reasoningParamSupported = false;
      return sendReq(false);
    }
    return res;
  }
  return sendReq(false);
}

function formatPlannedStep(step: PlannedStep): string {
  const name = step.card ? ` "${step.card}"` : '';
  switch (step.action) {
    case 'summon':
      return `Invocación Normal${name}`;
    case 'spsummon':
      return `Invocación Especial${name}`;
    case 'mset':
      return `Colocar monstruo boca abajo${name}`;
    case 'sset':
      return `Colocar Magia/Trampa${name}`;
    case 'activate':
      return `Activar carta/efecto${name}`;
    case 'repos':
      return `Cambiar posición${name}`;
    case 'battle':
      return 'Entrar a Battle Phase';
    case 'attack':
      return `Atacar${name}${step.target ? ` -> ${step.target}` : ''}`;
    case 'attack_all':
      return 'Atacar con todos los monstruos disponibles';
    case 'main2':
      return 'Ir a Main Phase 2';
    case 'end':
      return 'Terminar turno (End Phase)';
  }
}

function describePayload(payload: DuelResponsePayload, prompt?: DuelPrompt): string {
  switch (payload.type) {
    case 'idle_cmd': {
      if (payload.actionType === 6) return 'Entrar a Battle Phase';
      if (payload.actionType === 7) return 'Terminar Turno (End Phase)';
      const p = prompt?.type === 'idle_cmd' ? prompt.actions : null;
      const pickName = (list?: SelectableCardOption[]) => list?.[payload.index]?.name || `#${payload.index}`;
      if (payload.actionType === 0) return `Invocación Normal: ${pickName(p?.summon)}`;
      if (payload.actionType === 1) return `Invocación Especial: ${pickName(p?.spsummon)}`;
      if (payload.actionType === 2) return `Cambiar posición: ${pickName(p?.repos)}`;
      if (payload.actionType === 3) return `Colocar monstruo boca abajo: ${pickName(p?.mset)}`;
      if (payload.actionType === 4) return `Colocar Magia/Trampa: ${pickName(p?.sset)}`;
      if (payload.actionType === 5) return `Activar carta/efecto: ${pickName(p?.activate)}`;
      return `Acción Main (${payload.actionType} #${payload.index})`;
    }
    case 'battle_cmd': {
      if (payload.actionType === 0) {
        const effName = prompt?.type === 'battle_cmd' ? prompt.actions.activate[payload.index]?.name : undefined;
        return `Activar efecto en Battle: ${effName || `#${payload.index}`}`;
      }
      if (payload.actionType === 2) return 'Ir a Main Phase 2';
      if (payload.actionType === 3) return 'Terminar Turno (End Phase)';
      const atkName = prompt?.type === 'battle_cmd' ? prompt.actions.attack[payload.index]?.name : undefined;
      return `Declarar ataque con ${atkName || `#${payload.index}`}`;
    }
    case 'select_chain':
      if (payload.index < 0) return 'No encadenar (pasar)';
      return `Encadenar ${prompt?.type === 'select_chain' ? prompt.cards[payload.index]?.name || `#${payload.index}` : `#${payload.index}`}`;
    case 'select_card':
    case 'select_tribute': {
      const list = prompt && 'cards' in prompt ? prompt.cards : undefined;
      const names = payload.indices.map((idx) => list?.[idx]?.name || `#${idx}`);
      return `${payload.type === 'select_tribute' ? 'Sacrificar' : 'Seleccionar'}: ${names.join(', ') || 'ninguna'}`;
    }
    case 'select_position':
      return `Elegir posición (${payload.position})`;
    case 'select_yesno':
      return payload.yes ? 'Responder Sí' : 'Responder No';
    case 'select_place': {
      const placesStr = payload.places
        .map((p) => `${p.location === LOCATION.MZONE ? 'M' : p.location === LOCATION.SZONE ? 'ST' : `L${p.location}`}[${p.sequence}]`)
        .join(', ');
      return `Elegir zona(s): ${placesStr}`;
    }
    case 'select_option':
      return `Elegir opción #${payload.index}`;
    default:
      return JSON.stringify(payload);
  }
}

export async function chooseLlmResponse(
  prompt: DuelPrompt,
  board: DuelBoardState,
  botSeat: 0 | 1,
  label: string
): Promise<DuelResponsePayload | null> {
  // Limpiar plan viejo si cambió el turno o si el rival activó una carta en cadena
  const savedTurn = planTurnByLabel.get(label);
  if (savedTurn !== undefined && (savedTurn !== board.turnCount || board.turnPlayer !== botSeat)) {
    clearLlmPlan(label);
  }
  const hasOpponentChain = board.activeChains.some((ch) => ch.triggeringPlayer !== botSeat);
  if (hasOpponentChain && planQueueByLabel.has(label)) {
    appendLlmLog(`[${label}] LLM-PLAN interrumpido por cadena rival en T${board.turnCount}; re-consultando.`);
    pushAiTrace(label, {
      turn: board.turnCount,
      phase: phaseLabel(board.phase),
      promptType: prompt.type,
      kind: 'PLAN_EVENT',
      actionLabel: 'Cola de acciones interrumpida por cadena rival; se re-consulta al LLM',
    });
    clearLlmPlan(label);
  }

  // 1. Si hay un plan encadenado activo:
  //    - En idle_cmd / battle_cmd: consumir el siguiente paso del plan sin llamar al LLM.
  //    - En select_chain opcional sin intervención rival: pasar (-1) para no auto-interrumpir el plan propio.
  //    - En otros sub-prompts mecánicos (select_place, select_card, select_position, etc.): conservar la cola intacta.
  const queued = planQueueByLabel.get(label);
  if (queued && queued.length > 0) {
    if (prompt.type === 'idle_cmd' || prompt.type === 'battle_cmd') {
      const nextStep = queued[0];
      const plannedPayload = resolvePlanStepOnPrompt(nextStep, prompt, board, botSeat, label);
      if (plannedPayload) {
        if (nextStep.action !== 'attack_all' || (prompt.type === 'battle_cmd' && prompt.actions.attack.length <= 1)) {
          queued.shift();
        }
        if (queued.length === 0) clearLlmPlan(label);
        totalExecutionStats.llmPlanSteps += 1;
        appendLlmLog(`[${label}] LLM-PLAN T${board.turnCount} ${prompt.type} -> ${JSON.stringify(plannedPayload)} (restantes=${queued.length})`);
        pushAiTrace(label, {
          turn: board.turnCount,
          phase: phaseLabel(board.phase),
          promptType: prompt.type,
          kind: 'PLAN_STEP',
          actionLabel: describePayload(plannedPayload, prompt),
          queueAfter: queued.map(formatPlannedStep),
        });
        return plannedPayload;
      }
      appendLlmLog(`[${label}] LLM-PLAN invalidado en ${prompt.type} (paso ${nextStep.action} ya no disponible); re-consultando.`);
      pushAiTrace(label, {
        turn: board.turnCount,
        phase: phaseLabel(board.phase),
        promptType: prompt.type,
        kind: 'PLAN_EVENT',
        actionLabel: `Cola invalidada porque "${formatPlannedStep(nextStep)}" ya no está disponible; se re-consulta al LLM`,
      });
      clearLlmPlan(label);
    } else if (prompt.type === 'select_chain' && !prompt.forced && !hasOpponentChain) {
      const passChain: DuelResponsePayload = { type: 'select_chain', index: -1 };
      appendLlmLog(`[${label}] LLM-PLAN-AUTOCHAIN T${board.turnCount} select_chain -> pasar para continuar plan (${queued.length} pasos)`);
      pushAiTrace(label, {
        turn: board.turnCount,
        phase: phaseLabel(board.phase),
        promptType: prompt.type,
        kind: 'PLAN_STEP',
        actionLabel: 'Pasar cadena opcional propia para continuar con la cola planificada',
        queueAfter: queued.map(formatPlannedStep),
      });
      return passChain;
    }
  }

  // 2. Optimizar decisiones obvias o mecánicas (ej. select_place, única opción, fin de fase sin acciones)
  const shortcut = tryShortcutDecision(prompt, board, botSeat, label);
  if (shortcut) {
    appendLlmLog(`[${label}] LLM-SHORTCUT T${board.turnCount} ${prompt.type} -> ${JSON.stringify(shortcut)}`);
    pushAiTrace(label, {
      turn: board.turnCount,
      phase: phaseLabel(board.phase),
      promptType: prompt.type,
      kind: 'SHORTCUT',
      actionLabel: `Atajo automático: ${describePayload(shortcut, prompt)}`,
    });
    return shortcut;
  }

  if (!isLlmBotEnabled()) return null;
  if (Date.now() < cooldownUntil) return null;

  const conv = buildPromptConversion(prompt, board, botSeat, label);
  if (!conv) return null;
  if (conv.singleOptionPayload) {
    appendLlmLog(`[${label}] LLM-SHORTCUT-1OPT T${board.turnCount} ${prompt.type} -> ${JSON.stringify(conv.singleOptionPayload)}`);
    pushAiTrace(label, {
      turn: board.turnCount,
      phase: phaseLabel(board.phase),
      promptType: prompt.type,
      kind: 'SHORTCUT',
      actionLabel: `Atajo automático (única opción válida): ${describePayload(conv.singleOptionPayload, prompt)}`,
    });
    return conv.singleOptionPayload;
  }

  const input = `${summarizeBoard(board, botSeat)}\n\n${conv.promptText}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LM_STUDIO_TIMEOUT_MS);
  const t0 = Date.now();

  try {
    totalExecutionStats.llmHttpCalls += 1;
    const res = await postLmStudioChat(
      {
        model: LM_STUDIO_MODEL,
        system_prompt: SYSTEM_PROMPT,
        input,
        temperature: 0.2,
        max_output_tokens: 1400,
      },
      controller.signal
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      recordLlmInvalidResponse({
        label,
        turn: board.turnCount,
        promptType: prompt.type,
        reason: 'HTTP_ERROR',
        detail: `HTTP ${res.status} desde LM Studio`,
        rawSnippet: errBody,
      });
      cooldownUntil = Date.now() + COOLDOWN_ON_CONN_ERROR_MS;
      return null;
    }
    const data = (await res.json()) as unknown;
    const text = extractTextFromLmStudioResponse(data);
    const reasoningText = extractReasoningTextFromLmStudioResponse(data);
    let json = parseJsonFromLlmText(text);
    let resolvedFromReasoning = false;
    if (!json && reasoningText) {
      // Solo buscar en la conclusión final del reasoning (últimos 180 chars) para no capturar ejemplos citados del enunciado cuando una respuesta se trunca
      json = parseJsonFromLlmText(reasoningText.slice(-180));
      if (json) resolvedFromReasoning = true;
    }
    if (!json) {
      recordLlmInvalidResponse({
        label,
        turn: board.turnCount,
        promptType: prompt.type,
        reason: 'NON_JSON',
        detail: `Respuesta sin JSON válido (${conv.optionsSummary})`,
        rawSnippet: extractDebugSnippetFromLmStudioResponse(data, text),
      });
      return null;
    }
    const payload = conv.parseReply(json);
    if (!payload) {
      recordLlmInvalidResponse({
        label,
        turn: board.turnCount,
        promptType: prompt.type,
        reason: 'INVALID_CHOICE',
        detail: `JSON inválido o fuera de rango para ${prompt.type} (${conv.optionsSummary})`,
        rawSnippet: JSON.stringify(json),
      });
      return null;
    }
    consecutiveTimeouts = 0;
    const dtMs = Date.now() - t0;
    const queuedAfter = planQueueByLabel.get(label) ?? [];
    const inlineThink = !reasoningText
      ? (() => {
          const m = (text || '').match(/<think>([\s\S]*?)<\/think>/i);
          return m ? m[1].trim() : '';
        })()
      : '';
    const strategyText = (reasoningText || inlineThink || '').replace(/\s+/g, ' ').trim();
    pushAiTrace(label, {
      turn: board.turnCount,
      phase: phaseLabel(board.phase),
      promptType: prompt.type,
      kind: 'LLM_DECISION',
      boardSummary: summarizeBoard(board, botSeat),
      options: conv.optionsSummary,
      strategy: strategyText ? (strategyText.length > 1500 ? `${strategyText.slice(0, 1500)}...` : strategyText) : undefined,
      rawResponse: resolvedFromReasoning ? `(extraído desde reasoning) ${JSON.stringify(json)}` : sanitizeSnippet(text, 600) || JSON.stringify(json),
      actionLabel: describePayload(payload, prompt),
      queueAfter: queuedAfter.map(formatPlannedStep),
      dtMs,
    });
    appendLlmLog(
      `[${label}] LLM(${LM_STUDIO_MODEL}) T${board.turnCount} ${prompt.type} dt=${dtMs}ms cola=${queuedAfter.length} -> ${JSON.stringify(payload)}`
    );
    return payload;
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const msg = err instanceof Error ? err.message : String(err);
    if (isAbort) {
      consecutiveTimeouts += 1;
      recordLlmInvalidResponse({
        label,
        turn: board.turnCount,
        promptType: prompt.type,
        reason: 'TIMEOUT',
        detail: `Timeout tras ${LM_STUDIO_TIMEOUT_MS}ms (consecutivos=${consecutiveTimeouts})`,
      });
      if (consecutiveTimeouts >= 2) {
        cooldownUntil = Date.now() + COOLDOWN_ON_CONN_ERROR_MS;
        appendLlmLog(`[${label}] LLM cooldown ${COOLDOWN_ON_CONN_ERROR_MS / 1000}s tras ${consecutiveTimeouts} timeouts.`);
      }
      return null;
    }
    recordLlmInvalidResponse({
      label,
      turn: board.turnCount,
      promptType: prompt.type,
      reason: 'CONN_ERROR',
      detail: `Error de conexión: ${msg}`,
    });
    cooldownUntil = Date.now() + COOLDOWN_ON_CONN_ERROR_MS;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Log ultra-compacto (<8192 tokens) + Analisis post-duelo con LM Studio
// ---------------------------------------------------------------------------------------------------------

const COMPACT_LOG_MAX_CHARS = 14_000;
const UNPROCESSED_AI_LOGS_DIR = path.join(LOGS_DIR, 'Logs de IA sin procesar');
const PROCESSED_AI_LOGS_DIR = path.join(LOGS_DIR, 'Logs de IA procesados');
const AI_ANALYSIS_DIR = path.join(LOGS_DIR, 'ai-analysis');

const heuristicLogByLabel = new Map<string, string[]>();

function shortPhaseCode(phase: number): string {
  switch (phase) {
    case PHASE.DRAW:
      return 'D';
    case PHASE.STANDBY:
      return 'S';
    case PHASE.MAIN1:
      return 'M1';
    case PHASE.BATTLE_START:
    case PHASE.BATTLE_STEP:
    case PHASE.DAMAGE:
    case PHASE.DAMAGE_CAL:
    case PHASE.BATTLE:
      return 'B';
    case PHASE.MAIN2:
      return 'M2';
    case PHASE.END:
      return 'E';
    default:
      return `P${phase}`;
  }
}

function shortPosLabel(pos: number): string {
  if ((pos & POS.FACEDOWN) !== 0) return (pos & POS.DEFENSE) !== 0 ? 'FD-DEF' : 'FD';
  return (pos & POS.DEFENSE) !== 0 ? 'DEF' : 'ATK';
}

function shortLocCode(loc: number): string {
  if (loc === LOCATION.HAND) return 'Mano';
  if (loc === LOCATION.MZONE) return 'M';
  if (loc === LOCATION.SZONE) return 'ST';
  if (loc === LOCATION.GRAVE) return 'GY';
  if (loc === LOCATION.REMOVED) return 'Ban';
  if (loc === LOCATION.DECK) return 'Deck';
  if (loc === LOCATION.EXTRA) return 'Ex';
  return `L${loc}`;
}

function decodeCardSelectionLabel(c: SelectableCardOption | undefined, botSeat: 0 | 1, fallbackIdx: number): string {
  if (!c) return `#${fallbackIdx}`;
  const side = c.controller === botSeat ? 'Propia' : 'Rival';
  const name = c.name || (c.code > 0 ? `#${c.code}` : 'Oculta');
  return `${side}/${shortLocCode(c.location)}:${name}`;
}

function decodeRawDecisionForCompactLog(
  prompt: DuelPrompt,
  rawResp?: Buffer,
  payload?: DuelResponsePayload
): string | null {
  if (prompt.type === 'select_place') return null;

  if (payload) {
    switch (payload.type) {
      case 'idle_cmd': {
        const a = prompt.type === 'idle_cmd' ? prompt.actions : null;
        if (payload.actionType === 6) return 'Battle';
        if (payload.actionType === 7) return 'End';
        const nm = (list?: SelectableCardOption[]) => list?.[payload.index]?.name || `#${payload.index}`;
        if (payload.actionType === 0) return `Inv:${nm(a?.summon)}`;
        if (payload.actionType === 1) return `SpInv:${nm(a?.spsummon)}`;
        if (payload.actionType === 2) return `Pos:${nm(a?.repos)}`;
        if (payload.actionType === 3) return 'SetM';
        if (payload.actionType === 4) return 'SetST';
        if (payload.actionType === 5) return `Act:${nm(a?.activate)}`;
        return `Main(${payload.actionType})`;
      }
      case 'battle_cmd': {
        const a = prompt.type === 'battle_cmd' ? prompt.actions : null;
        if (payload.actionType === 2) return 'M2';
        if (payload.actionType === 3) return 'End';
        if (payload.actionType === 0) return `ActB:${a?.activate[payload.index]?.name || `#${payload.index}`}`;
        return `Atk:${a?.attack[payload.index]?.name || `#${payload.index}`}`;
      }
      case 'select_chain':
        if (payload.index < 0) return 'PassChain';
        return `Chain:${prompt.type === 'select_chain' ? prompt.cards[payload.index]?.name || `#${payload.index}` : payload.index}`;
      case 'select_card':
      case 'select_tribute': {
        if (payload.cancel) return 'CancelSel';
        const cards = 'cards' in prompt ? prompt.cards : [];
        const names = payload.indices.map((i) => decodeCardSelectionLabel(cards[i], prompt.player, i)).join(',');
        return `${payload.type === 'select_tribute' ? 'Trib' : 'Sel'}:${names || '-'}`;
      }
      case 'select_option': {
        const opt = prompt.type === 'select_option' ? prompt.options.find((o) => o.index === payload.index) : undefined;
        return `Opt:${opt?.label || payload.index}`;
      }
      case 'select_position':
        return `Pos:${shortPosLabel(payload.position)}`;
      case 'select_yesno':
        return payload.yes ? 'Yes' : 'No';
      default:
        return prompt.type;
    }
  }

  if (!rawResp || rawResp.length === 0) return prompt.type;

  switch (prompt.type) {
    case 'idle_cmd': {
      if (rawResp.length < 4) return 'idle';
      const val = rawResp.readUInt32LE(0);
      const act = val & 0xffff;
      const idx = val >>> 16;
      const a = prompt.actions;
      if (act === 6) return 'Battle';
      if (act === 7) return 'End';
      if (act === 0) return `Inv:${a.summon[idx]?.name || `#${idx}`}`;
      if (act === 1) return `SpInv:${a.spsummon[idx]?.name || `#${idx}`}`;
      if (act === 2) return `Pos:${a.repos[idx]?.name || `#${idx}`}`;
      if (act === 3) return 'SetM';
      if (act === 4) return 'SetST';
      if (act === 5) return `Act:${a.activate[idx]?.name || `#${idx}`}`;
      return `Main(${act})`;
    }
    case 'battle_cmd': {
      if (rawResp.length < 4) return 'battle';
      const val = rawResp.readUInt32LE(0);
      const act = val & 0xffff;
      const idx = val >>> 16;
      const a = prompt.actions;
      if (act === 2) return 'M2';
      if (act === 3) return 'End';
      if (act === 0) return `ActB:${a.activate[idx]?.name || `#${idx}`}`;
      return `Atk:${a.attack[idx]?.name || `#${idx}`}`;
    }
    case 'select_chain': {
      if (rawResp.length < 4) return 'PassChain';
      const idx = rawResp.readInt32LE(0);
      if (idx < 0) return 'PassChain';
      return `Chain:${prompt.cards[idx]?.name || `#${idx}`}`;
    }
    case 'select_effectyn':
    case 'select_yesno': {
      const yes = rawResp.length >= 4 ? rawResp.readInt32LE(0) === 1 : rawResp[0] === 1;
      return `${prompt.type === 'select_effectyn' ? `Eff(${prompt.name || `#${prompt.code}`}):` : ''}${yes ? 'Yes' : 'No'}`;
    }
    case 'select_position': {
      const pos = rawResp.length >= 4 ? rawResp.readInt32LE(0) : rawResp[0];
      return `Pos(${prompt.name || `#${prompt.code}`}):${shortPosLabel(pos)}`;
    }
    case 'select_option': {
      if (rawResp.length < 4) return 'Opt:?';
      const idx = rawResp.readInt32LE(0);
      const opt = prompt.options.find((o) => o.index === idx) ?? prompt.options[idx];
      return `Opt:${opt?.label || idx}`;
    }
    case 'select_unselect_card': {
      if (rawResp.length < 4) return 'UnSel:?';
      const mode = rawResp.readInt32LE(0);
      if (mode === -1) return 'UnSel:Fin';
      if (rawResp.length >= 8) {
        const idx = rawResp.readInt32LE(4);
        const all = [...prompt.selectableCards, ...prompt.selectedCards];
        const picked = all[idx];
        return `UnSel:${decodeCardSelectionLabel(picked, prompt.player, idx)}`;
      }
      return 'UnSel:?';
    }
    case 'select_card':
    case 'select_tribute':
    case 'select_sum': {
      if (rawResp.length >= 4 && rawResp.readInt32LE(0) === -1) return 'CancelSel';
      const cards = 'cards' in prompt ? prompt.cards : [];
      const names: string[] = [];
      // edo9300/ygopro-core v11 format: [int32(0), uint32(count), uint32(idx0), ...]
      if (rawResp.length >= 8 && rawResp.readInt32LE(0) === 0) {
        const count = rawResp.readUInt32LE(4);
        for (let i = 0; i < count && 8 + (i + 1) * 4 <= rawResp.length; i++) {
          const idx = rawResp.readUInt32LE(8 + i * 4);
          names.push(decodeCardSelectionLabel(cards[idx], prompt.player, idx));
        }
      } else {
        // Fallback legacy byte format: [u8(count), u8(idx0), ...]
        const count = rawResp[0] ?? 0;
        for (let i = 0; i < count && 1 + i < rawResp.length; i++) {
          const idx = rawResp[1 + i];
          names.push(decodeCardSelectionLabel(cards[idx], prompt.player, idx));
        }
      }
      const tag = prompt.type === 'select_tribute' ? 'Trib' : prompt.type === 'select_sum' ? 'Sum' : 'Sel';
      return `${tag}:${names.join(',') || '-'}`;
    }
    default:
      return prompt.type;
  }
}

export function recordHeuristicActionCompact(params: {
  label: string;
  turn: number;
  phase: number;
  engine: 'WB' | 'CL';
  prompt: DuelPrompt;
  rawResp?: Buffer;
  payload?: DuelResponsePayload;
}): void {
  if (!params.label) return;
  const desc = decodeRawDecisionForCompactLog(params.prompt, params.rawResp, params.payload);
  if (!desc) return;
  if (heuristicLogByLabel.size > 200 && !heuristicLogByLabel.has(params.label)) {
    const oldestKey = heuristicLogByLabel.keys().next().value;
    if (oldestKey) heuristicLogByLabel.delete(oldestKey);
  }
  const arr = heuristicLogByLabel.get(params.label) ?? [];
  if (arr.length >= 500) return;
  const entry = `T${params.turn}${shortPhaseCode(params.phase)}[${params.engine}]:${desc}`;
  // Evitar repetir PassChain consecutivos en la misma fase para ahorrar tokens
  if (desc === 'PassChain' && arr.length > 0 && arr[arr.length - 1] === entry) {
    return;
  }
  arr.push(entry);
  heuristicLogByLabel.set(params.label, arr);
}

function consumeHeuristicActionsCompact(labelPrefix: string): string[] {
  if (!labelPrefix) return [];
  const out: string[] = [];
  for (const [key, list] of heuristicLogByLabel.entries()) {
    if (key === labelPrefix || key.startsWith(labelPrefix)) {
      out.push(...list);
      heuristicLogByLabel.delete(key);
    }
  }
  return out;
}

function compactLogEntry(entry: DuelBoardState['logs'][number]): string | null {
  const p = entry.params || {};
  switch (entry.key) {
    case 'new_turn':
      return `\nT${p.turn}(${p.player}):`;
    case 'new_phase':
      return `[${shortPhaseCode(Number(p.phase))}]`;
    case 'player_draw':
      return null;
    case 'summon':
    case 'spsummon':
    case 'flipsummon':
    case 'summon_card':
    case 'spsummon_card':
    case 'flip_summon':
      return `Inv:${p.card || p.name || '?'}(${p.player || ''})`;
    case 'set_card':
      return `Set(${p.player || ''})`;
    case 'activate_card':
    case 'chain_activate':
    case 'chain_link':
      return `CL${p.link || ''}:${p.card || p.name || '?'}(${p.player || ''})`;
    case 'declare_attack':
    case 'attack_declare':
      return `Atk(${p.player || p.attacker || '?'}${p.defender ? `->${p.defender}` : ''})`;
    case 'lp_damage':
    case 'player_damage':
      return `Dmg:${p.player}-${p.amount}`;
    case 'lp_recover':
    case 'player_recover':
      return `Rec:${p.player}+${p.amount}`;
    case 'lp_cost':
      return `Cost:${p.player}-${p.amount}`;
    case 'card_destroyed':
    case 'card_to_grave':
      return `GY:${p.card || '?'}`;
    case 'duel_ended':
      return `Fin:${p.winner}(${p.reason || ''})`;
    case 'duel_draw':
      return 'Fin:Empate';
    default:
      if (p.card) return `${entry.key}:${p.card}`;
      return null;
  }
}

function buildCompactBodyFromVisualEvents(
  board: DuelBoardState,
  p0Name: string,
  p1Name: string
): string | null {
  const events = board.events;
  if (!events || events.length === 0) return null;
  const seatName = (s: 0 | 1) => (s === 0 ? p0Name : p1Name);
  // Keep lightweight name tracker for field zones so attacks/destroys show exact monster names!
  const zoneNames = new Map<string, string>();
  const zKey = (s: 0 | 1, loc: number, seq: number) => `${s}:${loc}:${seq}`;
  const cardNameByCode = (code?: number, fallback?: string) => {
    if (fallback) return fallback;
    if (code && code > 0) return cardDatabase.getCard(code)?.name || `#${code}`;
    return 'Oculta';
  };

  const parts: string[] = [];
  for (const ev of events) {
    switch (ev.type) {
      case 'turn_change':
        parts.push(`\nT${ev.turnCount}(${seatName(ev.turnPlayer)}):`);
        break;
      case 'phase_change':
        parts.push(`[${shortPhaseCode(ev.phase)}]`);
        break;
      case 'summon': {
        const nm = cardNameByCode(ev.code, ev.name);
        zoneNames.set(zKey(ev.seat, ev.loc, ev.seq), nm);
        const kindTag = ev.summonKind === 'special' ? 'SpInv' : ev.summonKind === 'flip' ? 'FlipInv' : 'Inv';
        parts.push(`${kindTag}:${seatName(ev.seat)}:${nm}(${ev.atk},${shortPosLabel(ev.pos)})`);
        break;
      }
      case 'set_card': {
        const nm = ev.code ? cardNameByCode(ev.code) : 'Oculta';
        zoneNames.set(zKey(ev.seat, ev.loc, ev.seq), nm);
        parts.push(`Set:${seatName(ev.seat)}:${shortLocCode(ev.loc)}[${ev.seq}]`);
        break;
      }
      case 'pos_change': {
        const nm = cardNameByCode(ev.code, zoneNames.get(zKey(ev.seat, ev.loc, ev.seq)));
        zoneNames.set(zKey(ev.seat, ev.loc, ev.seq), nm);
        parts.push(`Pos:${seatName(ev.seat)}:${nm}(${shortPosLabel(ev.prevPos)}->${shortPosLabel(ev.newPos)})`);
        break;
      }
      case 'activate': {
        const nm = cardNameByCode(ev.code, ev.name);
        if (ev.loc === LOCATION.MZONE || ev.loc === LOCATION.SZONE) {
          zoneNames.set(zKey(ev.seat, ev.loc, ev.seq), nm);
        }
        parts.push(`Act(CL${ev.chainIndex}):${seatName(ev.seat)}:${nm}`);
        break;
      }
      case 'equip': {
        const fromNm = zoneNames.get(zKey(ev.from.seat, ev.from.loc, ev.from.seq)) || `${shortLocCode(ev.from.loc)}[${ev.from.seq}]`;
        const toNm = zoneNames.get(zKey(ev.to.seat, ev.to.loc, ev.to.seq)) || `${shortLocCode(ev.to.loc)}[${ev.to.seq}]`;
        parts.push(`Eq:${seatName(ev.from.seat)}:${fromNm}->${seatName(ev.to.seat)}:${toNm}`);
        break;
      }
      case 'target': {
        if (ev.targets.length > 0) {
          const tgts = ev.targets
            .map((t) => `${seatName(t.seat)}:${zoneNames.get(zKey(t.seat, t.loc, t.seq)) || `${shortLocCode(t.loc)}[${t.seq}]`}`)
            .join(',');
          parts.push(`Tgt:[${tgts}]`);
        }
        break;
      }
      case 'negated':
        parts.push(`NEG:${cardNameByCode(ev.code, ev.name)}`);
        break;
      case 'attack_declare': {
        const atkNm = zoneNames.get(zKey(ev.attackerSeat, LOCATION.MZONE, ev.attackerSeq)) || cardNameByCode(ev.attackerVisualId);
        const defNm =
          ev.defenderSeq >= 0
            ? `${seatName(ev.defenderSeat)}:${zoneNames.get(zKey(ev.defenderSeat, LOCATION.MZONE, ev.defenderSeq)) || `M[${ev.defenderSeq}]`}`
            : 'DIR';
        parts.push(`ATK:${seatName(ev.attackerSeat)}:${atkNm}(${ev.atk})->${defNm}`);
        break;
      }
      case 'attack_cancel':
        parts.push('ATK_CANCEL');
        break;
      case 'lp_change': {
        const sign = ev.delta >= 0 ? `+${ev.delta}` : `${ev.delta}`;
        parts.push(`LP:${seatName(ev.seat)}${sign}(=${ev.lpAfter},${ev.reason})`);
        break;
      }
      case 'move': {
        // Solo registrar movimientos relevantes de campo/mano/cementerio/destierro (omitir robos y shuffled deck)
        if (ev.fromLoc === LOCATION.MZONE || ev.fromLoc === LOCATION.SZONE) {
          zoneNames.delete(zKey(ev.fromSeat, ev.fromLoc, ev.fromSeq));
        }
        if (ev.toLoc === LOCATION.MZONE || ev.toLoc === LOCATION.SZONE) {
          zoneNames.set(zKey(ev.toSeat, ev.toLoc, ev.toSeq), cardNameByCode(ev.code, ev.name));
        }
        if (ev.toLoc === LOCATION.GRAVE && (ev.fromLoc === LOCATION.MZONE || ev.fromLoc === LOCATION.SZONE || ev.fromLoc === LOCATION.HAND)) {
          parts.push(`GY:${seatName(ev.toSeat)}:${cardNameByCode(ev.code, ev.name)}`);
        } else if (ev.toLoc === LOCATION.REMOVED) {
          parts.push(`BAN:${seatName(ev.toSeat)}:${cardNameByCode(ev.code, ev.name)}`);
        } else if (ev.toLoc === LOCATION.HAND && (ev.fromLoc === LOCATION.MZONE || ev.fromLoc === LOCATION.SZONE || ev.fromLoc === LOCATION.GRAVE)) {
          parts.push(`ToHand:${seatName(ev.toSeat)}:${cardNameByCode(ev.code, ev.name)}`);
        }
        break;
      }
      case 'coin_dice':
        parts.push(`${ev.kind === 'coin' ? 'Coin' : 'Dice'}:[${ev.results.join(',')}]`);
        break;
      default:
        break;
    }
  }
  return parts.length > 0 ? parts.join(' ').replace(/ \n/g, '\n').trim() : null;
}

export function buildAndSaveCompactDuelLog(params: {
  duelId: string;
  p0Name: string;
  p0Deck: string;
  p1Name: string;
  p1Deck: string;
  winnerText: string;
  finalBoard: DuelBoardState;
  llmLabelPrefix?: string;
}): string {
  const invalids = params.llmLabelPrefix ? consumeDuelLlmInvalidEntries(params.llmLabelPrefix) : [];
  const invalidFooter =
    invalids.length > 0
      ? `\nLLM_INVALIDAS(${invalids.length}): ` +
        invalids
          .slice(0, 8)
          .map(
            (e) =>
              `T${e.turn} ${e.promptType}[${e.reason}]${e.rawSnippet ? `:${e.rawSnippet.slice(0, 60)}` : ''}`
          )
          .join(' ; ')
      : '';

  const heuristicActions = params.llmLabelPrefix ? consumeHeuristicActionsCompact(params.llmLabelPrefix) : [];
  const heuristicSection = heuristicActions.length > 0 ? `\nJUGADAS_IA: ${heuristicActions.join(' | ')}` : '';
  const header = `${params.p0Name}[${params.p0Deck}] vs ${params.p1Name}[${params.p1Deck}] => ${params.winnerText} (LP:${params.finalBoard.players[0].lp}/${params.finalBoard.players[1].lp} T:${params.finalBoard.turnCount} LLM_INV:${invalids.length})`;
  const richBody = buildCompactBodyFromVisualEvents(params.finalBoard, params.p0Name, params.p1Name);
  let body = richBody ?? '';
  if (!body) {
    const events: string[] = [];
    for (const entry of params.finalBoard.logs) {
      const line = compactLogEntry(entry);
      if (line) events.push(line);
    }
    body = events.join(' | ').replace(/\| \n/g, '\n');
  }
  const fullBudget = COMPACT_LOG_MAX_CHARS - header.length - invalidFooter.length - heuristicSection.length - 8;
  if (body.length > fullBudget && fullBudget > 400) {
    const half = Math.floor((fullBudget - 20) / 2);
    body = `${body.slice(0, half)} ...[recortado]... ${body.slice(-half)}`;
  }
  let trimmedHeuristic = heuristicSection;
  if (header.length + body.length + trimmedHeuristic.length + invalidFooter.length > COMPACT_LOG_MAX_CHARS) {
    const maxHeur = Math.max(300, COMPACT_LOG_MAX_CHARS - header.length - body.length - invalidFooter.length - 16);
    trimmedHeuristic = `${trimmedHeuristic.slice(0, maxHeur)}...`;
  }
  const compact = `${header}\n${body}${trimmedHeuristic}${invalidFooter}`;
  try {
    fs.mkdirSync(UNPROCESSED_AI_LOGS_DIR, { recursive: true });
    fs.writeFileSync(path.join(UNPROCESSED_AI_LOGS_DIR, `duel_${params.duelId}.txt`), compact, 'utf8');
  } catch {
    /* ignore */
  }

  if (params.llmLabelPrefix) {
    saveHumanReadableAiDuelLog({
      ...params,
      invalids,
      traces: consumeDuelAiTraceEntries(params.llmLabelPrefix),
    });
  }
  return compact;
}

function saveHumanReadableAiDuelLog(params: {
  duelId: string;
  p0Name: string;
  p0Deck: string;
  p1Name: string;
  p1Deck: string;
  winnerText: string;
  finalBoard: DuelBoardState;
  invalids: LlmInvalidEntry[];
  traces: AiTraceEntry[];
}): void {
  const { traces, invalids } = params;
  const llmCalls = traces.filter((t) => t.kind === 'LLM_DECISION').length;
  const planSteps = traces.filter((t) => t.kind === 'PLAN_STEP').length;
  const shortcuts = traces.filter((t) => t.kind === 'SHORTCUT').length;
  const fallbacks = traces.filter((t) => t.kind === 'FALLBACK').length;

  const lines: string[] = [
    `# Informe de Combate IA (${params.duelId})`,
    '',
    `- **Fecha**: ${new Date().toLocaleString('es-AR')}`,
    `- **Enfrentamiento**: ${params.p0Name} (\`${params.p0Deck}\`) vs ${params.p1Name} (\`${params.p1Deck}\`)`,
    `- **Resultado**: **${params.winnerText}** | LP finales: ${params.finalBoard.players[0].lp} - ${params.finalBoard.players[1].lp} | Turnos: ${params.finalBoard.turnCount}`,
    `- **Métricas IA**: ${llmCalls} consultas al LLM | ${planSteps} pasos ejecutados desde cola | ${shortcuts} atajos | ${fallbacks} fallbacks a WindBot/Clásico | ${invalids.length} errores`,
    '',
  ];

  if (invalids.length > 0) {
    lines.push('## Errores detectados', '');
    invalids.forEach((inv, idx) => {
      lines.push(`### Error #${idx + 1} — Turno ${inv.turn} (\`${inv.promptType}\`)`);
      lines.push(`- **Tipo**: ${humanErrorReason(inv.reason)} (\`${inv.reason}\`)`);
      lines.push(`- **Detalle**: ${inv.detail}`);
      if (inv.rawSnippet) lines.push(`- **Respuesta recibida**: \`${inv.rawSnippet}\``);
      lines.push('');
    });
  }

  lines.push('## Bitácora paso a paso (Estrategia, Respuestas y Cola de Acciones)', '');
  if (traces.length === 0) {
    lines.push('_No se registraron decisiones del decider LLM en este duelo (ej. todo resuelto por WindBot/clásico)._', '');
  } else {
    traces.forEach((t, idx) => {
      const headerTag =
        t.kind === 'LLM_DECISION'
          ? `Consulta LLM${t.dtMs ? ` (${t.dtMs} ms)` : ''}`
          : t.kind === 'PLAN_STEP'
            ? 'Paso de Cola'
            : t.kind === 'PLAN_EVENT'
              ? 'Evento de Cola'
              : t.kind === 'SHORTCUT'
                ? 'Atajo'
                : t.kind === 'FALLBACK'
                  ? 'Fallback'
                  : 'Error';
      lines.push(`### ${idx + 1}. [Turno ${t.turn} · ${t.phase}] ${headerTag} (\`${t.promptType}\`)`);
      if (t.boardSummary) lines.push(`- **Estado del tablero**: ${t.boardSummary}`);
      if (t.options) lines.push(`- **Opciones disponibles**: ${t.options}`);
      if (t.strategy) lines.push(`- **Estrategia / Razonamiento del bot**: ${t.strategy}`);
      if (t.rawResponse) lines.push(`- **Respuesta del bot**: \`${t.rawResponse}\``);
      lines.push(`- **Acción resultante**: **${t.actionLabel}**`);
      if (t.queueAfter && t.queueAfter.length > 0) {
        lines.push(`- **Cola de acciones pendiente (${t.queueAfter.length})**: ${t.queueAfter.map((q, i) => `${i + 1}) ${q}`).join(' → ')}`);
      }
      if (t.errorReason) lines.push(`- **Causa del error**: ${t.errorReason}`);
      if (t.errorDetail) lines.push(`- **Detalle**: ${t.errorDetail}`);
      lines.push('');
    });
  }

  try {
    fs.mkdirSync(AI_DUELS_DIR, { recursive: true });
    fs.writeFileSync(path.join(AI_DUELS_DIR, `combate_${params.duelId}.md`), lines.join('\n'), 'utf8');
  } catch {
    /* ignore */
  }
}

const ANALYSIS_SYSTEM_PROMPT = [
  'Analiza este log compacto de un duelo de Yu-Gi-Oh! GOAT jugado por la IA heurística (WindBot/Clásico).',
  'Detecta ÚNICAMENTE errores tácticos concretos de la IA que sirvan para mejorar WindBot (ej. atacar boca abajo con ATK<1000, destruir/targetear carta propia sin motivo, activar trampa bajo Jinzo/Royal Decree, desperdiciar removal/buffs, sacrificar un monstruo más fuerte por uno débil, encadenar sobre cadena propia, no defender ataque letal).',
  'NO reportes bugs del motor ni jugadas normales.',
  'Responde en español, máximo 6 viñetas cortas, concretas y accionables indicando turno y carta.',
].join(' ');

function moveProcessedAiLog(duelId: string): void {
  const srcPath = path.join(UNPROCESSED_AI_LOGS_DIR, `duel_${duelId}.txt`);
  const dstPath = path.join(PROCESSED_AI_LOGS_DIR, `duel_${duelId}.txt`);
  try {
    if (!fs.existsSync(srcPath)) return;
    fs.mkdirSync(PROCESSED_AI_LOGS_DIR, { recursive: true });
    try {
      fs.renameSync(srcPath, dstPath);
    } catch {
      fs.copyFileSync(srcPath, dstPath);
      fs.unlinkSync(srcPath);
    }
  } catch {
    /* ignore */
  }
}

export function analyzeDuelLogWithLlmAsync(duelId: string, compactLog: string): void {
  if (!isLlmAnalysisEnabled()) return;
  if (Date.now() < cooldownUntil) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(LM_STUDIO_TIMEOUT_MS, 25_000));
  timer.unref?.();

  void (async () => {
    try {
      const res = await postLmStudioChat(
        {
          model: LM_STUDIO_MODEL,
          system_prompt: ANALYSIS_SYSTEM_PROMPT,
          input: compactLog,
          temperature: 0.2,
        },
        controller.signal
      );
      if (!res.ok) return;
      const data = (await res.json()) as unknown;
      const analysis = extractTextFromLmStudioResponse(data).trim();
      if (!analysis) return;

      fs.mkdirSync(AI_ANALYSIS_DIR, { recursive: true });
      const firstLine = compactLog.split('\n')[0] || duelId;
      const md = `# Análisis IA (${duelId})\n${firstLine}\n\n${analysis}\n`;
      fs.writeFileSync(path.join(AI_ANALYSIS_DIR, `analysis_${duelId}.md`), md, 'utf8');
      fs.appendFileSync(path.join(AI_ANALYSIS_DIR, 'all_analyses.md'), `\n---\n${md}`, 'utf8');
      moveProcessedAiLog(duelId);
    } catch {
      /* analisis en background silencioso: si falla, el log queda en Logs de IA sin procesar */
    } finally {
      clearTimeout(timer);
    }
  })();
}
