import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import koffi from 'koffi';
import { CARD_SCRIPTS_DIR, NATIVE_DIR } from '../config/paths.js';
import { cardDatabase } from '../cards/cardDatabase.js';
import { logError } from '../utils/errorLogger.js';

// C struct definitions matching ygopro-core/ocgapi_types.h
const OCG_CardDataStruct = koffi.struct('OCG_CardData', {
  code: 'uint32',
  alias: 'uint32',
  setcodes: 'uint16 *',
  type: 'uint32',
  level: 'uint32',
  attribute: 'uint32',
  race: 'uint64',
  attack: 'int32',
  defense: 'int32',
  lscale: 'uint32',
  rscale: 'uint32',
  link_marker: 'uint32',
});

const OCG_PlayerStruct = koffi.struct('OCG_Player', {
  startingLP: 'uint32',
  startingDrawCount: 'uint32',
  drawCountPerTurn: 'uint32',
});

const OCG_DataReaderProto = koffi.proto('void OCG_DataReader(void *payload, uint32 code, void *data)');
const OCG_DataReaderDoneProto = koffi.proto('void OCG_DataReaderDone(void *payload, OCG_CardData *data)');
const OCG_ScriptReaderProto = koffi.proto('int OCG_ScriptReader(void *payload, void *duel, const char *name)');
const OCG_LogHandlerProto = koffi.proto('void OCG_LogHandler(void *payload, const char *str, int type)');

const OCG_DuelOptionsStruct = koffi.struct('OCG_DuelOptions', {
  seed: koffi.array('uint64', 4),
  flags: 'uint64',
  team1: OCG_PlayerStruct,
  team2: OCG_PlayerStruct,
  cardReader: koffi.pointer(OCG_DataReaderProto),
  payload1: 'void *',
  scriptReader: koffi.pointer(OCG_ScriptReaderProto),
  payload2: 'void *',
  logHandler: koffi.pointer(OCG_LogHandlerProto),
  payload3: 'void *',
  cardReaderDone: koffi.pointer(OCG_DataReaderDoneProto),
  payload4: 'void *',
  enableUnsafeLibraries: 'uint8',
});

const OCG_NewCardInfoStruct = koffi.struct('OCG_NewCardInfo', {
  team: 'uint8',
  duelist: 'uint8',
  code: 'uint32',
  con: 'uint8',
  loc: 'uint32',
  seq: 'uint32',
  pos: 'uint32',
});

const OCG_QueryInfoStruct = koffi.struct('OCG_QueryInfo', {
  flags: 'uint32',
  con: 'uint8',
  loc: 'uint32',
  seq: 'uint32',
  overlay_seq: 'uint32',
});

export const OCG_DUEL_STATUS = {
  END: 0,
  AWAITING: 1,
  CONTINUE: 2,
} as const;

export const QUERY_FLAGS = {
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

export const DEFAULT_CARD_QUERY_FLAGS =
  QUERY_FLAGS.CODE |
  QUERY_FLAGS.POSITION |
  QUERY_FLAGS.ALIAS |
  QUERY_FLAGS.TYPE |
  QUERY_FLAGS.LEVEL |
  QUERY_FLAGS.RANK |
  QUERY_FLAGS.ATTRIBUTE |
  QUERY_FLAGS.RACE |
  QUERY_FLAGS.ATTACK |
  QUERY_FLAGS.DEFENSE |
  QUERY_FLAGS.BASE_ATTACK |
  QUERY_FLAGS.BASE_DEFENSE |
  QUERY_FLAGS.OVERLAY_CARD |
  QUERY_FLAGS.COUNTERS |
  QUERY_FLAGS.STATUS |
  QUERY_FLAGS.IS_PUBLIC |
  QUERY_FLAGS.LSCALE |
  QUERY_FLAGS.RSCALE |
  QUERY_FLAGS.LINK;

class OcgCoreLibrary {
  private initialized = false;
  private scriptPaths = new Map<string, string>();
  private scriptCache = new Map<string, Buffer>();

  // Native bound functions
  private fnGetVersion!: (major: [number], minor: [number]) => void;
  private fnCreateDuel!: (outDuel: [unknown], options: Record<string, unknown>) => number;
  private fnDestroyDuel!: (duel: unknown) => void;
  private fnDuelNewCard!: (duel: unknown, info: Record<string, unknown>) => void;
  private fnStartDuel!: (duel: unknown) => void;
  private fnDuelProcess!: (duel: unknown) => number;
  private fnDuelGetMessage!: (duel: unknown, length: [number]) => unknown;
  private fnDuelSetResponse!: (duel: unknown, buffer: Buffer, length: number) => void;
  private fnLoadScript!: (duel: unknown, buffer: Buffer, length: number, name: string) => number;
  private fnDuelQueryCount!: (duel: unknown, team: number, loc: number) => number;
  private fnDuelQuery!: (duel: unknown, length: [number], info: Record<string, unknown>) => unknown;
  private fnDuelQueryLocation!: (duel: unknown, length: [number], info: Record<string, unknown>) => unknown;
  private fnDuelQueryField!: (duel: unknown, length: [number]) => unknown;

  // Persistent registered C callbacks + reusable setcode buffer (copied synchronously inside duel::read_card)
  private setcodeScratch = new Uint16Array(16);
  private setcodePtr!: unknown;
  private cbDataReader!: unknown;
  private cbDataReaderDone!: unknown;
  private cbScriptReader!: unknown;
  private cbLogHandler!: unknown;

  init(): void {
    if (this.initialized) return;
    cardDatabase.init();
    this.indexScripts(CARD_SCRIPTS_DIR);

    const libFile =
      process.platform === 'win32'
        ? 'ocgcore.dll'
        : process.platform === 'darwin'
          ? 'libocgcore.dylib'
          : 'libocgcore.so';
    const libPath = path.join(NATIVE_DIR, libFile);
    if (!fs.existsSync(libPath)) {
      throw new Error(`Native ocgcore library not found at ${libPath}. Run "npm run build:core" first.`);
    }

    const lib = koffi.load(libPath);
    this.fnGetVersion = lib.func('void OCG_GetVersion(_Out_ int *major, _Out_ int *minor)');
    this.fnCreateDuel = lib.func('int OCG_CreateDuel(_Out_ void **out_duel, const OCG_DuelOptions *options)');
    this.fnDestroyDuel = lib.func('void OCG_DestroyDuel(void *duel)');
    this.fnDuelNewCard = lib.func('void OCG_DuelNewCard(void *duel, const OCG_NewCardInfo *info)');
    this.fnStartDuel = lib.func('void OCG_StartDuel(void *duel)');
    this.fnDuelProcess = lib.func('int OCG_DuelProcess(void *duel)');
    this.fnDuelGetMessage = lib.func('void *OCG_DuelGetMessage(void *duel, _Out_ uint32 *length)');
    this.fnDuelSetResponse = lib.func('void OCG_DuelSetResponse(void *duel, const void *buffer, uint32 length)');
    this.fnLoadScript = lib.func('int OCG_LoadScript(void *duel, const void *buffer, uint32 length, const char *name)');
    this.fnDuelQueryCount = lib.func('uint32 OCG_DuelQueryCount(void *duel, uint8 team, uint32 loc)');
    this.fnDuelQuery = lib.func('void *OCG_DuelQuery(void *duel, _Out_ uint32 *length, const OCG_QueryInfo *info)');
    this.fnDuelQueryLocation = lib.func(
      'void *OCG_DuelQueryLocation(void *duel, _Out_ uint32 *length, const OCG_QueryInfo *info)'
    );
    this.fnDuelQueryField = lib.func('void *OCG_DuelQueryField(void *duel, _Out_ uint32 *length)');

    // Allocate persistent native uint16 array for setcodes
    this.setcodePtr = koffi.alloc('uint16', 16);

    this.cbDataReader = koffi.register((_payload: unknown, code: number, dataPtr: unknown) => {
      const card = cardDatabase.getCard(code);
      this.setcodeScratch.fill(0);
      if (!card) {
        koffi.encode(this.setcodePtr, koffi.array('uint16', 16), this.setcodeScratch);
        koffi.encode(dataPtr, OCG_CardDataStruct, {
          code,
          alias: 0,
          setcodes: this.setcodePtr,
          type: 0,
          level: 0,
          attribute: 0,
          race: 0n,
          attack: 0,
          defense: 0,
          lscale: 0,
          rscale: 0,
          link_marker: 0,
        });
        return;
      }

      for (let i = 0; i < card.setcodes.length && i < 15; i++) {
        this.setcodeScratch[i] = card.setcodes[i];
      }
      this.setcodeScratch[Math.min(card.setcodes.length, 15)] = 0;
      koffi.encode(this.setcodePtr, koffi.array('uint16', 16), this.setcodeScratch);

      koffi.encode(dataPtr, OCG_CardDataStruct, {
        code: card.id,
        alias: card.alias,
        setcodes: this.setcodePtr,
        type: card.type,
        level: card.level,
        attribute: card.attribute,
        race: card.race,
        attack: card.atk,
        defense: card.def,
        lscale: card.lscale,
        rscale: card.rscale,
        link_marker: card.linkMarker,
      });
    }, koffi.pointer(OCG_DataReaderProto));

    this.cbDataReaderDone = koffi.register((_payload: unknown, _data: unknown) => {
      // No-op: setcodePtr is reused synchronously per read_card
    }, koffi.pointer(OCG_DataReaderDoneProto));

    this.cbScriptReader = koffi.register((_payload: unknown, duelPtr: unknown, name: string) => {
      return this.loadScriptByName(duelPtr, name) ? 1 : 0;
    }, koffi.pointer(OCG_ScriptReaderProto));

    this.cbLogHandler = koffi.register((_payload: unknown, str: string, type: number) => {
      if (type === 0) {
        logError('ocgcore-lua', str);
      }
    }, koffi.pointer(OCG_LogHandlerProto));

    const major: [number] = [0];
    const minor: [number] = [0];
    this.fnGetVersion(major, minor);
    console.log(`[OcgCoreLibrary] Loaded ocgcore v${major[0]}.${minor[0]} (${this.scriptPaths.size} Lua scripts indexed)`);
    this.initialized = true;
  }

  private indexScripts(rootScriptsDir: string): void {
    // Priority order: root base scripts, official, goat, pre-errata, unofficial, rush, skill, pre-release
    const subdirs = ['', 'official', 'goat', 'pre-errata', 'unofficial', 'rush', 'skill', 'pre-release'];
    for (const sub of subdirs) {
      const dir = sub ? path.join(rootScriptsDir, sub) : rootScriptsDir;
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.lua')) {
          if (!this.scriptPaths.has(entry.name)) {
            this.scriptPaths.set(entry.name, path.join(dir, entry.name));
          }
        }
      }
    }
  }

  loadScriptByName(duelPtr: unknown, scriptName: string): boolean {
    const base = path.basename(scriptName);
    let buf = this.scriptCache.get(base);
    if (!buf) {
      const fullPath = this.scriptPaths.get(base);
      if (!fullPath || !fs.existsSync(fullPath)) {
        return false;
      }
      buf = fs.readFileSync(fullPath);
      // Cache frequently loaded base/procedure scripts in RAM
      if (!base.startsWith('c') || this.scriptCache.size < 2000) {
        this.scriptCache.set(base, buf);
      }
    }
    const ok = this.fnLoadScript(duelPtr, buf, buf.length, base);
    return ok > 0;
  }

  createDuel(params: {
    flags: bigint;
    team1: { startingLP: number; startingDrawCount: number; drawCountPerTurn: number };
    team2: { startingLP: number; startingDrawCount: number; drawCountPerTurn: number };
    seed?: [bigint, bigint, bigint, bigint];
  }): OcgDuelHandle {
    this.init();
    const randBuf = crypto.randomBytes(32);
    const seed: [bigint, bigint, bigint, bigint] = params.seed ?? [
      randBuf.readBigUInt64LE(0) || 1n,
      randBuf.readBigUInt64LE(8) || 2n,
      randBuf.readBigUInt64LE(16) || 3n,
      randBuf.readBigUInt64LE(24) || 4n,
    ];

    const outDuel: [unknown] = [null];
    const status = this.fnCreateDuel(outDuel, {
      seed,
      flags: params.flags,
      team1: params.team1,
      team2: params.team2,
      cardReader: this.cbDataReader,
      payload1: null,
      scriptReader: this.cbScriptReader,
      payload2: null,
      logHandler: this.cbLogHandler,
      payload3: null,
      cardReaderDone: this.cbDataReaderDone,
      payload4: null,
      enableUnsafeLibraries: 0,
    });

    if (status !== 0 || !outDuel[0]) {
      throw new Error(`OCG_CreateDuel failed with status code ${status}`);
    }

    const duelPtr = outDuel[0];
    // Load mandatory ProjectIgnis global libraries
    this.loadScriptByName(duelPtr, 'constant.lua');
    this.loadScriptByName(duelPtr, 'utility.lua');

    return new OcgDuelHandle(this, duelPtr);
  }

  destroyRaw(duelPtr: unknown): void {
    this.fnDestroyDuel(duelPtr);
  }

  addCardRaw(
    duelPtr: unknown,
    info: { team: number; duelist: number; code: number; con: number; loc: number; seq: number; pos: number }
  ): void {
    this.fnDuelNewCard(duelPtr, info);
  }

  startRaw(duelPtr: unknown): void {
    this.fnStartDuel(duelPtr);
  }

  processRaw(duelPtr: unknown): number {
    return this.fnDuelProcess(duelPtr);
  }

  getMessagesRaw(duelPtr: unknown): Buffer {
    const len: [number] = [0];
    const ptr = this.fnDuelGetMessage(duelPtr, len);
    if (!ptr || len[0] === 0) return Buffer.alloc(0);
    const arr = koffi.decode(ptr, koffi.array('uint8', len[0])) as Uint8Array;
    return Buffer.from(arr);
  }

  setResponseRaw(duelPtr: unknown, buf: Buffer): void {
    this.fnDuelSetResponse(duelPtr, buf, buf.length);
  }

  queryCountRaw(duelPtr: unknown, team: number, loc: number): number {
    return this.fnDuelQueryCount(duelPtr, team, loc);
  }

  queryCardRaw(
    duelPtr: unknown,
    info: { flags: number; con: number; loc: number; seq: number; overlay_seq: number }
  ): Buffer {
    const len: [number] = [0];
    const ptr = this.fnDuelQuery(duelPtr, len, info);
    if (!ptr || len[0] === 0) return Buffer.alloc(0);
    const arr = koffi.decode(ptr, koffi.array('uint8', len[0])) as Uint8Array;
    return Buffer.from(arr);
  }

  queryLocationRaw(duelPtr: unknown, con: number, loc: number, flags: number = DEFAULT_CARD_QUERY_FLAGS): Buffer {
    const len: [number] = [0];
    const ptr = this.fnDuelQueryLocation(duelPtr, len, { flags, con, loc, seq: 0, overlay_seq: 0 });
    if (!ptr || len[0] === 0) return Buffer.alloc(0);
    const arr = koffi.decode(ptr, koffi.array('uint8', len[0])) as Uint8Array;
    return Buffer.from(arr);
  }

  queryFieldRaw(duelPtr: unknown): Buffer {
    const len: [number] = [0];
    const ptr = this.fnDuelQueryField(duelPtr, len);
    if (!ptr || len[0] === 0) return Buffer.alloc(0);
    const arr = koffi.decode(ptr, koffi.array('uint8', len[0])) as Uint8Array;
    return Buffer.from(arr);
  }
}

export const ocgCore = new OcgCoreLibrary();

export class OcgDuelHandle {
  private destroyed = false;

  constructor(
    private readonly core: OcgCoreLibrary,
    private readonly duelPtr: unknown
  ) {}

  addCard(info: {
    team: 0 | 1;
    code: number;
    con: 0 | 1;
    loc: number;
    seq: number;
    pos: number;
    duelist?: number;
  }): void {
    this.ensureAlive();
    this.core.addCardRaw(this.duelPtr, {
      team: info.team,
      duelist: info.duelist ?? 0,
      code: info.code,
      con: info.con,
      loc: info.loc,
      seq: info.seq,
      pos: info.pos,
    });
  }

  start(): void {
    this.ensureAlive();
    this.core.startRaw(this.duelPtr);
  }

  process(): { status: number; rawMessages: Buffer } {
    this.ensureAlive();
    const status = this.core.processRaw(this.duelPtr);
    const rawMessages = this.core.getMessagesRaw(this.duelPtr);
    return { status, rawMessages };
  }

  setResponse(response: Buffer): void {
    this.ensureAlive();
    this.core.setResponseRaw(this.duelPtr, response);
  }

  queryCount(team: 0 | 1, loc: number): number {
    this.ensureAlive();
    return this.core.queryCountRaw(this.duelPtr, team, loc);
  }

  queryCard(con: 0 | 1, loc: number, seq: number, flags: number = DEFAULT_CARD_QUERY_FLAGS, overlaySeq = 0): Buffer {
    this.ensureAlive();
    return this.core.queryCardRaw(this.duelPtr, { flags, con, loc, seq, overlay_seq: overlaySeq });
  }

  queryLocation(con: 0 | 1, loc: number, flags: number = DEFAULT_CARD_QUERY_FLAGS): Buffer {
    this.ensureAlive();
    return this.core.queryLocationRaw(this.duelPtr, con, loc, flags);
  }

  queryField(): Buffer {
    this.ensureAlive();
    return this.core.queryFieldRaw(this.duelPtr);
  }

  destroy(): void {
    if (!this.destroyed) {
      this.destroyed = true;
      this.core.destroyRaw(this.duelPtr);
    }
  }

  private ensureAlive(): void {
    if (this.destroyed) throw new Error('Attempted to use a destroyed OCG_Duel instance');
  }
}
