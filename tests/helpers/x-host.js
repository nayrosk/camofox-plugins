/** A camofox session with one fake X page, for the driver and the whole plugin. */
import { EventEmitter } from 'node:events';

export const ME = '42';

/** Cookies of a logged-in session. */
export function loggedIn(me = ME) {
  return [{ name: 'auth_token', value: 'secret' }, { name: 'ct0', value: 'csrf' }, { name: 'twid', value: `u%3D${me}` }];
}

/** A page that loads X at once and answers fetches with `answer(url)`. */
function createPage({ answer, cookies, landing }) {
  const page = new EventEmitter();
  let url = 'about:blank';
  let closed = false;
  page.visited = [];
  page.close = () => { closed = true; };
  page.isClosed = () => closed;
  page.url = () => url;
  page.context = () => ({ cookies: async () => cookies });
  page.waitForTimeout = async () => {};
  page.goto = async (target) => {
    url = landing ?? target;
    page.visited.push(target);
    page.emit('request', {
      url: () => 'https://x.com/i/api/graphql/q/NotificationsTimeline',
      method: () => 'GET',
      postData: () => null,
      headers: () => ({ authorization: 'Bearer token' }),
    });
  };
  page.evaluate = async (code, arg) => {
    if (typeof code === 'string') return JSON.stringify({ UserByRestId: 'q', UserByScreenName: 'q', TweetResultByRestId: 'q' });
    const { status = 200, body } = await answer(new URL(arg.url));
    return { status, reset: null, text: JSON.stringify(body) };
  };
  return page;
}

/** The parts of the plugin context that deal with the browser, and what they did. */
export function fakeBrowser({ answer = () => ({ body: {} }), landing } = {}) {
  const browser = { pages: [], released: 0, cookies: loggedIn(), landing, session: null };
  browser.newSession = () => { browser.session = { context: { cookies: async () => browser.cookies } }; };
  browser.newSession();
  browser.ctx = {
    getSession: async () => browser.session,
    withUserLimit: (userId, run) => run(),
    safeError: () => 'internal error',
    createLeasedPage: async () => {
      const page = createPage({ answer, cookies: browser.cookies, landing: browser.landing });
      browser.pages.push(page);
      return { page, lease: {} };
    },
    closeLeasedPage: async (session, page) => {
      page.close();
      browser.released += 1;
    },
  };
  return browser;
}
