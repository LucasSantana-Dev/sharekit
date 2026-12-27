# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.0] - 2026-12-27

### Added

- Profiles can install files from `gemini/` into `~/.gemini/`. With `--include-hooks`, ShareKit adds missing Antigravity hook bundles to `hooks.json` and keeps existing bundles with the same name (#216).
- `sharekit list --json` prints the installed profiles as one JSON line (`schemaVersion`, `count`, `profiles`) for scripts. An unreadable or malformed `installed.json`, or any invalid record in it, exits with code 1, a diagnostic on stderr and empty stdout. Plain `sharekit list` keeps its text output (#221).

### Fixed

- Install and update plans reflect `--include-hooks` and `--include-dotfiles` independently, so the preview shows which files will be skipped (#224).
- Rollback stops before changing files if a required backup copy is missing (#225).
- `install`, `update` and `rollback` finish `--dry-run` without prompting for confirmation. They now release the lock even when stdin is closed (#226).
- The pip launcher now downloads and caches the binary matching the installed wheel version. The previous launcher requested v0.5.0 and failed with HTTP 404. Version bumps also update both root version fields in `package-lock.json` (#227).
- `rollback` now updates the install record together with the files. Rolling back an install removes the profile from `list`; rolling back an update puts back the previous ref, version and commit. The record is kept, with a warning, when `rollback --to` an older stamp leaves files from later updates on disk.
- `uninstall` now undoes the whole install, updates included. It used to revert only the latest backup, so after an `update` the files of the original install stayed on disk while the profile left the list. Backups of the current install are no longer pruned, because uninstall needs them.
- `uninstall` no longer deletes or overwrites a file you changed after installing. It is left as is and listed under `keep`, with the path of the pre-install copy when there is one.
- `rollback` and `uninstall` no longer pick up the backups of another profile whose name starts with the same text (`bob` and `bob-smith`).

## [0.6.4] - 2026-09-29

### Changed

- `--include-hooks` now merges the profile's `settings.json` into your existing `~/.claude/settings.json` instead of overwriting it. Your keys are preserved, only the `hooks` key is merged (no other profile key is copied), with inner hooks deduped by type and command within same-matcher groups (idempotent). The plan itemizes every hook to be added (`event [matcher] -> command`). A user file that is invalid JSON, or whose `hooks` (or an event, or a same-matcher group) has an unexpected shape, is left untouched with a warning and skipped; with no existing file the profile's file is written as before. The plan shows `merged (hooks)`, and backup/rollback restore the original file exactly.

## [0.6.3] - 2026-09-29

### Fixed

- `sharekit update <user>` failed with `ref 'HEAD' not found in <user>'s profile` for every profile installed without a pinned ref. `install` records such a profile as ref `HEAD`, and `update` passed it to `git clone --branch HEAD`, which looks for a branch literally named HEAD. `fetchProfile` now treats `HEAD` as unpinned and reuses the same cache `install` created.
- Error paths that failed silently now report: `recordInstall` warns with the real error when the commit lookup fails, rollback surfaces skipped out-of-bounds entries (`filesSkipped`), and `rollback --to <stamp>` summarizes the actual restore instead of the planned diff (#178).

## [0.6.2] - 2026-08-02

### Fixed

- Release workflow's `publish` job pinned Node 20 for the npm publish step; npm's own engine floor moved to `^22.22.2 || ^24.15.0 || >=26.0.0`, so `npm install -g npm@latest` failed with `EBADENGINE` and no npm publish happened for v0.6.1 (PyPI, GitHub Release binaries, and the Homebrew tap all published fine on that tag). Bumped to Node 22, already covered by CI's test matrix.

## [0.6.1] - 2026-08-02

### Changed

- Bundled `sharekit-profile/` content refreshed from source (first sync since 2026-06-24): skill catalog pruned from ~103 to 47 folders via consolidation (retired/archived skills removed, e.g. duplicate frontend-UI skills merged into `repaint`), hooks/standards/agents updated to current state. No CLI code changes.

## [0.6.0] - 2026-07-03

### Added

- Profile support for `opencode/` (→ `~/.config/opencode/`) and `gjc/` (→ `~/.gjc/`) directories, mirrored alongside `claude/`, `cursor/`, and `shared/`.
- `--include-dotfiles` flag for `install`/`update`: executable-on-load dotfiles in `shared/` (`.zshrc`, `.bashrc`, and 9 others) are now skipped by default and flagged in preview — same trust model as `--include-hooks` (#145).
- `install` now errors on profiles containing no tool directories instead of silently applying nothing (#151).
- `npm run bump -- X.Y.Z` — atomically updates package.json, `src/index.ts` VERSION, and sharekit-pip/pyproject.toml (#146).
- `init` scaffolds `opencode/` and `gjc/` directories, copying a config from the source machine when present (#150).
- Usage errors now explain that `<user>` is a GitHub username hosting a `sharekit-profile` repo, with an example (#152).

### Fixed

- PID lock is now actually acquired by `install`/`update`/`rollback`/`uninstall` (was dead code); liveness check uses portable `process.kill(pid, 0)` (#148).
- Secret scanner Google API key pattern widened from exactly 35 to 30–40 chars (#153).

### Security

- Release workflow validates the git tag against all three version sources before any publish job runs (#147).
- Third-party GitHub Actions pinned to commit SHAs; dependabot now tracks the `github-actions` ecosystem (#149).

## [0.5.0] - 2026-06-25

### Added

- `sharekit update <user> --additive` — update mode that only adds new files from the upstream profile; locally-modified files are preserved and never overwritten. Reports skipped count in output.

## [0.3.0] - 2026-06-23

### Added

- `sharekit search [query]` — discover published profiles (queries GitHub for repos named `sharekit-profile`; GitHub is the registry, no server). Each result shows its install one-liner.

## [0.2.1] - 2026-06-23

### Security

- Harden git invocations: `fetchProfile` now uses `execFileSync` with array args and a `--` separator instead of building shell strings, so a profile name or `@<ref>` can no longer inject shell commands or be parsed as a git option (#20).

### Fixed

- Flags now work in any position — `install --include-hooks <user>@<ref>` no longer captures the flag as the username (#21).

### Changed

- README documents `install <user>@<ref>` pinning and `--include-hooks`; ADR-0001 no longer overstates git tags as immutable (#23, #24).
- Internal: install/rollback core (`applyProfile`/`restoreBackup`) accepts an injectable state dir; integration test now exercises the real helpers; added `pruneBackups` and `--include-hooks` tests (#22).

## [0.2.0] - 2026-06-23

### Added

- Profile version pinning: `sharekit install <user>@<ref>` resolves a git tag or branch (ADR-0001)
- `init` now scaffolds `cursor/` and `shared/` alongside `claude/`
- `--include-hooks` flag to opt into installing `settings.json` (gated behind an extra confirmation)
- Automatic backup pruning — keeps the 5 most recent backups per profile

### Fixed

- Skip symlinks when copying a profile (no following into arbitrary files; dir-links no longer `EISDIR`)
- Preserve the executable bit when copying files (e.g. a skill's `toggle.sh`)
- Friendlier errors for missing `git` and malformed `sharekit.toml`
- Rollback recreates parent directories removed since install

### Changed

- CI runs a Node 20/22 matrix with a Prettier format gate; tag-triggered npm release workflow

## [0.1.0] - 2026-06-23

### Added

- Initial CLI release with core features:
  - `sharekit install <github-user>` to install a profile from a GitHub repo
  - `sharekit preview <github-user>` to preview changes without applying them
  - `sharekit rollback <github-user>` to restore the last backup
  - `sharekit init [skill...]` to scaffold a profile from your `~/.claude`
- Support for TOML-based profile configuration (`sharekit.toml`)
- Multi-directory profile structure: `claude/`, `cursor/`, and `shared/` subtrees
- Color-coded preview output showing new, changed, and unchanged file counts
- Backup system that saves overwritten files before applying changes
- Hook safety: `.claude/settings.json` files with hooks are flagged and skipped
- File-copy semantics for TOML, text, and binary files
