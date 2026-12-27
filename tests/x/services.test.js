import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { ensureState } from '../../plugins/x/actions/confirm.js';
import { resolveUploads } from '../../plugins/x/actions/uploads.js';
import { checkArguments } from '../../plugins/x/arguments.js';
import { readConfig } from '../../plugins/x/config.js';
import { XError } from '../../plugins/x/errors.js';
import { createPacer } from '../../plugins/x/pacing.js';
import { createStateStore } from '../../plugins/x/state.js';
import { codeOf } from '../helpers/x-fixture.js';

let dir;

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'x-plugin-')); });
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe('arguments', () => {
  const schema = {
    properties: {
      id: { type: 'string', pattern: '^\\d+$', maxLength: 5 },
      text: { type: 'string', minLength: 1 },
      on: { type: 'boolean' },
      limit: { type: 'integer', minimum: 1, maximum: 9 },
      kind: { type: 'string', enum: ['a', 'b'] },
      files: { type: 'array', items: { type: 'string' }, maxItems: 2 },
    },
    required: ['id'],
  };

  test('keeps known arguments and drops empty ones', () => {
    const args = { id: '1', on: false, limit: 9, kind: 'a', files: ['f'] };
    expect(checkArguments({ ...args, text: null }, schema)).toEqual(args);
  });

  test.each([
    [{}], [{ id: 1 }], [{ id: 'x' }], [{ id: '123456' }], [{ id: '1', text: '' }], [{ id: '1', on: 'true' }], [{ id: '1', limit: 0 }],
    [{ id: '1', limit: 10 }], [{ id: '1', limit: 1.5 }], [{ id: '1', kind: 'c' }], [{ id: '1', files: 'f' }], [{ id: '1', files: [1] }],
    [{ id: '1', files: ['a', 'b', 'c'] }], [{ id: '1', other: 1 }], [{ id: '1', constructor: 1 }],
  ])('refuses %j', async (body) => {
    expect(await codeOf(() => checkArguments(body, schema))).toBe('invalid_argument');
  });
});

describe('confirmation', () => {
  /** Run with checks that give `states` in order. */
  function run(states, options = {}) {
    return ensureState({ check: async () => states.shift(), attempt: async () => {}, pause: async () => {}, ...options });
  }
  /** An attempt that fails with an error of the plugin. */
  function failing(code) {
    return { attempt: async () => { throw new XError(code, 'why'); } };
  }

  test('nothing is done when it is already so', async () => {
    expect(await run([true], failing('x_unavailable'))).toEqual({ changed: false });
  });

  test("X's answer is enough, unless it cannot be trusted", async () => {
    expect(await run([false])).toEqual({ changed: true });
    expect(await run([false, false, true], { trustAnswer: false })).toEqual({ changed: true });
    expect(await codeOf(() => run([false, false, false, false], { trustAnswer: false }))).toBe('x_action_unconfirmed');
  });

  test('after a failure the state decides', async () => {
    expect(await run([false, true], failing('x_timeout'))).toEqual({ changed: true });
    expect(await codeOf(() => run([false, false, false, false], failing('x_timeout')))).toBe('x_action_unconfirmed');
    expect(await codeOf(() => run([false, false, false, false], failing('x_unavailable')))).toBe('x_unavailable');
    expect(await codeOf(() => run([false], failing('x_rate_limited')))).toBe('x_rate_limited');
  });

  test('an unreadable state is not reported as done', async () => {
    let calls = 0;
    const check = async () => {
      calls += 1;
      if (calls > 1) throw new XError('x_timeout', 'late');
      return false;
    };
    expect(await codeOf(() => run([], { check, ...failing('x_unavailable') }))).toBe('x_action_unconfirmed');
  });
});

describe('pacing', () => {
  test('writes of a user are spaced from the end of the last one', async () => {
    let time = 1000;
    const slept = [];
    const pacer = createPacer({ minIntervalMs: 100, now: () => time, sleep: async (ms) => { slept.push(ms); time += ms; }, random: () => 0 });
    await pacer.beforeWrite('u');
    time += 500;
    pacer.afterWrite('u');
    await pacer.beforeWrite('other');
    await pacer.beforeWrite('u');
    expect(slept).toEqual([100]);
    pacer.forget('u');
    await pacer.beforeWrite('u');
    expect(slept).toEqual([100]);
    await pacer.think();
    expect(slept).toEqual([100, 500]);
  });
});

describe('markers', () => {
  test('survive a restart in a private file that does not name the user', async () => {
    const stateDir = path.join(dir, 'x');
    expect(await createStateStore(stateDir).load('user')).toEqual({ notifications: null, bell: null });
    await createStateStore(stateDir).save('user', { notifications: '12', bell: null });
    expect(await createStateStore(stateDir).load('user')).toEqual({ notifications: '12', bell: null });
    const files = await fs.readdir(stateDir);
    expect(files).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.json$/)]);
    const { mode } = await fs.stat(path.join(stateDir, files[0]));
    expect(mode & 0o777).toBe(0o600);
    await fs.writeFile(path.join(stateDir, files[0]), '{broken');
    expect(await createStateStore(stateDir).load('user')).toEqual({ notifications: null, bell: null });
  });

  test('stay in memory without a directory', async () => {
    const store = createStateStore(null);
    await store.save('user', { notifications: '12', bell: 'junk' });
    expect(await store.load('user')).toEqual({ notifications: '12', bell: null });
  });
});

describe('settings', () => {
  test('defaults, own values, and wrong ones ignored with a warning', () => {
    const logs = [];
    const log = (...entry) => logs.push(entry);
    expect(readConfig({}, { uploadsDir: '/up' }, log, {})).toEqual({
      pollIntervalMs: 30000, minPollIntervalMs: 15000, minWriteIntervalMs: 3000, idlePageMs: 300000, stateDir: null, uploadsDir: '/up', chatPin: null,
    });
    const env = { CAMOFOX_PROFILE_DIR: '/profiles', CAMOFOX_X_CHAT_PIN: '0123' };
    expect(readConfig({ pollIntervalMs: 60000 }, {}, log, env)).toMatchObject({ pollIntervalMs: 60000, stateDir: '/profiles/x', chatPin: '0123' });
    expect(logs).toEqual([]);
    expect(readConfig({ pollIntervalMs: 1, idlePageMs: 'x' }, {}, log, { CAMOFOX_X_CHAT_PIN: '98765' })).toMatchObject({ pollIntervalMs: 30000, idlePageMs: 300000, chatPin: null });
    expect(logs).toHaveLength(3);
    expect(JSON.stringify(logs)).not.toContain('98765');
  });
});

describe('uploads', () => {
  test('only regular files inside the directory', async () => {
    const uploads = path.join(dir, 'uploads');
    await fs.mkdir(path.join(uploads, 'folder'), { recursive: true });
    await fs.mkdir(path.join(dir, 'uploads-other'));
    const outside = path.join(dir, 'uploads-other', 'secret.png');
    for (const file of [path.join(uploads, 'a.png'), outside]) await fs.writeFile(file, 'x');
    await fs.symlink(outside, path.join(uploads, 'link.png'));
    expect(await resolveUploads(uploads, [path.join(uploads, 'a.png')])).toEqual([await fs.realpath(path.join(uploads, 'a.png'))]);
    const refused = [outside, 'a.png', path.join(uploads, 'link.png'), path.join(uploads, 'folder'), path.join(uploads, 'none.png'), `${uploads}/../uploads-other/secret.png`];
    for (const file of refused) expect(await codeOf(() => resolveUploads(uploads, [file]))).toBe('invalid_argument');
    expect(await codeOf(() => resolveUploads(undefined, ['/a']))).toBe('invalid_argument');
    expect(await resolveUploads(undefined, [])).toEqual([]);
  });
});
