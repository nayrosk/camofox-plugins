/**
 * X's raw responses to the plugin's own models. The only file that knows X's
 * shapes. A shape it does not recognise throws `x_parse_error`; a response is
 * never turned into a half-filled object.
 */
import { XError } from './errors.js';

// Where each operation keeps its timeline, and the only items it returns: X
// adds suggested accounts and prompts between them.
const TIMELINES = {
  NotificationsTimeline: { path: ['viewer_v2', 'user_results', 'result', 'notification_timeline', 'timeline'] },
  TweetDetail: { path: ['threaded_conversation_with_injections_v2'], item: 'TimelineTweet' },
  UserOriginalsTimeline: { path: ['user', 'result', 'timeline', 'timeline'], item: 'TimelineTweet' },
  UserRepliesTimeline: { path: ['user', 'result', 'timeline', 'timeline'], item: 'TimelineTweet' },
  Following: { path: ['user', 'result', 'timeline', 'timeline'], item: 'TimelineUser' },
  Followers: { path: ['user', 'result', 'timeline', 'timeline'], item: 'TimelineUser' },
  Bookmarks: { path: ['bookmark_timeline_v2', 'timeline'], item: 'TimelineTweet' },
  ListsManagementPageTimeline: { path: ['viewer', 'list_management_timeline', 'timeline'], item: 'TimelineTwitterList' },
  ListLatestTweetsTimeline: { path: ['list', 'tweets_timeline', 'timeline'], item: 'TimelineTweet' },
  ListMembers: { path: ['list', 'members_timeline', 'timeline'], item: 'TimelineUser' },
  SearchTimeline: { path: ['search_by_raw_query', 'search_timeline', 'timeline'], item: 'TimelineTweet' },
};

const ICON_KINDS = {
  bell_icon: 'bell_post',
  heart_icon: 'like',
  retweet_icon: 'repost',
  person_icon: 'follow',
  recommendation_icon: 'recommendation',
};

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/** Fail because `what` is not where it should be. */
function unexpected(what) {
  return new XError('x_parse_error', `X changed the format of its responses: ${what}`);
}

/** The value if it is a non-empty string, or an error naming the field. */
function requireString(value, what) {
  if (typeof value !== 'string' || value === '') throw unexpected(what);
  return value;
}

/** X's date format to ISO 8601. */
function isoDate(value, what) {
  const date = new Date(value);
  if (value === undefined || value === null || Number.isNaN(date.getTime())) throw unexpected(what);
  return date.toISOString();
}

/** Escape a string for use in a regular expression. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Readable text: full links instead of t.co ones, without the `hidden` ones, no HTML entities. */
function plainText(text, entities = {}, hidden = []) {
  let out = text;
  for (const { url } of hidden) if (url) out = out.replace(new RegExp(`\\s*${escapeRegExp(url)}(?![\\w])`, 'g'), '');
  for (const { url, expanded_url: expanded } of entities.urls ?? []) {
    if (url && expanded) out = out.replace(new RegExp(`${escapeRegExp(url)}(?![\\w])`, 'g'), () => expanded);
  }
  return out.replace(/&(?:lt|gt|amp);/g, (entity) => ENTITIES[entity]);
}

/** `{ id, screenName, name, verified }` of a GraphQL user. */
export function parseUserRef(raw) {
  return {
    id: requireString(raw?.rest_id, 'user id'),
    screenName: requireString(raw.core?.screen_name, 'user screen name'),
    name: raw.core.name ?? '',
    verified: Boolean(raw.is_blue_verified || raw.verification?.verified),
  };
}

/** Full profile of a GraphQL user. */
export function parseUser(raw) {
  const ref = parseUserRef(raw);
  const counts = raw.relationship_counts;
  const relation = raw.relationship_perspectives;
  if (!counts || !relation) throw unexpected('user counts or relationship');
  const site = raw.profile_bio?.entities?.url?.urls?.[0]?.expanded_url;
  return {
    ...ref,
    bio: plainText(raw.profile_bio?.description ?? '', raw.profile_bio?.entities?.description),
    location: raw.location?.location ?? '',
    url: site ?? raw.website?.url ?? '',
    followers: counts.followers,
    following: counts.following,
    posts: raw.tweet_counts?.tweets,
    createdAt: isoDate(raw.core.created_at, 'user creation date'),
    protected: Boolean(raw.privacy?.protected),
    viewer: {
      following: Boolean(relation.following),
      followedBy: Boolean(relation.followed_by),
      blocking: Boolean(relation.blocking),
      muting: Boolean(relation.muting),
      notificationsOn: Boolean(raw.notifications_settings?.notifications_enabled),
    },
  };
}

/** Best address of a media item: the image, or the largest MP4 of a video. */
function mediaUrl(item) {
  const videos = (item.video_info?.variants ?? []).filter((v) => v.content_type === 'video/mp4');
  videos.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return requireString(videos[0]?.url ?? item.media_url_https, 'media address');
}

/** Media of a post. */
function parseMedia(items) {
  return items.map((item) => ({
    type: item.type === 'animated_gif' ? 'gif' : item.type,
    url: mediaUrl(item),
    ...(item.ext_alt_text ? { altText: item.ext_alt_text } : {}),
  }));
}

/** The fields shared by the GraphQL and the REST form of a post. */
function buildPost(id, legacy, author, extra = {}) {
  if (!legacy) throw unexpected('post content');
  const media = legacy.extended_entities?.media ?? [];
  const note = extra.note;
  // The text ends with the address of the quoted post, which is in `quoted`.
  const hidden = [...media, { url: legacy.quoted_status_permalink?.url }];
  const text = note?.text ?? legacy.full_text;
  if (typeof text !== 'string') throw unexpected('post text');
  const post = {
    id: requireString(id, 'post id'),
    url: `https://x.com/${author.screenName}/status/${id}`,
    text: plainText(text, note?.entity_set ?? legacy.entities, hidden),
    createdAt: isoDate(legacy.created_at, 'post date'),
    lang: legacy.lang ?? null,
    author,
    media: parseMedia(media),
    counts: {
      replies: legacy.reply_count,
      reposts: legacy.retweet_count,
      likes: legacy.favorite_count,
      quotes: legacy.quote_count,
      bookmarks: legacy.bookmark_count,
      ...(extra.views === undefined ? {} : { views: Number(extra.views) }),
    },
    viewer: {
      liked: Boolean(legacy.favorited),
      reposted: Boolean(legacy.retweeted),
      bookmarked: Boolean(legacy.bookmarked),
    },
  };
  if (legacy.in_reply_to_status_id_str) {
    post.replyTo = { id: legacy.in_reply_to_status_id_str, screenName: legacy.in_reply_to_screen_name ?? null };
  }
  return post;
}

/** A GraphQL post, or null when X says it is gone or hidden. */
export function parsePost(result) {
  if (!result || result.__typename === 'TweetTombstone' || result.__typename === 'TweetUnavailable') return null;
  const raw = result.tweet ?? result;
  const post = buildPost(raw.rest_id, raw.legacy, parseUserRef(raw.core?.user_results?.result), {
    note: raw.note_tweet?.note_tweet_results?.result,
    views: raw.views?.count,
  });
  const quoted = parsePost(raw.quoted_status_result?.result);
  if (quoted) post.quoted = quoted;
  const original = parsePost(raw.legacy.retweeted_status_result?.result);
  if (original) post.repostOf = original;
  return post;
}

/** An X list. */
export function parseList(raw) {
  return {
    id: requireString(raw?.id_str, 'list id'),
    name: requireString(raw.name, 'list name'),
    description: raw.description ?? '',
    private: raw.mode === 'Private',
    members: raw.member_count,
    followers: raw.subscriber_count,
    following: Boolean(raw.following),
  };
}

/** What kind of notification an entry is. */
function notificationKind(icon, element = '') {
  if (/mention/.test(element)) return 'mention';
  if (/repl(y|ied)/.test(element)) return 'reply';
  if (/quote/.test(element)) return 'quote';
  return ICON_KINDS[icon] ?? 'other';
}

/** Absolute address of a notification, when it opens a page. */
function notificationUrl(target) {
  if (!target?.url || target.urlType === 'UrtEndpoint') return null;
  return new URL(target.url, 'https://x.com').href;
}

/** One entry of the notifications timeline. */
function parseNotification(entry) {
  const item = entry.content.itemContent;
  const element = entry.content.clientEventInfo?.element;
  const sortIndex = requireString(entry.sortIndex, 'notification position');
  const base = { id: requireString(entry.entryId, 'notification id'), sortIndex };
  if (item.itemType === 'TimelineTweet') {
    const post = parsePost(item.tweet_results?.result);
    if (!post) return null;
    const kind = notificationKind(null, element);
    return { ...base, kind, icon: null, createdAt: post.createdAt, text: post.text, url: post.url, users: [post.author], post };
  }
  const users = (item.template?.from_users ?? []).map((u) => u.user_results?.result).filter((u) => u?.rest_id);
  const target = item.template?.target_objects?.map((t) => t.tweet_results?.result).find(Boolean);
  const post = parsePost(target);
  return {
    ...base,
    kind: notificationKind(item.notification_icon, element),
    icon: item.notification_icon ?? null,
    createdAt: isoDate(Number(item.timestamp_ms ?? sortIndex) || item.timestamp_ms, 'notification date'),
    text: requireString(item.rich_message?.text, 'notification text'),
    url: notificationUrl(item.notification_url),
    users: users.map(parseUserRef),
    ...(post ? { post } : {}),
  };
}

/** The entry's item as a model, null when it is not something to return. */
function parseItem(entry) {
  const item = entry.content.itemContent;
  if (!item || item.promotedMetadata) return null;
  if (item.itemType === 'TimelineTweet') return parsePost(item.tweet_results?.result);
  if (item.itemType === 'TimelineUser') {
    const user = item.user_results?.result;
    return user?.rest_id ? parseUser(user) : null;
  }
  if (item.itemType === 'TimelineTwitterList') return parseList(item.list);
  return null;
}

/** Follow a path of keys. */
function dig(value, keys) {
  return keys.reduce((node, key) => node?.[key], value);
}

/** Every entry of a timeline, with the items of modules flattened. */
function flatEntries(instructions) {
  const entries = instructions.flatMap((i) => [
    ...(i.entry ? [i.entry] : []),
    ...(i.entries ?? []),
    ...(i.moduleItems ?? []),
  ]);
  return entries.flatMap((entry) => {
    const wrap = ({ entryId, item }) => ({ entryId, sortIndex: entry.sortIndex, content: item, module: entry.entryId });
    if (entry.content?.items) return entry.content.items.map(wrap);
    return entry.item ? [wrap(entry)] : [entry];
  });
}

/** Cursor to the next page, if there is one. In lists of accounts, X ends with a cursor that starts with "0|". */
function bottomCursor(entries) {
  for (const { content } of entries) {
    const cursor = content?.itemContent?.cursorType ? content.itemContent : content;
    if (cursor?.cursorType === 'Bottom' || cursor?.cursorType === 'ShowMoreThreads') {
      return cursor.value?.startsWith('0|') ? undefined : cursor.value;
    }
  }
  return undefined;
}

/**
 * A timeline as `{ items, cursor?, skipped? }`. An item with an unknown shape
 * is left out and counted in `skipped`; if nothing else is left, it throws.
 * X sends an empty object for something that does not exist.
 * X repeats a profile's pinned post on every page: `pinned: false` drops it.
 */
export function parseTimeline(op, body, { parse = parseItem, pinned = true } = {}) {
  const { path, item: wanted } = TIMELINES[op];
  const parent = dig(body?.data, path.slice(0, -1));
  if (path.length > 1 && parent && Object.keys(parent).length === 0) throw new XError('x_not_found', 'it does not exist, or it is hidden from this account');
  const timeline = parent?.[path.at(-1)];
  if (!Array.isArray(timeline?.instructions)) throw unexpected(`${op} timeline`);
  const entries = flatEntries(timeline.instructions.filter((i) => pinned || i.type !== 'TimelinePinEntry'));
  const items = [];
  let skipped = 0;
  let failure;
  for (const entry of entries) {
    const type = entry.content?.itemContent?.itemType;
    if (!type || (wanted && type !== wanted)) continue;
    try {
      const item = parse(entry);
      if (item) items.push(item);
    } catch (err) {
      if (!(err instanceof XError)) throw err;
      failure = err;
      skipped += 1;
    }
  }
  if (failure && items.length === 0) throw failure;
  const cursor = bottomCursor(entries);
  return {
    items,
    ...(cursor && items.length + skipped > 0 ? { cursor } : {}),
    ...(skipped ? { skipped } : {}),
  };
}

/** Notifications, newest first. Each has a `sortIndex` that grows with time. */
export function parseNotifications(body) {
  return parseTimeline('NotificationsTimeline', body, { parse: (entry) => (
    ['TimelineNotification', 'TimelineTweet'].includes(entry.content.itemContent.itemType) ? parseNotification(entry) : null
  ) });
}

/** Replies under a post, without the post itself and those above it. */
export function parseReplies(body) {
  return parseTimeline('TweetDetail', body, { parse: (entry) => (
    entry.module?.startsWith('conversationthread-') ? parseItem(entry) : null
  ) });
}

/** The user's own lists, without the ones X suggests. */
export function parseOwnLists(body) {
  return parseTimeline('ListsManagementPageTimeline', body, { parse: (entry) => (
    entry.module?.startsWith('list-to-follow-module') ? null : parseItem(entry)
  ) });
}

/** A post of the REST format, with the posts it quotes or reposts. */
function parseRestPost(id, { tweets, users }) {
  const raw = tweets[id];
  const user = users[raw?.user_id_str];
  if (!raw || !user) throw unexpected('post of a followed account');
  const author = {
    id: requireString(user.id_str, 'user id'),
    screenName: requireString(user.screen_name, 'user screen name'),
    name: user.name ?? '',
    verified: Boolean(user.ext_is_blue_verified || user.verified),
  };
  const post = buildPost(id, raw, author, { views: raw.ext_views?.count });
  if (tweets[raw.quoted_status_id_str]) post.quoted = parseRestPost(raw.quoted_status_id_str, { tweets, users });
  if (tweets[raw.retweeted_status_id_str]) post.repostOf = parseRestPost(raw.retweeted_status_id_str, { tweets, users });
  return post;
}

/** Posts of the accounts whose bell is on: `[{ sortIndex, post }]`, newest first. */
export function parseBellPosts(body) {
  const instructions = body?.timeline?.instructions;
  if (!body?.globalObjects || !Array.isArray(instructions)) throw unexpected('posts of followed accounts');
  // Both are missing when there is no post.
  const { tweets = {}, users = {} } = body.globalObjects;
  return instructions
    .flatMap((i) => i.addEntries?.entries ?? [])
    .filter((entry) => entry.content?.item?.content?.tweet)
    .map((entry) => ({
      sortIndex: requireString(entry.sortIndex, 'post position'),
      post: parseRestPost(entry.content.item.content.tweet.id, { tweets, users }),
    }));
}

/** The user of a `UserByScreenName` response. */
export function parseUserResponse(body) {
  const raw = body?.data?.user?.result;
  if (!raw || raw.__typename === 'UserUnavailable') throw new XError('x_not_found', 'no such account, or it is suspended');
  return parseUser(raw);
}

/** The post of a `TweetResultByRestId` response, null when it does not exist. */
export function parsePostResponse(body) {
  if (!body?.data?.tweetResult) throw unexpected('TweetResultByRestId');
  return parsePost(body.data.tweetResult.result);
}
