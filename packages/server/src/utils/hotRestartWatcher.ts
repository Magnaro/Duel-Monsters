import fs from 'node:fs';
import path from 'node:path';

export const EXIT_CODE_RESTART = 75;

/**
 * Recursively computes the latest mtimeMs of .js files inside the given directories.
 */
export function getLatestDistMtimeMs(dirs: string[]): number {
  let latest = 0;

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.mtimeMs > latest) latest = stat.mtimeMs;
        } catch {
          // Ignore transient files during rebuild
        }
      }
    }
  };

  for (const dir of dirs) {
    walk(dir);
  }
  return latest;
}

export interface HotRestartWatcherOptions {
  watchDirs: string[];
  isIdle: () => boolean;
  onRestart: () => void | Promise<void>;
  pollMs?: number;
  settleMs?: number;
}

/**
 * Watches compiled dist directories and triggers onRestart() only when:
 * 1. At least one .js file has a newer mtime than at startup.
 * 2. Files have been quiet for at least settleMs (so an active tsc build finishes).
 * 3. isIdle() returns true (no active rooms / no matchmaking queue).
 */
export function startIdleHotRestartWatcher(opts: HotRestartWatcherOptions): { stop: () => void } {
  const pollMs = opts.pollMs ?? 10_000;
  const settleMs = opts.settleMs ?? 3_000;
  const bootMaxMtimeMs = getLatestDistMtimeMs(opts.watchDirs);
  let pendingLogged = false;
  let restarting = false;

  const check = () => {
    if (restarting) return;
    const currentMax = getLatestDistMtimeMs(opts.watchDirs);
    if (currentMax <= bootMaxMtimeMs) return;

    if (!pendingLogged) {
      pendingLogged = true;
      console.log(
        '[HotRestart] Cambios pendientes detectados en dist/. Esperando a que no haya salas activas para reiniciar...'
      );
    }

    if (Date.now() - currentMax < settleMs) return;
    if (!opts.isIdle()) return;

    restarting = true;
    clearInterval(timer);
    console.log('[HotRestart] 0 salas activas y compilación lista. Reiniciando servidor para aplicar cambios...');
    void opts.onRestart();
  };

  const timer = setInterval(check, pollMs);
  timer.unref?.();

  return {
    stop: () => clearInterval(timer),
  };
}
