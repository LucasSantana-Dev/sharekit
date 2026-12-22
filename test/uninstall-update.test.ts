import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  applyProfile,
  plan,
  readInstalled,
  recordInstall,
  restoreBackup,
  uninstall,
} from '../src/sharekit.ts';

// Backup stamps have millisecond resolution; wait so two applies never share one.
const tick = () => new Promise((r) => setTimeout(r, 5));

function setup(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uninstall-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const dirs = { home, state: path.join(home, '.sharekit') };
  const backupsRoot = path.join(dirs.state, 'backups');
  const profile = path.join(dirs.state, 'profiles', 'alice');
  fs.mkdirSync(profile, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: profile, stdio: 'pipe' }
    );
  git('init');

  const write = (rel: string, content: string) => {
    const p = path.join(home, '.claude', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };
  const read = (rel: string) => {
    const p = path.join(home, '.claude', rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
  };
  // Install or update alice to a profile made of exactly these files.
  const apply = async (version: string, files: Record<string, string>, includeHooks = false) => {
    await tick();
    fs.rmSync(path.join(profile, 'claude'), { recursive: true, force: true });
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(profile, 'claude', rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
    git('add', '-A');
    git('commit', '--allow-empty', '-m', version);
    const roots = { claude: path.join(home, '.claude') };
    applyProfile(plan(profile, roots), 'alice', includeHooks, dirs);
    recordInstall('alice', profile, 'HEAD', version, dirs);
  };
  // Rewrite the backups the way older versions saved them.
  const makeLegacy = () => {
    for (const name of fs.readdirSync(backupsRoot)) {
      const applied = path.join(backupsRoot, name, 'applied.json');
      const entries = JSON.parse(fs.readFileSync(applied, 'utf8'));
      for (const e of entries) delete e.sha256;
      fs.writeFileSync(applied, JSON.stringify(entries));
      const metadata = path.join(backupsRoot, name, 'metadata.json');
      const m = JSON.parse(fs.readFileSync(metadata, 'utf8'));
      delete m.previousRecord;
      if (Object.keys(m).length) fs.writeFileSync(metadata, JSON.stringify(m));
      else fs.rmSync(metadata);
    }
  };
  // Uninstall and return what was printed.
  const remove = async () => {
    const lines: string[] = [];
    const { log, warn } = console;
    console.log = console.warn = (...args: unknown[]) => void lines.push(args.join(' '));
    try {
      await uninstall('alice', dirs, true);
    } finally {
      Object.assign(console, { log, warn });
    }
    assert.deepEqual(readInstalled(dirs), {});
    return lines.join('\n');
  };
  return { dirs, backupsRoot, profile, write, read, apply, makeLegacy, remove };
}

test('uninstall after an update removes the files of the install too', async (t) => {
  const s = setup(t);
  s.write('CLAUDE.md', 'mine');
  s.write('untouched.md', 'not part of the profile');
  await s.apply('1', { 'CLAUDE.md': 'p1', 'skills/a/SKILL.md': 'a', 'dropped.md': 'only in v1' });
  await s.apply('2', { 'CLAUDE.md': 'p2', 'skills/a/SKILL.md': 'a', 'skills/b/SKILL.md': 'b' });
  await s.remove();
  assert.equal(s.read('CLAUDE.md'), 'mine');
  assert.equal(s.read('untouched.md'), 'not part of the profile');
  for (const rel of ['skills/a/SKILL.md', 'skills/b/SKILL.md', 'dropped.md']) {
    assert.equal(s.read(rel), undefined, `${rel} should be removed`);
  }
});

test('uninstall still finds the install after more updates than backups kept', async (t) => {
  const s = setup(t);
  s.write('CLAUDE.md', 'mine');
  await s.apply('0', { 'CLAUDE.md': 'p0', 'a.md': 'a' });
  for (let i = 1; i <= 7; i++) await s.apply(String(i), { 'CLAUDE.md': `p${i}`, 'a.md': 'a' });
  assert.equal(fs.readdirSync(s.backupsRoot).length, 8);
  await s.remove();
  assert.equal(s.read('CLAUDE.md'), 'mine');
  assert.equal(s.read('a.md'), undefined);
});

test('uninstall keeps files the user changed after the install and says so', async (t) => {
  const s = setup(t);
  await s.apply('1', { 'a.md': 'a1', 'b.md': 'b1' });
  await s.apply('2', { 'a.md': 'a1', 'b.md': 'b2' });
  s.write('a.md', 'a1 plus my notes');
  const output = await s.remove();
  assert.equal(s.read('a.md'), 'a1 plus my notes');
  assert.equal(s.read('b.md'), undefined);
  assert.match(output, /keep \(1\)[\s\S]*a\.md/);
});

test('uninstall gives back an edit that an update had replaced', async (t) => {
  const s = setup(t);
  await s.apply('1', { 'a.md': 'a1' });
  s.write('a.md', 'my version');
  await s.apply('2', { 'a.md': 'a2' });
  await s.remove();
  assert.equal(s.read('a.md'), 'my version');
});

test('uninstall after rolling back an update cleans up the install', async (t) => {
  const s = setup(t);
  s.write('CLAUDE.md', 'mine');
  await s.apply('1', { 'CLAUDE.md': 'p1', 'a.md': 'a' });
  await s.apply('2', { 'CLAUDE.md': 'p2', 'a.md': 'a', 'b.md': 'b' });
  restoreBackup('alice', s.dirs);
  s.write('b.md', 'my own file, created later');
  await s.remove();
  assert.equal(s.read('CLAUDE.md'), 'mine');
  assert.equal(s.read('a.md'), undefined);
  assert.equal(s.read('b.md'), 'my own file, created later');
});

test('uninstall ignores backups of an earlier, rolled back install', async (t) => {
  const s = setup(t);
  await s.apply('1', { 'a.md': 'a' });
  restoreBackup('alice', s.dirs);
  s.write('a.md', 'my own file');
  await s.apply('2', { 'a.md': 'a' });
  await s.remove();
  assert.equal(s.read('a.md'), 'my own file');
});

test('uninstall restores merged settings, or keeps them if edited', async (t) => {
  const hooks = (command: string) =>
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
  for (const edited of [false, true]) {
    const s = setup(t);
    s.write('settings.json', '{"theme":"dark"}');
    await s.apply('1', { 'settings.json': hooks('one') }, true);
    await s.apply('2', { 'settings.json': hooks('two') }, true);
    if (edited) s.write('settings.json', '{"theme":"light"}');
    const output = await s.remove();
    assert.equal(s.read('settings.json'), edited ? '{"theme":"light"}' : '{"theme":"dark"}');
    assert.equal(/may still run hooks/.test(output), edited);
  }
});

test('backups of older versions are checked against the cached profile', async (t) => {
  const s = setup(t);
  s.write('CLAUDE.md', 'mine');
  await s.apply('1', { 'CLAUDE.md': 'p1', 'a.md': 'a', 'edited.md': 'e' });
  await s.apply('2', { 'CLAUDE.md': 'p2', 'a.md': 'a', 'edited.md': 'e', 'b.md': 'b' });
  s.makeLegacy();
  s.write('edited.md', 'e plus my notes');
  await s.remove();
  assert.equal(s.read('CLAUDE.md'), 'mine');
  assert.equal(s.read('a.md'), undefined);
  assert.equal(s.read('b.md'), undefined);
  assert.equal(s.read('edited.md'), 'e plus my notes');
});

test('without hashes or a cached profile nothing is deleted', async (t) => {
  const s = setup(t);
  await s.apply('1', { 'a.md': 'a' });
  s.makeLegacy();
  fs.rmSync(s.profile, { recursive: true, force: true });
  const output = await s.remove();
  assert.equal(s.read('a.md'), 'a');
  assert.match(output, /keep \(1\)/);
});

test('uninstall warns when the backup of the install is gone', async (t) => {
  const s = setup(t);
  await s.apply('1', { 'a.md': 'a' });
  await s.apply('2', { 'a.md': 'a', 'b.md': 'b' });
  const [first] = fs.readdirSync(s.backupsRoot).sort();
  fs.rmSync(path.join(s.backupsRoot, first), { recursive: true });
  assert.match(await s.remove(), /first backups of alice are gone/);
  assert.equal(s.read('b.md'), undefined);
});
