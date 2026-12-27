/** Actions on posts, done through X's own pages. */
import { XError } from '../errors.js';
import { parsePost } from '../parse.js';
import { findPost, requirePost } from '../reads.js';
import { squash } from '../ui.js';
import { ensureState, unconfirmed } from './confirm.js';
import { resolveUploads } from './uploads.js';

const FOCAL = 'article[tabindex="-1"]';
const COMPOSER = '[role="dialog"]';
const SEND_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 120000;

/** Open a post's own page and wait for it. */
async function openPost({ ui }, id) {
  await ui.goto(`https://x.com/i/status/${id}`);
  await ui.find(FOCAL, 20000);
}

/** Wait until the composer accepts to send. */
async function waitUntilSendable(page, timeoutMs) {
  const button = page.locator(`${COMPOSER} [data-testid="tweetButton"]:not([aria-disabled="true"]):not([disabled])`).first();
  try {
    await button.waitFor({ state: 'visible', timeout: timeoutMs });
  } catch (err) {
    if (err?.name !== 'TimeoutError') throw err;
    throw new XError('invalid_argument', 'X does not accept this post: the text may be too long, or a file is not supported');
  }
}

/** Publish a post, a reply or a quote. */
export async function createPost(open, { text = '', replyTo, quote, mediaPaths = [] }, config) {
  if (!text.trim() && mediaPaths.length === 0) throw new XError('invalid_argument', 'text or mediaPaths is required');
  if (replyTo && quote) throw new XError('invalid_argument', 'use replyTo or quote, not both');
  const files = await resolveUploads(config.uploadsDir, mediaPaths);
  const { api, page, ui } = open;
  const quoted = quote ? await requirePost(open, quote) : null;
  if (replyTo) await requirePost(open, replyTo);

  const params = new URLSearchParams({ text });
  if (replyTo) params.set('in_reply_to', replyTo);
  if (quoted) params.set('url', quoted.url);
  await ui.goto(`https://x.com/intent/post?${params}`);
  const field = await ui.find(`${COMPOSER} [data-testid="tweetTextarea_0"]`, 20000);
  if (files.length > 0) {
    await page.locator(`${COMPOSER} [data-testid="fileInput"]`).first().setInputFiles(files);
    await ui.find(`${COMPOSER} [data-testid="attachments"]`, 20000);
  }
  await waitUntilSendable(page, files.length > 0 ? UPLOAD_TIMEOUT_MS : 10000);
  // Never send something else than what was asked.
  if (!squash(await field.innerText()).startsWith(squash(text))) {
    throw new XError('x_unavailable', 'the composer does not show the requested text, nothing was sent');
  }

  let body;
  try {
    body = await api.capture('CreateTweet', () => ui.click(`${COMPOSER} [data-testid="tweetButton"]`), { timeoutMs: SEND_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof XError && err.code !== 'x_timeout') throw err;
    throw unconfirmed('no answer to the new post');
  }
  const post = parsePost(body?.data?.create_tweet?.tweet_results?.result);
  if (!post) throw unconfirmed('X did not return the new post');
  return { post };
}

/** Delete one of the account's own posts. */
export async function deletePost(open, { id }) {
  const { api, me, ui } = open;
  const post = await findPost(open, id);
  if (!post) return { changed: false };
  if (post.author.id !== me) throw new XError('invalid_argument', 'this post belongs to another account');
  return ensureState({
    check: async () => (await findPost(open, id)) === null,
    attempt: async () => {
      await openPost(open, id);
      await ui.click(`${FOCAL} [data-testid="caret"]`);
      // Menu items have no test id; Delete comes first on one's own posts.
      await ui.click('[data-testid="Dropdown"] > [role="menuitem"]:first-child');
      await api.capture('DeleteTweet', () => ui.click('[data-testid="confirmationSheetConfirm"]'));
    },
  });
}

/** Build an action that switches one of the viewer's marks on a post. */
function toggle({ mark, on, op, clicks }) {
  return async (open, { id }) => ensureState({
    check: async () => (await requirePost(open, id)).viewer[mark] === on,
    attempt: async () => {
      await openPost(open, id);
      for (const selector of clicks.slice(0, -1)) await open.ui.click(selector);
      await open.api.capture(op, () => open.ui.click(clicks.at(-1)));
    },
  });
}

export const like = toggle({ mark: 'liked', on: true, op: 'FavoriteTweet', clicks: [`${FOCAL} [data-testid="like"]`] });
export const unlike = toggle({ mark: 'liked', on: false, op: 'UnfavoriteTweet', clicks: [`${FOCAL} [data-testid="unlike"]`] });
export const repost = toggle({
  mark: 'reposted', on: true, op: 'CreateRetweet', clicks: [`${FOCAL} [data-testid="retweet"]`, '[data-testid="retweetConfirm"]'],
});
export const unrepost = toggle({
  mark: 'reposted', on: false, op: 'DeleteRetweet', clicks: [`${FOCAL} [data-testid="unretweet"]`, '[data-testid="unretweetConfirm"]'],
});
export const bookmark = toggle({
  mark: 'bookmarked', on: true, op: 'CreateBookmark', clicks: [`${FOCAL} [data-testid="bookmark"]`],
});
export const unbookmark = toggle({
  mark: 'bookmarked', on: false, op: 'DeleteBookmark', clicks: [`${FOCAL} [data-testid="removeBookmark"]`],
});
