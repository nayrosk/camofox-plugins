import { afterEach, describe, expect, test } from '@jest/globals';
import * as plugin from '../../plugins/events/index.js';
import { hostPlugin, parityProblems } from '../helpers/plugin-host.js';

let host;

/** Start the plugin with the given settings. */
async function start(settings) {
  host = await hostPlugin(plugin, { name: 'events', settings });
  return host;
}

/** Read the events of a user without waiting. */
async function read(userId, query = '') {
  const res = await fetch(`${host.base}/events?userId=${userId}&timeoutMs=0${query}`);
  return res.json();
}

afterEach(async () => {
  await host?.close();
  host = null;
});

describe('events plugin', () => {
  test('every route is a tool or listed as HTTP only', async () => {
    await start();
    expect(parityProblems(plugin, host, 'events')).toEqual([]);
    expect(host.tools.map((t) => t.name)).toEqual(['camofox_events_wait']);
  });

  test('every route goes through auth', async () => {
    await start();
    for (const [method, path] of [['GET', '/events'], ['GET', '/events/stream'], ['DELETE', '/events']]) {
      const res = await fetch(`${host.base}${path}?userId=u`, { method, headers: { 'x-refuse': '1' } });
      expect(res.status).toBe(403);
    }
  });

  test('a plugin publishes over the bus and a long-poll gets the event', async () => {
    await start();
    const pending = fetch(`${host.base}/events?userId=u&timeoutMs=5000`).then((r) => r.json());
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    host.events.emit('plugin:event', { userId: 'u', source: 'x', type: 'x.post', data: { id: '1' } });
    const { events, missed } = await pending;
    expect(missed).toBe(false);
    expect(events).toEqual([expect.objectContaining({ source: 'x', type: 'x.post', data: { id: '1' } })]);
    expect((await read('other')).events).toEqual([]);
  });

  test('a bad event is logged without its data and does not throw', async () => {
    await start();
    host.events.emit('plugin:event', { userId: 'u', source: 'x', type: 'Bad Type', data: 'private words' });
    host.events.emit('plugin:event', { source: 'x', type: 'x.post' });
    host.events.emit('plugin:event', undefined);
    expect(host.logs.filter((l) => l.level === 'warn')).toHaveLength(3);
    expect(JSON.stringify(host.logs)).not.toContain('private words');
    expect((await read('undefined')).events).toEqual([]);
  });

  test('events survive a session timeout and go away with an explicit delete', async () => {
    await start();
    const publish = () => host.events.emit('plugin:event', { userId: 'u', source: 'x', type: 'x.post' });
    publish();
    host.events.emit('session:destroyed', { userId: 'u', reason: 'session_timeout' });
    expect((await read('u')).events).toHaveLength(1);
    host.events.emit('session:destroyed', { userId: 'u', reason: 'api_delete_session' });
    expect((await read('u')).events).toEqual([]);
    publish();
    expect((await fetch(`${host.base}/events`, { method: 'DELETE' })).status).toBe(400);
    expect((await fetch(`${host.base}/events?userId=u`, { method: 'DELETE' })).status).toBe(200);
    expect((await read('u')).events).toEqual([]);
  });

  test('limits come from the settings; a wrong one is reported and ignored', async () => {
    await start({ enabled: true, maxEventsPerUser: 1, maxAgeMs: 'soon' });
    for (const type of ['x.a', 'x.b']) host.events.emit('plugin:event', { userId: 'u', source: 'x', type });
    expect((await read('u')).events.map((e) => e.type)).toEqual(['x.b']);
    expect(host.logs).toEqual([expect.objectContaining({ level: 'warn', fields: { setting: 'maxAgeMs' } })]);
  });
});
