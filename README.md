# sharekit

![ShareKit banner](https://i.ibb.co/NgdM23Kz/sharekit-card.png)

**Share your entire AI coding setup in one command.**

Distribute your CLAUDE.md, skills, cursorrules, and dotfiles to team members, colleagues, or the public. One command to install. One command to rollback. Built for Claude Code, Cursor, and opencode; other tools work through `shared/` home-relative files.

[![npm version](https://img.shields.io/npm/v/@lucassantana/sharekit.svg)](https://www.npmjs.com/package/@lucassantana/sharekit)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)

---

## Quick Start

Install a profile from GitHub:

```bash
npx @lucassantana/sharekit install <github-user>
```

The command does the following:
- Fetch the profile from `github.com/<github-user>/sharekit-profile`
- Show you a preview of changes (files, counts, paths)
- Ask for confirmation
- Back up existing files before overwriting
- Apply the configuration

**Undo anytime:**

```bash
npx @lucassantana/sharekit rollback <github-user>
```

---

## Core Commands

| Command | Purpose |
|---------|---------|
| `install <user>` | Install a profile and apply its configuration |
| `preview <user>` | See what would change without applying anything |
| `rollback <user>` | Restore the last backup for a profile |
| `uninstall <user>` | Remove an installed profile's files cleanly |
| `list [--json]` | View all installed profiles with versions and dates |
| `update <user>` | Sync an installed profile to its latest version |
| `search [keyword]` | Discover published profiles on GitHub |
| `init [skills...]` | Create a profile from your current `~/.claude` |
| `scan` | Detect secrets before publishing a profile |

---

## How It Works

### What Gets Synced

sharekit copies files from a profile into your local environment:

- **`claude/`** → `~/.claude/`: CLAUDE.md, skills, settings, hooks, standards
- **`cursor/`** → `~/.cursor/`: Cursor IDE configuration
- **`opencode/`** → `~/.config/opencode/`: OpenCode configuration
- **`gjc/`** → `~/.gjc/`: gajae-code configuration
- **`gemini/`** → `~/.gemini/`: Antigravity / Gemini CLI configuration (`GEMINI.md`, `config/hooks.json`, scripts)
- **`shared/`** → `~/`: Root dotfiles and shared config

Files are copied as-is (TOML, text, binary). Use `preview` to spot conflicts before applying.

### Pinning Versions

Track a specific version or branch instead of `HEAD`:

```bash
npx @lucassantana/sharekit install <github-user>@v1.0     # tag
npx @lucassantana/sharekit install <github-user>@stable   # branch
```

Update only works on HEAD-tracked profiles. Pinned refs are skipped.

### Hooks & Safety

sharekit gates two types of executable files by default: hooks in `.claude/settings.json` and shell startup files in `shared/`. Both are **flagged but not installed by default** because they run commands under your account and require explicit trust.

#### Hooks in `settings.json`

Settings files (`.claude/settings.json`) may define hooks that run shell commands. After reviewing a profile in `preview`, install hooks with:

```bash
npx @lucassantana/sharekit install <github-user> --include-hooks
```

You'll get a second confirmation before the settings file is written.

If you already have a `~/.claude/settings.json`, it is **merged, not replaced**. Your file wins: every key you have stays exactly as is. Re-running is idempotent. Only the `hooks` key is touched: no other profile key (permissions, env, statusLine, ...) is copied into your file. Within an event, if you already have a hook group with the same `matcher`, only the profile's inner hooks whose `type` and `command` are missing are added to it; otherwise the whole group is appended. If your file is not valid JSON it is left untouched, a warning is printed, and the other profile files still apply. With no existing file, the profile's `settings.json` is written as-is. The plan lists it as `merged (hooks)`, and `rollback` restores your original file byte for byte.

#### Executable dotfiles in `shared/`

Shell startup files in `shared/` like `.zshrc`, `.bashrc`, `.profile`, `.xinitrc` and similar files are **automatically skipped for security**. These are sourced on every shell startup and could execute arbitrary code when you open a terminal. Review the profile in `preview`, then optionally include them:

```bash
npx @lucassantana/sharekit install <github-user> --include-dotfiles
```

You'll get a second confirmation before dotfiles are written.

Both flags also work with `update` and are independent: you can install hooks without dotfiles, dotfiles without hooks, or both.

---

## Discover Profiles

GitHub is the registry. Find published profiles by searching for repos named `sharekit-profile`:

```bash
npx @lucassantana/sharekit search              # list all profiles
npx @lucassantana/sharekit search react        # filter by keyword
```

Each result includes the one-liner to install it.

Manage installed profiles:

```bash
npx @lucassantana/sharekit list        # see installed profiles + versions
npx @lucassantana/sharekit update user  # sync to latest (HEAD-tracked only)
```

For scripts, `sharekit list --json` writes one JSON line to stdout without colors.
`schemaVersion` identifies the output format, currently `1`.
With no `installed.json`, or one containing `{}`, it returns
`{"schemaVersion":1,"count":0,"profiles":[]}`.
Each profile includes `user`, `ref`, `commit`, and the original `appliedAt`
timestamp. `commit` is the full SHA, or `null` if it could not be read at install
time. `version` is a string, and is omitted when the profile declares none.
If `installed.json` is unreadable or malformed, including a zero-byte file or a
single invalid record, the command exits with code 1, writes a diagnostic to
stderr, and leaves stdout empty.
Plain `sharekit list` keeps its text output.

---

## Publish Your Own Profile

Create a GitHub repository named **`sharekit-profile`** with this structure:

```
sharekit-profile/
├── sharekit.toml
├── .gitignore
├── claude/           (→ ~/.claude/)
│   ├── CLAUDE.md
│   ├── skills/
│   │   ├── skill-1/SKILL.md
│   │   └── skill-2/SKILL.md
│   ├── settings.json
│   └── standards/
├── cursor/           (→ ~/.cursor/)
│   └── settings.json
├── opencode/         (→ ~/.config/opencode/)
├── gjc/              (→ ~/.gjc/)
└── shared/           (→ ~/)
    └── .cursorrules
```

### Profile Metadata: `sharekit.toml`

```toml
[profile]
name = "My Setup"
version = "1.0.0"
description = "Claude Code + Cursor config with custom skills and standards"
```

Subdirectories automatically mirror to their targets: `claude/` → `~/.claude/`, `cursor/` → `~/.cursor/`, `opencode/` → `~/.config/opencode/`, `gjc/` → `~/.gjc/`, `gemini/` → `~/.gemini/`, `shared/` → `~/`.

### Scaffold from Your Config

Bootstrap a profile repo from your current setup:

```bash
npx @lucassantana/sharekit init                    # copy CLAUDE.md + all skills
npx @lucassantana/sharekit init skill-1 skill-2   # copy specific skills only
```

This creates a ready-to-push `sharekit-profile/` directory.

### Security Check Before Publishing

Always scan for secrets before pushing:

```bash
npx @lucassantana/sharekit scan ./sharekit-profile
```

The scanner detects:
- **High-severity** (blocks): Private keys, AWS/GitHub/Slack/Google API tokens, bearer tokens
- **Medium/Low** (warns): Sensitive env variable names, home-path leaks

Override a block (after manual review) with:

```bash
npx @lucassantana/sharekit scan ./sharekit-profile --force
```

**You are responsible** for ensuring no real secrets escape. The scanner is best-effort. Always review the profile and `.gitignore` sensitive files before `git push`.

---

## Supported Tools

sharekit maps a profile directory to these home paths:

| Profile dir | Installs to | Support |
|---|---|---|
| `claude/` | `~/.claude` | Direct. CLAUDE.md, skills, agents, standards, `settings.json` (hooks need `--include-hooks`) |
| `cursor/` | `~/.cursor` | Direct |
| `opencode/` | `~/.config/opencode` | Direct |
| `gjc/` | `~/.gjc` | Direct |
| `shared/` | `~` | Any file under your home directory, such as Windsurf, Codex, VS Code or Neovim config. No tool-specific handling: you choose the path. Shell startup files need `--include-dotfiles` |

Tools with no home-relative config path are not supported.

---

## Security Model

- **Hooks are not installed by default.** Settings with hooks are flagged in `preview` and skipped. Pass `--include-hooks` to merge them into your `settings.json` after reviewing, behind a second confirmation.
- **Preview before applying.** `sharekit preview` shows exact diffs (new/changed/unchanged counts, file paths). Inspect before any write.
- **Everything is backed up.** Changed files are saved to `~/.sharekit/backups/<user>-<timestamp>/` before apply. `rollback` restores them instantly.
- **Your edits survive `uninstall`.** It undoes the install and its updates. A file you changed after installing is left as is and listed under `keep`.

For the full trust model, path assumptions, and responsible disclosure policy, see [SECURITY.md](SECURITY.md).

---

## Status & Roadmap

- ✅ Install, preview, rollback, update
- ✅ Profile discovery via GitHub
- ✅ Version pinning (tags, branches)
- ✅ Backup & restore
- ✅ Hook safety gating
- ✅ Secret scanning
- ⏳ Multi-tool merge logic (planned)

File-copy only for now, with no smart merging. Use `preview` to spot conflicts.

---

## License

[MIT](LICENSE). Share freely.

---

Made with ❤️ by Lucas Santana. [Contribute on GitHub](https://github.com/LucasSantana-Dev/sharekit).
