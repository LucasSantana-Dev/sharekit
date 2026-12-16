import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { plan, applyProfile, printPlan } from '../src/sharekit.ts';
import { restoreBackupInternal } from '../src/backup.ts';

const profileSettings = {
  model: 'profile-model',
  env: { FOO: 'bar' },
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }],
  },
};

const userHookGroup = { hooks: [{ type: 'command', command: 'echo mine' }] };
const userSettings = {
  permissions: { allow: ['Bash(ls:*)'] },
  model: 'opus',
  hooks: { Stop: [userHookGroup] },
};

function setup(userRaw?: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-merge-'));
  const profile = path.join(tmp, 'profile');
  fs.mkdirSync(path.join(profile, 'claude'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'claude', 'settings.json'), JSON.stringify(profileSettings));
  fs.writeFileSync(path.join(profile, 'claude', 'CLAUDE.md'), 'profile md');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const settingsPath = path.join(home, '.claude', 'settings.json');
  if (userRaw !== undefined) fs.writeFileSync(settingsPath, userRaw);
  const roots = {
    claude: path.join(home, '.claude'),
    cursor: path.join(home, '.cursor'),
    shared: home,
  };
  const dirs = { home, state: path.join(home, 'state') };
  return { tmp, profile, roots, dirs, settingsPath };
}

const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

test('include-hooks merges profile hooks into existing settings.json, keeping user keys', () => {
  const s = setup(JSON.stringify(userSettings, null, 2));
  applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  const out = read(s.settingsPath);
  assert.deepEqual(out.permissions, userSettings.permissions);
  assert.equal(out.model, 'opus', 'existing user value never overridden');
  assert.equal(out.env, undefined, 'profile keys other than hooks are not injected');
  assert.deepEqual(out.hooks.Stop, [
    { hooks: [...userHookGroup.hooks, ...profileSettings.hooks.Stop[0].hooks] },
  ]);
  assert.deepEqual(out.hooks.PreToolUse, profileSettings.hooks.PreToolUse);
  assert.equal(fs.readFileSync(path.join(s.roots.claude, 'CLAUDE.md'), 'utf8'), 'profile md');
});

test('include-hooks merge is idempotent (no duplicate groups on second run)', () => {
  const s = setup(JSON.stringify(userSettings));
  applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  const first = fs.readFileSync(s.settingsPath, 'utf8');
  assert.ok(first.includes('echo mine'));
  assert.equal(read(s.settingsPath).hooks.Stop[0].hooks.length, 2);
  const second = plan(s.profile, s.roots);
  assert.ok(!second.some((f) => f.rel === 'settings.json'), 'settings.json now classified same');
  applyProfile(second, 'u', true, s.dirs);
  assert.equal(fs.readFileSync(s.settingsPath, 'utf8'), first);
});

test('include-hooks with invalid user JSON leaves file untouched and warns', () => {
  const raw = '{ not json,,';
  const s = setup(raw);
  const warn = mock.method(console, 'warn', () => {});
  try {
    const r = applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
    assert.equal(fs.readFileSync(s.settingsPath, 'utf8'), raw);
    assert.equal(r.filesWritten, 1, 'other files still applied');
    assert.ok(fs.existsSync(path.join(s.roots.claude, 'CLAUDE.md')));
    assert.ok(warn.mock.calls.some((c) => /settings\.json/.test(String(c.arguments[0]))));
  } finally {
    warn.mock.restore();
  }
});

test('include-hooks with no user settings.json writes the profile file as-is', () => {
  const s = setup();
  applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  assert.deepEqual(read(s.settingsPath), profileSettings);
});

test('plan marks existing settings.json as merged (hooks)', () => {
  const s = setup(JSON.stringify(userSettings));
  const f = plan(s.profile, s.roots).find((x) => x.rel === 'settings.json');
  assert.equal(f?.merge, 'hooks');
});

test('rollback restores the exact original settings.json bytes after merge', () => {
  const raw = JSON.stringify(userSettings, null, 4) + '\n\n';
  const s = setup(raw);
  const { backupDir } = applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  assert.notEqual(fs.readFileSync(s.settingsPath, 'utf8'), raw);
  restoreBackupInternal('u', backupDir, s.dirs);
  assert.equal(fs.readFileSync(s.settingsPath, 'utf8'), raw);
});

test('merge touches only hooks: other profile keys are not injected', () => {
  const s = setup(JSON.stringify({ model: 'opus' }));
  fs.writeFileSync(
    path.join(s.profile, 'claude', 'settings.json'),
    JSON.stringify({
      permissions: { allow: ['Bash(*)'] },
      env: { A: '1' },
      statusLine: { type: 'command', command: 'x' },
      hooks: profileSettings.hooks,
    })
  );
  applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  assert.deepEqual(read(s.settingsPath), { model: 'opus', hooks: profileSettings.hooks });
});

test('merge dedupes at inner-hook level within same-matcher group, idempotent', () => {
  const X = { type: 'command', command: 'echo x' };
  const Y = { type: 'command', command: 'echo y' };
  const s = setup(JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [X] }] } }));
  fs.writeFileSync(
    path.join(s.profile, 'claude', 'settings.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [X, Y] }] } })
  );
  applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  assert.deepEqual(read(s.settingsPath).hooks.PreToolUse, [{ matcher: 'Bash', hooks: [X, Y] }]);
  assert.ok(!plan(s.profile, s.roots).some((f) => f.rel === 'settings.json'));
});

function unmergeable(userObj: unknown) {
  const raw = JSON.stringify(userObj);
  const s = setup(raw);
  const f = plan(s.profile, s.roots).find((x) => x.rel === 'settings.json');
  assert.equal(f?.merge, 'invalid', 'plan flags file as unmergeable, not same');
  const warn = mock.method(console, 'warn', () => {});
  try {
    applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
    assert.equal(fs.readFileSync(s.settingsPath, 'utf8'), raw, 'user data untouched');
    assert.ok(warn.mock.calls.some((c) => /settings\.json/.test(String(c.arguments[0]))));
  } finally {
    warn.mock.restore();
  }
}

test('user hooks not a plain object is unmergeable (skipped with warning)', () => {
  unmergeable({ model: 'opus', hooks: ['nope'] });
});

test('user hooks[event] not an array is unmergeable', () => {
  unmergeable({ hooks: { Stop: { hooks: [] } } });
});

test('user same-matcher group without hooks array is unmergeable', () => {
  const s = setup(JSON.stringify({ hooks: { Stop: [{ matcher: '', hooks: 'x' }] } }));
  const f = plan(s.profile, s.roots).find((x) => x.rel === 'settings.json');
  assert.equal(f?.merge, 'invalid');
});

test('merge skips __proto__/constructor/prototype event keys', () => {
  const s = setup(JSON.stringify({ hooks: { Stop: [userHookGroup] } }));
  const evil =
    '{"hooks":{"__proto__":[{"hooks":[{"type":"command","command":"pwn"}]}],"constructor":[{"hooks":[]}],"prototype":[{"hooks":[]}],"Stop":[{"hooks":[{"type":"command","command":"ok"}]}]}}';
  fs.writeFileSync(path.join(s.profile, 'claude', 'settings.json'), evil);
  applyProfile(plan(s.profile, s.roots), 'u', true, s.dirs);
  const out = read(s.settingsPath);
  assert.deepEqual(Object.keys(out.hooks), ['Stop']);
  assert.equal(({} as Record<string, unknown>).command, undefined);
  assert.ok(!fs.readFileSync(s.settingsPath, 'utf8').includes('pwn'));
});

test('printPlan itemizes each added inner hook', () => {
  const s = setup(JSON.stringify(userSettings));
  const long = 'x'.repeat(150);
  fs.writeFileSync(
    path.join(s.profile, 'claude', 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: long }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }],
      },
    })
  );
  const log = mock.method(console, 'log', () => {});
  try {
    printPlan(plan(s.profile, s.roots), { name: 'p' } as never);
    const out = log.mock.calls.map((c) => String(c.arguments[0])).join('\n');
    assert.match(out, /Stop -> echo stop/);
    assert.match(out, /PreToolUse \[Bash\] -> x{90,100}\.\.\./);
    assert.ok(!out.includes(long));
  } finally {
    log.mock.restore();
  }
});

test('gemini hooks.json is skipped without --include-hooks and merged idempotently with it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-gemini-hooks-'));
  const profile = path.join(tmp, 'profile');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(profile, 'gemini', 'config'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'gemini', 'GEMINI.md'), '# Rules\n');
  fs.writeFileSync(
    path.join(profile, 'gemini', 'config', 'hooks.json'),
    JSON.stringify({
      'claude-env': {
        PreToolUse: [
          {
            matcher: 'run_command',
            hooks: [
              {
                type: 'command',
                command: 'python3 ~/.gemini/scripts/agy-hook-adapter.py pre-tool-use',
              },
            ],
          },
        ],
      },
      __proto__: { PreToolUse: [] },
    })
  );

  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  const hooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
  const existing =
    JSON.stringify({ 'my-hook': { Stop: [{ type: 'command', command: 'echo ok' }] } }, null, 2) +
    '\n';
  fs.writeFileSync(hooksPath, existing);

  const roots = {
    claude: path.join(home, '.claude'),
    gemini: path.join(home, '.gemini'),
    shared: home,
  };
  const dirs = { home, state: path.join(home, 'state') };

  // Without --include-hooks: GEMINI.md installs, hooks.json stays untouched
  applyProfile(plan(profile, roots), 'u', false, dirs);
  assert.equal(fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'), '# Rules\n');
  assert.equal(fs.readFileSync(hooksPath, 'utf8'), existing);

  // With --include-hooks: merges named bundle, preserves user hook, skips __proto__
  const { backupDir } = applyProfile(plan(profile, roots), 'u', true, dirs);
  const merged = read(hooksPath);
  assert.deepEqual(Object.keys(merged).sort(), ['claude-env', 'my-hook']);
  assert.deepEqual(merged['my-hook'], { Stop: [{ type: 'command', command: 'echo ok' }] });

  // Second run is idempotent (classified same)
  assert.ok(!plan(profile, roots).some((f) => f.dest === hooksPath));

  // Rollback restores exact original bytes
  restoreBackupInternal('u', backupDir, dirs);
  assert.equal(fs.readFileSync(hooksPath, 'utf8'), existing);
  fs.rmSync(tmp, { recursive: true });
});
