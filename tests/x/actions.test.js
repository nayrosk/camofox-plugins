import { describe, expect, jest, test } from '@jest/globals';
import { readConversation, sendMessage } from '../../plugins/x/actions/chat.js';
import { addMember, removeMember } from '../../plugins/x/actions/lists.js';
import { bellOn, follow } from '../../plugins/x/actions/people.js';
import { createPost, deletePost, like } from '../../plugins/x/actions/posts.js';
import { updateProfile } from '../../plugins/x/actions/profile.js';
import { XError } from '../../plugins/x/errors.js';
import { getFollowers } from '../../plugins/x/reads.js';
import { codeOf, fixture } from '../helpers/x-fixture.js';

const PIN_FIELD = '[data-testid="pin-code-input-container"] input';

/** The user of the fixture, with some fields replaced. */
function user(changes = {}) {
  const body = fixture('UserByScreenName');
  Object.assign(body.data.user.result, changes);
  return body;
}

/** The post of the fixture, liked or not. */
function post({ liked = false } = {}) {
  const body = fixture('TweetResultByRestId');
  const raw = body.data.tweetResult.result;
  (raw.tweet ?? raw).legacy.favorited = liked;
  return body;
}

/**
 * An open X page that records what is done to it. `answers` maps an operation
 * to its response, `rows` is what the page shows for a selector read in bulk.
 */
function openPage({ me = '9', answers = {}, captures = {}, rows = () => [], firstOf = (selectors) => selectors[1], shown = '' } = {}) {
  const done = [];
  let url = 'about:blank';
  const element = {
    innerText: async () => shown,
    hover: async () => {},
    waitFor: async () => {},
    first: () => element,
    setInputFiles: async () => {},
  };
  const ui = {
    goto: async (target) => { url = target; done.push(['goto', target]); },
    find: async () => element,
    has: async () => true,
    firstOf: async (selectors) => firstOf(selectors),
    click: async (selector) => { done.push(['click', selector]); },
    type: async (selector, text) => { done.push(['type', selector, text]); },
    replace: async (selector, text) => { done.push(['replace', selector, text]); },
  };
  const page = {
    url: () => url,
    locator: (selector) => ({ ...element, first: () => element, evaluateAll: async () => rows(selector, done) }),
    mouse: { wheel: async () => {} },
    evaluate: async () => {},
    waitForTimeout: async () => {},
  };
  const api = {
    direct: async (op) => (typeof answers[op] === 'function' ? answers[op](done) : answers[op]),
    capture: async (match, trigger) => {
      done.push(['capture', String(match)]);
      await trigger(() => true);
      const answer = captures[match];
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    },
  };
  return { done, open: { me, ui, page, api } };
}

/** What was clicked, in order. */
function clicks(done) {
  return done.filter(([kind]) => kind === 'click').map(([, selector]) => selector);
}

describe('posts', () => {
  const sent = fixture('CreateTweet');

  test('the text is passed whole and the new post returned', async () => {
    const text = 'a & b\n#c';
    const { open, done } = openPage({ captures: { CreateTweet: sent }, shown: 'a & b #c' });
    expect((await createPost(open, { text }, {})).post.id).toMatch(/^\d+$/);
    expect(new URL(done[0][1]).searchParams.get('text')).toBe(text);
  });

  test('nothing is sent when the composer shows another text', async () => {
    const { open, done } = openPage({ shown: 'a draft' });
    expect(await codeOf(() => createPost(open, { text: 'mine' }, {}))).toBe('x_unavailable');
    expect(clicks(done)).toEqual([]);
  });

  test('silence after sending is an unknown outcome, a refusal is not', async () => {
    const outcome = (error) => codeOf(() => createPost(openPage({ captures: { CreateTweet: error }, shown: 'a' }).open, { text: 'a' }, {}));
    expect(await outcome(new XError('x_timeout', 'late'))).toBe('x_action_unconfirmed');
    expect(await outcome(new XError('x_unavailable', 'no'))).toBe('x_unavailable');
    expect(await outcome({ data: {} })).toBe('x_action_unconfirmed');
  });

  test("a mark is only clicked when it is not set, and another account's post is not deleted", async () => {
    const already = openPage({ answers: { TweetResultByRestId: post({ liked: true }) } });
    expect(await like(already.open, { id: '1' })).toEqual({ changed: false });
    const fresh = openPage({ answers: { TweetResultByRestId: post() } });
    expect(await like(fresh.open, { id: '1' })).toEqual({ changed: true });
    expect(clicks(fresh.done)).toEqual(['article[tabindex="-1"] [data-testid="like"]']);
    expect(await codeOf(() => deletePost(fresh.open, { id: '1' }))).toBe('invalid_argument');
    expect(await deletePost(openPage({ answers: { TweetResultByRestId: { data: { tweetResult: {} } } } }).open, { id: '1' })).toEqual({ changed: false });
  });
});

describe('accounts', () => {
  test('one cannot act on oneself, nor ring the bell of an account one does not follow', async () => {
    const answers = { UserByScreenName: user({ relationship_perspectives: { following: false } }) };
    const { open, done } = openPage({ answers, me: answers.UserByScreenName.data.user.result.rest_id });
    expect(await codeOf(() => follow(open, { screenName: 'a' }))).toBe('invalid_argument');
    expect(await codeOf(() => bellOn({ ...open, me: '9' }, { screenName: 'a' }))).toBe('invalid_argument');
    expect(done).toEqual([]);
  });

  test('only the given profile fields change', async () => {
    const answers = { UserByRestId: user({ location: { location: 'here' } }) };
    const { open, done } = openPage({ answers });
    expect((await updateProfile(open, { location: 'there', url: '' })).changed).toBe(true);
    expect(done.filter(([kind]) => kind === 'replace').map(([, selector, text]) => [selector.match(/name="(\w+)"/)[1], text])).toEqual([['location', 'there'], ['url', '']]);
    expect((await updateProfile(open, { location: 'here' })).changed).toBe(false);
    expect(await codeOf(() => updateProfile(open, { name: ' ' }))).toBe('invalid_argument');
  });
});

describe('lists', () => {
  /** Response holding own lists with these names, ids from 1. */
  function ownLists(names) {
    const items = names.map((name, i) => ({ entryId: `list-${i}`, item: { itemContent: { itemType: 'TimelineTwitterList', list: { id_str: String(i + 1), name } } } }));
    const entries = [{ entryId: 'owned-subscribed-list-module-1', content: { items } }];
    return { data: { viewer: { list_management_timeline: { timeline: { instructions: [{ entries }] } } } } };
  }

  test('the right row is toggled and saved', async () => {
    const answers = { UserByScreenName: user(), ListsManagementPageTimeline: ownLists(['one', 'two']) };
    const rows = () => [{ name: 'two', checked: false }, { name: 'one', checked: true }];
    const { open, done } = openPage({ answers, rows });
    expect(await addMember(open, { listId: '2', screenName: 'a' })).toEqual({ changed: true });
    expect(clicks(done).slice(-2)).toEqual([expect.stringMatching(/^:nth-match\(.*, 1\)$/), expect.stringContaining('button')]);
    expect(await addMember(open, { listId: '1', screenName: 'a' })).toEqual({ changed: false });
    expect(await removeMember(open, { listId: '2', screenName: 'a' })).toEqual({ changed: false });
  });

  test('an unknown list, or two with the same name, are refused', async () => {
    const { open, done } = openPage({ answers: { UserByScreenName: user(), ListsManagementPageTimeline: ownLists(['same', 'same ']) } });
    expect(await codeOf(() => addMember(open, { listId: '3', screenName: 'a' }))).toBe('x_not_found');
    expect(await codeOf(() => addMember(open, { listId: '1', screenName: 'a' }))).toBe('invalid_argument');
    expect(done).toEqual([]);
  });
});

describe('direct messages', () => {
  const message = (id, text, fromMe = true) => ({ id, text, fromMe, status: 'sent' });

  test('the conversation with an account has the lower id first', async () => {
    const answers = { UserByScreenName: user({ rest_id: '10' }) };
    const { open, done } = openPage({ answers, me: '9', rows: () => [message('a', 'hi')] });
    const result = await readConversation(open, { screenName: 'a', limit: 1 }, {});
    expect(result).toEqual({ conversationId: '9-10', items: [message('a', 'hi')] });
    expect(done[0]).toEqual(['goto', 'https://x.com/i/chat/9-10']);
  });

  test('a message is sent once it shows as such; an older one with the same text does not count', async () => {
    const isSent = (done) => done.some(([kind]) => kind === 'click');
    const rows = (selector, done) => [message('old', 'hello'), ...(isSent(done) ? [message('new', 'hello')] : [])];
    const { open } = openPage({ rows });
    expect((await sendMessage(open, { conversationId: '1-9', text: 'hello' }, {})).message.id).toBe('new');
  });

  test('the PIN is asked for, and a refused one is never tried twice', async () => {
    const { open, done } = openPage({ me: '77', firstOf: () => PIN_FIELD });
    const read = (chatPin) => codeOf(() => readConversation(open, { conversationId: '1-77' }, { chatPin }));
    expect(await read(null)).toBe('x_chat_locked');
    open.page.locator = () => ({ first: () => ({ waitFor: async () => { throw Object.assign(new Error('late'), { name: 'TimeoutError' }); } }) });
    expect(await read('1234')).toBe('x_chat_locked');
    expect(await read('1234')).toBe('x_chat_locked');
    expect(done.filter(([kind]) => kind === 'type')).toEqual([['type', PIN_FIELD, '1234']]);
  });
});

describe('pages read by scrolling', () => {
  test('a cursor works while the page is there, and the bottom is an empty page', async () => {
    const body = fixture('Following');
    const { open } = openPage({ captures: { Followers: body } });
    const first = await getFollowers(open, { screenName: 'a' });
    expect(first.items.length).toBeGreaterThan(0);
    open.scroll.cursor = 'next';
    open.api.capture = jest.fn(async () => { throw new XError('x_timeout', 'nothing more'); });
    expect(await getFollowers(open, { screenName: 'a', cursor: 'next' })).toEqual({ items: [] });
    await open.ui.goto('https://x.com/elsewhere');
    expect(await codeOf(() => getFollowers(open, { screenName: 'a', cursor: 'next' }))).toBe('invalid_argument');
  });
});
