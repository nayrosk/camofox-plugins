/** Actions on accounts, done from their profile page. */
import { XError } from '../errors.js';
import { getUser } from '../reads.js';
import { ensureState } from './confirm.js';

const CONFIRM = '[data-testid="confirmationSheetConfirm"]';
const MENU = '[data-testid="Dropdown"]';

/** Build an action that switches one of the viewer's relations with an account. */
function relation({ mark, on, attempt, trustAnswer = true, before = () => {} }) {
  return async (open, { screenName }) => {
    const user = await getUser(open, { screenName });
    if (user.id === open.me) throw new XError('invalid_argument', 'this is the logged-in account');
    before(user);
    return ensureState({
      trustAnswer,
      check: async () => (await getUser(open, { screenName })).viewer[mark] === on,
      attempt: async () => {
        await open.ui.goto(`https://x.com/${user.screenName}`);
        await attempt(open, user);
      },
    });
  };
}

/** Clicks, the last of which makes X call the REST endpoint `path`. */
async function clickThrough({ api, ui }, path, selectors) {
  for (const selector of selectors.slice(0, -1)) await ui.click(selector);
  await api.capture(new RegExp(`/1\\.1/${path}\\.json`), () => ui.click(selectors.at(-1)));
}

export const follow = relation({
  mark: 'following',
  on: true,
  attempt: (open, { id }) => clickThrough(open, 'friendships/create', [`[data-testid="${id}-follow"]`]),
});

export const unfollow = relation({
  mark: 'following',
  on: false,
  attempt: (open, { id }) => clickThrough(open, 'friendships/destroy', [`[data-testid="${id}-unfollow"]`, CONFIRM]),
});

// The bell has no test id. X's answer to the click still shows the old state,
// so only a new read of the profile counts.
const BELL = '[data-testid="sendDMFromProfile"] + div > button';

/** The bell only exists on accounts one follows. */
function requireFollowing(user) {
  if (!user.viewer.following) throw new XError('invalid_argument', 'follow this account first: the bell is only for followed accounts');
}

export const bellOn = relation({
  mark: 'notificationsOn',
  on: true,
  trustAnswer: false,
  before: requireFollowing,
  attempt: (open) => clickThrough(open, 'friendships/update', [BELL]),
});

export const bellOff = relation({
  mark: 'notificationsOn',
  on: false,
  trustAnswer: false,
  attempt: (open) => clickThrough(open, 'friendships/update', [BELL]),
});

export const mute = relation({
  mark: 'muting',
  on: true,
  attempt: (open) => clickThrough(open, 'mutes/users/create', ['[data-testid="userActions"]', `${MENU} [data-testid="mute"]`]),
});

export const unmute = relation({
  mark: 'muting',
  on: false,
  attempt: (open) => clickThrough(open, 'mutes/users/destroy', ['[data-testid="userActions"]', `${MENU} [data-testid="mute"]`]),
});

export const block = relation({
  mark: 'blocking',
  on: true,
  attempt: (open) => clickThrough(open, 'blocks/create', ['[data-testid="userActions"]', `${MENU} [data-testid="block"]`, CONFIRM]),
});

export const unblock = relation({
  mark: 'blocking',
  on: false,
  attempt: (open, { id }) => clickThrough(open, 'blocks/destroy', [`[data-testid="${id}-unblock"]`, CONFIRM]),
});
