import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hooks = (command: string) => ({
  Stop: [{ hooks: [{ type: 'command', command }] }],
});

test('CLI plan reflects hook and dotfile opt-ins independently', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-cli-preview-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const profile = path.join(home, '.sharekit', 'profiles', 'fixture');
  const settings = path.join(home, '.claude', 'settings.json');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const dir of [
    path.dirname(settings),
    path.join(profile, 'claude'),
    path.join(profile, 'shared'),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  execFileSync('git', ['init', '--quiet', profile], { env });
  fs.writeFileSync(path.join(profile, 'sharekit.toml'), '[profile]\nname = "fixture"\n');
  const profileSettings = path.join(profile, 'claude', 'settings.json');
  fs.writeFileSync(profileSettings, JSON.stringify({ hooks: hooks('echo profile') }));
  fs.writeFileSync(path.join(profile, 'claude', 'CLAUDE.md'), 'fixture');
  fs.writeFileSync(path.join(profile, 'shared', '.zshrc'), '# fixture');
  const original = JSON.stringify({ model: 'local', hooks: hooks('echo personal') });
  fs.writeFileSync(settings, original);
  const commitFixture = () => {
    execFileSync('git', ['-C', profile, 'add', '.'], { env });
    execFileSync(
      'git',
      [
        '-C',
        profile,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'fixture',
      ],
      { env }
    );
  };
  commitFixture();

  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ['--import', 'tsx', 'src/index.ts', ...args], {
      env,
      cwd: repo,
      input: '',
      encoding: 'utf8',
    });
  const skippedHooks = /hook configuration files.*skipped/i;
  const skippedDotfiles = /executable dotfiles.*skipped for security/i;

  const preview = cli('preview', 'fixture');
  assert.match(preview, skippedHooks);
  assert.match(preview, skippedDotfiles);
  assert.match(preview, /hooks merge available; skipped without --include-hooks/);
  assert.equal(fs.readFileSync(settings, 'utf8'), original);

  const checkDryRun = (output: string, summary: RegExp) => {
    assert.doesNotMatch(output, /\(y\/N\)|Applied/);
    assert.match(output, summary);
    assert.equal(fs.existsSync(path.join(home, '.sharekit', '.lock')), false);
  };

  const onlyHooks = cli('install', 'fixture', '--include-hooks', '--dry-run');
  checkDryRun(onlyHooks, /Would install 2 file/);
  assert.doesNotMatch(onlyHooks, skippedHooks);
  assert.doesNotMatch(onlyHooks, /settings\.json.*skipped\. Merge manually/);
  assert.match(onlyHooks, skippedDotfiles);
  assert.match(onlyHooks, /merged \(hooks\)/);

  const onlyDotfiles = cli('install', 'fixture', '--include-dotfiles', '--dry-run');
  checkDryRun(onlyDotfiles, /Would install 2 file/);
  assert.equal(fs.readFileSync(settings, 'utf8'), original);
  assert.equal(fs.existsSync(path.join(home, '.zshrc')), false);
  assert.match(onlyDotfiles, skippedHooks);
  assert.doesNotMatch(onlyDotfiles, skippedDotfiles);

  const installed = cli('install', 'fixture', '--include-dotfiles', '--include-hooks', '--yes');
  assert.doesNotMatch(installed, skippedHooks);
  assert.doesNotMatch(installed, skippedDotfiles);
  assert.doesNotMatch(installed, /settings\.json.*skipped\. Merge manually/);
  const merged = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(merged.model, 'local');
  assert.deepEqual(
    merged.hooks.Stop[0].hooks.map((h: { command: string }) => h.command),
    ['echo personal', 'echo profile']
  );
  assert.equal(fs.readFileSync(path.join(home, '.zshrc'), 'utf8'), '# fixture');

  fs.writeFileSync(profileSettings, JSON.stringify({ hooks: hooks('echo update') }));
  commitFixture();
  checkDryRun(cli('rollback', 'fixture', '--dry-run'), /Would restore 3 file/);
  checkDryRun(cli('update', 'fixture', '--include-hooks', '--dry-run'), /Would update 1 file/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), merged);
  const updated = cli('update', 'fixture', '--include-hooks', '--yes');
  assert.doesNotMatch(updated, skippedHooks);
  assert.doesNotMatch(updated, /settings\.json.*skipped\. Merge manually/);
  assert.match(updated, /merged \(hooks\)/);
  assert.match(fs.readFileSync(settings, 'utf8'), /echo update/);

  // A dotfile-only change is not a hook change.
  fs.unlinkSync(profileSettings);
  fs.writeFileSync(path.join(profile, 'shared', '.zshrc'), '# changed fixture');
  const dotfileOnly = cli('preview', 'fixture');
  assert.match(dotfileOnly, skippedDotfiles);
  assert.doesNotMatch(dotfileOnly, skippedHooks);

  // Invalid settings must remain untouched, but do not turn into dotfiles.
  fs.writeFileSync(profileSettings, JSON.stringify({ hooks: hooks('echo another') }));
  fs.writeFileSync(path.join(profile, 'shared', '.zshrc'), '# fixture');
  fs.writeFileSync(settings, '{ invalid');
  fs.writeFileSync(path.join(profile, 'claude', 'CLAUDE.md'), 'changed fixture');
  const invalid = cli('update', 'fixture', '--include-hooks', '--dry-run');
  assert.match(invalid, /will not be merged/);
  assert.doesNotMatch(invalid, /executable dotfiles/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ invalid');
});
