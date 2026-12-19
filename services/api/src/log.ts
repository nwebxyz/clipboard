/*
 * One JSON line per event on stdout (info) or stderr (warn, error), which
 * container platforms pick up as structured logs. Never log content, keys,
 * device secrets, login tokens or credentials: fields are for IDs, counts and
 * error names.
 */

type Level = 'info' | 'warn' | 'error';

function write(
  level: Level,
  message: string,
  fields?: Record<string, unknown>,
): void {
  const line = JSON.stringify({
    severity: level.toUpperCase(),
    time: new Date().toISOString(),
    message,
    ...fields,
  });
  if (level === 'info') {
    process.stdout.write(`${line}\n`);
  } else {
    process.stderr.write(`${line}\n`);
  }
}

export const log = {
  info: (message: string, fields?: Record<string, unknown>) =>
    write('info', message, fields),
  warn: (message: string, fields?: Record<string, unknown>) =>
    write('warn', message, fields),
  error: (message: string, fields?: Record<string, unknown>) =>
    write('error', message, fields),
};

/** An error's name and message: never request data, so never a secret. */
export function errorName(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
