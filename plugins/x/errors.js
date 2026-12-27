/** Errors the plugin reports to its callers. */

const STATUS = {
  invalid_argument: 400,
  x_not_found: 404,
  x_not_logged_in: 409,
  x_chat_locked: 409,
  x_rate_limited: 429,
  x_unavailable: 502,
  x_action_unconfirmed: 502,
  x_parse_error: 502,
  x_timeout: 504,
};

/** An error with a stable code and the HTTP status that goes with it. */
export class XError extends Error {
  /** @param {keyof STATUS} code */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'XError';
    this.code = code;
    this.status = STATUS[code];
    // Unix time in ms after which X accepts requests again, when it said so.
    this.retryAt = details.retryAt;
  }
}
