/** Changes to the logged-in account's own profile. */
import { XError } from '../errors.js';
import { getMe } from '../reads.js';
import { squash } from '../ui.js';
import { ensureState } from './confirm.js';

const FIELDS = {
  name: '[role="dialog"] input[name="displayName"]',
  bio: '[role="dialog"] textarea[name="description"]',
  location: '[role="dialog"] input[name="location"]',
  url: '[role="dialog"] input[name="url"]',
};

/** Form in which X may give a value back. It adds a scheme and a final slash to addresses. */
function comparable(field, value) {
  return field === 'url' ? value.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '') : squash(value);
}

/** Change the given fields; an empty string clears one. The request holds the birth date: never log it. */
export async function updateProfile(open, changes) {
  const fields = Object.keys(FIELDS).filter((field) => changes[field] !== undefined);
  if (fields.length === 0) throw new XError('invalid_argument', 'give at least one field to change');
  if (changes.name !== undefined && !changes.name.trim()) throw new XError('invalid_argument', 'the name cannot be empty');
  const result = await ensureState({
    check: async () => {
      const me = await getMe(open);
      return fields.every((field) => comparable(field, me[field]) === comparable(field, changes[field]));
    },
    attempt: async () => {
      await open.ui.goto('https://x.com/settings/profile');
      for (const field of fields) await open.ui.replace(FIELDS[field], changes[field]);
      await open.api.capture(/\/1\.1\/account\/update_profile\.json/, () => open.ui.click('[data-testid="Profile_Save_Button"]'));
    },
  });
  return { ...result, user: await getMe(open) };
}
