# x

Lets an agent read and use an X account through a camofox session that holds the account's cookies. It adds 37 MCP tools named `camofox_x_<name>`, each also served as `POST /x/<name>`.

X's terms forbid automation outside its paid API, and an account that uses this plugin can be limited or suspended. Use an account you can afford to lose. The plugin is not affiliated with X.

## Setup

1. Install the [events](../events/README.md) plugin too. Without it, `watch_start` works but nothing receives its events.
2. Set `CAMOFOX_API_KEY` and start camofox.
3. Log in to X in a normal browser, export the cookies of `x.com`, and import them with `camofox_import_cookies` or `POST /sessions/:userId/cookies`. `auth_token`, `ct0` and `twid` are needed.
4. Call `camofox_x_session_status` with the same `userId`.

Enable the persistence plugin of camofox to keep the login after a restart.

## Tools

| Purpose | Tools |
|---|---|
| Account | `session_status`, `update_profile` |
| Notifications | `notifications`, `watch_start`, `watch_stop`, `watch_status` |
| Read posts | `get_post`, `user_posts`, `search`, `bookmarks` |
| Read accounts | `get_user`, `followers`, `following` |
| Write posts | `post` (also replies, quotes and media), `delete_post`, `like`, `unlike`, `repost`, `unrepost`, `bookmark`, `unbookmark` |
| Act on accounts | `follow`, `unfollow`, `bell_on`, `bell_off`, `mute`, `unmute`, `block`, `unblock` |
| Lists | `lists`, `list_posts`, `list_members`, `list_add_member`, `list_remove_member` |
| Direct messages (experimental) | `dm_list`, `dm_read`, `dm_send` |

Reads that return a page give `{ items, cursor }`. Pass `cursor` back for the next page; there is none on the last page. `skipped` counts items whose format was not recognised.

Tools that switch something return `{ "changed": false }` when it was already so.

Files in `mediaPaths` must be in the camofox upload directory (`CAMOFOX_UPLOADS_DIR`, by default `~/.camofox/uploads`).

## Events

`watch_start` reads the notifications in the background and publishes what is new. The first start only notes the current position. Later ones resume from it, even after a server restart, but the watch itself must be started again.

| Type | Data |
|---|---|
| `x.notification` | one notification: `kind`, `text`, `url`, `users` and often `post` |
| `x.post` | `{ post }`, a new post of an account whose bell is on |
| `x.watch.gap` | more than 100 notifications were missed; only the last 100 were published |
| `x.session.expired` | X logged the account out and the watch stopped |

`x.post` depends on X's own bell notifications, so it can be late, and X may group or leave out posts of very active accounts.

## Errors

Errors are `{ error, code }`.

| Code | HTTP | Meaning |
|---|---|---|
| `invalid_argument` | 400 | the request cannot work as it is |
| `x_not_found` | 404 | no such post, account or list, or it is hidden from this account |
| `x_not_logged_in` | 409 | import fresh cookies |
| `x_chat_locked` | 409 | the chat PIN is missing or refused |
| `x_rate_limited` | 429 | wait until `retryAt`, when it is given |
| `x_unavailable` | 502 | X refused, or its page changed |
| `x_action_unconfirmed` | 502 | the outcome is unknown: read the state before trying again |
| `x_parse_error` | 502 | X changed the format of its responses |
| `x_timeout` | 504 | X did not answer in time |

## Settings

In `camofox.config.json`:

```json
{ "plugins": { "events": { "enabled": true }, "x": { "enabled": true, "pollIntervalMs": 60000 } } }
```

| Setting | Default | Minimum | Meaning |
|---|---|---|---|
| `pollIntervalMs` | 30000 | 15000 | time between two reads of a watch |
| `minWriteIntervalMs` | 3000 | 1000 | time between two writes of a user |
| `idlePageMs` | 300000 | 10000 | time after which an unused X page is closed |

| Variable | Meaning |
|---|---|
| `CAMOFOX_X_CHAT_PIN` | 4-digit PIN of X's encrypted chat, needed for direct messages. One PIN for the whole server. After X refuses it, the plugin does not try it again until a restart |
| `CAMOFOX_PROFILE_DIR` | the watch positions are kept in its `x` folder, or in memory when neither this nor `profileDir` is set |

## Limits

- Calls of one user run one after the other on a single page. A read takes about a second, a write 5 to 20 seconds.
- X only answers searches and follower lists to its own page. Their cursors stop working once another call moves that page, and X gives a single page of other accounts' followers.
- X shows chat messages with a time only, so `shownTime` is the text on the page.
- Reading a conversation marks it as read, and open notifications count as seen.
- Actions use X's web pages. When X changes them, a tool fails with one of the errors above rather than report a success it did not see.
