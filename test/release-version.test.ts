import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

test('bump keeps both npm lockfile versions in sync without changing dependencies', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sharekit-bump-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = 'scripts/bump-version.mjs';
  for (const file of [
    script,
    'package.json',
    'package-lock.json',
    'src/index.ts',
    'sharekit-pip/pyproject.toml',
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(file, join(root, file));
  }
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  const version = '9.8.7';
  const expected = JSON.parse(read('package-lock.json'));
  expected.version = expected.packages[''].version = version;
  execFileSync(process.execPath, [script, version], { cwd: root });
  assert.deepEqual(JSON.parse(read('package-lock.json')), expected);
  assert.equal(JSON.parse(read('package.json')).version, version);
  assert.ok(read('src/index.ts').includes(`const VERSION = '${version}'`));
  assert.ok(read('sharekit-pip/pyproject.toml').includes(`version = "${version}"`));
});

test('pip launcher uses the installed distribution version for the binary URL and cache', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sharekit-pip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Supply installed metadata without a build backend or network access in Node CI.
  const info = join(root, 'sharekit-9.8.7.dist-info');
  mkdirSync(info);
  writeFileSync(join(info, 'METADATA'), 'Metadata-Version: 2.1\nName: sharekit\nVersion: 9.8.7\n');
  const result = spawnSync(
    'python3',
    [
      '-I',
      '-B',
      '-c',
      `
import sys
from pathlib import Path
from unittest.mock import patch
sys.path[:0] = [sys.argv[1], str(Path('sharekit-pip').resolve())]
from sharekit.install import ensure_binary

with patch('sharekit.install.get_binary_name', return_value='sharekit-macos-arm64'), patch(
    'urllib.request.urlretrieve', side_effect=lambda url, path: path.touch()
) as fetch:
    binary = ensure_binary()
    expected = 'https://github.com/LucasSantana-Dev/sharekit/releases/download/v9.8.7/sharekit-macos-arm64'
    fetch.assert_called_once_with(expected, Path(binary))
    assert Path(binary).with_name('.version-9.8.7').exists()
`,
      root,
    ],
    { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root } }
  );
  if (result.error?.code === 'ENOENT') return t.skip('python3 unavailable');
  assert.equal(result.status, 0, result.stderr);
});
