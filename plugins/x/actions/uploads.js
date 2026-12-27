/** Files a post may attach: only regular files inside camofox's upload directory. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { XError } from '../errors.js';

/** Real path of a file, or null when it does not exist. */
async function realPath(file) {
  try {
    return await fs.realpath(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** Real paths of the files, following links so none can lead out of the directory. */
export async function resolveUploads(uploadsDir, files) {
  if (files.length === 0) return [];
  const root = uploadsDir ? await realPath(uploadsDir) : null;
  if (!root) throw new XError('invalid_argument', 'the camofox upload directory does not exist');
  return Promise.all(files.map(async (file) => {
    const real = path.isAbsolute(file) ? await realPath(file) : null;
    if (!real?.startsWith(root + path.sep) || !(await fs.stat(real)).isFile()) {
      throw new XError('invalid_argument', 'mediaPaths must be absolute paths of files in the camofox upload directory');
    }
    return real;
  }));
}
