/** Synthetic copies of X's responses: real shapes, invented values. */
import { readFileSync } from 'node:fs';

/** Load a fresh copy of a fixture. */
export function fixture(name) {
  return JSON.parse(readFileSync(new URL(`../fixtures/x/${name}.json`, import.meta.url), 'utf8'));
}

/** Code of the error a function throws, or undefined. */
export async function codeOf(run) {
  try {
    await run();
  } catch (err) {
    return err.code;
  }
  return undefined;
}
