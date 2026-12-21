import { config } from './config';

const levels = ['debug', 'info', 'warn', 'error', 'silent'];
const on = (l: string) => levels.indexOf(l) >= levels.indexOf(config.logLevel);

export const log = {
  debug: (...a: unknown[]) => on('debug') && console.debug(...a),
  info: (...a: unknown[]) => on('info') && console.log(...a),
  warn: (...a: unknown[]) => on('warn') && console.warn(...a),
  error: (...a: unknown[]) => on('error') && console.error(...a),
};
