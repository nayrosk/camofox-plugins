/**
 * Direct messages. X encrypts them end to end, so their text only exists on
 * the chat page, and dates only as the page writes them.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { XError } from '../errors.js';
import { getUser } from '../reads.js';
import { squash } from '../ui.js';
import { unconfirmed } from './confirm.js';

const PIN_FIELD = '[data-testid="pin-code-input-container"] input';
const COMPOSER = '[data-testid="dm-composer-textarea"]';
const MESSAGE = '[data-dm-message-row]';
const CONVERSATION = '[data-testid^="dm-conversation-item-"]';
const INBOX_LOADED = `${CONVERSATION}, [data-testid="dm-cold-inbox-header"]`;
const CONVERSATION_LOADED = `${MESSAGE}, [data-testid="dm-conversation-header-item"]`;
const LOAD_TIMEOUT_MS = 25000;
const SETTLE_MS = 1500;
const SEND_TIMEOUT_MS = 15000;
const MAX_SCROLLS = 15;

// Accounts whose PIN X refused. Trying again could lock the chat for good.
const refusedPins = new Set();

/**
 * Open a chat page, entering the PIN when X asks for it. The page first draws
 * an empty chat, even when it is about to ask for the PIN: only `loaded`, a
 * selector for real content, tells that it is open.
 */
async function openChat({ me, page, ui }, config, { path, loaded }) {
  await ui.goto(`https://x.com${path}`);
  if (await ui.firstOf([PIN_FIELD, loaded], LOAD_TIMEOUT_MS) === PIN_FIELD) {
    if (!config.chatPin) throw new XError('x_chat_locked', 'X asks for the chat PIN: set CAMOFOX_X_CHAT_PIN');
    if (refusedPins.has(me)) throw new XError('x_chat_locked', 'X refused the chat PIN. Fix CAMOFOX_X_CHAT_PIN and restart camofox');
    await ui.type(PIN_FIELD, config.chatPin);
    try {
      await page.locator(PIN_FIELD).first().waitFor({ state: 'hidden', timeout: LOAD_TIMEOUT_MS });
    } catch (err) {
      if (err?.name !== 'TimeoutError') throw err;
      refusedPins.add(me);
      throw new XError('x_chat_locked', 'X refused the chat PIN');
    }
    await ui.find(loaded, LOAD_TIMEOUT_MS);
  }
  await delay(SETTLE_MS);
}

/** Runs in the page: what each conversation row shows. */
function readConversations(rows) {
  return rows.map((row) => {
    const [title, shownTime, ...preview] = row.innerText.split('\n').map((line) => line.trim()).filter(Boolean);
    return { href: row.querySelector('a[href]')?.getAttribute('href'), title, shownTime, preview: preview.join(' ') };
  });
}

/** Runs in the page: what each message row shows. */
function readMessages(rows) {
  return rows.map((row) => ({
    id: row.dataset.dmMessageRow,
    fromMe: row.querySelector('[data-message-content-column]')?.dataset.messageContentColumn === 'sent',
    sender: row.querySelector('span[hidden][id$="-sender"]')?.textContent ?? null,
    shownTime: row.querySelector('span[hidden][id$="-time"]')?.textContent ?? null,
    text: row.querySelector('[data-message-text]')?.innerText ?? '',
    status: row.dataset.sendStatus ?? null,
  }));
}

/** Conversations of the inbox, most recent first. */
export async function listConversations(open, args, config) {
  await openChat(open, config, { path: '/i/chat', loaded: INBOX_LOADED });
  const rows = await open.page.locator(CONVERSATION).evaluateAll(readConversations);
  const items = rows.map(({ href, ...row }) => {
    const id = /^\/i\/chat\/([\w-]+)/.exec(href ?? '')?.[1];
    if (!id) throw new XError('x_parse_error', 'X changed its chat page: conversation address');
    return { id, ...row };
  });
  return { items };
}

/** Path of a conversation, from its id or the other account's name. */
async function conversationPath(open, { conversationId, screenName }) {
  if (Boolean(conversationId) === Boolean(screenName)) throw new XError('invalid_argument', 'give either conversationId or screenName');
  if (conversationId) return `/i/chat/${conversationId}`;
  const { id } = await getUser(open, { screenName });
  const [first, second] = BigInt(id) < BigInt(open.me) ? [id, open.me] : [open.me, id];
  return `/i/chat/${first}-${second}`;
}

/** Messages the page has loaded. */
function loadedMessages({ page }) {
  return page.locator(MESSAGE).evaluateAll(readMessages);
}

/** Last messages of a conversation, oldest first. */
export async function readConversation(open, { limit = 20, ...target }, config) {
  const { page } = open;
  await openChat(open, config, { path: await conversationPath(open, target), loaded: CONVERSATION_LOADED });
  let messages = await loadedMessages(open);
  await page.locator('[data-testid="dm-message-list"]').first().hover();
  // The page only keeps the rows near the view: gather them while going up.
  for (let i = 0; i < MAX_SCROLLS && messages.length > 0 && messages.length < limit; i += 1) {
    await page.mouse.wheel(0, -1200);
    await delay(SETTLE_MS / 2);
    const known = new Set(messages.map((m) => m.id));
    const older = (await loadedMessages(open)).filter((m) => !known.has(m.id));
    if (older.length === 0) break;
    messages = [...older, ...messages];
  }
  return { conversationId: new URL(page.url()).pathname.split('/').at(-1), items: messages.slice(-limit) };
}

/** Send a message and wait until the page shows it as sent. */
export async function sendMessage(open, { text, ...target }, config) {
  const { page, ui } = open;
  await openChat(open, config, { path: await conversationPath(open, target), loaded: CONVERSATION_LOADED });
  if (!(await ui.has(COMPOSER))) throw new XError('x_unavailable', 'X does not let this account write in this conversation');
  const before = new Set((await loadedMessages(open)).map((m) => m.id));
  await ui.replace(COMPOSER, text);
  await ui.click('[data-testid="dm-composer-send-button"]');
  const isNew = (m) => m.fromMe && m.status === 'sent' && !before.has(m.id) && squash(m.text) === squash(text);
  for (let waited = 0; waited < SEND_TIMEOUT_MS; waited += SETTLE_MS / 3) {
    const message = (await loadedMessages(open)).find(isNew);
    if (message) return { conversationId: new URL(page.url()).pathname.split('/').at(-1), message };
    await delay(SETTLE_MS / 3);
  }
  throw unconfirmed('the message does not show as sent');
}
