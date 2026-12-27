/** Spacing between writes, so the account does not look automated or hit limits. */
import { setTimeout as delay } from 'node:timers/promises';

const THINK_MIN_MS = 500;
const THINK_MAX_MS = 1500;

/** Pacer shared by all users; each user has their own schedule. */
export function createPacer({ minIntervalMs, now = Date.now, sleep = delay, random = Math.random }) {
  const nextWrite = new Map();
  return {
    /** Wait until this user may write again and book the slot. */
    async beforeWrite(userId) {
      const at = Math.max(now(), nextWrite.get(userId) ?? 0);
      nextWrite.set(userId, at + minIntervalMs);
      if (at > now()) await sleep(at - now());
    },
    /** Start the interval again from the end of a write. */
    afterWrite(userId) {
      nextWrite.set(userId, Math.max(nextWrite.get(userId) ?? 0, now() + minIntervalMs));
    },
    /** Short random pause before a click. */
    async think() {
      await sleep(THINK_MIN_MS + random() * (THINK_MAX_MS - THINK_MIN_MS));
    },
    /** Forget a user. */
    forget(userId) {
      nextWrite.delete(userId);
    },
  };
}
