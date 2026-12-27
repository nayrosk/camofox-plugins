/** Membership of the logged-in account's lists, from the dialog on a profile page. */
import { XError } from '../errors.js';
import { getLists, getUser } from '../reads.js';
import { squash } from '../ui.js';
import { ensureState } from './confirm.js';

const CELL = '[role="dialog"] [data-testid="listCell"]';
// The dialog's own buttons have test ids, except the one that saves.
const SAVE = '[role="dialog"] button:not([data-testid])';

/** One of the account's own lists. The dialog shows names only, so the name must be unique. */
async function requireOwnList(open, listId) {
  const { items } = await getLists(open);
  const list = items.find((item) => item.id === listId);
  if (!list) throw new XError('x_not_found', 'this account has no such list');
  if (items.filter((item) => squash(item.name) === squash(list.name)).length > 1) {
    throw new XError('invalid_argument', 'several lists have this name: rename one first');
  }
  return list;
}

/** Runs in the page: name and state of each list in the dialog. */
function readCells(cells) {
  return cells.map((cell) => ({
    name: cell.querySelector('div[dir] span')?.textContent ?? '',
    checked: cell.getAttribute('aria-checked') === 'true',
  }));
}

/** Open the dialog for an account and find a list in it. */
async function openDialog({ page, ui }, screenName, name) {
  await ui.goto(`https://x.com/${screenName}`);
  await ui.click('[data-testid="userActions"]');
  await ui.click('[data-testid="Dropdown"] a[href="/i/lists/add_member"]');
  await ui.find(CELL);
  const cells = await page.locator(CELL).evaluateAll(readCells);
  const index = cells.findIndex((cell) => squash(cell.name) === squash(name));
  if (index < 0) throw new XError('x_unavailable', "X's page does not show this list");
  return { checked: cells[index].checked, cell: `:nth-match(${CELL}, ${index + 1})` };
}

/** Build the action that adds (`on`) or removes an account. */
function membership(on, op) {
  return async (open, { listId, screenName }) => {
    const list = await requireOwnList(open, listId);
    const user = await getUser(open, { screenName });
    if (user.id === open.me) throw new XError('invalid_argument', 'X has no way to add the logged-in account to its own list here');
    let dialog;
    return ensureState({
      check: async () => {
        dialog = await openDialog(open, user.screenName, list.name);
        return dialog.checked === on;
      },
      attempt: async () => {
        await open.ui.click(dialog.cell);
        await open.api.capture(op, () => open.ui.click(SAVE), { accept: (variables) => variables.listId === listId });
      },
    });
  };
}

export const addMember = membership(true, 'ListAddMember');
export const removeMember = membership(false, 'ListRemoveMember');
