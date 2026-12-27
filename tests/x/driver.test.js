import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createDrivers, PARKING_URL } from '../../plugins/x/driver.js';
import { codeOf } from '../helpers/x-fixture.js';
import { fakeBrowser, loggedIn, ME } from '../helpers/x-host.js';

let browser;
let drivers;

beforeEach(() => {
  browser = fakeBrowser();
  drivers = createDrivers({ ...browser.ctx, log: () => {} }, { config: { idlePageMs: 60000 }, pacer: { think: async () => {} } });
});

afterEach(async () => {
  await drivers.closeAll();
  jest.useRealTimers();
});

/** An error like the ones Playwright throws. */
function playwrightError(name) {
  return Object.assign(new Error('waiting for <b>private words</b>'), { name });
}

describe('drivers', () => {
  test('calls of a user share one page, one at a time', async () => {
    const order = [];
    const slow = drivers.run('u', async ({ me, page }) => {
      order.push('first starts');
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      order.push('first ends');
      return [me, page.visited];
    });
    const quick = drivers.run('u', async () => order.push('second'));
    expect(await slow).toEqual([ME, [PARKING_URL]]);
    await quick;
    expect(order).toEqual(['first starts', 'first ends', 'second']);
    expect(browser.pages).toHaveLength(1);
  });

  test('a failed call does not block the next one', async () => {
    expect(await codeOf(() => drivers.run('u', () => { throw playwrightError('TimeoutError'); }))).toBe('x_timeout');
    expect(await drivers.run('u', () => 'fine')).toBe('fine');
    await expect(drivers.run('u', () => { throw playwrightError('TimeoutError'); })).rejects.not.toThrow('private words');
  });

  test('a closed, crashed or outdated page is replaced', async () => {
    expect(await codeOf(() => drivers.run('u', ({ page }) => { page.close(); throw playwrightError('Error'); }))).toBe('x_unavailable');
    await drivers.run('u', ({ page }) => page.emit('crash'));
    await drivers.run('u', () => {});
    browser.newSession();
    await drivers.run('u', () => {});
    browser.cookies = loggedIn('43');
    expect(await drivers.run('u', ({ me }) => me)).toBe('43');
    expect(browser.pages).toHaveLength(5);
    expect(browser.released).toBe(4);
  });

  test('a logged-out session is reported and its page closed', async () => {
    await drivers.run('u', () => {});
    browser.cookies = [];
    expect(await codeOf(() => drivers.run('u', () => {}))).toBe('x_not_logged_in');
    expect(browser.released).toBe(1);
    browser.cookies = loggedIn();
    browser.landing = 'https://x.com/i/flow/login';
    const lateLogin = fakeBrowser({ landing: 'https://x.com/logout' });
    const other = createDrivers({ ...lateLogin.ctx, log: () => {} }, { config: { idlePageMs: 60000 }, pacer: {} });
    await other.run('u', () => {}).catch(() => {});
    await other.closeAll();
    expect(lateLogin.released).toBe(1);
  });

  test('an idle page is closed, and reset or forget close it at once', async () => {
    jest.useFakeTimers();
    await drivers.run('u', () => {});
    await jest.advanceTimersByTimeAsync(60000);
    expect(browser.released).toBe(1);
    await drivers.run('u', () => {});
    await drivers.reset('u');
    expect(browser.released).toBe(2);
    await drivers.run('u', () => {});
    await drivers.forget('u');
    await drivers.forget('unknown');
    await drivers.reset('unknown');
    expect(browser.released).toBe(3);
  });
});
