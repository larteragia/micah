<div align="center">
  <img src="public/logo.png" width="144" height="144" alt="Micah" />
  <h1>Micah</h1>

  <p><strong>Lightweight Terminal-first AI-native dev workspace.</strong></p>
  <p>
    <a href="https://github.com/larteragia/micah">Website</a>
    ·
    <a href="https://github.com/larteragia/micah/tree/main/docs">Docs</a>
    ·
    <a href="https://github.com/larteragia/micah">Website's source code</a>
  </p>

  <p>
    <img src="https://img.shields.io/github/v/release/larteragia/micah?label=version&color=blue" alt="version" />
    <img src="https://img.shields.io/github/downloads/larteragia/micah/total?label=downloads&color=blue" alt="downloads" />
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey" alt="platform" />
  </p>
</div>

<p align="center">
  <a href="docs/readme/README.zh-CN.md">简体中文</a> |
  <a href="docs/readme/README.es.md">Español</a> |
  <a href="docs/readme/README.de.md">Deutsch</a> |
  <a href="docs/readme/README.fr.md">Français</a> |
  <a href="docs/readme/README.ja.md">日本語</a> |
  <a href="docs/readme/README.ko.md">한국어</a> |
  <a href="docs/readme/README.pt-BR.md">Português</a> |
  <a href="docs/readme/README.pl.md">Polski</a> |
  <a href="docs/readme/README.ru.md">Русский</a> |
  <a href="docs/readme/README.id.md">Bahasa Indonesia</a> |
  <a href="docs/readme/README.hi.md">हिन्दी</a>
</p>

---

Micah is a lightweight open-source terminal-first AI-native development environment (ADE) built on Tauri 2 + Rust and React 19. A native PTY backend with a WebGL renderer, an agentic AI side-panel that runs against your own keys or fully local models, plus a code editor, file explorer, source control with a git graph, and a web preview pane built in. About 7-8 MB on disk. No telemetry. No account.

## Features

### Terminal

- xterm.js with WebGL renderer, multi-tab with background streaming
- GPU-accelerated block-based terminal with editor-like command input
- Native PTY backend via `portable-pty` (zsh, bash, pwsh, fish, cmd)
- Split panels (horizontal and vertical)
- Inline search, link detection, true-color
- Drag files from the explorer or desktop into a terminal as shell-safe quoted paths
- Per-tab workspace environments on Windows (Local, or any installed WSL distro)
- Spaces restore tabs, working directories, and split layouts across launches

### Code editor

- CodeMirror 6 (supports all popular languages - TS/JS, Rust, Python, Go, C/C++, Java, HTML/CSS, JSON, Markdown, etc.)
- Inline AI autocomplete with local model support
- AI edit diffs, accept or reject hunk by hunk
- Opt-in language server support with diagnostics, navigation, completion, formatting, and custom servers
- Rendered Markdown plus image, video, audio, and PDF viewing
- Vim mode
- Built-in editor themes including Kanagawa, Catppuccin, Rosé Pine, Everforest, Dracula, Solarized, Nord, Tokyo Night, GitHub, and Xcode

### Source control

- Stage / unstage hunks, commit (Cmd+Enter / Ctrl+Enter), push with upstream awareness
- Branch display including detached HEAD state
- Git history pane with a real commit graph (lane rendering for merges and branches)
- Commit search and filter, click through to the remote commit page

### File explorer

- Catppuccin icon theme
- Fuzzy search, keyboard navigation, inline rename, context actions
- Live updates when files change on disk
- Attach files and selections directly to the AI side-panel

### Web preview

- Auto-detects local dev servers and opens them in a preview tab
- External URL preview via a native child webview

### Themes and customization

- Custom themes built in-app, switch between bundled presets and your own
- Create your own themes, share them or import from the community
- Background images with adjustable opacity and blur
- Editor theme is independent from the app theme

### AI

- **BYOK providers:** OpenAI, Anthropic, Google (Gemini), Groq, xAI (Grok), Cerebras, OpenRouter, DeepSeek, Mistral, plus any OpenAI-compatible endpoint
- **Local / offline:** LM Studio, MLX, Ollama
- **Agentic workflow:** plans, sub-agents, project memory via `MICAH.md`, file read / write / edit / multi-edit / grep / glob, bash with approval gating, background processes
- **Coding-agent orchestration:** spawn Claude Code in a terminal, inspect its output, and send follow-up work through approval-gated tools
- **Composer:** prompt snippets via `#handle`, files via `@path`, voice input, attach-to-agent from explorer or selection
- **Custom agents** with their own system prompt and tool subset
- **Plan mode** for multi-step work, generates and confirms before doing

## Install

Latest installers are on the [Releases](https://github.com/larteragia/micah/releases/latest) page. Micah auto-updates from there.
Every command below is version-agnostic: it always resolves `/releases/latest`, so re-running the same command updates Micah.

### Micah on Linux

Install or update (x86_64; picks `.deb` / `.rpm` / AppImage automatically):

```sh
curl -fsSL https://raw.githubusercontent.com/larteragia/micah/main/scripts/install.sh | sh -s --
```

Manual `.deb` (Debian / Ubuntu):

```sh
curl -fsSL "$(curl -fsSL https://api.github.com/repos/larteragia/micah/releases/latest | grep -oE 'https://[^"]+amd64\.deb"' | head -1 | tr -d '"')" -o /tmp/micah-amd64.deb && sudo dpkg -i /tmp/micah-amd64.deb && sudo apt-get -f install -y
```

Manual `.rpm` (Fedora / RHEL / openSUSE; swap `dnf install` for `yum localinstall` or `zypper in`):

```sh
curl -fsSL "$(curl -fsSL https://api.github.com/repos/larteragia/micah/releases/latest | grep -oE 'https://[^"]+x86_64\.rpm"' | head -1 | tr -d '"')" -o /tmp/micah-x86_64.rpm && sudo dnf install -y /tmp/micah-x86_64.rpm
```

Installer flags (`--version`, `--method`, `--dry-run`): [docs/install.md](docs/install.md).

### Micah on Windows

Install or update (x64, per user, no admin):

```powershell
curl.exe -fsSL https://raw.githubusercontent.com/larteragia/micah/main/scripts/install.ps1 -o "$env:TEMP\micah-install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\micah-install.ps1"
```

Add `-DryRun` to preview, `-Msi` for the MSI bundle (may ask for elevation). Installers are not code-signed: SmartScreen may ask for "More info" > "Run anyway".

### Windows notes

- Default shell detection: `pwsh.exe` (PowerShell 7+) -> `powershell.exe` (Windows PowerShell 5.1) -> `cmd.exe`.
- WSL is a first-class workspace environment, not a wrapped subprocess.

### Linux notes

- **Arch / AUR:** `yay -S micah-bin` (or `paru`, etc.). Tracks the latest release.
- **NixOS / Nix**: use the official flake - `nix profile install github:larteragia/micah` (non-NixOS), or import the flake and add `inputs.micah.packages.${pkgs.system}.micah` to `environment.systemPackages` (NixOS). The `nixosModules.micah` output is also available for a simpler setup.
- **AppImage:** needs FUSE. Without it: `./Micah_*.AppImage --appimage-extract-and-run`. On Wayland with rendering glitches, try `WEBKIT_DISABLE_DMABUF_RENDERER=1`. Otherwise the `.deb` / `.rpm` packages link against the system GTK stack and tend to be smoother.

### Claude Code (the agent CLI Micah drives)

Linux / macOS / WSL:

```sh
curl -fsSL https://claude.ai/install.sh | bash
```

Windows (PowerShell):

```powershell
irm https://claude.ai/install.ps1 | iex
```

Pin the model to Opus 5.5 (`"model": "claude-opus-5-5"` in `~/.claude/settings.json`, needs `jq`):

```sh
mkdir -p ~/.claude && { [ -s ~/.claude/settings.json ] || echo '{}' > ~/.claude/settings.json; } && jq '.model = "claude-opus-5-5"' ~/.claude/settings.json > ~/.claude/settings.json.tmp && mv ~/.claude/settings.json.tmp ~/.claude/settings.json
```

Windows (PowerShell):

```powershell
$p = "$env:USERPROFILE\.claude\settings.json"; New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.claude" | Out-Null; $j = if ((Test-Path $p) -and ((Get-Item $p).Length -gt 0)) { Get-Content $p -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }; $j | Add-Member -NotePropertyName model -NotePropertyValue "claude-opus-5-5" -Force; $j | ConvertTo-Json -Depth 10 | Set-Content $p -Encoding utf8
```

## Configure AI

1. Open **Settings -> AI**.
2. Pick a provider and paste your API key. For local inference, point Micah at your LM Studio / MLX / Ollama endpoint.
3. Keys are written to the OS keychain via `keyring`. They never touch disk or localStorage.

## Build from source

**Prerequisites**
- Rust (stable), https://rustup.rs
- Node 20+ and [pnpm](https://pnpm.io)
- Tauri prerequisites for your platform, https://tauri.app/start/prerequisites/

**Run**
```bash
pnpm install
pnpm tauri dev          # development
pnpm tauri build        # production bundle
```

**Checks**
```bash
pnpm lint
pnpm check-types
pnpm test
cd src-tauri && cargo clippy --all-targets --locked -- -D warnings   # Rust lint (matches CI)
cd src-tauri && cargo nextest run --locked                           # or: cargo test --locked
```

## Tech stack

Tauri 2, Rust, `portable-pty`, React 19, TypeScript, Vite, xterm.js, CodeMirror 6, Vercel AI SDK v6, Tailwind v4, shadcn/ui, Zustand.

## Contributing

Issues and PRs are welcome! Feel free to open issues, suggest features, or submit pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture docs](docs/README.md) for more details.

## Code signing

<a href="https://signpath.org"><img src="https://avatars.githubusercontent.com/u/34448643?s=200&v=4" width="80" alt="SignPath" align="left" /></a>

Windows builds are signed with a free code signing certificate provided by [SignPath.io](https://signpath.io), certificate by the [SignPath Foundation](https://signpath.org).

<br clear="left" />

## License

Micah is licensed under the Apache-2.0 License. For more information on our dependencies, see [Apache License 2.0](LICENSE).
