/**
 * The plugin's tools. Each entry is one MCP tool and one `POST /x/<name>`
 * route. `run(call, args)` gets the user's services; `write: true` spaces the
 * call from the user's other writes.
 */
import * as chat from './actions/chat.js';
import * as lists from './actions/lists.js';
import * as people from './actions/people.js';
import * as posts from './actions/posts.js';
import { updateProfile } from './actions/profile.js';
import { PARKING_URL } from './driver.js';
import { XError } from './errors.js';
import * as reads from './reads.js';

const ID = { type: 'string', pattern: '^\\d{1,25}$' };
const POST_ID = { ...ID, description: 'Post id: the number at the end of the post\'s address.' };
const SCREEN_NAME = { type: 'string', pattern: '^@?[A-Za-z0-9_]{1,20}$', description: 'Account name, with or without @.' };
const CURSOR = { type: 'string', minLength: 1, maxLength: 4000, description: 'Cursor from the previous page.' };
const CONVERSATION_ID = { type: 'string', pattern: '^[\\w-]{1,100}$', description: 'From dm_list. Give this or screenName.' };
const KINDS = ['bell_post', 'mention', 'reply', 'quote', 'like', 'repost', 'follow', 'recommendation', 'other'];
const UNCONFIRMED = 'Error x_action_unconfirmed means the outcome is unknown: read the state before trying again.';
const IDEMPOTENT = 'Returns { changed }: false when it was already so.';

/** Tool that runs `action(open, args)` on the user's X page. */
function onPage(action) {
  return (call, args) => call.drivers.run(call.userId, (open) => action(open, args, call.config));
}

/** Entry of a read tool. */
function readTool(description, properties, required, action) {
  return { description, schema: { type: 'object', properties, required }, run: onPage(action) };
}

/** Entry of a tool that changes something on X. */
function writeTool(description, properties, required, action) {
  return { ...readTool(`${description} ${UNCONFIRMED}`, properties, required, action), write: true };
}

/** Entry of a tool that acts on one post. */
function postTool(description, action) {
  return writeTool(`${description} ${IDEMPOTENT}`, { id: POST_ID }, ['id'], action);
}

/** Entry of a tool that acts on one account. */
function accountTool(description, action) {
  return writeTool(`${description} ${IDEMPOTENT}`, { screenName: SCREEN_NAME }, ['screenName'], action);
}

/**
 * Go back to the notifications page after an action, whatever its outcome. A
 * chat left open would mark new messages as read.
 */
function thenPark(action) {
  return async (open, args, config) => {
    try {
      return await action(open, args, config);
    } finally {
      // The action's own outcome matters more than a page that fails to load.
      await open.ui.goto(PARKING_URL).catch(() => {});
    }
  };
}

/** Whether the session is logged in to X, and as whom. */
async function sessionStatus(call) {
  try {
    return { loggedIn: true, user: await call.drivers.run(call.userId, reads.getMe) };
  } catch (err) {
    if (err instanceof XError && err.code === 'x_not_logged_in') return { loggedIn: false };
    throw err;
  }
}

/** One page of notifications, optionally of one kind. */
async function notifications(open, { cursor, kind }) {
  const page = await reads.getNotifications(open, { cursor });
  return kind ? { ...page, items: page.items.filter((item) => item.kind === kind) } : page;
}

export const TOOLS = {
  session_status: {
    description: 'Tell whether this camofox user is logged in to X, and return the account\'s profile.',
    schema: { type: 'object', properties: {} },
    run: sessionStatus,
  },
  notifications: readTool(
    'Read the X account\'s notifications, newest first. `kind` keeps one kind of the page.',
    { cursor: CURSOR, kind: { type: 'string', enum: KINDS } },
    [],
    notifications,
  ),
  watch_start: {
    description: 'Watch the X notifications in the background and publish new ones as events: x.notification, x.post '
      + '(posts of accounts whose bell is on), x.watch.gap and x.session.expired. Read them with camofox_events_wait. '
      + 'Calling it again only changes the interval. The watch ends when the server stops.',
    schema: {
      type: 'object',
      properties: { intervalMs: { type: 'integer', minimum: 15000, maximum: 3600000, description: 'Time between two reads (default 30000).' } },
    },
    run: (call, { intervalMs }) => call.watchers.start(call.userId, intervalMs),
  },
  watch_stop: {
    description: 'Stop watching the X notifications.',
    schema: { type: 'object', properties: {} },
    run: (call) => ({ stopped: call.watchers.stop(call.userId) }),
  },
  watch_status: {
    description: 'Tell whether the X notifications are being watched, and whether the last reads worked.',
    schema: { type: 'object', properties: {} },
    run: (call) => call.watchers.status(call.userId),
  },
  get_post: readTool(
    'Read one X post. With `replies: true`, also return a page of its replies.',
    { id: POST_ID, replies: { type: 'boolean' }, cursor: CURSOR },
    ['id'],
    reads.getPost,
  ),
  user_posts: readTool(
    'Read the posts of an X account, newest first after its pinned post.',
    { screenName: SCREEN_NAME, withReplies: { type: 'boolean', description: 'Also return its replies and the posts they answer.' }, cursor: CURSOR },
    ['screenName'],
    reads.getUserPosts,
  ),
  get_user: readTool(
    'Read the profile of an X account, with the relation to the logged-in account in `viewer`.',
    { screenName: SCREEN_NAME },
    ['screenName'],
    reads.getUser,
  ),
  search: readTool(
    'Search X posts. X\'s search operators work in `query`. A cursor stays valid only until another call moves the page.',
    {
      query: { type: 'string', minLength: 1, maxLength: 500 },
      mode: { type: 'string', enum: ['latest', 'top'], description: 'Default: latest.' },
      cursor: CURSOR,
    },
    ['query'],
    reads.search,
  ),
  followers: readTool(
    'Read the followers of an X account. A cursor stays valid only until another call moves the page.',
    { screenName: SCREEN_NAME, cursor: CURSOR },
    ['screenName'],
    reads.getFollowers,
  ),
  following: readTool('Read the accounts an X account follows.', { screenName: SCREEN_NAME, cursor: CURSOR }, ['screenName'], reads.getFollowing),
  bookmarks: readTool('Read the X account\'s bookmarks.', { cursor: CURSOR }, [], reads.getBookmarks),
  lists: readTool('Read the X account\'s own and followed lists.', {}, [], reads.getLists),
  list_posts: readTool('Read the posts of an X list, newest first.', { listId: ID, cursor: CURSOR }, ['listId'], reads.getListPosts),
  list_members: readTool('Read the members of an X list.', { listId: ID, cursor: CURSOR }, ['listId'], reads.getListMembers),
  dm_list: readTool('Experimental. List the X direct message conversations shown in the inbox. Needs the chat PIN.', {}, [], thenPark(chat.listConversations)),
  dm_read: readTool(
    'Experimental. Read the last messages of an X conversation, oldest first. Needs the chat PIN.',
    {
      conversationId: CONVERSATION_ID,
      screenName: SCREEN_NAME,
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20.' },
    },
    [],
    thenPark(chat.readConversation),
  ),
  dm_send: writeTool(
    'Experimental. Send an X direct message. Needs the chat PIN.',
    { conversationId: CONVERSATION_ID, screenName: SCREEN_NAME, text: { type: 'string', minLength: 1, maxLength: 10000 } },
    ['text'],
    thenPark(chat.sendMessage),
  ),
  post: writeTool(
    'Publish a post on X, a reply (`replyTo`) or a quote (`quote`). Returns the new post.',
    {
      text: { type: 'string', maxLength: 25000 },
      replyTo: { ...ID, description: 'Id of the post to answer.' },
      quote: { ...ID, description: 'Id of the post to quote.' },
      mediaPaths: {
        type: 'array', maxItems: 4, items: { type: 'string', minLength: 1 }, description: 'Absolute paths of files in the camofox upload directory.',
      },
    },
    [],
    posts.createPost,
  ),
  delete_post: postTool('Delete one of the account\'s own X posts.', posts.deletePost),
  like: postTool('Like an X post.', posts.like),
  unlike: postTool('Remove a like from an X post.', posts.unlike),
  repost: postTool('Repost an X post.', posts.repost),
  unrepost: postTool('Undo a repost on X.', posts.unrepost),
  bookmark: postTool('Bookmark an X post.', posts.bookmark),
  unbookmark: postTool('Remove an X bookmark.', posts.unbookmark),
  follow: accountTool('Follow an X account.', people.follow),
  unfollow: accountTool('Stop following an X account.', people.unfollow),
  bell_on: accountTool('Turn on post notifications (the bell) for a followed X account.', people.bellOn),
  bell_off: accountTool('Turn off post notifications (the bell) for an X account.', people.bellOff),
  mute: accountTool('Mute an X account.', people.mute),
  unmute: accountTool('Unmute an X account.', people.unmute),
  block: accountTool('Block an X account.', people.block),
  unblock: accountTool('Unblock an X account.', people.unblock),
  list_add_member: writeTool(
    `Add an account to one of the account's own X lists. ${IDEMPOTENT}`,
    { listId: ID, screenName: SCREEN_NAME },
    ['listId', 'screenName'],
    lists.addMember,
  ),
  list_remove_member: writeTool(
    `Remove an account from one of the account's own X lists. ${IDEMPOTENT}`,
    { listId: ID, screenName: SCREEN_NAME },
    ['listId', 'screenName'],
    lists.removeMember,
  ),
  update_profile: writeTool(
    "Change the X account's own profile. Only the given fields change; an empty string clears one.",
    {
      name: { type: 'string', minLength: 1, maxLength: 50 },
      bio: { type: 'string', maxLength: 160 },
      location: { type: 'string', maxLength: 30 },
      url: { type: 'string', maxLength: 100 },
    },
    [],
    thenPark(updateProfile),
  ),
};
