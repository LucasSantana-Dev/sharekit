import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  applyProfile,
  listBackups,
  plan,
  readInstalled,
  recordInstall,
  restoreBackup,
  restoreBackupToStamp,
} from '../src/sharekit.ts';

// Backup stamps have millisecond resolution; wait so two applies never share one.
const tick = () => new Promise((r) => setTimeout(r, 5));

function setup(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-rollback-record-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const profile = path.join(tmp, 'profile');
  const dirs = { home, state: path.join(home, '.sharekit') };
  fs.mkdirSync(home, { recursive: true });
  const apply = async (
    user: string,
    ref: string,
    version: string,
    files: Record<string, string>
  ) => {
    await tick();
    fs.rmSync(profile, { recursive: true, force: true });
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(profile, 'claude', rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
    const roots = { claude: path.join(home, '.claude') };
    const { backupDir } = applyProfile(plan(profile, roots), user, false, dirs);
    recordInstall(user, profile, ref, version, dirs);
    return backupDir;
  };
  const stampOf = (user: string, dir: string) => path.basename(dir).slice(user.length + 1);
  const file = (rel: string) => path.join(home, '.claude', rel);
  return { dirs, apply, stampOf, file };
}

test('rolling back an install removes the profile and keeps the others', async (t) => {
  const { dirs, apply } = setup(t);
  await apply('bob', 'main', '1.0.0', { 'bob.md': 'b' });
  await apply('alice', 'main', '1.0.0', { 'a.md': 'a' });
  restoreBackup('alice', dirs);
  assert.deepEqual(Object.keys(readInstalled(dirs)), ['bob']);
});

test('rolling back an update restores the previous record, ref included', async (t) => {
  const { dirs, apply } = setup(t);
  await apply('alice', 'v1', '1.0.0', { 'a.md': '1' });
  const before = readInstalled(dirs);
  await apply('alice', 'v2', '2.0.0', { 'a.md': '2' });
  restoreBackup('alice', dirs);
  assert.deepEqual(readInstalled(dirs), before);
});

test('rolling back after the record is gone does not bring it back', async (t) => {
  const { dirs, apply } = setup(t);
  await apply('alice', 'v1', '1.0.0', { 'a.md': '1' });
  await apply('alice', 'v2', '2.0.0', { 'a.md': '2' });
  fs.writeFileSync(path.join(dirs.state, 'installed.json'), '{}');
  restoreBackup('alice', dirs);
  assert.deepEqual(readInstalled(dirs), {});
});

test('backups without previousRecord fall back to the saved version and commit', async (t) => {
  const { dirs, apply } = setup(t);
  await apply('alice', 'main', '1.0.0', { 'a.md': '1' });
  const backup = await apply('alice', 'main', '2.0.0', { 'a.md': '2' });
  const sourceCommit = 'a'.repeat(40);
  const metadata = path.join(backup, 'metadata.json');
  fs.writeFileSync(metadata, JSON.stringify({ sourceVersion: '1.0.0', sourceCommit }));
  restoreBackup('alice', dirs);
  const record = readInstalled(dirs).alice;
  assert.deepEqual([record.version, record.commit, record.ref], ['1.0.0', sourceCommit, 'main']);
});

test('an unreadable metadata.json keeps the record', async (t) => {
  const { dirs, apply } = setup(t);
  const backup = await apply('alice', 'main', '1.0.0', { 'a.md': '1' });
  fs.writeFileSync(path.join(backup, 'metadata.json'), '{');
  restoreBackup('alice', dirs);
  assert.ok(readInstalled(dirs).alice);
});

test('rollback --to the install removes the record only if no later file remains', async (t) => {
  const { dirs, apply, stampOf, file } = setup(t);
  const first = await apply('alice', 'main', '1.0.0', { 'a.md': '1' });
  await apply('alice', 'main', '2.0.0', { 'a.md': '2', 'b.md': 'added by the update' });

  restoreBackupToStamp('alice', stampOf('alice', first), dirs);
  assert.ok(fs.existsSync(file('b.md')));
  assert.ok(readInstalled(dirs).alice, 'b.md is still there, so the profile stays listed');

  restoreBackup('alice', dirs); // undoes the update, b.md goes away
  restoreBackupToStamp('alice', stampOf('alice', first), dirs);
  assert.ok(!fs.existsSync(file('a.md')) && !fs.existsSync(file('b.md')));
  assert.deepEqual(readInstalled(dirs), {});
});

test('a profile never uses the backups of another one with the same prefix', async (t) => {
  const { dirs, apply, file } = setup(t);
  await apply('bob', 'main', '1.0.0', { 'bob.md': 'b' });
  await apply('bob-smith', 'main', '1.0.0', { 'smith.md': 's' });
  assert.equal(listBackups('bob', dirs.state).length, 1);
  restoreBackup('bob', dirs);
  assert.ok(!fs.existsSync(file('bob.md')) && fs.existsSync(file('smith.md')));
  assert.deepEqual(Object.keys(readInstalled(dirs)), ['bob-smith']);
});

for (const explicitStamp of [false, true]) {
  test(`rollback ${explicitStamp ? '--to a stamp' : 'latest'} rejects a missing changed-file backup before touching files or state`, async (t) => {
    const { dirs, apply, stampOf, file } = setup(t);
    await apply('alice', 'v1', '1.0.0', { 'z.md': 'original' });
    const backup = await apply('alice', 'v2', '2.0.0', {
      'a.md': 'new file',
      'z.md': 'updated',
    });
    const before = fs.readFileSync(path.join(dirs.state, 'installed.json'), 'utf8');
    const backupFile = path.join(backup, '.claude', 'z.md');
    assert.equal(fs.readFileSync(backupFile, 'utf8'), 'original');
    fs.unlinkSync(backupFile);

    const args = ['--import', 'tsx', 'src/index.ts', 'rollback', 'alice', '--yes'];
    if (explicitStamp) args.push('--to', stampOf('alice', backup));
    const result = spawnSync(process.execPath, args, {
      cwd: path.join(import.meta.dirname, '..'),
      encoding: 'utf8',
      env: { HOME: dirs.home, USERPROFILE: dirs.home, FORCE_COLOR: '0' },
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Missing backup file.*z\.md/i);
    assert.equal(fs.readFileSync(file('a.md'), 'utf8'), 'new file');
    assert.equal(fs.readFileSync(file('z.md'), 'utf8'), 'updated');
    assert.equal(fs.readFileSync(path.join(dirs.state, 'installed.json'), 'utf8'), before);
  });
}
