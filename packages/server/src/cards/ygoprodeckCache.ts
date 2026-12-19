import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { RATE_LIMIT_MAX_RPS } from '@yugi/shared';
import { CARD_IMAGES_DIR, CARD_META_DIR } from '../config/paths.js';
import { cardDatabase } from './cardDatabase.js';
import { RateLimitedQueue } from '../utils/rateLimitedQueue.js';

export interface LocalizedCardMeta {
  id: number;
  name: string;
  desc: string;
  type?: string;
  race?: string;
  archetype?: string;
}

/**
 * Shared server-side YGOPRODeck client & disk cache.
 * Enforces a global maximum of 15 requests/second across ALL outbound YGOPRODeck calls.
 */
export class YgoProDeckCacheService {
  readonly outboundLimiter = new RateLimitedQueue(RATE_LIMIT_MAX_RPS, 1000);
  private readonly notFoundUntil = new Map<string, number>();

  constructor(
    private readonly imagesDir: string = CARD_IMAGES_DIR,
    private readonly metaDir: string = CARD_META_DIR
  ) {
    fs.mkdirSync(this.imagesDir, { recursive: true });
    fs.mkdirSync(this.metaDir, { recursive: true });
  }

  async getCardImage(rawCode: number, small = false): Promise<{ buffer: Buffer; contentType: string } | null> {
    const visualId = cardDatabase.resolveVisualId(rawCode);
    if (!visualId || visualId <= 0) return null;

    const suffix = small ? '_small' : '';
    const filename = `${visualId}${suffix}.jpg`;
    const filePath = path.join(this.imagesDir, filename);

    // 1. Serve immediately from local server disk cache if present (0 external calls)
    try {
      const cached = await fsp.readFile(filePath);
      if (cached.length > 0) {
        return { buffer: cached, contentType: 'image/jpeg' };
      }
    } catch {
      // Not cached yet
    }

    const negKey = `img:${filename}`;
    const negExpiry = this.notFoundUntil.get(negKey);
    if (negExpiry && Date.now() < negExpiry) {
      return null;
    }

    // 2. Queue outbound fetch through the strict 15 req/sec global limiter
    const folder = small ? 'cards_small' : 'cards';
    const remoteUrl = `https://images.ygoprodeck.com/images/${folder}/${visualId}.jpg`;

    return this.outboundLimiter.enqueue(async () => {
      // Double-check disk in case an earlier queued call just wrote it
      try {
        const cached = await fsp.readFile(filePath);
        if (cached.length > 0) {
          return { buffer: cached, contentType: 'image/jpeg' };
        }
      } catch {
        // Proceed with fetch
      }

      const resp = await fetch(remoteUrl, {
        headers: {
          'User-Agent': 'YugiDuelPlatform/1.0 (Local Caching Proxy)',
        },
      });

      if (resp.status === 404) {
        this.notFoundUntil.set(negKey, Date.now() + 6 * 60 * 60 * 1000);
        return null;
      }

      if (!resp.ok) {
        throw new Error(`YGOPRODeck image fetch failed (${resp.status}) for ${visualId}`);
      }

      const arrayBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      await fsp.writeFile(tmpPath, buf);
      await fsp.rename(tmpPath, filePath).catch(async () => {
        await fsp.unlink(tmpPath).catch(() => {});
      });

      return {
        buffer: buf,
        contentType: resp.headers.get('content-type') || 'image/jpeg',
      };
    }, negKey);
  }

  async getLocalizedCardMeta(rawCode: number, lang: 'en' | 'es'): Promise<LocalizedCardMeta | null> {
    const visualId = cardDatabase.resolveVisualId(rawCode);
    const localCard = cardDatabase.getCard(rawCode) ?? cardDatabase.getCard(visualId);

    if (lang === 'es') {
      const es = cardDatabase.getSpanishText(rawCode);
      if (es) {
        return {
          id: rawCode,
          name: es.name,
          desc: es.desc,
        };
      }
    }

    if (localCard) {
      return {
        id: rawCode,
        name: localCard.name,
        desc: localCard.desc,
      };
    }
    return null;
  }
}

export const ygoprodeckCache = new YgoProDeckCacheService();
