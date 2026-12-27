/**
 * X's own web API, called from an open X page: query ids, feature flags and
 * the public web token are the ones the page uses itself.
 */
import { XError } from './errors.js';

const API = 'https://x.com/i/api';
const GRAPHQL_RE = /^https:\/\/(?:api\.)?x\.com\/(?:i\/api\/)?graphql\/([^/?]+)\/([^/?]+)/;
const CAPTURE_TIMEOUT_MS = 20000;
const REQUEST_TIMEOUT_MS = 15000;
const MISSING_FEATURES_RE = /features cannot be null: ([\w, ]+)/;

// Runs in the page's own world ("mw:" is Camoufox's prefix for it): the query
// ids are only in the source of X's modules.
const SCAN_QUERY_IDS = `mw:(() => {
  const ids = {};
  for (const chunk of window.webpackChunk_twitter_responsive_web ?? []) {
    for (const module of Object.values(chunk[1])) {
      for (const m of String(module).matchAll(/queryId:"([^"]+)",operationName:"([^"]+)"/g)) ids[m[2]] = m[1];
    }
  }
  return JSON.stringify(ids);
})()`;

/** Runs in the page: one GET with the page's cookies. */
async function fetchInPage({ url, headers, timeoutMs }) {
  try {
    const response = await fetch(url, { headers, credentials: 'include', signal: AbortSignal.timeout(timeoutMs) });
    return { status: response.status, reset: response.headers.get('x-rate-limit-reset'), text: await response.text() };
  } catch (err) {
    return { failed: err?.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

/** Parse JSON, or return undefined. */
function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The error for an answer X gave instead of data, or null when the answer is usable. */
export function errorOf(op, { status, reset, body }) {
  const first = body?.errors?.[0];
  const code = first?.code ?? first?.extensions?.code;
  if (status === 401 || code === 32 || code === 89) return new XError('x_not_logged_in', 'X no longer accepts this session: import fresh cookies');
  if (status === 429 || code === 88) {
    const retryAt = Number(reset) > 0 ? Number(reset) * 1000 : undefined;
    return new XError('x_rate_limited', `X limits ${op} for now`, { retryAt });
  }
  if (status >= 200 && status < 300 && body !== undefined && !(first && !body.data)) return null;
  if ([17, 34, 50, 63, 144].includes(code) && status !== 404) return new XError('x_not_found', first.message);
  const reason = first?.message ? `: ${String(first.message).slice(0, 200)}` : '';
  return new XError('x_unavailable', `X refused ${op} (HTTP ${status})${reason}`);
}

/** Name and variables of a GraphQL request, or null for another request. */
export function graphqlRequest(request) {
  const match = GRAPHQL_RE.exec(request.url());
  if (!match) return null;
  const query = new URL(request.url()).searchParams;
  return {
    id: match[1],
    op: match[2],
    variables: tryJson(query.get('variables')) ?? tryJson(request.postData?.())?.variables ?? {},
    features: tryJson(query.get('features')) ?? {},
  };
}

/** API client bound to one page. Create it before the page loads X. */
export function createXApi(page) {
  const ids = new Map();
  const features = {};
  let bearer = null;

  page.on('request', (request) => {
    if (!request.url().startsWith('https://x.com/i/api/')) return;
    bearer = request.headers().authorization ?? bearer;
    const seen = graphqlRequest(request);
    if (!seen) return;
    ids.set(seen.op, seen.id);
    Object.assign(features, seen.features);
  });

  /** Read every query id the page knows. */
  async function scan() {
    const found = JSON.parse(await page.evaluate(SCAN_QUERY_IDS));
    for (const [op, id] of Object.entries(found)) ids.set(op, id);
  }

  /** GET from the page with X's own headers. */
  async function get(op, url) {
    const cookies = await page.context().cookies('https://x.com');
    const csrf = cookies.find((c) => c.name === 'ct0')?.value;
    if (!csrf || !cookies.some((c) => c.name === 'auth_token')) throw new XError('x_not_logged_in', 'no X session: import the cookies of x.com');
    if (!bearer) throw new XError('x_unavailable', 'the X page did not load');
    const answer = await page.evaluate(fetchInPage, {
      url,
      timeoutMs: REQUEST_TIMEOUT_MS,
      headers: {
        authorization: bearer,
        'x-csrf-token': csrf,
        'x-twitter-auth-type': 'OAuth2Session',
        'x-twitter-active-user': 'yes',
      },
    });
    if (answer.failed === 'timeout') throw new XError('x_timeout', `X did not answer ${op}`);
    if (answer.failed) throw new XError('x_unavailable', `${op}: the connection to X failed`);
    return { status: answer.status, reset: answer.reset, body: tryJson(answer.text) };
  }

  /** One GraphQL read with the current query id. */
  function query(op, variables) {
    const params = new URLSearchParams({ variables: JSON.stringify(variables), features: JSON.stringify(features) });
    return get(op, `${API}/graphql/${ids.get(op)}/${op}?${params}`);
  }

  return {
    /** Whether X's own code has called its API from this page. */
    ready: () => bearer !== null,

    /** Whether the query id of an operation is known. */
    knows: (op) => ids.has(op),

    /** GraphQL read. Refreshes the query id once when X does not know it. */
    async direct(op, variables) {
      if (!ids.has(op)) await scan();
      if (!ids.has(op)) throw new XError('x_unavailable', `X's page no longer has ${op}`);
      let answer = await query(op, variables);
      const missing = MISSING_FEATURES_RE.exec(answer.body?.errors?.[0]?.message ?? '');
      if (missing) {
        for (const name of missing[1].split(',')) features[name.trim()] ??= false;
        answer = await query(op, variables);
      }
      if (answer.status === 404) {
        const before = ids.get(op);
        await scan();
        if (ids.get(op) !== before) answer = await query(op, variables);
      }
      const error = errorOf(op, answer);
      if (error) throw error;
      return answer.body;
    },

    /** REST read. */
    async rest(path) {
      const answer = await get(path.split('?')[0], `${API}/${path}`);
      const error = errorOf(path.split('?')[0], answer);
      if (error) throw error;
      return answer.body;
    },

    /**
     * Run `trigger` and return the body of the answer X's own code gets for
     * `match`: a GraphQL operation name, or a pattern for a REST address.
     * `trigger` receives a function telling whether the answer is there.
     */
    async capture(match, trigger, { timeoutMs = CAPTURE_TIMEOUT_MS, accept = () => true } = {}) {
      const wanted = (response) => {
        const request = response.request();
        if (request.method() === 'OPTIONS') return false;
        if (match instanceof RegExp) return match.test(response.url());
        const seen = graphqlRequest(request);
        return seen?.op === match && accept(seen.variables);
      };
      const label = match instanceof RegExp ? 'the request' : match;
      let answered = false;
      const pending = page.waitForResponse(wanted, { timeout: timeoutMs }).catch((err) => {
        if (err?.name === 'TimeoutError') return new XError('x_timeout', `X's page did not send ${label}`);
        return new XError('x_unavailable', 'the X page closed');
      }).finally(() => { answered = true; });
      await trigger(() => answered);
      const response = await pending;
      if (response instanceof XError) throw response;
      const answer = {
        status: response.status(),
        reset: response.headers()['x-rate-limit-reset'],
        body: tryJson(await response.text().catch(() => '')),
      };
      const error = errorOf(label, answer);
      if (error) throw error;
      return answer.body;
    },
  };
}
