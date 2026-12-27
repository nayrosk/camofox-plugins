/**
 * A small stand-in for camofox's plugin loader: runs register() on a real
 * express app and records what the plugin mounted, declared and logged.
 */
import { EventEmitter } from 'node:events';
import express from 'express';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Same emitAsync as the camofox event bus. */
function createBus() {
  const bus = new EventEmitter();
  bus.emitAsync = async (name, payload) => {
    await Promise.all(bus.listeners(name).map((fn) => fn(payload)));
  };
  return bus;
}

/** Load a plugin module and serve it on a random local port. */
export async function hostPlugin(mod, { name, settings = {}, ctx = {} }) {
  const routes = [];
  const tools = [];
  const logs = [];
  const events = createBus();
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  const recorder = new Proxy(app, {
    get(target, prop) {
      const value = target[prop];
      if (typeof value !== 'function') return value;
      if (!METHODS.includes(prop)) return value.bind(target);
      return (path, ...handlers) => {
        routes.push({ method: prop.toUpperCase(), path, handlers: handlers.length });
        return value.call(target, path, ...handlers);
      };
    },
  });
  await mod.register(recorder, {
    events,
    config: {},
    log: (level, message, fields) => logs.push({ level, message, fields }),
    auth: () => (req, res, next) => (req.get('x-refuse') ? res.status(403).json({ error: 'refused' }) : next()),
    normalizeUserId: String,
    ...ctx,
    plugin: { name, settings, registerTool: (def) => tools.push(def) },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return {
    routes,
    tools,
    logs,
    events,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await events.emitAsync('server:shutdown', { signal: 'test' });
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Problems with tool names, or routes that are neither a tool nor listed as HTTP only. */
export function parityProblems(mod, host, name) {
  const key = (method, path) => `${method} ${path}`;
  const mounted = new Set(host.routes.map((r) => key(r.method, r.path)));
  const tools = new Set(host.tools.map((t) => key(t.request.method, t.request.path)));
  const httpOnly = new Set((mod.HTTP_ONLY_ROUTES || []).map((r) => key(r.method, r.path)));
  const problems = [];
  for (const route of mounted) if (tools.has(route) === httpOnly.has(route)) problems.push(`not covered exactly once: ${route}`);
  for (const route of [...tools, ...httpOnly]) if (!mounted.has(route)) problems.push(`not mounted: ${route}`);
  for (const tool of host.tools) {
    if (!new RegExp(`^camofox_${name}_[a-z0-9_]+$`).test(tool.name)) problems.push(`bad name: ${tool.name}`);
  }
  if (new Set(host.tools.map((t) => t.name)).size !== host.tools.length) problems.push('duplicate tool name');
  return problems;
}
