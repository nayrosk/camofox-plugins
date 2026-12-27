/** Read operations. Each takes the open X page of the user and returns models. */
import { XError } from './errors.js';
import {
  parseBellPosts, parseNotifications, parseOwnLists, parsePostResponse, parseReplies, parseTimeline, parseUserResponse,
} from './parse.js';

const PAGE_SIZE = 20;
const SCROLL_STEPS = 20;
const SCROLL_TIMEOUT_MS = 10000;
const SCROLL_PAUSE_MS = 400;

/** One page of a timeline X answers directly. */
async function timeline({ api }, op, variables) {
  const body = await api.direct(op, { count: PAGE_SIZE, includePromotedContent: false, ...variables });
  return parseTimeline(op, body, { pinned: !variables.cursor });
}

/**
 * One page of a timeline X only answers to its own code: open its page, then
 * scroll for the next ones. The cursor is valid while the page stays open on it.
 */
async function scrolledTimeline(open, { op, url, cursor }) {
  const { api, ui, page } = open;
  let body;
  if (cursor) {
    if (open.scroll?.url !== page.url() || open.scroll.op !== op || open.scroll.cursor !== cursor) {
      throw new XError('invalid_argument', 'this cursor is no longer valid: start again without it');
    }
    try {
      body = await api.capture(op, async (answered) => {
        // The page only lays out what is near the view: it takes several steps.
        for (let i = 0; i < SCROLL_STEPS && !answered(); i += 1) {
          await page.evaluate(() => globalThis.scrollTo(0, globalThis.document.body.scrollHeight));
          await page.waitForTimeout(SCROLL_PAUSE_MS);
        }
      }, { accept: (variables) => variables.cursor === cursor, timeoutMs: SCROLL_TIMEOUT_MS });
    } catch (err) {
      // At the bottom X's page asks for nothing more. It does so after one page
      // for the followers of other accounts, although it gave a cursor.
      if (err.code === 'x_timeout') return { items: [] };
      throw err;
    }
  } else {
    body = await api.capture(op, () => ui.goto(url), { accept: (variables) => !variables.cursor });
  }
  const result = parseTimeline(op, body);
  open.scroll = { op, url: page.url(), cursor: result.cursor };
  return result;
}

/** Notifications of the account, newest first. */
export async function getNotifications({ api }, { cursor, count = PAGE_SIZE } = {}) {
  return parseNotifications(await api.direct('NotificationsTimeline', { timeline_type: 'All', count, cursor }));
}

/** Recent posts of the accounts whose bell is on. */
export async function getBellPosts({ api }) {
  return parseBellPosts(await api.rest('2/notifications/device_follow.json?count=40&tweet_mode=extended&include_entities=true&ext=views'));
}

/** Profile of an account. */
export async function getUser({ api }, { screenName }) {
  return parseUserResponse(await api.direct('UserByScreenName', { screen_name: screenName }));
}

/** Profile of the logged-in account. */
export async function getMe({ api, me }) {
  return parseUserResponse(await api.direct('UserByRestId', { userId: me }));
}

/** One post, or null when it does not exist. */
export async function findPost({ api }, id) {
  return parsePostResponse(await api.direct('TweetResultByRestId', {
    tweetId: id, withCommunity: false, includePromotedContent: false, withVoice: false,
  }));
}

/** One post, or an error when it does not exist. */
export async function requirePost(open, id) {
  const post = await findPost(open, id);
  if (!post) throw new XError('x_not_found', 'no such post, or it is not visible to this account');
  return post;
}

/** A post, with a page of its replies on request. */
export async function getPost(open, { id, replies, cursor }) {
  const post = await requirePost(open, id);
  if (!replies) return { post };
  const body = await open.api.direct('TweetDetail', {
    focalTweetId: id,
    cursor,
    referrer: 'tweet',
    with_rux_injections: false,
    rankingMode: 'Relevance',
    includePromotedContent: false,
    withCommunity: true,
    withQuickPromoteEligibilityTweetFields: false,
    withBirdwatchNotes: false,
    withVoice: true,
  });
  return { post, replies: parseReplies(body) };
}

/** Posts of an account, with its replies on request. */
export async function getUserPosts(open, { screenName, withReplies, cursor }) {
  const { id } = await getUser(open, { screenName });
  const op = withReplies ? 'UserRepliesTimeline' : 'UserOriginalsTimeline';
  return timeline(open, op, { userId: id, cursor, withQuickPromoteEligibilityTweetFields: false, withVoice: true });
}

/** Accounts an account follows. */
export async function getFollowing(open, { screenName, cursor }) {
  const { id } = await getUser(open, { screenName });
  return timeline(open, 'Following', { userId: id, cursor });
}

/** Followers of an account. */
export function getFollowers(open, { screenName, cursor }) {
  return scrolledTimeline(open, { op: 'Followers', url: `https://x.com/${screenName}/followers`, cursor });
}

/** Posts that match a search. */
export function search(open, { query, mode = 'latest', cursor }) {
  const params = new URLSearchParams({ q: query, src: 'typed_query', ...(mode === 'latest' ? { f: 'live' } : {}) });
  return scrolledTimeline(open, { op: 'SearchTimeline', url: `https://x.com/search?${params}`, cursor });
}

/** Bookmarked posts. */
export function getBookmarks(open, { cursor }) {
  return timeline(open, 'Bookmarks', { cursor });
}

/** The account's lists. */
export async function getLists({ api }) {
  return parseOwnLists(await api.direct('ListsManagementPageTimeline', { count: 100 }));
}

/** Posts of a list. */
export function getListPosts(open, { listId, cursor }) {
  return timeline(open, 'ListLatestTweetsTimeline', { listId, cursor });
}

/** Members of a list. */
export function getListMembers(open, { listId, cursor }) {
  return timeline(open, 'ListMembers', { listId, cursor });
}
