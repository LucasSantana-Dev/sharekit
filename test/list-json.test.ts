import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

function runList(t: TestContext, state?: string, json = true) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-list-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (state !== undefined) {
    fs.mkdirSync(path.join(home, '.sharekit'));
    fs.writeFileSync(path.join(home, '.sharekit', 'installed.json'), state);
  }
  const args = ['--import', 'tsx', 'src/index.ts', 'list'];
  if (json) args.push('--json');
  return spawnSync(process.execPath, args, {
    cwd: path.join(import.meta.dirname, '..'),
    encoding: 'utf8',
    env: { HOME: home, USERPROFILE: home, FORCE_COLOR: json ? '1' : '0', TZ: 'UTC' },
  });
}

const alice = {
  user: 'alice',
  ref: 'main',
  commit: '0123456789abcdef0123456789abcdef01234567',
  version: '1.0',
  appliedAt: '2026-01-01T12:00:00.000Z',
};

test('list --json prints one clean JSON line for missing or empty state', (t) => {
  for (const state of [undefined, '{}']) {
    const result = runList(t, state);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, '{"schemaVersion":1,"count":0,"profiles":[]}\n');
  }
});

test('list --json preserves full metadata and omits unrelated fields', (t) => {
  const bob = { user: 'bob', ref: 'HEAD', commit: null, appliedAt: alice.appliedAt };
  const result = runList(t, JSON.stringify({ alice: { ...alice, extra: 'ignored' }, bob }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    schemaVersion: 1,
    count: 2,
    profiles: [alice, bob],
  });
});

test('list --json reports a numeric version as a string', (t) => {
  const result = runList(t, JSON.stringify({ alice: { ...alice, version: 1.5 } }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).profiles, [{ ...alice, version: '1.5' }]);
});

test('list --json fails on corrupt state without echoing the input', (t) => {
  const states = [
    '',
    'invalid-input',
    '[]',
    '{"alice":null}',
    '{"alice":{}}',
    JSON.stringify({ alice: { ...alice, version: true } }),
    JSON.stringify({ alice: { ...alice, appliedAt: 'not-a-date' } }),
  ];
  for (const state of states) {
    const result = runList(t, state);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /installed\.json/);
    assert.doesNotMatch(result.stderr, /invalid-input/);
  }
});

test('list --json rejects a commit that is not a full SHA', (t) => {
  for (const commit of [
    '',
    'abc123',
    'invalid',
    'z'.repeat(40),
    'a'.repeat(41),
    alice.commit + '\n',
  ]) {
    const result = runList(t, JSON.stringify({ alice: { ...alice, commit } }));
    assert.equal(result.status, 1, JSON.stringify(commit));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /installed\.json/);
  }
});

test('list --json rejects a record stored under another user', (t) => {
  for (const user of ['bob', 'Alice']) {
    const result = runList(t, JSON.stringify({ alice: { ...alice, user } }));
    assert.equal(result.status, 1, user);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /installed\.json/);
  }
});

test('list --json accepts SHA-1 and SHA-256 commits and keeps user case', (t) => {
  const upper = { ...alice, user: 'Alice', commit: 'a'.repeat(64) };
  const result = runList(t, JSON.stringify({ alice, Alice: upper }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).profiles, [alice, upper]);
});

test('list keeps the original plain text layout', (t) => {
  assert.equal(runList(t, undefined, false).stdout, '\n\n  Nothing installed yet.\n\n');
  assert.equal(
    runList(t, JSON.stringify({ alice }), false).stdout,
    '\n\n  Installed profiles:\n\n  alice@main  1.0  0123456  Jan 1, 2026\n\n'
  );
});
