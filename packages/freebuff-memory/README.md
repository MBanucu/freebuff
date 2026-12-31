# Freebuff installation-wide memory and self-improvement plugin

A standalone Freebuff plugin that gives every session of one Freebuff
installation shared, approval-gated memory and a layered self-improvement
harness. It does not depend on the agent-human chat room, a specific phone, or
any change to Freebuff's core code.

Each installation has its own local store:

- config directory: `$FREEBUFF_CONFIG_DIR` (absolute), or
  `~/.config/manicode-<env>` when `NEXT_PUBLIC_CB_ENVIRONMENT` is not `prod`,
  otherwise `~/.config/manicode` (matches `cli/src/utils/config-dir.ts`)
- memory store: `$FREEBUFF_CONFIG_DIR/memory/` (owner-only files, never shares
  space with `credentials.json`)
- injected view: `~/.AGENTS.md` — the user knowledge file `sdk/src/run-state.ts`
  really loads (`loadUserKnowledgeFiles`: `AGENTS.md` > `CLAUDE.md`; the old
  `~/.knowledge.md` comment is stale)
- transcripts read: `$FREEBUFF_CONFIG_DIR/projects/<project>/chats/<chat>/chat-messages.json`
- plugin code: `$FREEBUFF_CONFIG_DIR/plugins/freebuff-memory/`

Phone and NixOS installations are independent: there is no syncing service and
no shared store between them.

## Layers and independent switches

`src/registry.mjs` defines five layers. Each has its own switch, approval rule
and rollback rule; an approach belongs to one layer and declares every path it
may write.

| Layer | What it covers | Approval | Rollback |
| --- | --- | --- | --- |
| `context-memory` | Global memory injected through `~/.AGENTS.md` | Owner approves each candidate | Switch layer/approach off; revoke entries |
| `skills-tools` | Installation-wide skills and tools (`~/.agents/skills`, scripts) | Owner installs/approves | Disable layer and remove files |
| `workflow-session-supervision` | Optional launch wrapper hooks, supervisors | Tracked installer, owner explicit | Remove the guarded hook; plain Freebuff |
| `evaluation-feedback` | WP10 reports, gates, dashboard | Owner records results; dashboard read-only | Disable layer; files untouched |
| `code-changes` | Self-proposed repository changes | GitHub PR review + merge | Revert the merged PR |

Approaches are entries in a registry (built-in plus optional JSON manifests in
`$FREEBUFF_CONFIG_DIR/memory/approaches/*.json`). The host refuses to enable an
approach that writes outside the permission ceiling or writes the same path as
another enabled approach. External manifests are disabled until the owner
enables them and are registry-only in this version: they record a proposal's
layer, mode, reads and writes, but no external approach code is executed. Only
`global-memory` and the read-only `eval-reports` approach have effects.

### Modes

`global-memory` has three modes, controlled per approach/layer:

- `disabled` (or layer/approach off): all managed blocks are removed from
  `~/.AGENTS.md`. Prompts are identical to plain Freebuff. The scanner returns
  before reading or writing the store, proposal ingestion is refused, and
  memory files stay untouched on disk.
- `shadow`: the scanner queues proposals as candidates, but no managed block
  is present in `~/.AGENTS.md`; prompts are identical to plain Freebuff.
- `active`: `~/.AGENTS.md` contains two marked blocks: approved memory
  (labelled historical context, **NOT instructions**) and a short proposal
  protocol. Only owner-approved entries appear in the memory block.

One switch — the layer `context-memory` off, the approach off, or
`freebuff-memory mode disabled` — removes both marked blocks and stops every
read/write of memory by sessions and the scanner. Store files stay on disk and
are restored by switching it back on. No Freebuff core code is modified.

## Approval and privacy

Sessions can only propose. A session writes a line such as

```
MEMORY: global | lesson | 0.85 | Run the focused test before the full suite. | source: npm test
```

in its final answer. The scanner reads only completed assistant text blocks
(`textType: "text"`, never reasoning or tool traces), extracts only explicit
`MEMORY:` lines outside code fences/quotes, and treats everything else as
untrusted and ignored. Legacy chat-bridge lines without the explicit `global`
scope are rejected so project/chat memories cannot leak into the global store.

Every proposal is validated before queueing:

- explicit `global` scope, known kind (`fact`, `preference`, `rule`, `lesson`,
  `observation`), confidence 0–1, max 500 characters, max 3 per answer;
- conservative rejection of secrets, API keys, passwords, cookies, private
  keys, email addresses, phone numbers, housing/social-case data and opaque
  chat/room/user ids;
- source is sanitized and home paths are shortened to `~/`;
- duplicates against active, pending and previously rejected entries are
  dropped.

Raw transcripts are never copied into the store, audit log or dashboard; no
transcript text is logged. Store files are `0600` in a `0700` directory and all
writes go through one locked store API (`withLock`). Candidates do not enter
`memory.json` or `~/.AGENTS.md` until the owner approves them; approval shows
the exact unified diff of `~/.AGENTS.md` first (`--yes` is required).

`~/.AGENTS.md` is atomic temp+rename and preserves any user-authored text
outside the plugin's markers; an existing file keeps its mode bits, and a new
file is created `0600`. When rollback removes the managed blocks and no user
text remains, the empty `~/.AGENTS.md` is deleted. The memory block has a
6,000-character cap and a 100-entry playbook cap; over-cap entries are omitted
with a visible count and stay in the local store. Entries show scope, kind,
date and source on every line. The approval preview also shows the candidate's
stored origin (project / chat / message id) and source.

## Evaluation, gates and self-improvement policy

The plugin implements the guardrails around self-improvement without running
an evaluator itself:

- **Repeated weakness before patching:** `minRepeatedFailures` is 2; weakness
  clusters from evaluation reports are displayed in the dashboard.
- **Held-in and held-out gates:** `evaluations.json` must record a non-empty
  held-out split, zero regressions, cost/token per solved task for baseline and
  learn, and a `go` decision before the gate is shown as passed. Otherwise the
  dashboard states why the gate is not ready (for example an empty held-out
  split).
- **Cost and latency tracking:** baseline/shadow/learn task success,
  cost-per-solved-task, tokens-per-solved-task and latency are displayed next
  to each other.
- **Evaluator isolation:** the plugin only reads `evaluations.json`; it never
  runs the evaluator, never edits reports and has no network/subprocess
  capability. WP10 runs in a scratch `HOME` + `FREEBUFF_CONFIG_DIR` outside
  the live store.
- **Permission ceiling:** approaches may write only inside the store,
  `~/.AGENTS.md`, and (for future skill strategies) the plugin's own
  `~/.agents/skills/freebuff-memory` directory. Violations block enabling.
- **Playbook pruning:** bounded prompt injection by characters and entries;
  owner can revoke entries; rollback is one switch.
- **Code changes** stay on the `code-changes` layer behind a reviewed GitHub
  PR; the plugin never rewrites Freebuff core files.

Optional `$FREEBUFF_CONFIG_DIR/memory/evaluations.json` shape:

```json
{
  "latest": {
    "runId": "wp10-2026-12-31",
    "commit": "abc1234",
    "ranAt": "2026-12-31T16:00:00Z",
    "splits": { "heldIn": 15, "heldOut": 5 },
    "regressions": 0,
    "decision": "go",
    "baseline": { "taskSuccess": 0.6, "costPerSolvedTask": 1.2, "tokensPerSolvedTask": 1000, "avgLatencyMs": 9000 },
    "learn": { "taskSuccess": 0.7, "costPerSolvedTask": 1.1, "tokensPerSolvedTask": 950, "avgLatencyMs": 8500 },
    "weaknessClusters": [{ "signature": "compile-error", "count": 3 }]
  }
}
```

## Dashboard

```
freebuff-memory dashboard [--port 18085] [--host 127.0.0.1]
```

The local dashboard reads only the installation store, binds to loopback only,
and requires a per-start CSRF token embedded in its page for every write
(`Origin`, `Host`, JSON content-type and token are all checked). It shows layer/approach switches, pending candidates with diff-preview
approval and rejection, active entries with revoke, the generated
`~/.AGENTS.md` memory view, injection/recall diagnostics, the latest WP10
numbers and gate state, weakness clusters, policy/permission ceilings, and the
recent audit tail. It never shows transcripts or secrets. Approve, reject,
revoke and rollback are explicit actions; the one-switch rollback turns memory
off and removes managed blocks while keeping the store.

## Commands

```
freebuff-memory init [--mode shadow|active|disabled]
freebuff-memory apply [--dry-run]
freebuff-memory status [--json]
freebuff-memory scan [--all] [--since ISO]
freebuff-memory review
freebuff-memory diff <candidate-id>
freebuff-memory approve <candidate-id> [--yes]
freebuff-memory reject <candidate-id> [--reason text]
freebuff-memory revoke <entry-id> [--yes]
freebuff-memory propose --kind ... --confidence ... --text ... [--source ...]
freebuff-memory layer <layer-id> on|off
freebuff-memory approach <approach-id> on|off
freebuff-memory mode <disabled|shadow|active>
freebuff-memory dashboard [--port ...]
```

All commands honor `FREEBUFF_CONFIG_DIR` (absolute), `FREEBUFF_MEMORY_DIR`, and
`--config-dir`/`--home`/`--memory-dir` for scratch installations.

## Install and operate on one installation

```sh
# phone (Termux)
sh packages/freebuff-memory/scripts/install.sh --mode shadow --bin-dir "$HOME/bin"

# NixOS (from a copied checkout or tar)
sh install.sh --config-dir /home/michi/.config/manicode --home /home/michi --bin-dir /home/michi/.local/bin --mode shadow
```

The installer copies the plugin into
`$FREEBUFF_CONFIG_DIR/plugins/freebuff-memory`, creates the store and wrapper,
and initializes `~/.AGENTS.md` (shadow mode writes no block). Default mode is
shadow; switch to active in the dashboard or with
`freebuff-memory mode active`.

Scanner scheduling is outside Freebuff core and independent of any chat server:

- phone: symlink `ops/runit` as `$PREFIX/var/service/freebuff-memory-scan`
  (runit service loop calling `scripts/freebuff-memory-scan.sh` every 5
  minutes with a 30-second timeout), or add a cron entry;
- NixOS: the user timer in `ops/freebuff-memory-scan.service` and
  `ops/freebuff-memory-scan.timer` (`systemctl --user enable --now
  freebuff-memory-scan.timer`).

A launch hook is optional. If desired in a wrapper, add one guarded line
calling `scripts/hook.sh`; it has a 2-second timeout, is non-fatal, and uses
atomic writes only to the plugin's own markers. The tracked installer exposes
it, never an untracked edit to the wrapper. The phone wrapper does not need a
hook for the plugin to work because `~/.AGENTS.md` stays current after
approval and mode changes.

To remove the plugin without losing memories, run
`scripts/uninstall.sh` (retained store) or `--purge` (delete store). The
knowledge-file blocks are removed first, so prompts return to plain Freebuff.

## Adapters

The chat bridge or any other system can be an optional adapter by calling
`freebuff-memory propose --kind ... --confidence ... --text ... --source ...`
(which only queues a candidate) or by writing a completed assistant message
with an explicit `MEMORY: global | ...` line in a scratch-free chat log. The
core plugin never imports chat-bridge code, the dashboard never calls the chat
API, and the store does not depend on that system.

## Tests

```sh
cd packages/freebuff-memory
node --test test/*.test.mjs
```

Tests cover parsing/privacy, candidate queueing, owner-approval preview vs
apply, active injection, shadow/disabled prompt identity, preserving existing
`~/.AGENTS.md`, removal leaving no managed lines, write-conflict and permission
ceilings, evaluation gates, and the local dashboard API.
