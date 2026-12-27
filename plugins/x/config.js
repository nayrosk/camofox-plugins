/**
 * Settings of the plugin. The only file here that reads the environment.
 */
import path from 'node:path';

const DEFAULTS = {
  pollIntervalMs: { value: 30000, min: 15000 },
  minWriteIntervalMs: { value: 3000, min: 1000 },
  idlePageMs: { value: 300000, min: 10000 },
};

/** A setting in milliseconds: the default when absent, never under its minimum. */
function duration(name, raw, log) {
  const { value, min } = DEFAULTS[name];
  if (raw === undefined) return value;
  if (!Number.isSafeInteger(raw) || raw < min) {
    log('warn', 'x plugin: setting ignored', { setting: name, minimum: min });
    return value;
  }
  return raw;
}

/** Resolve the settings from the plugin's config entry, the server config and the environment. */
export function readConfig(settings, serverConfig, log, env = process.env) {
  const profileDir = env.CAMOFOX_PROFILE_DIR || settings.profileDir || serverConfig.profileDir;
  const pin = env.CAMOFOX_X_CHAT_PIN;
  if (pin && !/^\d{4}$/.test(pin)) log('warn', 'x plugin: CAMOFOX_X_CHAT_PIN ignored, it must be 4 digits');
  return {
    pollIntervalMs: duration('pollIntervalMs', settings.pollIntervalMs, log),
    minPollIntervalMs: DEFAULTS.pollIntervalMs.min,
    minWriteIntervalMs: duration('minWriteIntervalMs', settings.minWriteIntervalMs, log),
    idlePageMs: duration('idlePageMs', settings.idlePageMs, log),
    stateDir: profileDir ? path.join(profileDir, 'x') : null,
    uploadsDir: serverConfig.uploadsDir,
    chatPin: pin && /^\d{4}$/.test(pin) ? pin : null,
  };
}
