import { beforeEach, describe, expect, test } from '@jest/globals';
import { XError } from '../../plugins/x/errors.js';
import { parseBellPosts } from '../../plugins/x/parse.js';
import { createWatchers } from '../../plugins/x/watcher.js';
import { fixture } from '../helpers/x-fixture.js';

const CONFIG = { pollIntervalMs: 30000, minPollIntervalMs: 15000 };

let world;

/** Notifications response whose entries have these positions, all recommendations unless `bell`. */
function notifications(positions, { cursor, bell } = {}) {
  const entries = positions.map((sortIndex) => ({
    entryId: `notification-${sortIndex}`,
    sortIndex: String(sortIndex),
    content: { itemContent: {
      itemType: 'TimelineNotification',
      notification_icon: bell ? 'bell_icon' : 'recommendation_icon',
      rich_message: { text: `n${sortIndex}` },
      timestamp_ms: '1700000000000',
    } },
  }));
  if (cursor) entries.push({ entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value: cursor } });
  const timeline = { instructions: [{ entries }] };
  return { data: { viewer_v2: { user_results: { result: { notification_timeline: { timeline } } } } } };
}

/** Bell posts response without any post. */
const NO_BELL_POSTS = { globalObjects: {}, timeline: { instructions: [] } };

beforeEach(() => {
  const saved = new Map();
  world = { answers: [], bell: NO_BELL_POSTS, published: [], resets: 0, timers: [], logs: [], saved, now: 1700000000000 };
  const api = {
    direct: async () => {
      const next = world.answers.shift();
      if (next instanceof Error) throw next;
      return next ?? notifications([]);
    },
    rest: async () => world.bell,
  };
  world.watchers = createWatchers({
    drivers: { run: async (userId, task) => task({ api }), reset: async () => { world.resets += 1; } },
    state: {
      load: async (userId) => saved.get(userId) ?? { notifications: null, bell: null },
      save: async (userId, markers) => { saved.set(userId, markers); },
    },
    publish: (userId, type, data) => world.published.push([type, data]),
    log: (...entry) => world.logs.push(entry),
    config: CONFIG,
    now: () => world.now,
    random: () => 0.5,
    setTimer: (run, delay) => { world.timers.push({ run, delay }); return world.timers.length; },
    clearTimer: () => {},
  });
});

/** Fire the last planned turn and wait for the next plan. */
async function nextTurn() {
  world.timers.at(-1).run();
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
  await new Promise((resolve) => { setImmediate(resolve); });
}

describe('watcher', () => {
  test('the first start only notes where it is, then new items come oldest first', async () => {
    world.answers = [notifications([12, 10])];
    expect(await world.watchers.start('u')).toMatchObject({ watching: true, failures: 0, published: 0, lastError: null });
    expect(world.published).toEqual([]);
    expect(world.saved.get('u')).toEqual({ notifications: '12', bell: '0' });
    expect(world.timers[0].delay).toBe(30000);
    world.answers = [notifications([14, 13, 12, 10])];
    await nextTurn();
    expect(world.published.map(([type, data]) => [type, data.sortIndex])).toEqual([['x.notification', '13'], ['x.notification', '14']]);
    expect(world.saved.get('u').notifications).toBe('14');
    expect(world.watchers.status('u').published).toBe(2);
  });

  test('a restart resumes from the saved position, reading more pages if needed', async () => {
    world.saved.set('u', { notifications: '10', bell: null });
    world.answers = [notifications([13, 12], { cursor: 'more' }), notifications([11, 10], { cursor: 'older' })];
    await world.watchers.start('u');
    expect(world.published.map(([, data]) => data.sortIndex)).toEqual(['11', '12', '13']);
  });

  test('too many missed notifications are announced as a gap', async () => {
    world.saved.set('u', { notifications: '1', bell: null });
    const page = (from) => notifications(Array.from({ length: 40 }, (_, i) => from - i), { cursor: 'more' });
    world.answers = [page(1000), page(960), page(920)];
    await world.watchers.start('u');
    expect(world.published[0]).toEqual(['x.watch.gap', { published: 100 }]);
    expect(world.published).toHaveLength(101);
    expect(world.saved.get('u').notifications).toBe('1000');
  });

  test('a bell notification brings the posts, once', async () => {
    world.saved.set('u', { notifications: '10', bell: null });
    world.bell = fixture('rest.notifications.device_follow');
    const count = parseBellPosts(world.bell).length;
    world.answers = [notifications([11], { bell: true })];
    await world.watchers.start('u');
    expect(world.published.map(([type]) => type)).toEqual(['x.notification', ...Array(count).fill('x.post')]);
    expect(world.published[1][1].post.id).toMatch(/^\d+$/);
    world.answers = [notifications([12], { bell: true })];
    await nextTurn();
    expect(world.published.map(([type]) => type).slice(count + 1)).toEqual(['x.notification']);
  });

  test('failures slow it down, reset the page and are visible', async () => {
    const down = () => new XError('x_unavailable', 'down');
    world.answers = [down(), down(), down()];
    expect(await world.watchers.start('u')).toMatchObject({ watching: true, failures: 1, lastError: 'x_unavailable' });
    await nextTurn();
    await nextTurn();
    expect(world.timers.map((t) => t.delay)).toEqual([30000, 60000, 120000]);
    expect(world.resets).toBe(1);
    expect(world.logs).toHaveLength(3);
    await nextTurn();
    expect(world.watchers.status('u')).toMatchObject({ failures: 0, lastError: null, lastSuccessAt: expect.any(String) });
  });

  test('a limit is respected until X lifts it', async () => {
    world.answers = [new XError('x_rate_limited', 'slow down', { retryAt: world.now + 900000 })];
    await world.watchers.start('u');
    expect(world.timers[0].delay).toBe(900000);
  });

  test('a lost session ends the watch and is announced', async () => {
    world.answers = [new XError('x_not_logged_in', 'gone')];
    expect(await world.watchers.start('u')).toEqual({ watching: false });
    expect(world.published).toEqual([['x.session.expired', { message: 'gone' }]]);
    expect(world.timers).toEqual([]);
  });

  test('starting again changes the interval; stopping ends it', async () => {
    await world.watchers.start('u');
    expect(await world.watchers.start('u', 60000)).toMatchObject({ intervalMs: 60000 });
    expect(world.timers).toHaveLength(1);
    expect([world.watchers.stop('u'), world.watchers.stop('u')]).toEqual([true, false]);
    await world.watchers.start('a');
    world.watchers.stopAll();
    expect(world.watchers.status('a')).toEqual({ watching: false });
  });
});
