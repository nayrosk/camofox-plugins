/** Makes sure an action happened before it is reported as done. */
import { setTimeout as delay } from 'node:timers/promises';
import { XError } from '../errors.js';

const CHECKS = 3;
const CHECK_PAUSE_MS = 1500;
// X answered, or the page never got as far as asking: the action was not done.
const NOT_DONE = new Set(['x_unavailable', 'x_rate_limited', 'x_not_logged_in', 'x_not_found', 'invalid_argument']);

/** Read the state until it is as wanted, a few times. */
async function reached(check, pause) {
  for (let i = 0; i < CHECKS; i += 1) {
    if (i > 0) await pause(CHECK_PAUSE_MS);
    if (await check()) return true;
  }
  return false;
}

/** The error for an action whose outcome is not known. */
export function unconfirmed(reason) {
  return new XError('x_action_unconfirmed', `X did not confirm the action (${reason}). It may have been done: read the state before trying again`);
}

/**
 * Bring something to a wanted state. `check` reads whether it is there already;
 * `attempt` acts. Resolves to whether something changed.
 */
export async function ensureState({ check, attempt, trustAnswer = true, pause = delay }) {
  if (await check()) return { changed: false };
  let failure;
  try {
    await attempt();
    if (trustAnswer) return { changed: true };
  } catch (err) {
    if (err instanceof XError && ['x_rate_limited', 'x_not_logged_in'].includes(err.code)) throw err;
    failure = err;
  }
  let done;
  try {
    done = await reached(check, pause);
  } catch {
    throw unconfirmed(failure?.message ?? 'the new state could not be read');
  }
  if (done) return { changed: true };
  if (failure instanceof XError && NOT_DONE.has(failure.code)) throw failure;
  throw unconfirmed(failure instanceof XError ? failure.message : 'the state did not change');
}
