/** Watcher markers, one small file per user, so a restart resumes where it stopped. */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const DIGITS = /^\d{1,30}$/;

/** Store over a directory. Without a directory the markers live in memory only. */
export function createStateStore(dir) {
  const memory = new Map();

  /** File of a user. The name does not reveal the user id. */
  function fileOf(userId) {
    return path.join(dir, `${createHash('sha256').update(userId).digest('hex')}.json`);
  }

  return {
    /** Markers of a user: `{ notifications, bell }`, each null when unknown. */
    async load(userId) {
      let raw = memory.get(userId);
      if (dir) {
        try {
          raw = JSON.parse(await fs.readFile(fileOf(userId), 'utf8'));
        } catch (err) {
          if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
          raw = undefined;
        }
      }
      const marker = (value) => (typeof value === 'string' && DIGITS.test(value) ? value : null);
      return { notifications: marker(raw?.notifications), bell: marker(raw?.bell) };
    },

    /** Replace the markers of a user. */
    async save(userId, markers) {
      memory.set(userId, markers);
      if (!dir) return;
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const file = fileOf(userId);
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(markers), { mode: 0o600 });
      await fs.rename(temporary, file);
    },
  };
}
