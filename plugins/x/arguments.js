/** Checks a call's arguments against the JSON schema its MCP tool declares. */
import { XError } from './errors.js';

/** Why `value` does not fit `schema`, or null. */
function problemWith(value, schema) {
  if (schema.type === 'string') {
    if (typeof value !== 'string') return 'must be a string';
    if (value.length < (schema.minLength ?? 0)) return 'must not be empty';
    if (value.length > (schema.maxLength ?? Infinity)) return `must be at most ${schema.maxLength} characters`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return 'has a wrong format';
  }
  if (schema.type === 'boolean' && typeof value !== 'boolean') return 'must be true or false';
  if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value)) return 'must be an integer';
    if (value < (schema.minimum ?? -Infinity)) return `must be at least ${schema.minimum}`;
    if (value > (schema.maximum ?? Infinity)) return `must be at most ${schema.maximum}`;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return 'must be a list';
    if (value.length > (schema.maxItems ?? Infinity)) return `must have at most ${schema.maxItems} items`;
    return value.map((item) => problemWith(item, schema.items)).find(Boolean) ?? null;
  }
  if (schema.enum && !schema.enum.includes(value)) return `must be one of: ${schema.enum.join(', ')}`;
  return null;
}

/** The arguments the schema knows, or an `invalid_argument` error naming the first problem. */
export function checkArguments(body, { properties = {}, required = [] }) {
  const args = {};
  for (const name of Object.keys(body)) {
    if (!Object.hasOwn(properties, name)) throw new XError('invalid_argument', `unknown argument: ${name}`);
    if (body[name] === undefined || body[name] === null) continue;
    const problem = problemWith(body[name], properties[name]);
    if (problem) throw new XError('invalid_argument', `${name} ${problem}`);
    args[name] = body[name];
  }
  const missing = required.find((name) => !Object.hasOwn(args, name));
  if (missing) throw new XError('invalid_argument', `${missing} is required`);
  return args;
}
