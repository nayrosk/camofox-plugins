/** Small helpers to act on an X page the way a person does. */
import { XError } from './errors.js';

const ACTION_TIMEOUT_MS = 10000;
const TYPE_DELAY_MS = 25;

/** Collapse white space, so text can be compared with what a page shows. */
export function squash(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** Helpers bound to one page. */
export function createUi(page, pacer) {
  /** First element of a selector, waiting until it shows up. */
  async function find(selector, timeoutMs = ACTION_TIMEOUT_MS) {
    const element = page.locator(selector).first();
    try {
      await element.waitFor({ state: 'visible', timeout: timeoutMs });
    } catch (err) {
      if (err?.name !== 'TimeoutError') throw err;
      throw new XError('x_unavailable', `X's page does not show ${selector}`);
    }
    return element;
  }

  return {
    find,

    /** Open an address and wait for the document. */
    async goto(url, timeoutMs = 30000) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      } catch (err) {
        if (err?.name === 'TimeoutError') throw new XError('x_timeout', 'the X page did not load in time');
        throw new XError('x_unavailable', 'the X page did not load');
      }
    },

    /** Whether an element is there now. */
    async has(selector) {
      return (await page.locator(selector).count()) > 0;
    },

    /** Which of these selectors shows up first. */
    async firstOf(selectors, timeoutMs = ACTION_TIMEOUT_MS) {
      await find(selectors.join(', '), timeoutMs);
      for (const selector of selectors) {
        if (await page.locator(selector).first().isVisible()) return selector;
      }
      return selectors.at(-1);
    },

    /** Pause, then click. */
    async click(selector) {
      const element = await find(selector);
      await pacer.think();
      await element.click({ timeout: ACTION_TIMEOUT_MS });
    },

    /** Type text into a field with the keyboard. */
    async type(selector, text) {
      const element = await find(selector);
      await element.click({ timeout: ACTION_TIMEOUT_MS });
      await element.pressSequentially(text, { delay: TYPE_DELAY_MS, timeout: ACTION_TIMEOUT_MS + text.length * 100 });
      return element;
    },

    /** Replace the content of a plain input or textarea. */
    async replace(selector, text) {
      const element = await find(selector);
      await element.click({ timeout: ACTION_TIMEOUT_MS });
      await element.fill(text, { timeout: ACTION_TIMEOUT_MS });
    },
  };
}
