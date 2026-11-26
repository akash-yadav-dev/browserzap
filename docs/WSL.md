# BrowserZap from WSL

**Since:** ROADMAP 0.5.3 (built 2026-10-29, not yet tested by the owner in a full WSL distro).

Many people run Claude Code (or Codex, or Cursor's agent) inside WSL on Windows, while Chrome runs on Windows. The
BrowserZap bridge listens on Windows loopback only (127.0.0.1) and must stay there: it is never opened to the WSL
network. So the agent in WSL starts BrowserZap's **Windows** MCP server through WSL interop, and talks to it over
stdio as usual.

## Set up

1. On Windows (PowerShell or cmd): `npm install -g browserzap`, then `browserzap setup`, and load the extension.
   Setup prints the WSL line below when the machine has WSL.
2. In WSL:

   ```bash
   claude mcp add browserzap -- cmd.exe /c browserzap
   ```

   Other clients: command `cmd.exe`, arguments `["/c", "browserzap"]`.

   From a source checkout (not a global install), setup prints the form that runs Windows `node.exe` by its `/mnt`
   path, which needs no cmd quoting:

   ```bash
   claude mcp add browserzap -- '/mnt/c/Program Files/nodejs/node.exe' 'D:\projects\browserzap\bridge-server\index.js'
   ```

That is all: the MCP server runs as a Windows process, finds the bridge on Windows loopback, and auto-launch opens the
Windows Chrome.

## Why not run BrowserZap inside WSL?

There is no Chrome there to pair with, no Windows registry for the native helper, and WSL2's 127.0.0.1 is not
Windows's. The package is Windows-only (`os: ["win32"]`), and starting it inside WSL prints the interop command and
exits (set `BROWSERZAP_ALLOW_LINUX=1` to override, e.g. on a real Linux desktop once Linux is supported).

## Checked

- From a WSL2 distro on this machine, `cmd.exe /c "node …\index.js"` and `/mnt/c/…/node.exe '…\index.js'` both
  answered an MCP `initialize` from the Windows server over stdio (2026-10-29, docker-desktop distro).
- `tests/setup.test.mjs`: WSL detection on Windows (`wsl.exe`) and inside WSL (`/proc/version`), and the command
  setup prints, including paths with spaces.
- Not yet: a full session (navigate, click) from Claude Code in Ubuntu-on-WSL — the owner's test.
