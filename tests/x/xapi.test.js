import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, test } from '@jest/globals';
import { createXApi, errorOf, graphqlRequest } from '../../plugins/x/xapi.js';
import { codeOf } from '../helpers/x-fixture.js';

const COOKIES = [{ name: 'ct0', value: 'csrf' }, { name: 'auth_token', value: 'secret' }];

/** A request as Playwright shows it. */
function request(url, { method = 'GET', body, authorization } = {}) {
  return { url: () => url, method: () => method, postData: () => body ?? null, headers: () => (authorization ? { authorization } : {}) };
}

/** A response as Playwright shows it. */
function response(req, status, body) {
  return { request: () => req, url: req.url, status: () => status, headers: () => ({}), text: async () => JSON.stringify(body) };
}

/** A page whose fetches get `answers` in order and whose modules hold `scanned`. */
function fakePage({ answers = [], scanned = {}, cookies = COOKIES } = {}) {
  const page = new EventEmitter();
  page.fetched = [];
  page.evaluate = async (code, arg) => {
    if (typeof code === 'string') return JSON.stringify(scanned);
    page.fetched.push(arg);
    return answers.shift();
  };
  page.context = () => ({ cookies: async () => cookies });
  page.waitForResponse = (wanted, { timeout }) => new Promise((resolve, reject) => {
    page.on('response', (r) => { if (wanted(r)) resolve(r); });
    setTimeout(() => reject(Object.assign(new Error('late'), { name: 'TimeoutError' })), timeout).unref();
  });
  return page;
}

/** An answer to a fetch. */
function answer(status, body, reset = null) {
  return { status, reset, text: JSON.stringify(body) };
}

/** Let the page send one request of X's own. */
function learn(page, op = 'Known', id = 'q1') {
  page.emit('request', request(`https://x.com/i/api/graphql/${id}/${op}?features=${encodeURIComponent('{"flag":true}')}`, { authorization: 'Bearer token' }));
}

describe('direct', () => {
  let page;
  let api;
  /** Set up a client that has seen one request. */
  function setUp(options) {
    page = fakePage(options);
    api = createXApi(page);
    learn(page);
  }
  beforeEach(() => { page = null; });

  test('uses what the page itself uses', async () => {
    setUp({ answers: [answer(200, { data: { ok: 1 } })] });
    expect(api.ready()).toBe(true);
    expect([api.knows('Known'), api.knows('Other')]).toEqual([true, false]);
    expect(await api.direct('Known', { a: 1 })).toEqual({ data: { ok: 1 } });
    const url = new URL(page.fetched[0].url);
    expect(url.pathname).toBe('/i/api/graphql/q1/Known');
    expect(JSON.parse(url.searchParams.get('variables'))).toEqual({ a: 1 });
    expect(JSON.parse(url.searchParams.get('features'))).toEqual({ flag: true });
    expect(page.fetched[0].headers).toMatchObject({ authorization: 'Bearer token', 'x-csrf-token': 'csrf' });
  });

  test('looks up an unknown query id, and a stale one after a 404', async () => {
    setUp({ scanned: { Known: 'q2', Other: 'o1' }, answers: [answer(404, {}), answer(200, { data: 1 })] });
    await api.direct('Known', {});
    expect(page.fetched.map((f) => new URL(f.url).pathname)).toEqual(['/i/api/graphql/q1/Known', '/i/api/graphql/q2/Known']);
    expect(api.knows('Other')).toBe(true);
    expect(await codeOf(() => api.direct('Gone', {}))).toBe('x_unavailable');
  });

  test('adds the features X says are missing', async () => {
    setUp({ answers: [
      answer(400, { errors: [{ message: 'The following features cannot be null: new_a, new_b' }] }),
      answer(200, { data: 1 }),
    ] });
    await api.direct('Known', {});
    expect(JSON.parse(new URL(page.fetched[1].url).searchParams.get('features'))).toEqual({ flag: true, new_a: false, new_b: false });
  });

  test('failures have a code', async () => {
    setUp({ answers: [{ failed: 'timeout' }, { failed: 'network' }] });
    expect(await codeOf(() => api.rest('1.1/a.json?b=1'))).toBe('x_timeout');
    expect(await codeOf(() => api.rest('1.1/a.json'))).toBe('x_unavailable');
    setUp({ cookies: [] });
    expect(await codeOf(() => api.rest('1.1/a.json'))).toBe('x_not_logged_in');
  });

  test('a request to another site teaches nothing', async () => {
    page = fakePage();
    api = createXApi(page);
    page.emit('request', request('https://evil.example/i/api/graphql/q/Known', { authorization: 'Bearer other' }));
    expect([api.ready(), api.knows('Known')]).toEqual([false, false]);
    expect(await codeOf(() => api.rest('1.1/a.json'))).toBe('x_unavailable');
  });
});

describe('capture', () => {
  test('returns the answer X gets, and tells the trigger', async () => {
    const page = fakePage();
    const seen = [];
    const wanted = request('https://x.com/i/api/graphql/q/Op', { method: 'POST', body: '{"variables":{"id":"2"}}' });
    const body = await createXApi(page).capture('Op', async (answered) => {
      seen.push(answered());
      page.emit('response', response(request('https://x.com/i/api/graphql/q/Op', { method: 'OPTIONS' }), 200, 'preflight'));
      page.emit('response', response(request('https://x.com/i/api/graphql/q/Op?variables=%7B%22id%22%3A%221%22%7D'), 200, 'other'));
      page.emit('response', response(wanted, 200, { data: 'mine' }));
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      seen.push(answered());
    }, { accept: ({ id }) => id === '2' });
    expect(body).toEqual({ data: 'mine' });
    expect(seen).toEqual([false, true]);
  });

  test('matches a REST address, reports a refusal and a silence', async () => {
    const page = fakePage();
    const api = createXApi(page);
    const refused = response(request('https://api.x.com/1.1/mutes/users/create.json', { method: 'POST' }), 403, { errors: [{ code: 1, message: 'no' }] });
    expect(await codeOf(() => api.capture(/\/1\.1\/mutes/, () => { page.emit('response', refused); }))).toBe('x_unavailable');
    expect(await codeOf(() => api.capture('Op', () => {}, { timeoutMs: 5 }))).toBe('x_timeout');
  });
});

describe('answers', () => {
  test.each([
    [200, { data: {} }, undefined],
    [200, { data: {}, errors: [{ code: 1 }] }, undefined],
    [200, { errors: [{ code: 1 }] }, 'x_unavailable'],
    [200, undefined, 'x_unavailable'],
    [401, {}, 'x_not_logged_in'],
    [200, { errors: [{ code: 32 }] }, 'x_not_logged_in'],
    [429, undefined, 'x_rate_limited'],
    [403, { errors: [{ code: 144, message: 'none' }] }, 'x_not_found'],
    [404, { errors: [{ code: 34, message: 'none' }] }, 'x_unavailable'],
  ])('HTTP %i with %j', (status, body, code) => {
    expect(errorOf('Op', { status, body })?.code).toBe(code);
  });

  test('a limit says when it ends', () => {
    expect(errorOf('Op', { status: 429, reset: '1700000000' }).retryAt).toBe(1700000000000);
    expect(errorOf('Op', { status: 429 }).retryAt).toBeUndefined();
  });

  test('only GraphQL requests are read', () => {
    expect(graphqlRequest(request('https://x.com/i/api/1.1/a.json'))).toBeNull();
    expect(graphqlRequest(request('https://api.x.com/graphql/q/Op'))).toEqual({ id: 'q', op: 'Op', variables: {}, features: {} });
  });
});
