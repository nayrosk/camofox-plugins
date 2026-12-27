/**
 * Watches the notifications of users and publishes what is new. X's `sortIndex`
 * grows with time, so the highest one seen marks where to resume.
 */
import { XError } from './errors.js';
import { getBellPosts, getNotifications } from './reads.js';

const PAGE = 40;
const MAX_CATCH_UP = 100;
const JITTER = 0.2;
const RESET_AFTER_FAILURES = 2;
const MAX_BACKOFF_MS = 600000;

/** Whether position `a` is after position `b`. */
function isAfter(a, b) {
  return BigInt(a) > BigInt(b);
}

/** The latest position among items, or `marker`. */
function latest(items, marker) {
  return items.reduce((max, { sortIndex }) => (max === null || isAfter(sortIndex, max) ? sortIndex : max), marker);
}

/** Notifications after the marker, newest first, and whether some were left out. */
async function readNew(open, marker) {
  const fresh = [];
  let cursor;
  do {
    const page = await getNotifications(open, { count: PAGE, cursor });
    const newer = page.items.filter((item) => isAfter(item.sortIndex, marker));
    fresh.push(...newer);
    cursor = newer.length === page.items.length ? page.cursor : undefined;
  } while (cursor && fresh.length < MAX_CATCH_UP);
  return { items: fresh.slice(0, MAX_CATCH_UP), gap: Boolean(cursor) || fresh.length > MAX_CATCH_UP };
}

/** Watchers of all users. `publish(userId, type, data)` delivers an event. */
export function createWatchers({
  drivers, state, publish, log, config, now = Date.now, random = Math.random, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  const watchers = new Map();

  /** Read once and publish what is new. */
  async function poll(watcher) {
    const { userId } = watcher;
    const found = await drivers.run(userId, async (open) => {
      const markers = watcher.markers ??= await state.load(userId);
      if (markers.notifications === null) {
        const [{ items }, bell] = [await getNotifications(open, { count: PAGE }), await getBellPosts(open)];
        return { first: true, items: [], posts: [], next: { notifications: latest(items, '0'), bell: latest(bell, '0') } };
      }
      const { items, gap } = await readNew(open, markers.notifications);
      const bell = items.some((item) => item.kind === 'bell_post') ? await getBellPosts(open) : [];
      const posts = bell.filter((entry) => isAfter(entry.sortIndex, markers.bell ?? '0'));
      return { items, gap, posts, next: { notifications: latest(items, markers.notifications), bell: latest(posts, markers.bell) } };
    });
    if (watcher.stopped) return;
    if (found.gap) publish(userId, 'x.watch.gap', { published: found.items.length });
    for (const item of found.items.toReversed()) publish(userId, 'x.notification', item);
    for (const { post } of found.posts.toReversed()) publish(userId, 'x.post', { post });
    watcher.published += found.items.length + found.posts.length;
    watcher.markers = found.next;
    if (found.first || found.items.length > 0) await state.save(userId, found.next);
  }

  /** Time until the next poll: jittered, longer after failures or when X says so. */
  function nextDelay(watcher, err) {
    const base = Math.min(watcher.intervalMs * 2 ** Math.max(0, watcher.failures - 1), Math.max(MAX_BACKOFF_MS, watcher.intervalMs));
    const jittered = base * (1 - JITTER + random() * 2 * JITTER);
    return Math.max(jittered, config.minPollIntervalMs, (err?.retryAt ?? 0) - now());
  }

  /** Stop a watcher and forget it. */
  function stop(userId) {
    const watcher = watchers.get(userId);
    if (!watcher) return false;
    watcher.stopped = true;
    clearTimer(watcher.timer);
    watchers.delete(userId);
    return true;
  }

  /** One turn: poll, handle a failure, plan the next turn. */
  async function turn(watcher) {
    const { userId } = watcher;
    let failure = null;
    try {
      await poll(watcher);
      watcher.failures = 0;
      watcher.lastError = null;
      watcher.lastSuccessAt = new Date(now()).toISOString();
    } catch (err) {
      failure = err;
    }
    if (watcher.stopped) return;
    if (failure instanceof XError && failure.code === 'x_not_logged_in') {
      stop(userId);
      publish(userId, 'x.session.expired', { message: failure.message });
      return;
    }
    if (failure) {
      watcher.failures += 1;
      watcher.lastError = failure.code ?? 'internal_error';
      log('warn', 'x plugin: watching failed', { userId, failures: watcher.failures, code: watcher.lastError, error: failure.message });
      if (watcher.failures % RESET_AFTER_FAILURES === 0) await drivers.reset(userId).catch(() => {});
      if (watcher.stopped) return;
    }
    const delay = nextDelay(watcher, failure);
    watcher.timer = setTimer(() => { watcher.running = turn(watcher); }, delay);
    watcher.timer?.unref?.();
  }

  /** What a caller sees of a watcher. */
  function status(userId) {
    const watcher = watchers.get(userId);
    if (!watcher) return { watching: false };
    const { intervalMs, startedAt, lastSuccessAt, lastError, failures, published } = watcher;
    return { watching: true, intervalMs, startedAt, lastSuccessAt, lastError, failures, published };
  }

  return {
    status,
    stop,

    /** Start watching, or change the interval of a running watcher. Resolves after the first read. */
    async start(userId, intervalMs = config.pollIntervalMs) {
      const running = watchers.get(userId);
      if (running) {
        running.intervalMs = intervalMs;
        return status(userId);
      }
      const watcher = {
        userId, intervalMs, startedAt: new Date(now()).toISOString(), lastSuccessAt: null, lastError: null, failures: 0, published: 0, stopped: false,
      };
      watchers.set(userId, watcher);
      watcher.running = turn(watcher);
      await watcher.running;
      return status(userId);
    },

    /** Stop every watcher. */
    stopAll() {
      for (const userId of [...watchers.keys()]) stop(userId);
    },
  };
}
