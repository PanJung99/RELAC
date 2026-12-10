import { homedir } from 'node:os';
import { join } from 'node:path';

export const DATABASE_DIRECTORY = Symbol('DATABASE_DIRECTORY');

export function getDatabaseDirectory(): string {
  if (process.platform === 'win32') {
    return join(
      process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'),
      'RELAC',
      'pglite',
    );
  }

  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'RELAC', 'pglite');
  }

  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'),
    'relac',
    'pglite',
  );
}
