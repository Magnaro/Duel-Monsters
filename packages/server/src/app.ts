import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyJwt from '@fastify/jwt';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { FormatId, GameMode, MatchMode } from '@yugi/shared';
import { cardDatabase } from './cards/cardDatabase.js';
import { championService } from './cards/championService.js';
import { formatRegistry } from './cards/formatRegistry.js';
import { CLIENT_DIST_DIR, IMAGES_DIR, SOUNDS_DIR } from './config/paths.js';
import { platformDb } from './db/platformDb.js';
import { ocgCore } from './engine/ocgcoreFfi.js';
import { registerApiRoutes, requireAuth } from './routes/apiRoutes.js';
import { roomManager } from './rooms/roomManager.js';
import { logError } from './utils/errorLogger.js';

export async function buildServerApp(): Promise<FastifyInstance> {
  cardDatabase.init();
  formatRegistry.init();
  championService.init();
  platformDb.init();
  ocgCore.init();
  roomManager.startTimerLoop();

  const app = Fastify({
    logger: false,
  });

  app.addHook('onClose', async () => {
    roomManager.stopTimerLoop();
  });

  app.setErrorHandler((error: unknown, req, reply) => {
    logError('fastify-http', error, { method: req.method, url: req.url });
    const errObj = error as { statusCode?: number; message?: string };
    reply.code(errObj?.statusCode || 500).send({ error: errObj?.message || 'Error interno del servidor' });
  });

  await app.register(fastifyCors, {
    origin: true,
    credentials: true,
  });

  await app.register(fastifyCookie);
  await app.register(fastifyJwt, {
    secret: process.env.JWT_SECRET || 'yugi-duel-platform-local-secret-2026',
    cookie: {
      cookieName: 'yugi_token',
      signed: false,
    },
  });

  await app.register(fastifyWebsocket);

  await registerApiRoutes(app);

  // Room HTTP endpoints
  app.get('/api/rooms', async () => {
    return { rooms: roomManager.listRoomSummaries() };
  });

  app.post<{ Body: { name?: string; format?: FormatId; mode?: MatchMode; password?: string; gameMode?: GameMode } }>(
    '/api/rooms',
    async (req, reply) => {
      const user = await requireAuth(req, reply);
      if (!user) return;
      try {
        const room = roomManager.createRoom(user, req.body ?? {});
        return { room };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : 'No se pudo crear la sala.' });
      }
    }
  );

  // Real-time WebSocket endpoint (/ws?token=...)
  app.get('/ws', { websocket: true }, (socket, req) => {
    try {
      const query = req.query as Record<string, string | undefined>;
      const rawToken = query?.token || req.cookies?.yugi_token;
      if (!rawToken) {
        socket.close(4001, 'Unauthorized');
        return;
      }
      const decoded = app.jwt.verify<{ id: number; username: string; nickname: string }>(rawToken);
      const user = platformDb.getUserById(decoded.id) ?? decoded;
      roomManager.attachClient(socket, user);
    } catch {
      socket.close(4001, 'Invalid token');
    }
  });

  // Serve Sounds directory (/sounds/...) and Images directory (/images/...)
  if (fs.existsSync(SOUNDS_DIR)) {
    await app.register(fastifyStatic, {
      root: SOUNDS_DIR,
      prefix: '/sounds/',
      decorateReply: false,
    });
  }

  if (fs.existsSync(IMAGES_DIR)) {
    await app.register(fastifyStatic, {
      root: IMAGES_DIR,
      prefix: '/images/',
      decorateReply: false,
    });
  }

  app.get('/api/sounds/manifest', async () => {
    const musicDir = path.join(SOUNDS_DIR, 'Duel Music');
    const sfxDir = path.join(SOUNDS_DIR, 'SFX');
    const music = fs.existsSync(musicDir)
      ? fs
          .readdirSync(musicDir)
          .filter((f) => /\.(mp3|wav|ogg)$/i.test(f))
          .map((f) => `/sounds/Duel%20Music/${encodeURIComponent(f)}`)
      : [];
    const sfx = fs.existsSync(sfxDir)
      ? fs
          .readdirSync(sfxDir)
          .filter((f) => /\.(mp3|wav|ogg)$/i.test(f))
          .map((f) => ({ name: f, url: `/sounds/SFX/${encodeURIComponent(f)}` }))
      : [];
    return { music, sfx };
  });

  // Serve built React frontend in production if dist exists
  if (fs.existsSync(CLIENT_DIST_DIR)) {
    await app.register(fastifyStatic, {
      root: CLIENT_DIST_DIR,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) {
        reply.code(404).send({ error: 'Ruta no encontrada' });
        return;
      }
      const indexHtml = path.join(CLIENT_DIST_DIR, 'index.html');
      if (fs.existsSync(indexHtml)) {
        reply.type('text/html').send(fs.readFileSync(indexHtml, 'utf8'));
      } else {
        reply.code(404).send('Client build not found');
      }
    });
  }

  return app;
}
