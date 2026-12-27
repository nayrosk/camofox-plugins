import { describe, expect, test } from '@jest/globals';
import * as parse from '../../plugins/x/parse.js';
import { codeOf, fixture } from '../helpers/x-fixture.js';

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** A minimal GraphQL post. */
function rawPost(legacy = {}, extra = {}) {
  return {
    __typename: 'Tweet',
    rest_id: '100',
    core: { user_results: { result: { rest_id: '7', core: { screen_name: 'someone', name: 'Some One' } } } },
    legacy: { full_text: 'hello', created_at: 'Mon Jan 01 12:00:00 +0000 2024', ...legacy },
    ...extra,
  };
}

/** A timeline response of the list members kind, holding the given entries. */
function members(entries) {
  return { data: { list: { members_timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries }] } } } } };
}

/** A timeline entry holding a user. */
function userEntry(user) {
  return { entryId: 'user-1', content: { itemContent: { itemType: 'TimelineUser', user_results: { result: user } } } };
}

describe('posts', () => {
  test('a post has its author, counts and the viewer state', () => {
    const post = parse.parsePostResponse(fixture('TweetResultByRestId'));
    expect(post).toMatchObject({
      id: expect.stringMatching(/^\d+$/),
      createdAt: expect.stringMatching(ISO),
      author: { id: expect.stringMatching(/^\d+$/), screenName: expect.any(String) },
      counts: { likes: expect.any(Number), reposts: expect.any(Number) },
      viewer: { liked: expect.any(Boolean), reposted: expect.any(Boolean), bookmarked: expect.any(Boolean) },
    });
    expect(post.url).toBe(`https://x.com/${post.author.screenName}/status/${post.id}`);
  });

  test('the answers to a new post, a reply and a quote are read', () => {
    const read = (name) => parse.parsePost(fixture(name).data.create_tweet.tweet_results.result);
    expect(read('CreateTweet')).toMatchObject({ id: expect.any(String), text: expect.any(String) });
    expect(read('CreateTweet').replyTo).toBeUndefined();
    expect(read('CreateTweet.reply').replyTo).toEqual({ id: expect.stringMatching(/^\d+$/), screenName: expect.any(String) });
    expect(read('CreateTweet.quote').quoted).toMatchObject({ id: expect.any(String) });
  });

  test('links are shown in full, and those of the media and the quoted post are dropped', () => {
    const post = parse.parsePost(rawPost({
      full_text: 'a &lt;b&gt; &amp;lt; https://t.co/ab https://t.co/a https://t.co/pic https://t.co/quo',
      entities: { urls: [
        { url: 'https://t.co/a', expanded_url: 'https://example.com/$&' },
        { url: 'https://t.co/quo', expanded_url: 'https://x.com/other/status/5' },
      ] },
      extended_entities: { media: [{ type: 'photo', url: 'https://t.co/pic', media_url_https: 'https://img.example/1.jpg' }] },
      quoted_status_permalink: { url: 'https://t.co/quo' },
    }));
    expect(post.text).toBe('a <b> &lt; https://t.co/ab https://example.com/$&');
    expect(post.media).toEqual([{ type: 'photo', url: 'https://img.example/1.jpg' }]);
  });

  test('a long post gives its whole text, a video its best file', () => {
    const post = parse.parsePost(rawPost({
      extended_entities: { media: [{
        type: 'animated_gif',
        media_url_https: 'https://img.example/still.jpg',
        ext_alt_text: 'a cat',
        video_info: { variants: [
          { content_type: 'video/mp4', bitrate: 1, url: 'small' },
          { content_type: 'application/x-mpegURL', url: 'playlist' },
          { content_type: 'video/mp4', bitrate: 9, url: 'large' },
        ] },
      }] },
    }, { note_tweet: { note_tweet_results: { result: { text: 'the long text' } } } }));
    expect(post.text).toBe('the long text');
    expect(post.media).toEqual([{ type: 'gif', url: 'large', altText: 'a cat' }]);
  });

  test('a repost, a wrapped post and a removed one', () => {
    expect(parse.parsePost(rawPost({ retweeted_status_result: { result: rawPost({}, { rest_id: '99' }) } })).repostOf.id).toBe('99');
    expect(parse.parsePost({ __typename: 'TweetWithVisibilityResults', tweet: rawPost() }).id).toBe('100');
    expect(parse.parsePost({ __typename: 'TweetTombstone' })).toBeNull();
    expect(parse.parsePostResponse({ data: { tweetResult: {} } })).toBeNull();
  });

  test('a changed shape is an error, not half a post', async () => {
    expect(await codeOf(() => parse.parsePost(rawPost({ full_text: undefined })))).toBe('x_parse_error');
    expect(await codeOf(() => parse.parsePost(rawPost({ created_at: undefined })))).toBe('x_parse_error');
    expect(await codeOf(() => parse.parsePost({ rest_id: '1' }))).toBe('x_parse_error');
    expect(await codeOf(() => parse.parsePostResponse({ data: {} }))).toBe('x_parse_error');
  });
});

describe('accounts and lists', () => {
  test('a profile', async () => {
    expect(parse.parseUserResponse(fixture('UserByScreenName'))).toMatchObject({
      id: expect.stringMatching(/^\d+$/),
      createdAt: expect.stringMatching(ISO),
      followers: expect.any(Number),
      viewer: { following: expect.any(Boolean), notificationsOn: expect.any(Boolean) },
    });
    expect(await codeOf(() => parse.parseUserResponse({ data: {} }))).toBe('x_not_found');
    expect(await codeOf(() => parse.parseUserResponse({ data: { user: { result: { __typename: 'UserUnavailable' } } } }))).toBe('x_not_found');
  });

  test('own lists leave out the suggested ones', () => {
    const suggested = fixture('ListsManagementPageTimeline');
    expect(parse.parseOwnLists(suggested)).toEqual({ items: [] });
    const own = JSON.parse(JSON.stringify(suggested).replaceAll('list-to-follow-module', 'owned-subscribed-list-module'));
    const { items } = parse.parseOwnLists(own);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ id: expect.any(String), name: expect.any(String), private: expect.any(Boolean) });
  });
});

describe('timelines', () => {
  test.each([
    ['Bookmarks', 'text'], ['Following', 'screenName'], ['ListLatestTweetsTimeline', 'text'],
    ['UserOriginalsTimeline', 'text'], ['UserRepliesTimeline', 'text'],
  ])('%s gives items of one kind', (op, field) => {
    const { items, skipped } = parse.parseTimeline(op, fixture(op));
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item).toHaveProperty(field);
    expect(skipped).toBeUndefined();
  });

  test('replies leave out the post itself', () => {
    const whole = parse.parseTimeline('TweetDetail', fixture('TweetDetail')).items;
    expect(parse.parseReplies(fixture('TweetDetail')).items.length).toBeLessThan(whole.length);
  });

  test('the pinned post is dropped on request', () => {
    const entry = (id) => ({ entryId: `tweet-${id}`, content: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: rawPost({}, { rest_id: id }) } } } });
    const instructions = [{ type: 'TimelinePinEntry', entry: entry('1') }, { type: 'TimelineAddEntries', entries: [entry('2')] }];
    const body = { data: { user: { result: { timeline: { timeline: { instructions } } } } } };
    const ids = (options) => parse.parseTimeline('UserOriginalsTimeline', body, options).items.map((p) => p.id);
    expect(ids()).toEqual(['1', '2']);
    expect(ids({ pinned: false })).toEqual(['2']);
  });

  test('an unknown item is counted; when nothing else is left it is an error', async () => {
    const good = fixture('UserByScreenName').data.user.result;
    const cursor = { entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value: 'next' } };
    expect(parse.parseTimeline('ListMembers', members([userEntry(good), userEntry({ rest_id: '1' }), cursor]))).toMatchObject({
      items: [{ id: good.rest_id }], skipped: 1, cursor: 'next',
    });
    expect(await codeOf(() => parse.parseTimeline('ListMembers', members([userEntry({ rest_id: '1' })])))).toBe('x_parse_error');
    expect(await codeOf(() => parse.parseTimeline('ListMembers', { data: {} }))).toBe('x_parse_error');
  });

  test('a missing list is not found, which is not a changed format', async () => {
    expect(await codeOf(() => parse.parseTimeline('ListMembers', { data: { list: { members_timeline: {} } } }))).toBe('x_not_found');
    expect(await codeOf(() => parse.parseTimeline('ListMembers', { data: { list: { members_timeline: { renamed: {} } } } }))).toBe('x_parse_error');
  });

  test('the last page has no cursor', () => {
    const good = userEntry(fixture('UserByScreenName').data.user.result);
    const cursor = (value) => ({ entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value } });
    expect(parse.parseTimeline('ListMembers', members([good, cursor('0|123')])).cursor).toBeUndefined();
    expect(parse.parseTimeline('ListMembers', members([cursor('next')]))).toEqual({ items: [] });
  });
});

describe('notifications', () => {
  test('each has a position, a kind and a date', () => {
    const { items } = parse.parseNotifications(fixture('NotificationsTimeline'));
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item).toMatchObject({ sortIndex: expect.stringMatching(/^\d+$/), kind: expect.any(String), createdAt: expect.stringMatching(ISO) });
    }
  });

  test('a bell notification is recognised', () => {
    const { items } = parse.parseNotifications(fixture('NotificationsTimeline.bell'));
    expect(items.map((item) => item.kind)).toContain('bell_post');
  });

  test('bell posts, and an answer without any', async () => {
    const entries = parse.parseBellPosts(fixture('rest.notifications.device_follow'));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0]).toMatchObject({ sortIndex: expect.stringMatching(/^\d+$/), post: { id: expect.any(String), author: { screenName: expect.any(String) } } });
    expect(parse.parseBellPosts({ globalObjects: {}, timeline: { instructions: [] } })).toEqual([]);
    expect(await codeOf(() => parse.parseBellPosts({}))).toBe('x_parse_error');
  });
});
