# Features of variant/freebuff-lifecycle

This file describes the branch `variant/freebuff-lifecycle` at commit
`793b437d0` (release `0.2.39-lifecycle.6`), compared against upstream
Freebuff at `2462fc949` ("Sync public snapshot from freebuff-private",
2026-12-21). The branch is the fork's lifecycle variant: the Freebuff CLI
with a small consumer-neutral lifecycle interface, Termux packaging,
launcher/fork packaging, and model-selection and reasoning work, published
to npm as `@mbanucu/freebuff-lifecycle`. Each feature group below names its
key commits, its interface implications, and what is deliberately not
included. A generated commit list against upstream sits at the end, so the
human explanation and the mechanical truth stay together.

## Slim lifecycle interface with socket transport

Key commits: `93be8b594`, `bc3514885`, `b59e74885`, `937cfbbae`,
`866243c1e`. Files: `cli/src/lifecycle/{events,emitter,wire,index}.ts`
and `docs/lifecycle-events.md`.

The CLI exposes a consumer-neutral lifecycle event stream at one isolated
boundary. Core code does not know who consumes events, and the lifecycle
layer contains no consumer or vendor names. It has three parts:

- a contract and types in `docs/lifecycle-events.md` and
  `cli/src/lifecycle/events.ts`;
- an emitter and store-derived wiring in `cli/src/lifecycle/emitter.ts` and
  `cli/src/lifecycle/wire.ts`, attached from `cli/src/app.tsx`;
- an external NDJSON transport for any consumer process.

Every event carries a monotonic `seq` starting at 1 and a millisecond `ts`.
Currently emitted events are `session_started` (`sessionId`, `cwd`),
`session_ready` (`sessionId`), `session_ended` (`sessionId`, optional
reason) and `state_changed` (`state`: `idle` | `working` | `blocked`).
States are derived from observable chat and free-session store state, with
priority `blocked > working > idle`. Working derives only from actual turn
activity — chain in progress, streaming agents, active subagents, stream
retry wait, capacity wait, or running bash commands — so an active free
session awaiting input reads `idle`; session status contributes only
blocked states. Before `session_ready`, neither `working` nor `idle` is
emitted (blocked still derives), so startup and fresh login do not report
a working blip; the first state report is the `idle` following
`session_ready`. `session_ended` is emitted on a session-status transition
and on clean unmount, flushed before the socket ends.

Transport is environment-gated and strictly a no-op when unconfigured:

- `FREEBUFF_LIFECYCLE_SOCKET` names a Unix socket. The emitter connects
  lazily on the first event, sends one handshake line
  `{"type":"lifecycle_hello","version":1,"context":{"paneId":...},"pid":N,"cwd":"..."}`
  (pane id from `FREEBUFF_LIFECYCLE_PANE_ID`, omitted context when unset),
  then streams events in `seq` order. Events emitted before connect are
  buffered up to 256 lines; failed connects and dropped consumers are
  retried with capped backoff (50 ms to 5 s) while events are pending,
  with a fresh handshake per connection; write failures never block or
  throw into the TUI. `session_ended` ends its connection after flushing;
  later events open a new connection.
- `FREEBUFF_LIFECYCLE_FD` streams plain NDJSON to an inherited numeric file
  descriptor.
- In-process consumers can `subscribe()` to the emitter.

Protocol implications: this is a versioned (1) generic lifecycle stream,
not part of the Herdr wire protocol and not tied to any one consumer.
With no subscriber and no sink, `emit` does nothing at all. The contract
also defines `prompt_accepted`, `turn_started`, `turn_blocked`,
`turn_resumed` and `turn_completed`, but the store-derived wiring
deliberately does not emit them yet (see "Deliberately not included").

## Fork packaging and npm releases

Key commits: `dc410dcae`, `1fe10b8b1`, `bcaf77abd`, `260e4d21a`,
`1dece98f7`, plus release commits `fa066a143`, `afad82186`, `6d8e4cac3`,
`f4f5e030b`, `a3f336c2a`. Files: `freebuff/cli/release/`,
`cli/release-core/`, `.github/workflows/publish-npm-lifecycle.yml`.

The variant is published as `@mbanucu/freebuff-lifecycle` with versions
`0.2.39-lifecycle.N` and GitHub prereleases tagged
`v0.2.39-lifecycle.N`. The Node launcher (`freebuff/cli/release` and
`cli/release-core`) downloads the matching platform archive from a fork
GitHub release and verifies checksums; fork wrappers may download binaries
from GitHub releases directly. Fork wrappers under a different npm package
name or download origin cache their binary, metadata, staging state and
wasm sibling in a per-package subdirectory of the config dir instead of
sharing the stock binary cache (stock paths stay unchanged, credentials
remain shared).

`.github/workflows/publish-npm-lifecycle.yml` is manually dispatched with
a version: it downloads `freebuff-*.tar.gz` assets from the matching
GitHub release, computes the `binaryChecksums` map from those archives,
stages the npm package, and publishes with npm OIDC trusted publishing,
provenance and the `latest` dist-tag. Releases carry five platform
archives (`android-arm64`, `darwin-arm64`, `linux-arm64`, `linux-x64`,
`win32-x64`) plus `SHA256SUMS.txt`; the branch does not build those
archives itself.

## Termux/Android support and ELF-loader fixes

Key commits: `d537bdf03`, `cb8fa228d`, `58e367bb4`, `c77eea61f`.

The launcher and checksum target lists include `android-arm64`, and the
npm package `os` field includes `android`, so Node on Termux (platform
`android`, arch `arm64`) downloads `freebuff-android-arm64.tar.gz` instead
of failing with `EBADPLATFORM`. The archive carries a
`bun-linux-arm64-musl` binary plus its musl loader and libraries
(`libstdc++`, `libgcc_s`, `libucontext` for OpenTUI's `getcontext`) as
plain root files, and a static musl `rg` 16.0.0. Installation moves the
siblings next to the binary with `chmod 755`, rollback-safe staging, and
sets `FREEBUFF_BINARY_PATH`; on Android the launcher also sets
`FREEBUFF_LOADER_PATH` and `FREEBUFF_LIBRARY_PATH`, replaces
`LD_PRELOAD` with the bundled `libucontext`, and spawns through the
bundled loader because Termux's bionic preload breaks under musl.

`cli/src/utils/self-path.ts` resolves the real binary from those
environment variables so the broker respawns through the loader, ripgrep
extracts next to the real binary (or uses `CODEBUFF_RG_PATH`), and
tree-sitter wasm lookup includes the env path. Shell children get
`LD_PRELOAD` scrubbed under loader launches so bionic bash is not broken
by the musl preload. The OSC 11 theme probe is skipped for `--version`
and `--help` so no stray terminal reply lands after their output.

## CLI fixes carried for parity

Key commits: `f5e31e9d1`, `93c480471`, `9732bcf39`, `260e4d21a`.

These fork fixes keep the lifecycle variant behaviorally aligned with the
herdr variant and upstream tooling:

- Terminal focus loss (CSI O) no longer disables keyboard acceptance in
  the composer or feedback input. A `keyboardEnabled` prop defaults to
  `focused`; chat inputs pass `keyboardEnabled={!feedbackMode}` and the
  feedback input passes `keyboardEnabled={!isSubmitting}`, so a synthetic
  paste plus Enter still submits while focus loss only stops cursor
  rendering. Existing multiline-input tests cover the behavior.
- The renderer cap is raised to `renderer.setMaxListeners(100)` because
  OpenTUI's `useTerminalDimensions` adds one renderer `resize` listener
  per component (13 call sites, bounded by mounted components, not a
  leak), which otherwise trips Node's default warning.
- TypeScript is pinned to 6.0.3 (root dev dependency plus override) so
  `dts-bundle-generator` does not resolve its nested TypeScript 7.0.2,
  which lacks the JS API and breaks `bun run build:sdk`.
- GitHub Actions checkout/setup-node are on Node 24 majors.

## Model selection and Solar Pro 4 reasoning

Key commits: `4ec2061c7`, `bc195db57`, `90b82c3f6` (test/cleanup commits
`fa6b5c2bd`, `ab83a8c49`, merges `cad376812`, `d749444cf`, `44b9ef823`,
`793b437d0`).

`freebuff --model <value>` selects a model at launch without using
`/model`. The value can be a catalog key, compiled model id, or display
name. The override applies to this run only, survives catalog
application, never writes `settings.json`, and fails visibly with a
non-zero exit when no pickable model matches. `/reasoning` remains a
separate per-model picker alias (`effort`, `think`).

Solar Pro 4 now declares Upstage's reasoning ladder (Low / Balanced /
High / Extra high / Max, default Balanced/medium). Catalog rows that omit
reasoning metadata inherit compiled fields through their legacy
digests, and free turns send the compiled default when the held catalog
row has no reasoning metadata while an explicit saved user pick still
wins. Sending only
`codebuff_metadata.freebuff_reasoning_effort` was not enough live: the
OpenAI-compatible provider only emits the top-level `reasoning_effort`
body field when the standardized provider option
`codebuff.reasoningEffort` is set. `sdk/src/impl/llm.ts`
`getProviderOptions` now mirrors a valid `freebuff_reasoning_effort`
value into `codebuff.reasoningEffort` while keeping
`codebuff_metadata.freebuff_reasoning_effort` and any explicit provider
option unchanged. Live-verified on linux-x64: Solar Pro 4 streams
reasoning and shows Thinking; DeepSeek V4.1 Flash Fast remains
unaffected.

## Deliberately not included

- **In-process Herdr integration and OSC 7501.** The lifecycle branch has
  no vendor-specific reporter, agent kind, Herdr binary spawning or OSC
  7501 program-status emission. Consumers such as Herdr adapt the generic
  lifecycle socket through an external plugin; the standalone plugin lives
  at `MBanucu/herdr-plugin-freebuff-lifecycle` and pins this npm package.
- **Typed turn-event emission.** `prompt_accepted`, `turn_started`,
  `turn_blocked`, `turn_resumed` and `turn_completed` are defined in the
  contract but are an explicit parity gap in `cli/src/lifecycle/wire.ts`:
  their turn ids live in the send/queue layer, which this store-derived
  wiring deliberately does not touch. Only session and coarse-state
  events are emitted today; adding turn events is the place to close
  herdr.9–11 parity.
- **Nix flake/package files.** This branch has no `flake.nix` or
  `nix/package.nix`; Nix packaging is provided by the plugin repository
  (`nix/freebuff-lifecycle.nix` and its NixOS module), which pins the
  release archive hashes from `SHA256SUMS.txt`.
- **Herdr-specific CI harnesses.** The branch carries only `ci.yml`,
  `pr-hygiene.yml` and `publish-npm-lifecycle.yml`; the Windows Herdr pane
  test, nixpkgs darwin test and upstream-divergence workflows belong to
  the herdr lines. Windows is still a published release target, but its
  Herdr-specific pane workflow is not copied here.
- **Upstream snapshots newer than the base.** The branch is based on
  public upstream `2462fc949` (2026-12-21); later upstream snapshots are
  not merged here. This branch's new features are fork-local unless and
  until upstreamed.

## Commits versus upstream 2462fc949

Generated with `git log --oneline 2462fc949..793b437d0`:

```text
793b437d0 Merge pull request #92 from MBanucu/fix/solar-reasoning-request
90b82c3f6 Set codebuff.reasoningEffort from freebuff reasoning metadata
a3f336c2a Bump lifecycle variant version to 0.2.39-lifecycle.6
44b9ef823 Merge pull request #89 from MBanucu/feat/lifecycle-model-flag
d749444cf Merge remote-tracking branch 'origin/variant/freebuff-lifecycle' into feat/lifecycle-model-flag
cad376812 Merge pull request #90 from MBanucu/feat/solar-pro4-reasoning
ab83a8c49 Restore existing cli-args tests for login and cwd
fa6b5c2bd Attach catalog option doc comment to its function
bc195db57 Enable Solar Pro 4 reasoning in lifecycle variant
4ec2061c7 Add --model launch flag for Freebuff sessions
f4f5e030b Bump lifecycle variant version to 0.2.39-lifecycle.5
866243c1e Suppress lifecycle working before session_ready
6d8e4cac3 Bump lifecycle variant version to 0.2.39-lifecycle.4
937cfbbae Suppress lifecycle idle before session_ready
afad82186 Bump lifecycle variant version to 0.2.39-lifecycle.3
b59e74885 Derive lifecycle working state from turn activity, not session status
fa066a143 Bump lifecycle variant version to 0.2.39-lifecycle.2
260e4d21a Pin TypeScript 6.0.3 so dts-bundle-generator keeps JS API
dc410dcae Publish variant as @mbanucu/freebuff-lifecycle
1dece98f7 Bump checkout/setup-node actions to Node 24 majors
9732bcf39 Raise renderer MaxListeners: resize hook per component trips Node cap
93c480471 fix(cli): accept feedback input after terminal focus loss
f5e31e9d1 fix(cli): accept keyboard input after terminal focus loss
c77eea61f Skip OSC theme probe for --version/--help
58e367bb4 Termux: scrub LD_PRELOAD for shell children, bundle musl ripgrep
cb8fa228d Fix broker/ripgrep/wasm under ELF-loader launches (issue 1688)
d537bdf03 Support Termux/Android in the launcher (android-arm64 musl bundle)
bcaf77abd Separate fork wrapper binary cache from stock
1fe10b8b1 Allow fork wrappers to download binaries from GitHub releases
bc3514885 Emit session_ended on unmount in lifecycle wiring
93be8b594 Add slim lifecycle interface with socket transport for external consumers
```
