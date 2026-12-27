/**
 * One X page per user, used by one call at a time. The page rests on
 * /notifications: the home page plays videos and uses a lot of memory.
 */
import { XError } from './errors.js';
import { createXApi } from './xapi.js';
import { createUi } from './ui.js';

export const PARKING_URL = 'https://x.com/notifications';
// Only this page loads the query id of its operation, so wait to see it used.
const PARKING_OPERATION = 'NotificationsTimeline';
const LOGIN_RE = /^https:\/\/(?:x|twitter)\.com\/(?:login|logout|i\/flow\/login|account\/access)/;
const LOAD_TIMEOUT_MS = 30000;
const READY_TIMEOUT_MS = 15000;
const READY_STEP_MS = 100;

/** Id of the logged-in account, from X's own cookies. Null when logged out. */
async function accountId(context) {
  const cookies = await context.cookies('https://x.com');
  if (!cookies.some((c) => c.name === 'auth_token' && c.value)) return null;
  const twid = cookies.find((c) => c.name === 'twid')?.value ?? '';
  return /^u=(\d+)/.exec(decodeURIComponent(twid).replaceAll('"', ''))?.[1] ?? null;
}

/** Error for a session without a logged-in X account. */
function notLoggedIn() {
  return new XError('x_not_logged_in', 'no logged-in X account in this session: import the cookies of x.com');
}

/** Drivers of all users. */
export function createDrivers(ctx, { config, pacer }) {
  const drivers = new Map();

  /** The state kept for a user. */
  function driverOf(userId) {
    let driver = drivers.get(userId);
    if (!driver) {
      driver = { tail: Promise.resolve(), open: null, idleTimer: null };
      drivers.set(userId, driver);
    }
    return driver;
  }

  /** Close the user's page, if any. */
  async function closePage(driver) {
    clearTimeout(driver.idleTimer);
    const { open } = driver;
    driver.open = null;
    if (open) await ctx.closeLeasedPage(open.session, open.page, open.lease);
  }

  /** Load X in a new page and wait until its own code has talked to the API. */
  async function openPage(session, me) {
    const { page, lease } = await ctx.createLeasedPage(session);
    const open = { session, page, lease, me, dead: false, api: createXApi(page), ui: createUi(page, pacer) };
    page.on('crash', () => { open.dead = true; });
    try {
      await open.ui.goto(PARKING_URL, LOAD_TIMEOUT_MS);
      for (let waited = 0; !open.api.knows(PARKING_OPERATION) && waited < READY_TIMEOUT_MS; waited += READY_STEP_MS) {
        if (LOGIN_RE.test(page.url())) throw notLoggedIn();
        await page.waitForTimeout(READY_STEP_MS);
      }
      if (!open.api.ready()) throw new XError('x_timeout', 'X did not finish loading');
      return open;
    } catch (err) {
      await ctx.closeLeasedPage(session, page, lease);
      throw err;
    }
  }

  /** The user's page, reopened when it is gone or belongs to an older session. */
  async function ensurePage(userId, driver) {
    const session = await ctx.getSession(userId);
    const me = await accountId(session.context);
    const { open } = driver;
    const usable = open && open.session === session && open.me === me && !open.dead && !open.page.isClosed();
    if (!me) {
      await closePage(driver);
      throw notLoggedIn();
    }
    if (!usable) {
      await closePage(driver);
      driver.open = await openPage(session, me);
    }
    return driver.open;
  }

  /** Close the page after a while without calls. */
  function scheduleIdleClose(userId, driver) {
    clearTimeout(driver.idleTimer);
    driver.idleTimer = setTimeout(() => {
      enqueue(driver, () => closePage(driver)).catch((err) => {
        ctx.log('warn', 'x plugin: closing an idle page failed', { userId, error: err.message });
      });
    }, config.idlePageMs);
    driver.idleTimer.unref();
  }

  /** Run after everything already queued for this user. */
  function enqueue(driver, task) {
    const result = driver.tail.then(task);
    driver.tail = result.catch(() => {});
    return result;
  }

  return {
    /** Run `task({ page, api, ui, me })` alone on the user's X page. */
    run(userId, task) {
      const driver = driverOf(userId);
      return enqueue(driver, () => ctx.withUserLimit(userId, async () => {
        clearTimeout(driver.idleTimer);
        try {
          return await task(await ensurePage(userId, driver));
        } catch (err) {
          if (err instanceof XError) throw err;
          // Playwright's messages can quote the page: keep them out of answers.
          if (err?.name === 'TimeoutError') throw new XError('x_timeout', 'the X page did not react in time');
          if (driver.open?.dead || driver.open?.page.isClosed()) throw new XError('x_unavailable', 'the X page closed, try again');
          throw err;
        } finally {
          scheduleIdleClose(userId, driver);
        }
      }));
    },

    /** Close the user's page so the next call starts from a fresh one. */
    reset(userId) {
      const driver = drivers.get(userId);
      return driver ? enqueue(driver, () => closePage(driver)) : Promise.resolve();
    },

    /** Forget a user whose session was deleted. */
    async forget(userId) {
      const driver = drivers.get(userId);
      if (!driver) return;
      drivers.delete(userId);
      await closePage(driver);
    },

    /** Close every page. */
    async closeAll() {
      await Promise.allSettled([...drivers.values()].map(closePage));
      drivers.clear();
    },
  };
}
