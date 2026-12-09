import fs from 'node:fs';
import path from 'node:path';

import {
  parseStore,
  serializeStore,
  type LockerStore,
} from '../../src/lib/locker.ts';

/**
 * The Locker store on disk.
 *
 * One file per character, inside the app's local data directory. The source
 * tree is never a valid home for the store: the constructor refuses a data
 * directory that sits inside the application folder, so a wardrobe can never
 * end up in git.
 *
 * Every load runs the store through parseStore, which verifies the
 * hash-chained ledger. A broken chain is reported and NEVER overwritten.
 */

export interface LockerReadResult {
  /** Absolute path of the character's wardrobe file. */
  path: string;
  /** The verified store, or null when there is nothing usable on disk. */
  store: LockerStore | null;
  /** Why the store could not be loaded, when it could not be. */
  error?: string;
}

export interface LockerWriteResult {
  path: string;
  bytes: number;
}

/** Windows device names are reserved even with an extension. */
const RESERVED = new Set(['con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9']);

/** A safe, lowercase file stem for a character name. */
export function lockerSlug(characterName: string): string {
  const slug = String(characterName ?? '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 48);
  if (!slug) return 'character';
  return RESERVED.has(slug) ? `character-${slug}` : slug;
}

/**
 * The file name for a character. An explicit name is accepted but reduced to
 * a bare file name, so a caller can never escape the Locker folder.
 */
export function lockerFileName(characterName: string, fileName?: string): string {
  const requested = String(fileName ?? '').trim();
  if (!requested) return `${lockerSlug(characterName)}.json`;
  const base = path.basename(requested).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[-.]+/, '');
  const stem = base.replace(/\.json$/i, '') || lockerSlug(characterName);
  return `${stem}.json`;
}

/** The absolute path of one character's wardrobe file. */
export function resolveLockerPath(dataDir: string, characterName: string, fileName?: string): string {
  return path.join(path.resolve(dataDir), lockerFileName(characterName, fileName));
}

export class LockerFileStore {
  private readonly dataDir: string;

  constructor(dataDir: string, options: { sourceRoot?: string } = {}) {
    const lexical = path.resolve(dataDir);
    const sourceRoot = fs.realpathSync(path.resolve(options.sourceRoot ?? process.cwd()));
    const outsideSource = (candidate: string) => {
      const relative = path.relative(sourceRoot, candidate);
      return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
    };
    if (outsideSource(lexical)) throw new Error('Locker data must be outside the application source tree.');
    fs.mkdirSync(lexical, { recursive: true });
    const resolved = fs.realpathSync(lexical);
    if (outsideSource(resolved)) throw new Error('Locker data must resolve outside the application source tree.');
    this.dataDir = resolved;
  }

  pathFor(characterName: string, fileName?: string): string {
    return resolveLockerPath(this.dataDir, characterName, fileName);
  }

  /**
   * Load one character's wardrobe. The ledger chain is verified on load; a
   * broken or unreadable file is reported and left exactly as it is.
   */
  read(characterName: string, fileName?: string): LockerReadResult {
    const file = this.pathFor(characterName, fileName);
    if (!fs.existsSync(file)) return { path: file, store: null };
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error: any) {
      return { path: file, store: null, error: `Could not read the wardrobe file: ${String(error?.message ?? error)}` };
    }
    try {
      return { path: file, store: parseStore(text) };
    } catch (error: any) {
      return { path: file, store: null, error: `The wardrobe ledger could not be verified: ${String(error?.message ?? error)}` };
    }
  }

  /**
   * Write one character's wardrobe. The chain is verified before the file is
   * touched, so a tampered store is never persisted over a good one.
   */
  write(characterName: string, store: LockerStore, fileName?: string): LockerWriteResult {
    const file = this.pathFor(characterName, fileName);
    const text = serializeStore(store);
    // Round-trip through the parser so a broken chain can never be written.
    parseStore(text);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return { path: file, bytes: Buffer.byteLength(text, 'utf8') };
  }
}
