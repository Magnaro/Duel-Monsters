import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { LOCATION, POS } from '@yugi/shared';
import { BABEL_CDB_DIR, DATA_DIR, LOGS_DIR, ROOT_DIR } from '../config/paths.js';
import { logError } from '../utils/errorLogger.js';

/**
 * Puente entre nuestro motor (ocgcore via FFI) y WindBot-Ignite (https://github.com/ProjectIgnis/windbot).
 *
 * WindBot es un cliente de red del protocolo de salas de EDOPro. Aqui emulamos, por cada bot, la parte del
 * "host" que necesita: handshake de sala + mensajes de juego (los mismos mensajes crudos que emite ocgcore,
 * filtrados para no revelar informacion oculta) y recogemos la respuesta CTOS_RESPONSE, que tiene exactamente
 * el formato que espera `OCG_DuelSetResponse`.
 *
 * Si WindBot no esta compilado, falla, se cuelga o responde algo invalido, el controlador se desactiva y la
 * sala sigue con el `BotPlayer` clasico (fallback transparente).
 */

// ---------------------------------------------------------------------------------------------------------
// Constantes de protocolo
// ---------------------------------------------------------------------------------------------------------

const STOC = {
  GAME_MSG: 0x01,
  JOIN_GAME: 0x12,
  TYPE_CHANGE: 0x13,
  DUEL_START: 0x15,
  DUEL_END: 0x16,
  HS_PLAYER_ENTER: 0x20,
} as const;

const CTOS = {
  RESPONSE: 0x01,
  UPDATE_DECK: 0x02,
  PLAYER_INFO: 0x10,
  JOIN_GAME: 0x12,
  SURRENDER: 0x14,
  HS_READY: 0x22,
} as const;

const SERVER_HANDSHAKE = 4043399681;
const PROTOCOL_VERSION = 40 | (1 << 8) | (10 << 16);

export const MSG_ID = {
  RETRY: 1,
  HINT: 2,
  WAITING: 3,
  START: 4,
  UPDATE_DATA: 6,
  SHUFFLE_HAND: 33,
  SHUFFLE_EXTRA: 39,
  CONFIRM_DECKTOP: 30,
  CONFIRM_CARDS: 31,
  MOVE: 50,
} as const;

/** Mensajes en los que el motor pide una decision a un jugador (byte 1 = jugador del motor). */
const SELECT_MESSAGES = new Set<number>([
  10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 140, 141, 142, 143,
]);

const QUERY = {
  CODE: 0x01,
  POSITION: 0x02,
  ALIAS: 0x04,
  TYPE: 0x08,
  LEVEL: 0x10,
  RANK: 0x20,
  ATTRIBUTE: 0x40,
  RACE: 0x80,
  ATTACK: 0x100,
  DEFENSE: 0x200,
  BASE_ATTACK: 0x400,
  BASE_DEFENSE: 0x800,
  OVERLAY_CARD: 0x10000,
  COUNTERS: 0x20000,
  OWNER: 0x40000,
  STATUS: 0x80000,
  IS_PUBLIC: 0x100000,
  LSCALE: 0x200000,
  RSCALE: 0x400000,
  LINK: 0x800000,
  END: 0x80000000,
} as const;

/** Flags que pedimos al motor (los que WindBot sabe interpretar + IS_PUBLIC para decidir ocultaciones). */
export const WINDBOT_QUERY_FLAGS =
  QUERY.CODE |
  QUERY.POSITION |
  QUERY.ALIAS |
  QUERY.TYPE |
  QUERY.LEVEL |
  QUERY.RANK |
  QUERY.ATTRIBUTE |
  QUERY.RACE |
  QUERY.ATTACK |
  QUERY.DEFENSE |
  QUERY.BASE_ATTACK |
  QUERY.BASE_DEFENSE |
  QUERY.OVERLAY_CARD |
  QUERY.OWNER |
  QUERY.STATUS |
  QUERY.IS_PUBLIC |
  QUERY.LSCALE |
  QUERY.RSCALE |
  QUERY.LINK;

/** Chunks que WindBot entiende. El resto (COUNTERS, IS_PUBLIC...) se descarta: su parser no los salta bien. */
const WINDBOT_KNOWN_CHUNKS = new Set<number>([
  QUERY.CODE,
  QUERY.POSITION,
  QUERY.ALIAS,
  QUERY.TYPE,
  QUERY.LEVEL,
  QUERY.RANK,
  QUERY.ATTRIBUTE,
  QUERY.RACE,
  QUERY.ATTACK,
  QUERY.DEFENSE,
  QUERY.BASE_ATTACK,
  QUERY.BASE_DEFENSE,
  QUERY.OVERLAY_CARD,
  QUERY.OWNER,
  QUERY.STATUS,
  QUERY.LSCALE,
  QUERY.RSCALE,
  QUERY.LINK,
]);

const MZONE_SLOTS = 7;
const SZONE_SLOTS = 8;
const LOCATION_OVERLAY_FLAG = 0x80;

// ---------------------------------------------------------------------------------------------------------
// Utilidades binarias / re-codificacion de consultas
// ---------------------------------------------------------------------------------------------------------

export function framePacket(type: number, body: Buffer = Buffer.alloc(0)): Buffer {
  const out = Buffer.alloc(2 + 1 + body.length);
  out.writeUInt16LE(1 + body.length, 0);
  out[2] = type;
  body.copy(out, 3);
  return out;
}

function gameMsgPacket(msg: Buffer): Buffer {
  return framePacket(STOC.GAME_MSG, msg);
}

interface QueryChunk {
  flag: number;
  data: Buffer;
}

function parseLocationQueryChunks(buf: Buffer): Array<QueryChunk[] | null> {
  const cards: Array<QueryChunk[] | null> = [];
  if (buf.length < 4) return cards;
  const total = buf.readUInt32LE(0);
  const end = Math.min(buf.length, 4 + total);
  let pos = 4;
  while (pos + 2 <= end) {
    if (buf.readUInt16LE(pos) === 0) {
      cards.push(null);
      pos += 2;
      continue;
    }
    const chunks: QueryChunk[] = [];
    while (pos + 6 <= end) {
      const len = buf.readUInt16LE(pos);
      pos += 2;
      if (len < 4 || pos + len > end) {
        pos = end;
        break;
      }
      const flag = buf.readUInt32LE(pos);
      const data = buf.subarray(pos + 4, pos + len);
      pos += len;
      if (flag === QUERY.END) break;
      chunks.push({ flag, data });
    }
    cards.push(chunks);
  }
  return cards;
}

function chunkU32(chunks: QueryChunk[], flag: number): number {
  const c = chunks.find((x) => x.flag === flag);
  return c && c.data.length >= 4 ? c.data.readUInt32LE(0) : 0;
}

function u32Chunk(flag: number, value: number): QueryChunk {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(value >>> 0, 0);
  return { flag, data };
}

function isCardHiddenFromBot(chunks: QueryChunk[], location: number, ownedByBot: boolean): boolean {
  if (ownedByBot) return false;
  const position = chunkU32(chunks, QUERY.POSITION);
  const isPublic = (chunks.find((c) => c.flag === QUERY.IS_PUBLIC)?.data[0] ?? 0) !== 0;
  const faceUp = (position & POS.FACEUP) !== 0;
  switch (location) {
    case LOCATION.HAND:
      return !isPublic;
    case LOCATION.MZONE:
    case LOCATION.SZONE:
    case LOCATION.REMOVED:
      return !faceUp;
    case LOCATION.GRAVE:
      return false;
    case LOCATION.EXTRA:
      return !faceUp;
    default:
      return true; // DECK u otros
  }
}

/**
 * Convierte la salida de `OCG_DuelQueryLocation` al formato que lee `ClientCard.Update` de WindBot:
 *  - descarta chunks desconocidos para WindBot,
 *  - oculta (code = 0) las cartas que el rival no deberia ver,
 *  - normaliza el numero de ranuras de MZONE (7) / SZONE (8).
 */
export function reencodeLocationQuery(
  raw: Buffer,
  opts: { location: number; ownedByBot: boolean }
): Buffer {
  const cards = parseLocationQueryChunks(raw);
  if (opts.location === LOCATION.MZONE) {
    while (cards.length < MZONE_SLOTS) cards.push(null);
    cards.length = MZONE_SLOTS;
  } else if (opts.location === LOCATION.SZONE) {
    while (cards.length < SZONE_SLOTS) cards.push(null);
    cards.length = SZONE_SLOTS;
  }

  const parts: Buffer[] = [];
  for (const card of cards) {
    if (card === null) {
      parts.push(Buffer.alloc(2));
      continue;
    }
    let chunks = card;
    if (isCardHiddenFromBot(card, opts.location, opts.ownedByBot)) {
      chunks = [
        u32Chunk(QUERY.CODE, 0),
        u32Chunk(QUERY.POSITION, chunkU32(card, QUERY.POSITION)),
        ...card.filter((c) => c.flag === QUERY.OWNER),
      ];
    }
    for (const c of chunks) {
      if (!WINDBOT_KNOWN_CHUNKS.has(c.flag)) continue;
      const head = Buffer.alloc(6);
      head.writeUInt16LE(4 + c.data.length, 0);
      head.writeUInt32LE(c.flag >>> 0, 2);
      parts.push(head, c.data);
    }
    const endChunk = Buffer.alloc(6);
    endChunk.writeUInt16LE(4, 0);
    endChunk.writeUInt32LE(QUERY.END >>> 0, 2);
    parts.push(endChunk);
  }
  const payload = Buffer.concat(parts);
  const out = Buffer.alloc(4 + payload.length);
  out.writeUInt32LE(payload.length, 0);
  payload.copy(out, 4);
  return out;
}

/** MSG_MOVE: oculta el codigo al jugador que no ve la carta en su nueva posicion (misma regla que el host de EDOPro). */
export function filterMoveForBot(msg: Buffer, botEngine: number): Buffer {
  // [id][u32 code][u8 con][u8 loc][u32 seq][u32 pos][u8 con][u8 loc][u32 seq][u32 pos][u32 reason]
  if (msg.length < 1 + 4 + 10 + 10 + 4) return msg;
  const destCon = msg[1 + 4 + 10];
  const destLoc = msg[1 + 4 + 10 + 1];
  const destPos = msg.readUInt32LE(1 + 4 + 10 + 6);
  if (destCon === botEngine) return msg;
  const hidden =
    (destLoc & (LOCATION.GRAVE | LOCATION_OVERLAY_FLAG)) === 0 &&
    ((destLoc & (LOCATION.DECK | LOCATION.HAND)) !== 0 || (destPos & POS.FACEDOWN) !== 0);
  if (!hidden) return msg;
  const copy = Buffer.from(msg);
  copy.writeUInt32LE(0, 1);
  return copy;
}

/** MSG_SHUFFLE_HAND / MSG_SHUFFLE_EXTRA: el rival no debe conocer los codigos. */
export function filterShuffleForBot(msg: Buffer, botEngine: number): Buffer {
  if (msg.length < 6 || msg[1] === botEngine) return msg;
  const copy = Buffer.from(msg);
  const count = copy.readUInt32LE(2);
  for (let i = 0; i < count && 6 + i * 4 + 4 <= copy.length; i++) {
    copy.writeUInt32LE(0, 6 + i * 4);
  }
  return copy;
}

/** Decide si un MSG_HINT se entrega al bot (reglas del host de YGOPro/EDOPro). */
export function shouldDeliverHintToBot(msg: Buffer, botEngine: number): boolean {
  if (msg.length < 3) return true;
  const type = msg[1];
  const player = msg[2];
  switch (type) {
    case 1:
    case 2:
    case 3:
    case 5:
    case 11:
      return player === botEngine;
    case 4:
    case 6:
    case 7:
    case 8:
    case 9:
      return player !== botEngine;
    default:
      return true;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Localizacion del ejecutable / bases de datos
// ---------------------------------------------------------------------------------------------------------

export const WINDBOT_SOURCE_DIR = process.env.WINDBOT_SOURCE_DIR || path.join(ROOT_DIR, 'windbot');
export const WINDBOT_BIN_DIR = process.env.WINDBOT_BIN_DIR || path.join(WINDBOT_SOURCE_DIR, 'out', 'bin');
export const WINDBOT_DLL = path.join(WINDBOT_BIN_DIR, 'WindBot.dll');
const WINDBOT_WORK_DIR = path.join(DATA_DIR, 'windbot');
const WINDBOT_LOG_PATH = path.join(LOGS_DIR, 'windbot.log');

const START_TIMEOUT_MS = 25_000;
const RESPONSE_TIMEOUT_MS = 8_000;
const MAX_CONSECUTIVE_FAILURES = 2;

let availabilityCache: boolean | null = null;

export function isWindbotAvailable(): boolean {
  if (process.env.WINDBOT_DISABLED === '1') return false;
  if (availabilityCache === null) {
    availabilityCache = fs.existsSync(WINDBOT_DLL) && fs.existsSync(path.join(WINDBOT_SOURCE_DIR, 'Dialogs'));
    if (!availabilityCache) {
      console.warn(
        `[WindBot] No disponible (falta ${WINDBOT_DLL}). Ejecuta "npm run build:windbot". Se usara el bot clasico.`
      );
    }
  }
  return availabilityCache;
}

export function resetWindbotAvailabilityCache(): void {
  availabilityCache = null;
}

function listCdbFiles(): string[] {
  const files = fs.readdirSync(BABEL_CDB_DIR).filter((f) => f.endsWith('.cdb'));
  // Mismo criterio que cardDatabase: cards.cdb primero; el resto despues (los posteriores pisan a los anteriores).
  files.sort((a, b) => {
    if (a === 'cards.cdb') return -1;
    if (b === 'cards.cdb') return 1;
    return a.localeCompare(b);
  });
  return files.map((f) => path.join(BABEL_CDB_DIR, f));
}

function writeYdk(filePath: string, deck: { main: number[]; extra: number[] }): void {
  const lines = ['#created by Yugi Duel Arena', '#main', ...deck.main.map(String), '#extra', ...deck.extra.map(String), '!side'];
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

const WINDBOT_LOG_MAX_BYTES = 4 * 1024 * 1024;

function appendWindbotLog(line: string): void {
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    if (fs.existsSync(WINDBOT_LOG_PATH) && fs.statSync(WINDBOT_LOG_PATH).size > WINDBOT_LOG_MAX_BYTES) {
      const rotated = `${WINDBOT_LOG_PATH}.old`;
      try {
        fs.rmSync(rotated, { force: true });
        fs.renameSync(WINDBOT_LOG_PATH, rotated);
      } catch {
        /* ignore */
      }
    }
    fs.appendFileSync(WINDBOT_LOG_PATH, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // ignorar errores de log
  }
}

// ---------------------------------------------------------------------------------------------------------
// Controlador
// ---------------------------------------------------------------------------------------------------------

/** Lo minimo que el controlador necesita del duelo (lo implementa AuthoritativeDuelInstance). */
export interface WindbotDuelAccess {
  drainRawMessages(): Buffer[];
  queryLocationRaw(engineTeam: 0 | 1, location: number, flags: number): Buffer;
  queryCountRaw(engineTeam: 0 | 1, location: number): number;
}

export interface WindbotControllerOptions {
  /** Indice del jugador en el motor (0 = primero en jugar, 1 = segundo). */
  engineIndex: 0 | 1;
  nickname: string;
  opponentNickname: string;
  deck: { main: number[]; extra: number[] };
  duelFlags: bigint;
  startingLP: number;
  startingDrawCount: number;
  drawCountPerTurn: number;
  /** Nombre del executor de WindBot (por defecto el generico "Goat"). */
  executor?: string;
  /** Identificador para nombrar ficheros temporales y logs. */
  label: string;
  onDisabled?: (reason: string) => void;
}

export class WindbotController {
  private child: ChildProcess | null = null;
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private rx: Buffer = Buffer.alloc(0);
  private deckFile: string;

  private readonly responseQueue: Buffer[] = [];
  private responseWaiter: ((resp: Buffer | null) => void) | null = null;

  private ready = false;
  private readyResolve: ((ok: boolean) => void) | null = null;
  private duelStartedOnBot = false;
  private consecutiveFailures = 0;
  private disposed = false;

  public disabled = false;
  public disabledReason = '';
  public readonly startPromise: Promise<boolean>;
  public decisions = 0;
  public failures = 0;

  constructor(private readonly opts: WindbotControllerOptions) {
    this.deckFile = path.join(WINDBOT_WORK_DIR, 'decks', `${opts.label}.ydk`);
    this.startPromise = this.start().catch((err) => {
      this.disable(`start-error: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    });
  }

  // ----------------------------- ciclo de vida -----------------------------

  private async start(): Promise<boolean> {
    writeYdk(this.deckFile, this.opts.deck);

    this.server = net.createServer((socket) => this.onSocket(socket));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (this.server.address() as net.AddressInfo).port;

    const dbPaths = Buffer.from(JSON.stringify(listCdbFiles()), 'utf8').toString('base64');
    const args = [
      WINDBOT_DLL,
      `Name=${this.opts.nickname.replace(/[=\r\n]/g, '_') || 'WindBot'}`,
      `Deck=${this.opts.executor ?? 'Goat'}`,
      `DeckFile=${this.deckFile}`,
      `Host=127.0.0.1`,
      `Port=${port}`,
      `AssetPath=${WINDBOT_SOURCE_DIR}`,
      `DbPaths=${dbPaths}`,
      `AliasMatching=true`,
      `Chat=false`,
      `Debug=true`,
    ];

    const readyPromise = new Promise<boolean>((resolve) => {
      this.readyResolve = resolve;
    });

    const child = spawn('dotnet', args, {
      cwd: WINDBOT_SOURCE_DIR,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DOTNET_ROLL_FORWARD: 'LatestMajor', DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
    });
    this.child = child;

    const onLine = (stream: string) => (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        appendWindbotLog(`[${this.opts.label}/${stream}] ${line}`);
        if (/\b(exception|error)\b/i.test(line)) {
          console.warn(`[WindBot:${this.opts.label}] ${line}`);
        }
      }
    };
    child.stdout?.on('data', onLine('out'));
    child.stderr?.on('data', onLine('err'));
    child.on('error', (err) => {
      this.disable(`spawn-error: ${err.message}`);
      this.readyResolve?.(false);
    });
    child.on('exit', (code) => {
      this.child = null;
      if (!this.disposed) {
        this.disable(`process-exit(${code})`);
      }
      this.readyResolve?.(false);
    });

    const timer = setTimeout(() => this.readyResolve?.(false), START_TIMEOUT_MS);
    timer.unref?.();
    const ok = await readyPromise;
    clearTimeout(timer);
    if (!ok && !this.disabled && !this.disposed) this.disable('handshake-timeout');
    return ok && !this.disabled && !this.disposed;
  }

  private disable(reason: string): void {
    if (this.disabled) return;
    this.disabled = true;
    this.disabledReason = reason;
    appendWindbotLog(`[${this.opts.label}] DESACTIVADO: ${reason}`);
    console.warn(`[WindBot:${this.opts.label}] desactivado (${reason}); se usa el bot clasico.`);
    this.responseWaiter?.(null);
    this.responseWaiter = null;
    this.killProcess();
    try {
      this.opts.onDisabled?.(reason);
    } catch (err) {
      logError('windbot-on-disabled', err);
    }
  }

  private killProcess(): void {
    try {
      this.socket?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.server?.close();
    } catch {
      /* ignore */
    }
    const child = this.child;
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.readyResolve?.(false);
    this.readyResolve = null;
    try {
      if (this.socket && !this.socket.destroyed) {
        this.socket.write(framePacket(STOC.DUEL_END));
      }
    } catch {
      /* ignore */
    }
    this.responseWaiter?.(null);
    this.responseWaiter = null;
    this.killProcess();
    try {
      fs.rmSync(this.deckFile, { force: true });
    } catch {
      /* ignore */
    }
  }

  // ----------------------------- red -----------------------------

  private onSocket(socket: net.Socket): void {
    if (this.socket) {
      socket.destroy();
      return;
    }
    this.socket = socket;
    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', () => undefined);
    socket.on('close', () => {
      if (!this.disposed) this.disable('socket-closed');
      this.readyResolve?.(false);
    });
  }

  private onData(chunk: Buffer): void {
    this.rx = this.rx.length === 0 ? chunk : Buffer.concat([this.rx, chunk]);
    while (this.rx.length >= 2) {
      const len = this.rx.readUInt16LE(0);
      if (this.rx.length < 2 + len) break;
      const payload = this.rx.subarray(2, 2 + len);
      this.rx = this.rx.subarray(2 + len);
      if (payload.length === 0) continue;
      this.onPacket(payload[0], payload.subarray(1));
    }
  }

  private onPacket(type: number, body: Buffer): void {
    switch (type) {
      case CTOS.JOIN_GAME:
        this.sendHandshake();
        break;
      case CTOS.HS_READY:
        this.ready = true;
        this.readyResolve?.(true);
        break;
      case CTOS.RESPONSE: {
        const resp = Buffer.from(body);
        if (this.responseWaiter) {
          const waiter = this.responseWaiter;
          this.responseWaiter = null;
          waiter(resp);
        } else {
          this.responseQueue.push(resp);
        }
        break;
      }
      case CTOS.SURRENDER:
        logError('windbot-surrender-blocked', new Error('Ignored CTOS.SURRENDER packet from WindBot'), {
          label: this.opts.label,
        });
        break;
      default:
        break; // PLAYER_INFO, UPDATE_DECK, CHAT, TIME_CONFIRM...
    }
  }

  private send(packet: Buffer): void {
    if (this.socket && !this.socket.destroyed) this.socket.write(packet);
  }

  private sendHandshake(): void {
    const o = this.opts;
    const join = Buffer.alloc(56);
    join[6] = 5; // duel rule
    join[7] = 1; // no deck check
    join.writeUInt32LE(o.startingLP >>> 0, 12);
    join[16] = o.startingDrawCount;
    join[17] = o.drawCountPerTurn;
    join.writeUInt16LE(180, 18);
    join.writeUInt32LE(SERVER_HANDSHAKE, 24);
    join.writeUInt32LE(PROTOCOL_VERSION >>> 0, 28);
    join.writeInt32LE(1, 32);
    join.writeInt32LE(1, 36);
    join.writeInt32LE(1, 40);
    join.writeInt32LE(Number(BigInt.asIntN(32, o.duelFlags)), 44);
    this.send(framePacket(STOC.JOIN_GAME, join));
    this.send(framePacket(STOC.TYPE_CHANGE, Buffer.from([o.engineIndex])));

    const names: [string, string] =
      o.engineIndex === 0 ? [o.nickname, o.opponentNickname] : [o.opponentNickname, o.nickname];
    names.forEach((name, pos) => {
      const body = Buffer.alloc(42);
      body.write(name.slice(0, 19), 0, 'utf16le');
      body[40] = pos;
      this.send(framePacket(STOC.HS_PLAYER_ENTER, body));
    });
  }

  // ----------------------------- decisiones -----------------------------

  private waitForResponse(timeoutMs: number): Promise<Buffer | null> {
    if (this.responseQueue.length > 0) return Promise.resolve(this.responseQueue.shift()!);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.responseWaiter === waiter) this.responseWaiter = null;
        resolve(null);
      }, timeoutMs);
      const waiter = (resp: Buffer | null) => {
        clearTimeout(timer);
        resolve(resp);
      };
      this.responseWaiter = waiter;
    });
  }

  private recordFailure(reason: string): null {
    this.failures += 1;
    this.consecutiveFailures += 1;
    appendWindbotLog(`[${this.opts.label}] fallo #${this.failures}: ${reason}`);
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.disable(`demasiados fallos (${reason})`);
    }
    return null;
  }

  /**
   * Devuelve la respuesta cruda para el SELECT_* pendiente del bot, o `null` si hay que usar el bot clasico.
   */
  async chooseResponse(duel: WindbotDuelAccess): Promise<Buffer | null> {
    if (this.disabled) return null;
    const started = await this.startPromise;
    if (!started || this.disabled) return null;

    const msgs = duel.drainRawMessages();
    if (msgs.length === 0) return this.recordFailure('sin-mensajes');

    // La respuesta anterior fue rechazada por el motor (MSG_RETRY): ese prompt lo resuelve el bot clasico.
    if (msgs.some((m) => m[0] === MSG_ID.RETRY)) {
      this.recordFailure('respuesta-rechazada-por-motor');
      return null;
    }

    let packets: Buffer[];
    try {
      packets = this.buildPackets(msgs, duel);
    } catch (err) {
      logError('windbot-build-packets', err, { label: this.opts.label });
      return this.recordFailure('error-construyendo-mensajes');
    }
    if (!packets.some((p) => p[2] === STOC.GAME_MSG && SELECT_MESSAGES.has(p[3]))) {
      return this.recordFailure('sin-seleccion-pendiente');
    }

    const selectPkt = [...packets].reverse().find((p) => p[2] === STOC.GAME_MSG && SELECT_MESSAGES.has(p[3]));
    const selectMsgId = selectPkt ? selectPkt[3] : 0;
    const t0 = Date.now();

    this.responseQueue.length = 0;
    for (const p of packets) this.send(p);

    const resp = await this.waitForResponse(RESPONSE_TIMEOUT_MS);
    if (!resp || resp.length === 0) return this.recordFailure(`timeout(msg=${selectMsgId})`);
    this.consecutiveFailures = 0;
    this.decisions += 1;
    appendWindbotLog(
      `[${this.opts.label}] decision #${this.decisions} msg=${selectMsgId} msgsInBatch=${msgs.length} dt=${Date.now() - t0}ms resp=0x${resp.toString('hex')}`
    );
    return resp;
  }

  // ----------------------------- transformacion de mensajes -----------------------------

  private refreshPackets(duel: WindbotDuelAccess): Buffer[] {
    const bot = this.opts.engineIndex;
    const out: Buffer[] = [];
    const locations = [LOCATION.MZONE, LOCATION.SZONE, LOCATION.HAND, LOCATION.GRAVE];
    for (const team of [bot, (1 - bot) as 0 | 1] as const) {
      for (const loc of locations) {
        const raw = duel.queryLocationRaw(team, loc, WINDBOT_QUERY_FLAGS);
        if (raw.length < 4) continue;
        const re = reencodeLocationQuery(raw, { location: loc, ownedByBot: team === bot });
        out.push(gameMsgPacket(Buffer.concat([Buffer.from([MSG_ID.UPDATE_DATA, team, loc]), re])));
      }
    }
    return out;
  }

  private buildStartMessage(msg: Buffer, duel: WindbotDuelAccess): Buffer {
    // [id][u8 type][u32 lp0][u32 lp1][u16 deck0][u16 extra0][u16 deck1][u16 extra1]
    const out = Buffer.alloc(1 + 1 + 4 + 4 + 8);
    out[0] = MSG_ID.START;
    out[1] = this.opts.engineIndex;
    if (msg.length >= 10) {
      msg.copy(out, 2, 2, 10);
    } else {
      out.writeUInt32LE(this.opts.startingLP, 2);
      out.writeUInt32LE(this.opts.startingLP, 6);
    }
    if (msg.length >= 18) {
      msg.copy(out, 10, 10, 18);
    } else {
      for (const team of [0, 1] as const) {
        const deck = duel.queryCountRaw(team, LOCATION.DECK) + duel.queryCountRaw(team, LOCATION.HAND);
        const extra = duel.queryCountRaw(team, LOCATION.EXTRA);
        out.writeUInt16LE(deck, 10 + team * 4);
        out.writeUInt16LE(extra, 12 + team * 4);
      }
    }
    return out;
  }

  private buildPackets(msgs: Buffer[], duel: WindbotDuelAccess): Buffer[] {
    const bot = this.opts.engineIndex;
    const out: Buffer[] = [];

    if (!this.duelStartedOnBot) {
      this.duelStartedOnBot = true;
      out.push(framePacket(STOC.DUEL_START));
      const realStart = msgs.find((m) => m[0] === MSG_ID.START);
      out.push(gameMsgPacket(this.buildStartMessage(realStart ?? Buffer.alloc(0), duel)));
      // Extra Deck propio (WindBot necesita conocer los codigos).
      const rawExtra = duel.queryLocationRaw(bot, LOCATION.EXTRA, WINDBOT_QUERY_FLAGS);
      if (rawExtra.length >= 4) {
        const re = reencodeLocationQuery(rawExtra, { location: LOCATION.EXTRA, ownedByBot: true });
        out.push(gameMsgPacket(Buffer.concat([Buffer.from([MSG_ID.UPDATE_DATA, bot, LOCATION.EXTRA]), re])));
      }
    }

    let lastSelect = -1;
    for (let i = 0; i < msgs.length; i++) {
      if (SELECT_MESSAGES.has(msgs[i][0])) lastSelect = i;
    }

    for (let i = 0; i < msgs.length; i++) {
      const msg = msgs[i];
      const id = msg[0];

      if (SELECT_MESSAGES.has(id)) {
        // Solo la ultima seleccion (la realmente pendiente) y solo si es del bot.
        if (i !== lastSelect || msg[1] !== bot) continue;
        out.push(...this.refreshPackets(duel));
        out.push(gameMsgPacket(msg));
        continue;
      }

      switch (id) {
        case MSG_ID.WAITING:
        case MSG_ID.START:
          break;
        case MSG_ID.MOVE:
          out.push(gameMsgPacket(filterMoveForBot(msg, bot)));
          break;
        case MSG_ID.SHUFFLE_HAND:
        case MSG_ID.SHUFFLE_EXTRA:
          out.push(gameMsgPacket(filterShuffleForBot(msg, bot)));
          break;
        case MSG_ID.HINT:
          if (shouldDeliverHintToBot(msg, bot)) out.push(gameMsgPacket(msg));
          break;
        case MSG_ID.CONFIRM_CARDS:
        case MSG_ID.CONFIRM_DECKTOP: {
          // [id][u8 player][u32 count][{u32 code,u8 con,u8 loc,u32 seq}...] : lo mostrado "a" otro jugador desde el mazo es privado.
          const shownTo = msg[1];
          const firstLoc = msg.length > 10 ? msg[1 + 1 + 4 + 4 + 1] : 0;
          if (shownTo !== bot && (id === MSG_ID.CONFIRM_DECKTOP || firstLoc === LOCATION.DECK)) break;
          out.push(gameMsgPacket(msg));
          break;
        }
        default:
          out.push(gameMsgPacket(msg));
          break;
      }
    }
    return out;
  }
}
