# Lifecycle Events v2 — single ordered fact spine

Status: versioned contract (`schema_version: 2`), additive to v1
(`docs/lifecycle-events.md`). Emit points are wired. When
`FREEBUFF_LIFECYCLE_SOCKET` is set, the v2 socket transport is the default;
`FREEBUFF_LIFECYCLE_V2=0` explicitly selects the legacy v1 socket transport,
and without a socket there is no lifecycle socket transport.

Contract revision 5 keeps `schema_version: 2` and makes events and states
fine-grained: one admission blocker event per cause, a typed `session_ended`
reason, and blocked state values that name their cause. Contract revision 6
splits the known takeover case out of `released_session` into its own
`session_taken_over` event and `blocked_session_taken_over` state. Contract
revision 7 adds the `purchase_in_use` event and `blocked_purchase_in_use` state
for the "Your paid session is in use elsewhere" takeover prompt, which was
previously visible only through the generic v1 `blocked` state. Revision 5, 6,
and 7 change events and state values within `schema_version: 2`, so consumers
cannot detect them from `schema_version` alone; update consumers (for example
the herdr plugin) before a new core revision runs on a v2 stream.

## Decision record

The v1 prototype chose store-derived events (`state_changed` polls stores and
coarse state is the only truth) and accepted the parity gap for turn events.
This supersedes that decision for v2:

- Lifecycle events are first-class domain facts emitted by the layer that owns
  the fact: the send/queue layer owns `turnId` and turn facts; the session and
  admission layers own session and admission facts.
- All facts go through one ordered lifecycle emitter inside Freebuff. That
  single place owns ordering, `seq`, validation and exactly-once terminal
  events. Layers do not emit on their own transports.
- `state_changed` is a projection computed by a pure reducer from the ordered
  facts and emitted on the same stream with its own `seq`. It is never a fact
  input and adapters never recompute it.
- The dependency direction is: domain facts -> lifecycle contract -> transport
  -> adapters (herdr plugin, UI, tests). Core stays vendor-neutral; the emitter
  stays a cheap no-op when no subscriber or sink exists.

## Envelope

Every v2 event is one JSON object with these common fields:

| Field            | Type   | Meaning                                                       |
| ---------------- | ------ | ------------------------------------------------------------- |
| `schema_version` | `2`    | Contract version; always `2` on a v2 stream.                  |
| `seq`            | number | Starts at 1, increases by exactly 1 per emitted event.        |
| `ts`             | number | Unix epoch timestamp in milliseconds.                         |
| `sessionId`      | string | Non-empty session (conversation) id. Required on every event. |

A stream carries exactly one `sessionId`. A new session is a new stream.

## Facts

| Event                    | Extra payload                                          | Emitted when                                                                                             |
| ------------------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `session_started`        | `cwd`, optional `model`                                | The CLI session begins. First event.                                                                     |
| `session_ready`          | —                                                      | The session can accept prompts.                                                                          |
| `session_ended`          | typed `reason`, optional `status`                      | The session ends. Last event.                                                                            |
| `prompt_accepted`        | `turnId`                                               | A submitted prompt is accepted and gets a turn id.                                                       |
| `prompt_queued`          | `turnId`                                               | An accepted prompt waits in the queue behind another turn.                                               |
| `turn_started`           | `turnId`                                               | The agent starts processing the prompt.                                                                  |
| `turn_blocked`           | `turnId`, `kind`: `question` \| `permission` \| `auth` | The started turn waits for the user.                                                                     |
| `turn_resumed`           | `turnId`                                               | The blocked turn continues.                                                                              |
| `turn_completed`         | `turnId`, `outcome`: `done` \| `error` \| `cancelled`  | The turn ends, exactly once per `turnId`.                                                                |
| `released_session`       | —                                                      | Released-claim modal is shown (`purchase_claim_released`).                                               |
| `session_taken_over`     | —                                                      | Another instance took over: status `superseded` or a `session_superseded` gate with reason `taken_over`. |
| `hours_paywall`          | `reason`: `rate_limited` \| `paywall`                  | Hours paywall is shown.                                                                                  |
| `session_expired`        | —                                                      | A session expiry gate or expired status rejects the request.                                             |
| `waiting_room_required`  | —                                                      | The waiting-room-required gate rejects the request.                                                      |
| `session_model_mismatch` | —                                                      | The session model mismatch gate rejects the request.                                                     |
| `session_superseded`     | `reason`: `refunded_start` \| `session_closed`         | A non-takeover `session_superseded` gate rejects the request.                                            |
| `waiting_room_queued`    | —                                                      | The transient waiting-room-queued gate rejects the request.                                              |
| `admission_timeout`      | —                                                      | The admission request timed out.                                                                         |
| `admission_server_error` | —                                                      | The admission request failed with a server (5xx) error.                                                  |
| `admission_refused`      | —                                                      | The admission request was refused (4xx).                                                                 |
| `admission_failed`       | —                                                      | The admission request failed for another ordinary reason.                                                |
| `admission_error`        | `code`                                                 | Fallback for an uncatalogued status or gate code; `code` is raw.                                         |
| `admission_dismissed`    | —                                                      | The admission modal is dismissed or resolved.                                                            |
| `purchase_in_use`        | —                                                      | The "Your paid session is in use elsewhere" takeover prompt is shown (`takeover_prompt` status).         |

`session_ended.reason` is one of `status_ended`, `status_none`,
`status_other`, `session_released`, `session_switched`, or `unmount`. For
`status_other` the raw Freebuff status is in `status`; status-derived reasons
may also carry it.

`released_session` is only the released-claim modal. A known takeover emits
`session_taken_over` instead: session status `superseded` (another CLI rotated
our instance id) or a `409 session_superseded` gate classified as `taken_over`.
A live takeover that arrives as `410 session_expired` has no takeover marker in
the current server response, so it stays `session_expired`; core does not guess.

`admission_dismissed` clears the active admission blocker when the modal or
admission prompt goes away, so the session returns to `idle` (or `working` if
turns are open) and a later blocker can be reported. It is ignored when no
admission blocker is active. When the status changes within the same blocker
type but its payload differs (for example `hours_paywall` reason `rate_limited`
to `paywall`, or a new `admission_error` `code`), core emits `admission_dismissed`
and then the new blocker event, so the stream never keeps a stale `reason` or
`code`.

`state_changed` is not a fact. Its payload is `state`. Besides `idle` and
`working`, a blocked state names its cause: `blocked_question`,
`blocked_permission`, `blocked_auth`, and `blocked_<blocker>` for each
admission blocker type (`blocked_released_session`,
`blocked_session_taken_over`, `blocked_hours_paywall`, `blocked_session_expired`,
`blocked_waiting_room_required`, `blocked_session_model_mismatch`,
`blocked_session_superseded`, `blocked_waiting_room_queued`,
`blocked_admission_timeout`, `blocked_admission_server_error`,
`blocked_admission_refused`, `blocked_admission_failed`,
`blocked_admission_error`, `blocked_purchase_in_use`).

## Reducer and projection

`cli/src/lifecycle/v2.ts` exports the pure reducer
(`applyLifecycleV2Event`, `reduceLifecycleV2`) and `lifecycleV2Snapshot`.
`cli/src/lifecycle/v2-authority.ts` is the single writer for one session: it
assigns `seq`/`ts`, checks incremental invariants, ignores duplicate publishes
by event identity, appends at most one `state_changed` right after a changing
fact, and requires a non-empty `sessionId` at construction.
`subscribeWithSnapshot(listener)` is the atomic late-subscriber path: it
registers the listener and returns the snapshot in one synchronous call, and
the listener receives only events after `snapshot.seq`. On `session_ended` it
first completes every open or queued turn as `cancelled`, then emits
`session_ended` as the final event. It is idempotent, allows only one active
admission blocker at a time (blockers before `session_ready` are ignored), and
ignores a second `session_started` so a transport reconnect never restarts the
stream.

Rules:

1. Before `session_ready` the derived state is `null`; no `state_changed` is
   emitted yet.
2. Precedence: a blocked state from an active admission blocker, then a
   blocked state from a blocked turn, then `working`, then `idle`.
3. Blocked causes: an active admission blocker produces `blocked_<blocker>`
   (for example `blocked_released_session`), which takes precedence over a
   blocked turn. Without an admission blocker, at least one blocked turn
   (`turn_blocked` not yet resumed or completed) produces `blocked_<kind>` from
   the first blocked turn in block order. The projection tracks blocked turns
   with their kinds: when two turns are blocked, resuming the first keeps a
   blocked state from the next blocked turn's kind until every blocked turn
   resumes or completes.
4. `working`: at least one accepted turn is open (`prompt_accepted` not yet
   completed), or a prompt is queued.
5. `idle`: otherwise, after `session_ready`.
6. An admission blocker clears on `admission_dismissed` or on the next
   non-blocker fact (`prompt_accepted`, `prompt_queued`, `turn_started`,
   `turn_resumed`, `session_ready`). No blocker-specific "cleared" event
   exists.
7. `session_ended` is terminal and emits no `state_changed` after it; the
   snapshot after session end reports `idle`.

Whenever a fact changes the derived state, the core authority emits one
`state_changed` with the new state immediately after that fact, on the same
stream and with the next `seq`. No other `state_changed` is emitted.

## Ordering and exactly-once rules

1. `seq` starts at 1 and increases by exactly 1; consumers order by `seq`, not
   `ts`.
2. `session_started` is event 1 and appears exactly once; `session_ended` is
   last; no event follows it.
3. `session_ready` precedes the first `prompt_accepted`.
4. For one `turnId`: `prompt_accepted` once, then `turn_started` once, then
   zero or more `turn_blocked` / `turn_resumed` pairs, then `turn_completed`
   once. `prompt_queued` can appear once after `prompt_accepted` and before
   `turn_started`; a duplicate `prompt_queued` for the same turn is invalid.
   A turn that was accepted (and optionally queued) but never started can only
   complete as `cancelled` — this is how a queued prompt withdrawn before
   execution is represented. `done` and `error` still require `turn_started`.
5. `turn_completed` appears exactly once per accepted `turnId`.
6. A blocked turn cannot complete with `done`; it must complete with `error`
   or `cancelled` if it ends while blocked.
7. `state_changed` matches the reducer projection at that point.

A successful run that finishes while a question block is still open emits
`turn_resumed` and then `turn_completed(done)`, so a stale block does not
change a successful outcome to `error`. The full validator rejects
`admission_dismissed` unless an admission blocker is active.

The CLI mints `turnId` at prompt acceptance (queue entry, or send entry for a
direct send) through `lifecycle/turn-id.ts`. It is a dedicated id, separate
from `aiMessageId` and `runOwnerId`, and requeue preserves it.

`validateLifecycleV2Stream(events)` checks all of the rules above and returns
`{ ok, errors }`.

### Released-session modal after a status end

The poll reports a session end only as status `ended` or `none`, so its stream
ends with `session_ended` and reason `status_ended` or `status_none` (with
`status` carrying the raw value). If the next admission then returns
`purchase_claim_released`, the CLI opens a fresh v2 stream for the same
`sessionId` (a new seq-1 stream, like a rejoin in the same chat), emits
`released_session` and `state_changed blocked_released_session` while the modal
is shown, and ends that stream with `session_ended` and reason
`session_released` when the modal is dismissed, retried, or replaced by a new
session. The stream stays open while the modal is shown, so a reconnect
snapshot reports `blocked_released_session`. This matches the `release` golden
sequence. Any other non-active status uses `status_other` with the raw
`status`.

## Snapshot and late subscribers

A late or reconnecting subscriber receives:

```json
{
  "type": "lifecycle_snapshot",
  "schema_version": 2,
  "seq": 12,
  "sessionId": "s-1",
  "state": "idle",
  "model": "m-9a7e098cc1"
}
```

`seq` is the last sequence number included in the projection. The subscriber
resumes from `seq + 1` and ignores any event already covered. A snapshot is
built with `lifecycleV2Snapshot(projection, seq)` and delivered atomically with
the subscription through `authority.subscribeWithSnapshot(listener)`.

`model` is optional: it is present when the `session_started` fact carried a
model, and omitted otherwise. It is the model known at session start, so a
late or reconnecting subscriber can restore the launch model even though
`session_started` is covered by the snapshot and hello carries no model.

## Compatibility and rollout

- **Default with a socket:** when `FREEBUFF_LIFECYCLE_SOCKET` is set, the CLI
  uses the v2 socket transport. Each connection writes `lifecycle_hello` with
  `version: 1` and `supported_versions: [1, 2]` (plus `context`, `pid`,
  `cwd`), then `lifecycle_snapshot`, then v2 events from `snapshot.seq + 1`. A
  reconnect repeats hello and a fresh snapshot. The v1 socket sink is disabled
  for that process, so the socket carries only the v2 stream.
- **Explicit v1 opt-out:** set `FREEBUFF_LIFECYCLE_V2=0` to keep the legacy v1
  NDJSON socket transport and its `lifecycle_hello` (`version: 1`, without
  `supported_versions`). `FREEBUFF_LIFECYCLE_V2=1` is still accepted and
  selects v2.
- **No socket:** without `FREEBUFF_LIFECYCLE_SOCKET`, no lifecycle socket
  transport is opened; an `FREEBUFF_LIFECYCLE_FD` sink remains v1.
- **Consumer compatibility:** a consumer of the lifecycle socket must
  understand v2 before it is used with a default launch. A v1-only consumer
  must be upgraded, or the CLI launched with `FREEBUFF_LIFECYCLE_V2=0`.
- Model changes are v1-only metadata re-reports. They are not carried over the
  v2 stream: `session_started` records the model known at session start
  and the snapshot repeats that optional `model` for late or reconnecting
  subscribers; a later model switch does not emit another v2 fact or change
  the snapshot model.
- Turn-blocker coverage is partial: only `question` is emitted today (from the
  ask-user bridge). The CLI has no truthful permission/tool-approval or
  login/auth prompt surface during a started turn, so `permission` and `auth`
  stay valid contract enum values and the emit-point helpers accept them, but
  core does not emit them yet.
- Consumers accept v1 (old core) and v2, ignore unknown event types, and only
  enable turn and granular handling on v2. A v2 consumer must accept every
  `blocked_<cause>` state value; herdr-facing adapters map the `blocked_`
  prefix to their own coarse blocked state.
- Fine-grained blocker event types replace the old `session_expired_error` and
  generic `admission_error` usage. Revision 6 adds `session_taken_over` and
  `blocked_session_taken_over`. Deploy the v2 consumer update that understands
  the new blocker events and states before enabling this contract version.
- Adapters map facts to their own model; they never reconstruct turn events
  from `state_changed`.

## Golden fixtures

`cli/src/lifecycle/fixtures/lifecycle-v2.golden.json` is the versioned fixture
file (`schema_version: 2`, `fixture_revision: 7`, `checksum: "sha256:..."`).
It contains these sequences with full v2 events, `expected_final_state` and
`final_snapshot` (including the optional `model` in
`cancellation_while_blocked`, whose `session_started` carries one):

- `queueing`
- `paywall`
- `modal_block`
- `release`
- `taken_over`
- `retry`
- `admission_dismiss`
- `cancellation`
- `cancellation_while_blocked`
- `queued_cancel`
- `session_end`

The checksum is SHA-256 over the compact JSON of the fixture object without
the `checksum` field, keeping the file's key order (`schema_version`,
`fixture_revision`, `invariants`, `state_precedence`, `sequences`). A plugin
repo copies this file into its tests and fails when the copied
`schema_version` or checksum does not match its expected contract version.
