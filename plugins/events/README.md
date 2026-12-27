# events

An in-memory event queue per camofox user. Plugins publish small JSON events, agents read them. The x plugin uses it to tell an agent about new notifications and posts.

## Reading

`GET /events` returns the events after a cursor. When there is none, it waits up to `timeoutMs`. The MCP tool `camofox_events_wait` takes the same arguments.

| Parameter | Default | Meaning |
|---|---|---|
| `userId` | required | camofox user |
| `after` | 0 | cursor from the previous call |
| `timeoutMs` | 25000 | 0 to 60000 (50000 for the MCP tool) |
| `limit` | 100 | 1 to 500 |
| `source` | all | plugin that published the event |
| `types` | all | comma separated event types |

```json
{
  "events": [{ "id": 1767000000000001, "ts": 1767000000000, "source": "x", "type": "x.post", "data": {} }],
  "cursor": 1767000000000001,
  "missed": false
}
```

Pass `cursor` as `after` in the next call. `missed: true` means events were dropped before this reader saw them.

`GET /events/stream` sends the same events as Server-Sent Events. It resumes from `Last-Event-ID` or `after`, and sends live events only when neither is given. A `missed` frame marks a gap.

`DELETE /events?userId=...` drops a user's events. Deleting the camofox session does the same when the session is open.

All routes use the camofox API key.

## Publishing from a plugin

```js
ctx.events.emit('plugin:event', { userId, source: 'my-plugin', type: 'my-plugin.done', data: { id: 1 } });
```

`type` uses lowercase letters, digits, `.`, `_` and `-`. `data` is JSON of at most 64 KiB. A refused event is logged without its data. The load order of the plugins does not matter.

## Settings

In `camofox.config.json`:

```json
{ "plugins": { "events": { "enabled": true, "maxEventsPerUser": 1000 } } }
```

| Setting | Default | Meaning |
|---|---|---|
| `maxEventsPerUser` | 1000 | oldest events are dropped first |
| `maxAgeMs` | 3600000 | age after which an event is dropped |
| `maxListenersPerUser` | 10 | waits and streams; a new one ends the user's oldest |
| `maxTotalBytes` | 67108864 | memory for all users' events |
| `maxTotalListeners` | 200 | waits and streams for all users; beyond it, readers get 503 |

Events are kept in memory only. A server restart loses them, and readers then get `missed: true`.
