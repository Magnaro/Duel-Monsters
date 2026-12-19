import path from 'node:path';
import { buildServerApp } from './app.js';
import { ROOT_DIR } from './config/paths.js';
import { roomManager } from './rooms/roomManager.js';
import { logError } from './utils/errorLogger.js';
import { EXIT_CODE_RESTART, startIdleHotRestartWatcher } from './utils/hotRestartWatcher.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';

process.on('uncaughtException', (err) => {
  logError('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logError('unhandledRejection', reason);
});

async function main() {
  const app = await buildServerApp();
  await app.listen({ port: PORT, host: HOST });
  console.log(`[Yugi Server] Listening on http://localhost:${PORT}`);

  startIdleHotRestartWatcher({
    watchDirs: [
      path.join(ROOT_DIR, 'packages', 'server', 'dist'),
      path.join(ROOT_DIR, 'packages', 'shared', 'dist'),
    ],
    isIdle: () => roomManager.getActiveRoomCount() === 0 && roomManager.getMatchmakingQueueCount() === 0,
    onRestart: async () => {
      try {
        await app.close();
      } catch (err) {
        logError('hot-restart-close', err);
      }
      process.exit(EXIT_CODE_RESTART);
    },
  });
}

main().catch((err) => {
  logError('startup', err);
  console.error('[Yugi Server] Fatal startup error:', err);
  process.exit(1);
});
