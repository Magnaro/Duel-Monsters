import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser, DeckData, FormatId, GameMode } from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { championService } from '../cards/championService.js';
import { formatRegistry, parseYdkContent, serializeToYdk } from '../cards/formatRegistry.js';
import { ygoprodeckCache } from '../cards/ygoprodeckCache.js';
import { platformDb } from '../db/platformDb.js';
import { logError } from '../utils/errorLogger.js';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: AuthUser;
    user: AuthUser;
  }
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<AuthUser | null> {
  try {
    await req.jwtVerify();
    return req.user;
  } catch {
    reply.code(401).send({ error: 'No autenticado.' });
    return null;
  }
}

export async function registerApiRoutes(app: FastifyInstance): Promise<void> {
  // --- AUTH ROUTES (username, password, nickname only) ---
  app.post<{ Body: { username?: string; password?: string; nickname?: string } }>(
    '/api/auth/register',
    async (req, reply) => {
      try {
        const { username = '', password = '', nickname = '' } = req.body ?? {};
        const user = platformDb.registerUser(username, password, nickname);
        const token = app.jwt.sign(user, { expiresIn: '30d' });
        reply.setCookie('yugi_token', token, {
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          maxAge: 30 * 24 * 3600,
        });
        return { user, token };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : 'Error de registro.' });
      }
    }
  );

  app.post<{ Body: { username?: string; password?: string } }>('/api/auth/login', async (req, reply) => {
    try {
      const { username = '', password = '' } = req.body ?? {};
      const user = platformDb.authenticateUser(username, password);
      const token = app.jwt.sign(user, { expiresIn: '30d' });
      reply.setCookie('yugi_token', token, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 30 * 24 * 3600,
      });
      return { user, token };
    } catch (err) {
      return reply.code(401).send({ error: err instanceof Error ? err.message : 'Credenciales inválidas.' });
    }
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie('yugi_token', { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const fresh = platformDb.getUserById(user.id);
    if (!fresh) {
      reply.clearCookie('yugi_token', { path: '/' });
      return reply.code(401).send({ error: 'Sesión expirada.' });
    }
    const token = app.jwt.sign(fresh, { expiresIn: '30d' });
    return { user: fresh, token };
  });

  // --- FORMATS & CARDS ---
  app.get('/api/formats', async () => {
    return { formats: formatRegistry.listFormats() };
  });

  app.get<{
    Querystring: {
      q?: string;
      format?: FormatId;
      typeMask?: string;
      attribute?: string;
      level?: string;
      limit?: string;
      offset?: string;
    };
  }>('/api/cards/search', async (req) => {
    const { q, format, typeMask, attribute, level, limit, offset } = req.query;
    return formatRegistry.searchCards({
      query: q,
      format: format || 'goat',
      typeMask: typeMask ? Number(typeMask) : undefined,
      attribute: attribute ? Number(attribute) : undefined,
      level: level ? Number(level) : undefined,
      limit: limit ? Number(limit) : 60,
      offset: offset ? Number(offset) : 0,
    });
  });

  app.get<{ Querystring: { ids?: string; format?: FormatId } }>('/api/cards/batch', async (req) => {
    const rawIds = (req.query.ids ?? '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 200);
    const fmt = req.query.format || 'goat';
    const cards = rawIds
      .map((id) => {
        const mapped = formatRegistry.normalizeCardCodeForFormat(fmt, id);
        const rec = cardDatabase.getCard(mapped) ?? cardDatabase.getCard(id);
        if (!rec) return null;
        const limit = formatRegistry.getCardLimit(fmt, rec.id);
        return cardDatabase.toSummary(rec, limit);
      })
      .filter((c): c is NonNullable<typeof c> => c !== null);
    return { cards };
  });

  app.get<{ Params: { code: string }; Querystring: { lang?: 'es' | 'en' } }>(
    '/api/cards/meta/:code',
    async (req, reply) => {
      const code = Number(req.params.code);
      if (!Number.isInteger(code) || code <= 0) {
        return reply.code(400).send({ error: 'Código inválido.' });
      }
      const lang = req.query.lang === 'es' ? 'es' : 'en';
      const meta = await ygoprodeckCache.getLocalizedCardMeta(code, lang);
      const base = cardDatabase.getCard(code);
      if (!meta && !base) {
        return reply.code(404).send({ error: 'Carta no encontrada.' });
      }
      return {
        meta: meta ?? { id: code, name: base!.name, desc: base!.desc },
        visualId: cardDatabase.resolveVisualId(code),
        card: base ? cardDatabase.toSummary(base) : undefined,
      };
    }
  );

  app.get<{ Params: { code: string }; Querystring: { small?: string } }>(
    '/api/cards/image/:code',
    async (req, reply) => {
      const code = Number(req.params.code);
      if (!Number.isInteger(code) || code <= 0) {
        return reply.code(400).send({ error: 'Código de carta inválido.' });
      }
      const small = req.query.small === '1' || req.query.small === 'true';
      try {
        const img = await ygoprodeckCache.getCardImage(code, small);
        if (!img) {
          return reply.code(404).send({ error: 'Imagen no disponible.' });
        }
        reply
          .header('Content-Type', img.contentType)
          .header('Cache-Control', 'public, max-age=31536000, immutable')
          .send(img.buffer);
      } catch (err) {
        return reply.code(502).send({ error: err instanceof Error ? err.message : 'Error descargando imagen.' });
      }
    }
  );

  // --- DECK MANAGEMENT ---
  app.get<{ Querystring: { gameMode?: GameMode } }>('/api/decks', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const gameMode: GameMode = req.query.gameMode === 'champion' ? 'champion' : 'standard';
    return { decks: platformDb.listDecks(user.id, gameMode) };
  });

  app.post<{ Body: DeckData }>('/api/decks', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const body = req.body;
    const gameMode: GameMode = body.gameMode === 'champion' ? 'champion' : 'standard';
    const fmt: FormatId = gameMode === 'champion' ? 'goat' : body.format || 'goat';

    if (gameMode === 'champion') {
      const validation = championService.validateChampionDeck(user.id, {
        main: body.main ?? [],
        extra: body.extra ?? [],
        side: body.side ?? [],
      });
      // Block saving cards the user does not actually own in their collection
      const ownershipError = validation.errors.find(
        (e) => e.includes('No has desbloqueado') || e.includes('Solo posees') || e.includes('Debes iniciar primero')
      );
      if (ownershipError) {
        return reply.code(400).send({ error: ownershipError });
      }
      const saved = platformDb.saveDeck(user.id, {
        id: body.id,
        name: body.name || 'Mazo del Campeón',
        format: 'goat',
        gameMode: 'champion',
        main: validation.normalizedDeck.main,
        extra: validation.normalizedDeck.extra,
        side: validation.normalizedDeck.side,
      });
      return { deck: saved, validation };
    }

    const validation = formatRegistry.validateAndNormalizeDeck(fmt, {
      main: body.main ?? [],
      extra: body.extra ?? [],
      side: body.side ?? [],
    });
    const saved = platformDb.saveDeck(user.id, {
      id: body.id,
      name: body.name || 'Nuevo Mazo',
      format: fmt,
      gameMode: 'standard',
      main: validation.normalizedDeck.main,
      extra: validation.normalizedDeck.extra,
      side: validation.normalizedDeck.side,
    });
    return { deck: saved, validation };
  });

  app.delete<{ Params: { id: string }; Querystring: { gameMode?: GameMode } }>('/api/decks/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const mode = req.query.gameMode === 'champion' ? 'champion' : req.query.gameMode === 'standard' ? 'standard' : undefined;
    const deleted = platformDb.deleteDeck(user.id, req.params.id, mode);
    return { deleted };
  });

  app.post<{ Body: { ydk: string; format?: FormatId; name?: string } }>('/api/decks/import-ydk', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const fmt: FormatId = req.body.format || 'goat';
    const parsed = parseYdkContent(req.body.ydk ?? '');
    const validation = formatRegistry.validateAndNormalizeDeck(fmt, parsed);
    const saved = platformDb.saveDeck(user.id, {
      name: req.body.name || 'Mazo Importado',
      format: fmt,
      main: validation.normalizedDeck.main,
      extra: validation.normalizedDeck.extra,
      side: validation.normalizedDeck.side,
    });
    return {
      deck: saved,
      validation,
    };
  });

  app.post<{ Body: { name?: string; main: number[]; extra: number[]; side: number[] } }>(
    '/api/decks/export-ydk',
    async (req) => {
      return { ydk: serializeToYdk(req.body) };
    }
  );

  app.post<{ Body: { format: FormatId; gameMode?: GameMode; main: number[]; extra: number[]; side: number[] } }>(
    '/api/decks/validate',
    async (req, reply) => {
      if (req.body.gameMode === 'champion') {
        const user = await requireAuth(req, reply);
        if (!user) return;
        return championService.validateChampionDeck(user.id, req.body);
      }
      return formatRegistry.validateAndNormalizeDeck(req.body.format || 'goat', req.body);
    }
  );

  // --- CAMINO DEL CAMPEÓN (PROGRESSION MODE) ---
  app.get('/api/champion/status', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    return { status: championService.getStatus(user.id) };
  });

  app.get('/api/champion/starters', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    return { starters: championService.listStarterDeckOptions() };
  });

  app.post<{ Body: { starterId?: string } }>('/api/champion/choose-starter', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    try {
      const starterId = (req.body?.starterId ?? '').trim();
      const result = championService.chooseStarterAndClaimWelcomePack(user.id, starterId);
      return {
        status: result.status,
        deck: result.deck,
        pack: result.welcomePack,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo elegir el mazo inicial.' });
    }
  });

  app.post('/api/champion/daily-pack', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    try {
      const result = championService.claimDailyPack(user.id);
      return {
        status: result.status,
        pack: result.pack,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo reclamar el sobre diario.' });
    }
  });

  app.post('/api/champion/buy-pack', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    try {
      const result = championService.buyPackWithDuelPoints(user.id);
      return {
        status: result.status,
        pack: result.pack,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo canjear el sobre.' });
    }
  });

  app.post('/api/champion/claim-reward-pack', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    try {
      const result = championService.claimRewardPack(user.id);
      return {
        status: result.status,
        pack: result.pack,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo reclamar el sobre de premio.' });
    }
  });

  app.get('/api/champion/ranking', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    return championService.getWeeklyRanking(user.id);
  });

  app.post<{ Body: { cardCode?: number; quantity?: number } }>('/api/champion/destroy-card', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    try {
      const cardCode = Number(req.body?.cardCode ?? 0);
      if (!Number.isInteger(cardCode) || cardCode <= 0) {
        return reply.code(400).send({ error: 'Carta inválida.' });
      }
      const quantity = Math.max(1, Number(req.body?.quantity ?? 1) || 1);
      const result = championService.destroyCardForPoints(user.id, cardCode, quantity);
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo destruir la carta.' });
    }
  });

  app.post<{ Body: { rarity?: string; cardCodes?: number[] } }>('/api/champion/trade-up', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    try {
      const rarity = String(req.body?.rarity ?? '').toUpperCase();
      if (rarity !== 'N' && rarity !== 'R' && rarity !== 'SR' && rarity !== 'UR') {
        return reply.code(400).send({ error: 'Rareza inválida.' });
      }
      const cardCodes = Array.isArray(req.body?.cardCodes) ? req.body.cardCodes : [];
      const result = championService.tradeUpRarity(user.id, rarity, cardCodes);
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo realizar el canje.' });
    }
  });

  app.get('/api/champion/collection', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    return {
      status: championService.getStatus(user.id),
      collection: championService.getCollection(user.id),
    };
  });

  // --- CLIENT ERROR LOGGING ---
  app.post<{ Body: { message?: string; stack?: string; source?: string; url?: string } }>(
    '/api/logs/error',
    async (req) => {
      const { message = 'Unknown client error', stack, source = 'client', url } = req.body ?? {};
      logError(`browser:${source}`, message, { url, stack });
      return { ok: true };
    }
  );
}
