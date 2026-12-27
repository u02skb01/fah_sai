// "Was this file started from the command line?" for files that are both a tool and a module.
// Compares real paths, so it also works through a symlinked folder, and ignores letter case on
// Windows (drive letters differ in case between shells).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    let started = path.resolve(process.argv[1]);
    if (!fs.existsSync(started) && fs.existsSync(`${started}.js`)) started += '.js';
    const a = fs.realpathSync(started);
    const b = fs.realpathSync(fileURLToPath(metaUrl));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}
