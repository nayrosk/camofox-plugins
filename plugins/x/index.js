/**
 * X plugin: read and use an X account through a camofox session that holds its
 * cookies. This file only mounts the routes and declares the tools.
 */
import { checkArguments } from './arguments.js';
import { readConfig } from './config.js';
import { createDrivers } from './driver.js';
import { XError } from './errors.js';
import { createPacer } from './pacing.js';
import { createStateStore } from './state.js';
import { TOOLS } from './tools.js';
import { createWatchers } from './watcher.js';

const PUBLISH_EVENT = 'plugin:event';

/** Every route is an MCP tool. */
export const HTTP_ONLY_ROUTES = [];

/** Send an error as `{ error, code }`. */
function sendError(res, err, { ctx, tool }) {
  if (err instanceof XError) {
    const retryAt = err.retryAt ? { retryAt: new Date(err.retryAt).toISOString() } : {};
    return res.status(err.status).json({ error: `${err.code}: ${err.message}`, code: err.code, ...retryAt });
  }
  ctx.log('error', 'x plugin: call failed', { tool, error: err.message });
  return res.status(err.statusCode ?? 500).json({ error: ctx.safeError(err), code: err.code ?? 'internal_error' });
}

/** Handler of one tool's route. */
function handler(name, services) {
  const tool = TOOLS[name];
  return async (req, res) => {
    try {
      const { userId: rawUserId, ...body } = req.body ?? {};
      if (typeof rawUserId !== 'string' || !rawUserId) throw new XError('invalid_argument', 'userId is required');
      const userId = services.ctx.normalizeUserId(rawUserId);
      const args = checkArguments(body, tool.schema);
      if (args.screenName) args.screenName = args.screenName.replace(/^@/, '');
      if (tool.write) await services.pacer.beforeWrite(userId);
      try {
        res.json(await tool.run({ ...services, userId }, args));
      } finally {
        if (tool.write) services.pacer.afterWrite(userId);
      }
    } catch (err) {
      sendError(res, err, { ctx: services.ctx, tool: name });
    }
  };
}

/** Plugin entry point. */
export function register(app, ctx) {
  const { events, log } = ctx;
  const config = readConfig(ctx.plugin.settings, ctx.config, log);
  const pacer = createPacer({ minIntervalMs: config.minWriteIntervalMs });
  const drivers = createDrivers(ctx, { config, pacer });

  const publish = (userId, type, data) => {
    if (!events.emit(PUBLISH_EVENT, { userId, source: 'x', type, data })) {
      log('warn', 'x plugin: event lost, no plugin receives events. Install the events plugin', { userId, type });
    }
  };
  const watchers = createWatchers({ drivers, state: createStateStore(config.stateDir), publish, log, config });

  events.on('session:destroyed', async ({ userId, reason }) => {
    // A timeout or a restart comes back with the saved cookies; a delete does not.
    if (reason !== 'api_delete_session') return;
    watchers.stop(userId);
    pacer.forget(userId);
    await drivers.forget(userId);
  });
  events.on('server:shutdown', async () => {
    watchers.stopAll();
    await drivers.closeAll();
  });

  const services = { ctx, config, pacer, drivers, watchers };
  for (const [name, { description, schema }] of Object.entries(TOOLS)) {
    app.post(`/x/${name}`, ctx.auth(), handler(name, services));
    ctx.plugin.registerTool({
      name: `camofox_x_${name}`,
      description,
      inputSchema: schema,
      request: { method: 'POST', path: `/x/${name}`, argsIn: 'body', userId: 'body' },
    });
  }
}
