import { afterEach, describe, expect, test } from '@jest/globals';
import * as plugin from '../../plugins/x/index.js';
import { hostPlugin, parityProblems } from '../helpers/plugin-host.js';
import { fixture } from '../helpers/x-fixture.js';
import { fakeBrowser } from '../helpers/x-host.js';

let host;
let browser;

/** Start the plugin on a fake browser. */
async function start(options) {
  browser = fakeBrowser(options);
  host = await hostPlugin(plugin, { name: 'x', ctx: browser.ctx });
}

/** Call a tool's route. */
async function call(tool, body, headers = {}) {
  const res = await fetch(`${host.base}/x/${tool}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

afterEach(async () => {
  await host?.close();
  host = null;
});

describe('x plugin', () => {
  test('every route is a tool, goes through auth and needs a user', async () => {
    await start();
    expect(parityProblems(plugin, host, 'x')).toEqual([]);
    for (const { path } of host.routes) {
      const tool = path.split('/').at(-1);
      expect((await call(tool, { userId: 'u' }, { 'x-refuse': '1' })).status).toBe(403);
      expect((await call(tool, {})).body.code).toBe('invalid_argument');
    }
    expect(browser.pages).toEqual([]);
  });

  test('tool schemas do not declare what camofox adds, and require only known arguments', async () => {
    await start();
    for (const { name, inputSchema, description } of host.tools) {
      const known = Object.keys(inputSchema.properties);
      expect([name, known.filter((key) => ['userId', 'sessionKey'].includes(key))]).toEqual([name, []]);
      expect(known).toEqual(expect.arrayContaining(inputSchema.required ?? []));
      expect(description.length).toBeGreaterThan(10);
    }
  });

  test('a read goes through the page and returns a model', async () => {
    const asked = [];
    await start({ answer: (url) => { asked.push(JSON.parse(url.searchParams.get('variables'))); return { body: fixture('UserByScreenName') }; } });
    const { status, body } = await call('get_user', { userId: 'u', screenName: '@someone' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ screenName: expect.any(String), viewer: { following: expect.any(Boolean) } });
    expect(asked).toEqual([{ screen_name: 'someone' }]);
  });

  test("X's refusals keep their code and status", async () => {
    await start({ answer: () => ({ status: 429, body: {} }) });
    expect(await call('get_user', { userId: 'u', screenName: 'a' })).toMatchObject({ status: 429, body: { code: 'x_rate_limited' } });
    browser.cookies = [];
    expect(await call('get_user', { userId: 'u', screenName: 'a' })).toMatchObject({ status: 409, body: { code: 'x_not_logged_in' } });
    expect(await call('session_status', { userId: 'u' })).toEqual({ status: 200, body: { loggedIn: false } });
  });

  test('impossible requests are refused before acting', async () => {
    await start({ answer: () => ({ body: fixture('UserByScreenName') }) });
    const refused = [
      ['post', {}], ['post', { text: 'a', replyTo: '1', quote: '2' }], ['post', { text: 'a', mediaPaths: ['/etc/hostname'] }],
      ['dm_send', { text: 'a' }], ['dm_send', { text: 'a', conversationId: '1-2', screenName: 'b' }], ['update_profile', {}],
    ];
    const answers = await Promise.all(refused.map(([tool, args], i) => call(tool, { userId: `u${i}`, ...args })));
    expect(answers.map(({ body }) => body.code)).toEqual(refused.map(() => 'invalid_argument'));
  });

  test('watching publishes nothing on its first read and ends with the session', async () => {
    const body = { data: { viewer_v2: { user_results: { result: { notification_timeline: { timeline: { instructions: [] } } } } } } };
    await start({ answer: (url) => ({ body: url.pathname.includes('device_follow') ? { globalObjects: {}, timeline: { instructions: [] } } : body }) });
    const published = [];
    host.events.on('plugin:event', (event) => published.push(event));
    expect((await call('watch_start', { userId: 'u' })).body).toMatchObject({ watching: true, lastError: null });
    await host.events.emitAsync('session:destroyed', { userId: 'u', reason: 'session_timeout' });
    expect((await call('watch_status', { userId: 'u' })).body.watching).toBe(true);
    await host.events.emitAsync('session:destroyed', { userId: 'u', reason: 'api_delete_session' });
    expect((await call('watch_status', { userId: 'u' })).body).toEqual({ watching: false });
    expect(browser.released).toBe(1);
    expect(published).toEqual([]);
  });

  test('an event nobody receives is reported', async () => {
    await start();
    browser.cookies = [];
    expect((await call('watch_start', { userId: 'u' })).body).toEqual({ watching: false });
    expect(host.logs).toEqual([expect.objectContaining({ level: 'warn', fields: { userId: 'u', type: 'x.session.expired' } })]);
  });
});
