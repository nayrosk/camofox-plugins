/**
 * Event queue plugin.
 *
 * Other plugins publish by emitting `plugin:event` on the shared bus:
 *
 *   ctx.events.emit('plugin:event', { userId, source: 'x', type: 'x.post', data });
 *
 * Agents read with `GET /events` (MCP tool `camofox_events_wait`) or
 * `GET /events/stream`.
 */
import { createEventQueue } from './queue.js';
import { eventsHandler, eventsStreamHandler } from './routes.js';

/** Bus event other plugins emit to publish. */
export const PUBLISH_EVENT = 'plugin:event';

/** Routes this plugin mounts that are deliberately not MCP tools. */
export const HTTP_ONLY_ROUTES = [
  { method: 'GET', path: '/events/stream', reason: 'Server-Sent Events stream; an MCP tool call returns once' },
  { method: 'DELETE', path: '/events', reason: 'admin: drops a user\'s buffered events' },
];

const LIMIT_SETTINGS = [
  'maxEventsPerUser',
  'maxAgeMs',
  'maxListenersPerUser',
  'maxTotalBytes',
  'maxTotalListeners',
];

const WAIT_TOOL = {
  name: 'camofox_events_wait',
  description: 'Wait for events published by camofox plugins for this user (for example new posts seen by the X plugin). '
    + 'Returns { events, cursor, missed } as soon as there is at least one event after the cursor, or an empty list on timeout. '
    + 'Pass the returned cursor as `after` in the next call. `missed: true` means older events were dropped before they were read.',
  inputSchema: {
    type: 'object',
    properties: {
      after: { type: 'integer', minimum: 0, description: 'Cursor from the previous call. Omit to read everything still buffered.' },
      // Below the 60 s request timeout most MCP clients use.
      timeoutMs: { type: 'integer', minimum: 0, maximum: 50000, description: 'How long to wait for an event (default 25000, 0 returns at once).' },
      limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum number of events (default 100).' },
      source: { type: 'string', description: 'Only events published by this plugin.' },
      types: { type: 'string', description: 'Only these event types, comma separated, e.g. "x.post,x.notification".' },
    },
  },
  request: { method: 'GET', path: '/events', argsIn: 'query', userId: 'query' },
};

/** Keep the known limits that are positive integers; warn about the others. */
function readLimits(settings, log) {
  const limits = {};
  for (const key of LIMIT_SETTINGS) {
    const value = settings[key];
    if (value === undefined) continue;
    if (Number.isSafeInteger(value) && value > 0) limits[key] = value;
    else log('warn', 'events plugin: setting ignored, not a positive integer', { setting: key });
  }
  return limits;
}

/** Plugin entry point. */
export function register(app, ctx) {
  const { events, log, normalizeUserId } = ctx;
  const queue = createEventQueue(readLimits(ctx.plugin.settings, log));

  events.on(PUBLISH_EVENT, (payload) => {
    try {
      queue.publish(payload?.userId === undefined ? '' : normalizeUserId(payload.userId), payload);
    } catch (err) {
      // The payload may hold private content: log what is wrong, not the data.
      log('warn', 'events plugin: event refused', { source: payload?.source, type: payload?.type, error: err.message });
    }
  });
  events.on('session:destroyed', ({ userId, reason }) => {
    // Deleting a session deletes the user's data. A timeout or a restart does not.
    if (reason === 'api_delete_session') queue.clear(userId);
  });
  events.on('server:shutdown', () => queue.close());

  app.get('/events', ctx.auth(), eventsHandler(queue, { normalizeUserId }));
  app.get('/events/stream', ctx.auth(), eventsStreamHandler(queue, { normalizeUserId }));
  app.delete('/events', ctx.auth(), (req, res) => {
    const { userId } = req.query;
    if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'userId is required' });
    queue.clear(normalizeUserId(userId));
    return res.json({ ok: true });
  });

  ctx.plugin.registerTool(WAIT_TOOL);
}
