import { openDB, type IDBPDatabase } from 'idb';
import { RATE_LIMIT_MAX_RPS } from '@yugi/shared';

/**
 * Browser-side strict sliding-window Rate Limiter (15 req/sec max + FIFO queue).
 * Ensures the client NEVER exceeds 15 requests per second when requesting uncached images/metadata.
 */
class BrowserRateLimitedQueue {
  private readonly timestamps: number[] = [];
  private readonly queue: Array<{ fn: () => Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly maxPerSecond: number = RATE_LIMIT_MAX_RPS) {}

  enqueue<T>(fn: () => Promise<T>, key?: string): Promise<T> {
    if (key && this.inFlight.has(key)) {
      return this.inFlight.get(key) as Promise<T>;
    }
    const p = new Promise<T>((resolve, reject) => {
      this.queue.push({ fn, resolve: resolve as (v: unknown) => void, reject });
      this.pump();
    });
    if (key) {
      this.inFlight.set(key, p);
      p.finally(() => this.inFlight.delete(key)).catch(() => {});
    }
    return p;
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const now = Date.now();
      while (this.timestamps.length > 0 && this.timestamps[0] <= now - 1000) {
        this.timestamps.shift();
      }
      if (this.timestamps.length < this.maxPerSecond) {
        const item = this.queue.shift()!;
        this.timestamps.push(now);
        Promise.resolve().then(item.fn).then(item.resolve, item.reject);
      } else {
        const waitMs = Math.max(10, this.timestamps[0] + 1000 - now + 2);
        if (!this.timer) {
          this.timer = setTimeout(() => {
            this.timer = null;
            this.pump();
          }, waitMs);
        }
        break;
      }
    }
  }
}

interface CardCacheDb {
  images: {
    key: string;
    value: { key: string; blob: Blob; savedAt: number };
  };
  meta: {
    key: string;
    value: { key: string; name: string; desc: string; savedAt: number };
  };
}

const memoryImageUrls = new Map<string, string>();
const memoryMeta = new Map<string, { name: string; desc: string }>();
const clientLimiter = new BrowserRateLimitedQueue(RATE_LIMIT_MAX_RPS);

let dbPromise: Promise<IDBPDatabase<CardCacheDb>> | null = null;

function getCacheDb(): Promise<IDBPDatabase<CardCacheDb>> {
  if (!dbPromise) {
    dbPromise = openDB<CardCacheDb>('yugi-card-cache-v1', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('images')) {
          db.createObjectStore('images', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export function getCachedMemoryImageUrl(visualId: number, small = false): string | undefined {
  if (!visualId || visualId <= 0) return undefined;
  return memoryImageUrls.get(`${visualId}:${small ? 's' : 'f'}`);
}

/**
 * Cascading image loader:
 * 1. RAM ObjectURL cache (0ms)
 * 2. Browser IndexedDB persistent Blob cache (no network)
 * 3. Rate-limited (<= 15 req/sec) fetch to our Server Cache (`/api/cards/image/:id`)
 * 4. Rate-limited fallback to YGOPRODeck (`no-referrer`) if server image proxy fails, then persisted in IndexedDB
 */
export async function loadCardImageUrl(visualId: number, small = false): Promise<string | null> {
  if (!visualId || visualId <= 0) return null;
  const cacheKey = `${visualId}:${small ? 's' : 'f'}`;

  const mem = memoryImageUrls.get(cacheKey);
  if (mem) return mem;

  try {
    const db = await getCacheDb();
    const record = await db.get('images', cacheKey);
    if (record?.blob && record.blob.size > 0) {
      const objUrl = URL.createObjectURL(record.blob);
      memoryImageUrls.set(cacheKey, objUrl);
      return objUrl;
    }
  } catch {
    // IndexedDB unavailable in private mode; continue with network + RAM cache
  }

  return clientLimiter.enqueue(async () => {
    const again = memoryImageUrls.get(cacheKey);
    if (again) return again;

    let blob: Blob | null = null;

    // Step A: Ask our own server first (which checks its disk cache or queues at <=15 req/s)
    try {
      const serverResp = await fetch(`/api/cards/image/${visualId}${small ? '?small=1' : ''}`);
      if (serverResp.ok) {
        blob = await serverResp.blob();
      } else if (serverResp.status === 404) {
        return null;
      }
    } catch {
      // Server unreachable; try direct YGOPRODeck fallback inside the same 15 req/s slot
    }

    // Step B: Direct YGOPRODeck fallback if server proxy couldn't deliver
    if (!blob) {
      const folder = small ? 'cards_small' : 'cards';
      const directResp = await fetch(`https://images.ygoprodeck.com/images/${folder}/${visualId}.jpg`, {
        referrerPolicy: 'no-referrer',
      });
      if (!directResp.ok) return null;
      blob = await directResp.blob();
    }

    if (!blob || blob.size === 0) return null;

    try {
      const db = await getCacheDb();
      await db.put('images', { key: cacheKey, blob, savedAt: Date.now() });
    } catch {
      // Ignore quota errors
    }

    const objUrl = URL.createObjectURL(blob);
    memoryImageUrls.set(cacheKey, objUrl);
    return objUrl;
  }, `img:${cacheKey}`);
}

export async function loadLocalizedCardMeta(
  code: number,
  lang: 'es' | 'en'
): Promise<{ name: string; desc: string } | null> {
  if (!code || code <= 0) return null;
  const key = `${code}:${lang}`;
  if (memoryMeta.has(key)) return memoryMeta.get(key)!;

  try {
    const db = await getCacheDb();
    const cached = await db.get('meta', key);
    if (cached) {
      const val = { name: cached.name, desc: cached.desc };
      memoryMeta.set(key, val);
      return val;
    }
  } catch {
    // Ignore IDB error
  }

  return clientLimiter.enqueue(async () => {
    const resp = await fetch(`/api/cards/meta/${code}?lang=${lang}`);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { meta?: { name: string; desc: string } };
    if (!data.meta) return null;
    memoryMeta.set(key, data.meta);
    try {
      const db = await getCacheDb();
      await db.put('meta', { key, name: data.meta.name, desc: data.meta.desc, savedAt: Date.now() });
    } catch {
      // Ignore
    }
    return data.meta;
  }, `meta:${key}`);
}
