# OpenCode for Premiere

A CEP panel that puts the [OpenCode](https://opencode.ai) coding agent inside **Adobe Premiere Pro** —
and exposes the timeline over a small local HTTP bridge so the agent (or any script) can read and edit it.

Ask in the panel *"melyik klipnél van holt pont a timeline-on?"* and the agent gets the real sequence
data; or wire the bridge into your own tooling and drive razor / ripple delete / trims from code.

> The panel UI is Hungarian. The bridge API and the agent skill are language-agnostic.

## What it does

- **Chat** – talks to a locally running `opencode` server, streams the answer, shows permission prompts.
- **Timeline** – live view of the active sequence: tracks, clips, in/out points, markers, playhead.
- **Context toggle** – attaches the current timeline JSON to every message, so the agent answers about *your* cut, not a generic one.
- **Bridge** – a token-protected HTTP server on `127.0.0.1` that exposes the same operations to any local client:

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | is the bridge alive |
| GET | `/ops` | list available operations |
| GET | `/timeline` | full active-sequence JSON |
| GET | `/selection` | selected clips |
| POST | `/call` | `{"name":"…","args":[…]}` |
| POST | `/eval` | raw JSX (`{"script":"oc.…"}`) |

Operations include `timeline`, `project`, `selection`, `playhead`, `setPlayhead`, `step`,
`selectClip`, `selectByTime`, `razorAt`, `razorAtPlayhead`, `rippleDeleteSelected`, `deleteSelected`,
`moveClip`, `trimClip`, `setInOut`, `setWorkArea`, `addMarker`, `importFiles`, `insertClip`,
`overwriteClip`, `exportSequence`, `saveProject`.

## Requirements

- Adobe Premiere Pro 26.x (manifest accepts `[26.0,26.9]`)
- CEP 12 runtime (ships with the app), **Node integration enabled** (set in the manifest)
- [`opencode`](https://opencode.ai) CLI on `PATH`
- macOS or Windows

## Install

### macOS

```bash
git clone https://github.com/<you>/opencode-premiere-panel.git
cd opencode-premiere-panel
./install.sh
```

`install.sh` copies the panel to `~/Library/Application Support/Adobe/CEP/extensions/com.opencode.premiere`
and sets `PlayerDebugMode=1` (required for unsigned CEP extensions).

Restart Premiere, then **Window → Extensions → OpenCode**.

### Windows

1. Copy this folder to `%APPDATA%\Adobe\CEP\extensions\com.opencode.premiere`
2. Enable debug mode:
   ```
   reg add HKCU\Software\Adobe\CSXS.12 /v PlayerDebugMode /t REG_SZ /d 1 /f
   ```
3. Restart Premiere → **Window → Extensions → OpenCode**

### First run

The panel discovers the OpenCode server on its own (`~/.config/opencode/service.json`, or it starts the
CLI). It then writes the bridge credentials:

```
~/.config/opencode/premiere-bridge.json
{ "port": 47823, "token": "…", "ops": "GET /ops, /timeline, /selection, /health; POST /call {name,args}, /eval {script}" }
```

Any local process that reads that file can drive the timeline. `docs/agent-skill.md` is the ready-made
skill description to hand to an agent (it is what the author's OpenCode instance uses).

## Security

- The bridge binds to `127.0.0.1` only.
- Every request needs `x-oc-token` (or `Authorization: Bearer …`) matching the generated token.
- The token lives outside the repo, in `~/.config/opencode/premiere-bridge.json` — never commit it.
- `/eval` runs arbitrary ExtendScript in Premiere: treat it like a shell.

## Debugging

`.debug.example` pins the CEP remote-debug port (8088). Copy it to `.debug` and open
`http://localhost:8088` in Chrome to inspect the panel.

## License

MIT — see [LICENSE](LICENSE).
