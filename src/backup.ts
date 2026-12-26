import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import kleur from 'kleur';
import { STATE, cp, rootsFor, Dirs, DEFAULT_DIRS } from './paths.js';
import { readInstalled, writeInstalled, type InstallRecord } from './state.js';

export interface BackupInfo {
  stamp: string;
  fileCount: number;
}

export interface RestoreMetadata {
  filesRestored: number;
  filesRemoved: number;
  filesSkipped: number;
  sourceVersion?: string;
  sourceCommit?: string | null;
}

export type Status = 'new' | 'changed' | 'same';
// sha256 is the content sharekit wrote; absent in backups made by older versions.
export type AppliedEntry = { dest: string; status: Status; sha256?: string };

export const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

// Helper: Parse and validate applied.json
export function parseApplied(raw: string): AppliedEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('applied.json is not valid JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('applied.json must be an array');
  }
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (typeof item !== 'object' || item === null) {
      throw new Error(`applied.json[${i}] is not an object`);
    }
    const { dest, status } = item as { dest?: unknown; status?: unknown };
    if (typeof dest !== 'string') {
      throw new Error(`applied.json[${i}].dest must be a string, got ${typeof dest}`);
    }
    if (typeof status !== 'string') {
      throw new Error(`applied.json[${i}].status must be a string, got ${typeof status}`);
    }
  }
  return parsed as AppliedEntry[];
}

// Helper: read metadata.json from backup directory
// Returns {sourceVersion?, sourceCommit?} or {} if missing/unparseable
export function readMetadata(backupDir: string): {
  sourceVersion?: string;
  sourceCommit?: string | null;
} {
  const metadataPath = path.join(backupDir, 'metadata.json');
  if (!fs.existsSync(metadataPath)) {
    return {};
  }
  try {
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    return {
      sourceVersion: metadata.sourceVersion,
      sourceCommit: metadata.sourceCommit,
    };
  } catch {
    // If metadata can't be read, return empty object
    return {};
  }
}

// Helper: write metadata.json to backup directory
// Only writes if metadata has keys
export function writeMetadata(
  backupDir: string,
  metadata: {
    sourceVersion?: string;
    sourceCommit?: string | null;
    previousRecord?: InstallRecord | null;
  }
): void {
  if (Object.keys(metadata).length === 0) {
    return;
  }
  fs.writeFileSync(path.join(backupDir, 'metadata.json'), JSON.stringify(metadata, null, 2));
}

// Backup directory names for one user, oldest first. The stamp must follow the user name
// directly, so "bob" never picks up the backups of "bob-smith".
export function backupDirs(user: string, state = STATE): string[] {
  const root = path.join(state, 'backups');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter(
      (e) => e.startsWith(user + '-') && /^\d{4}-\d{2}-\d{2}(T|$)/.test(e.slice(user.length + 1))
    )
    .sort();
}

// Backups of the current install, oldest first: from the last one taken while the profile was
// not installed. `complete` is false when that first backup is gone (older versions pruned it).
function currentInstall(user: string, state: string): { names: string[]; complete: boolean } {
  const names = backupDirs(user, state);
  for (let i = names.length - 1; i >= 0; i--) {
    if (recordBefore(path.join(state, 'backups', names[i])) === null) {
      return { names: names.slice(i), complete: true };
    }
  }
  return { names, complete: false };
}

// Prune backups, keeping the most recent 5 and every one of the current install:
// uninstall needs them all to know which files are the profile's and what was there before.
export function pruneBackups(user: string, state = STATE): void {
  const root = path.join(state, 'backups');
  const dirs = backupDirs(user, state);

  if (dirs.length > 5) {
    const needed = new Set(currentInstall(user, state).names);
    const toRemove = dirs.slice(0, dirs.length - 5).filter((d) => !needed.has(d));
    for (const dir of toRemove) {
      fs.rmSync(path.join(root, dir), { recursive: true, force: true });
    }
  }
}

export function listBackups(user: string, state = STATE): BackupInfo[] {
  const root = path.join(state, 'backups');

  return backupDirs(user, state)
    .reverse() // reverse to get newest first
    .map((dir) => {
      const stamp = dir.slice(user.length + 1);
      const appliedPath = path.join(root, dir, 'applied.json');
      let fileCount = 0;
      try {
        const applied = JSON.parse(fs.readFileSync(appliedPath, 'utf8'));
        fileCount = (applied as Array<unknown>).length;
      } catch {
        // If we can't read applied.json, default to 0
      }
      return { stamp, fileCount };
    });
}

export function restoreBackupInternal(
  user: string,
  backupDir: string,
  dirs: Dirs = DEFAULT_DIRS
): RestoreMetadata {
  // Read and parse applied.json with safe error handling
  let applied: { dest: string; status: Status }[];
  const appliedPath = path.join(backupDir, 'applied.json');
  try {
    const rawData = fs.readFileSync(appliedPath, 'utf8');
    applied = parseApplied(rawData);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Backup data is corrupt or unreadable: ${msg}`);
  }

  let filesRestored = 0;
  let filesRemoved = 0;
  let filesSkipped = 0;

  // Resolve home directory once for bounds checking
  const resolvedHome = path.resolve(dirs.home);

  // A changed file must have a backup copy. Reject incomplete backups before
  // removing new files or restoring any others, rather than recording a false rollback.
  for (const a of applied) {
    const resolvedDest = path.resolve(a.dest);
    if (a.status !== 'changed' || !resolvedDest.startsWith(resolvedHome + path.sep)) continue;
    const src = path.join(backupDir, path.relative(resolvedHome, resolvedDest));
    if (!fs.existsSync(src)) {
      throw new Error(`Missing backup file for ${a.dest}`);
    }
  }

  for (const a of applied) {
    // Bounds-check: ensure dest is within dirs.home
    const resolvedDest = path.resolve(a.dest);
    if (!resolvedDest.startsWith(resolvedHome + path.sep)) {
      console.warn(`Skipping out-of-bounds entry: ${a.dest}`);
      filesSkipped++;
      continue;
    }

    if (a.status === 'new') {
      fs.rmSync(resolvedDest, { force: true }); // ponytail: leaves empty parent dirs; harmless
      filesRemoved++;
    } else {
      const src = path.join(backupDir, path.relative(resolvedHome, resolvedDest));
      if (a.status === 'changed' || fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(resolvedDest), { recursive: true }); // dest dir may have been removed since install
        cp(src, resolvedDest);
        filesRestored++;
      }
    }
  }

  // Load metadata (source version/commit) if available
  const sourceBackupMetadata = readMetadata(backupDir);
  const sourceVersion = sourceBackupMetadata.sourceVersion;
  const sourceCommit = sourceBackupMetadata.sourceCommit;

  return { filesRestored, filesRemoved, filesSkipped, sourceVersion, sourceCommit };
}

// The install record as it was before the backup was taken: null when the profile was not
// installed yet, undefined when the metadata cannot be read.
function recordBefore(
  backupDir: string,
  current?: InstallRecord
): InstallRecord | null | undefined {
  const metadataPath = path.join(backupDir, 'metadata.json');
  if (!fs.existsSync(metadataPath)) return null; // older versions wrote none on a first install
  try {
    const m = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (m.previousRecord !== undefined) return m.previousRecord;
    // Backup from an older version: only the version and commit were saved.
    if (m.sourceCommit === undefined && m.sourceVersion === undefined) return null;
    return {
      ...(current as InstallRecord),
      version: m.sourceVersion,
      commit: m.sourceCommit ?? null,
    };
  } catch {
    return undefined;
  }
}

// True when a backup newer than `backupDir` touched a file that `backupDir` does not cover
// and that change is still on disk. Happens with `rollback --to` an older stamp.
function hasLaterFiles(user: string, backupDir: string, dirs: Dirs): boolean {
  const entries = (dir: string) =>
    parseApplied(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));
  const covered = new Set(entries(backupDir).map((a) => a.dest));
  const root = path.join(dirs.state, 'backups');
  return backupDirs(user, dirs.state)
    .filter((e) => e > path.basename(backupDir))
    .some((e) => {
      try {
        return entries(path.join(root, e)).some((a) => {
          if (covered.has(a.dest) || !fs.existsSync(a.dest)) return false;
          if (a.status === 'new') return true;
          const before = path.join(root, e, path.relative(path.resolve(dirs.home), a.dest));
          return !fs.readFileSync(before).equals(fs.readFileSync(a.dest));
        });
      } catch {
        return true; // unreadable backup: assume files remain
      }
    });
}

// Restore the files, then make installed.json agree with what is on disk.
function restoreAndRevertRecord(user: string, backupDir: string, dirs: Dirs): RestoreMetadata {
  const result = restoreBackupInternal(user, backupDir, dirs);
  const installed = readInstalled(dirs);
  // Nothing recorded (already rolled back or uninstalled), or the restore is incomplete.
  if (!installed[user] || result.filesSkipped > 0) return result;

  const previous = recordBefore(backupDir, installed[user]);
  if (previous === undefined) {
    console.warn(
      kleur.yellow(`  Warning: backup metadata is unreadable, ${user} stays listed as installed`)
    );
  } else if (previous) {
    installed[user] = previous;
    writeInstalled(installed, dirs);
  } else if (hasLaterFiles(user, backupDir, dirs)) {
    console.warn(
      kleur.yellow(`  Warning: files from later updates remain, ${user} stays listed as installed`)
    );
  } else {
    delete installed[user];
    writeInstalled(installed, dirs);
  }
  return result;
}

export function restoreBackupToStamp(
  user: string,
  stamp: string,
  dirs: Dirs = DEFAULT_DIRS
): RestoreMetadata {
  const root = path.join(dirs.state, 'backups');
  const backupDir = path.join(root, `${user}-${stamp}`);

  if (!fs.existsSync(backupDir)) {
    throw new Error(`No backup found for ${user} with stamp ${stamp}.`);
  }

  return restoreAndRevertRecord(user, backupDir, dirs);
}

export function restoreBackup(user: string, dirs: Dirs = DEFAULT_DIRS): RestoreMetadata {
  const last = backupDirs(user, dirs.state).pop();
  if (!last) throw new Error(`No backup for ${user}.`);

  return restoreAndRevertRecord(user, path.join(dirs.state, 'backups', last), dirs);
}

export interface UninstallPlan {
  remove: string[];
  // `edited`: `from` is a version the user had edited before an update replaced it.
  restore: Array<{ dest: string; from: string; edited: boolean }>;
  // Left alone: not what sharekit wrote (or not provable). `original` is the pre-install copy.
  keep: Array<{ dest: string; original?: string }>;
  outOfBounds: string[];
  complete: boolean;
}

// Hashes of `dest` in the cached profile at the given commits. Only needed for backups made
// by older versions, which did not save the hash of what they wrote.
function cachedHashes(record: InstallRecord, commits: string[], dest: string, dirs: Dirs) {
  const key = !record.ref || record.ref === 'HEAD' ? record.user : `${record.user}@${record.ref}`;
  const cache = path.join(dirs.state, 'profiles', key);
  const hashes: string[] = [];
  for (const [tool, root] of Object.entries(rootsFor(path.resolve(dirs.home)))) {
    if (!dest.startsWith(root + path.sep)) continue;
    const rel = [tool, ...path.relative(root, dest).split(path.sep)].join('/');
    for (const commit of commits) {
      try {
        const blob = execFileSync('git', ['cat-file', '--filters', `${commit}:${rel}`], {
          cwd: cache,
          stdio: 'pipe',
          timeout: 30_000,
          maxBuffer: 256 * 1024 * 1024,
        });
        hashes.push(sha256(blob));
      } catch {
        // not in this commit, or no usable cache: cannot prove, so the file is kept
      }
    }
  }
  return hashes;
}

// Work out how to undo a whole install, updates included. Rule: every path goes back to the
// last content sharekit did not write, and content that is not sharekit's is never touched.
export function planUninstall(
  user: string,
  record: InstallRecord,
  dirs: Dirs = DEFAULT_DIRS
): UninstallPlan {
  const home = path.resolve(dirs.home);
  const { names, complete } = currentInstall(user, dirs.state);
  const backups = names.map((name) => path.join(dirs.state, 'backups', name));
  const commits = [record.commit, ...backups.map((b) => readMetadata(b).sourceCommit)].filter(
    (c): c is string => typeof c === 'string' && /^[0-9a-f]{40,64}$/.test(c)
  );

  const files = new Map<
    string,
    { written: Set<string>; original?: string; edited: boolean; lost: boolean }
  >();
  const outOfBounds = new Set<string>();
  for (const backupDir of backups) {
    let applied: AppliedEntry[];
    try {
      applied = parseApplied(fs.readFileSync(path.join(backupDir, 'applied.json'), 'utf8'));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Backup data is corrupt or unreadable: ${msg}`);
    }
    for (const a of applied) {
      const dest = path.resolve(a.dest);
      if (!dest.startsWith(home + path.sep)) {
        outOfBounds.add(a.dest);
        continue;
      }
      const seen = files.get(dest);
      const file = seen ?? { written: new Set<string>(), edited: false, lost: false };
      files.set(dest, file);
      // Older versions saved no hash: accept any version of the file the profile shipped.
      const written = a.sha256
        ? [a.sha256]
        : cachedHashes(record, [...new Set(commits)], dest, dirs);
      if (a.status === 'changed') {
        const copy = path.join(backupDir, path.relative(home, dest));
        if (!fs.existsSync(copy)) file.lost = true;
        else {
          const known = a.sha256 ? file.written : new Set([...file.written, ...written]);
          if (!seen || !known.has(sha256(fs.readFileSync(copy)))) {
            file.original = copy;
            file.edited = !!seen;
            file.lost = false;
          }
        }
      }
      for (const h of written) file.written.add(h);
    }
  }

  const result: UninstallPlan = {
    remove: [],
    restore: [],
    keep: [],
    outOfBounds: [...outOfBounds],
    complete,
  };
  for (const [dest, { written, original, edited, lost }] of files) {
    let current: string | undefined;
    if (fs.existsSync(dest)) {
      try {
        current = sha256(fs.readFileSync(dest));
      } catch {
        current = 'unreadable';
      }
    }
    if (current && original && current === sha256(fs.readFileSync(original))) {
      // Already back to the user's content. Say so if it began as a profile file.
      if (edited) result.keep.push({ dest });
      continue;
    }
    if (current && (lost || !written.has(current))) result.keep.push({ dest, original });
    else if (original) result.restore.push({ dest, from: original, edited });
    else if (current) result.remove.push(dest);
  }
  return result;
}
