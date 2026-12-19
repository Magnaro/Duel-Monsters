import fs from 'node:fs';
import path from 'node:path';
import { ERROR_LOG_PATH } from '../config/paths.js';

function formatError(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) {
    return { message: err.message, stack: err.stack };
  }
  if (typeof err === 'string') {
    return { message: err };
  }
  try {
    return { message: JSON.stringify(err) };
  } catch {
    return { message: String(err) };
  }
}

export function logError(source: string, err: unknown, extra?: Record<string, unknown>): void {
  const timestamp = new Date().toISOString();
  const { message, stack } = formatError(err);
  const lines = [
    `[${timestamp}] [${source}] ${message}`,
    extra ? `  context: ${JSON.stringify(extra)}` : null,
    stack ? `  stack:\n${stack.split('\n').map((l) => `    ${l}`).join('\n')}` : null,
    '---',
  ].filter((l): l is string => l !== null);

  const entry = lines.join('\n') + '\n';
  console.error(`[ERROR][${source}] ${message}`, extra ?? '');

  try {
    fs.mkdirSync(path.dirname(ERROR_LOG_PATH), { recursive: true });
    fs.appendFileSync(ERROR_LOG_PATH, entry, 'utf8');
  } catch (writeErr) {
    console.error('[ErrorLogger] Failed to write errors.log:', writeErr);
  }
}
