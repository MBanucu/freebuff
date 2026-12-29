# Lifecycle Events

## Motivation

Freebuff CLI runs sessions made of prompts and turns. External tools want to
follow that lifecycle: a terminal session manager, a status bar, an editor, a
supervisor dashboard, or a test harness. They need to know when a session is
ready, when a turn starts, when it is blocked on the user, and when it is done.

Wiring any one consumer into the agent control flow puts that consumer on the
critical path of every session. It also makes core code depend on one
consumer's assumptions. This contract avoids that: the CLI exposes a small,
consumer-neutral lifecycle event stream at one isolated boundary. Core code does
not know who consumes events. Consumers subscribe to the stream or read its
NDJSON form, and each consumer adapts the stream to its own needs.

The v2 contract — one ordered stream of domain facts, a pure state reducer,
and snapshots for late subscribers — is frozen in
[`docs/lifecycle-events-v2.md`](./lifecycle-events-v2.md). The v1 sections
below stay valid until the v2 emit points land.

The slim interface has three parts, all consumer-agnostic:

- the contract and its types: this document and
  `cli/src/lifecycle/events.ts`;
- an emitter with store-derived wiring
  (`cli/src/lifecycle/emitter.ts`, `cli/src/lifecycle/wire.ts`);
- an external transport (below) that streams events to any consumer
  process. Consumer-specific adapters live outside this repository, in
  the consumer.

Event names and payload fields are stable and must not change without
updating this document.

## Event envelope

Every event is one JSON object with these common fields:

| Field  | Type   | Meaning                                                 |
| ------ | ------ | ------------------------------------------------------- |
| `type` | string | Discriminator naming the event. One of the types below. |
| `seq`  | number | Monotonic sequence number, starting at 1.               |
| `ts`   | number | Timestamp in milliseconds since the Unix epoch.         |

In TypeScript, every event is a member of the `LifecycleEvent` discriminated
union exported by `cli/src/lifecycle/events.ts`.

## Event types

### `session_started`

Payload:

- `sessionId`: string — the conversation id, stable across process restarts
  (the id `--continue` accepts), not a per-launch runtime UUID
- `cwd`: string
- `model`: optional string — the selected model identifier at session start
  (catalog key, compiled model id, or display name). Consumers may use it as
  opaque launch metadata and must validate it before running anything.

Fires once when a CLI session begins. `cwd` is the working directory of the
session. It is the first event of a session. If the selected model changes
during a session, the CLI re-emits `session_started` with the same
`sessionId` and the new `model` so consumers can refresh launch metadata.

### `session_ready`

Payload:

- `sessionId`: string

Fires once when the session is initialized and can accept prompts. It is
distinct from `turn_completed`: startup never reads as a finished turn.

### `session_ended`

Payload:

- `sessionId`: string
- `reason`: optional string

Fires once when the session ends, for example because the user exited, the
process stopped, or a fatal error occurred. It is the last event of a session.

### `prompt_accepted`

Payload:

- `turnId`: string

Fires when the CLI accepts a submitted prompt and assigns it a turn id. A turn
id identifies one prompt and all events about it.

### `turn_started`

Payload:

- `turnId`: string

Fires when the turn begins work, that is, when the agent starts processing the
prompt.

### `turn_blocked`

Payload:

- `turnId`: string
- `kind`: `"question"` | `"permission"` | `"auth"`

Fires when the turn stops and waits for the user, for example to answer a
question, approve a permission request, or complete authentication.

### `turn_resumed`

Payload:

- `turnId`: string

Fires when a blocked turn continues after the block is cleared.

### `turn_completed`

Payload:

- `turnId`: string
- `outcome`: `"done"` | `"error"` | `"cancelled"`

Fires exactly once for each turn when the turn ends. `done` means the turn
finished normally, `error` means it failed, and `cancelled` means it was
stopped before it finished.

### `state_changed`

Payload:

- `state`: `"idle"` | `"working"` | `"blocked"`

Fires when the coarse state of the session changes. It is a summary for
display, not a replacement for turn events. `idle` means no turn is active,
`working` means a turn is running, and `blocked` means a turn waits for the
user.

## Ordering and sequence rules

1. `seq` starts at 1 and increases by 1 for each event the emitter produces.
   It never decreases and is never reused within a process.
2. `ts` is a millisecond timestamp. Two events can have the same `ts`, so
   consumers order events by `seq`, not by `ts`.
3. `session_started` precedes `session_ready`.
4. `session_ready` precedes the first `prompt_accepted`.
5. For one `turnId`, events occur in this order:
   `prompt_accepted`, `turn_started`, then zero or more
   `turn_blocked` / `turn_resumed` pairs, then `turn_completed`.
   A `turn_blocked` event is followed by `turn_resumed` before the turn
   completes unless the turn is cancelled or errors while blocked.
6. `turn_completed` appears exactly once for each `turnId`.
7. `session_ended` is the last event. No event follows it.

## No-subscriber no-op guarantee

With no in-process subscriber and no sink configured, emission is a strict
no-op. It does not do I/O, it does not start timers, it does not register
listeners, it does not allocate an event object, and it does not advance the
sequence number. On each call site the emitter checks only whether any
consumer exists (a cheap boolean or empty-list check).

A user who does not consume lifecycle events therefore pays nothing: no extra
work, no extra files, no extra timers, and no new failure path in a normal CLI
session. A failing subscriber or sink must not break a session either; the
emitter isolates consumer errors from core behavior.

## How to subscribe

### In-process

A consumer imports the emitter and subscribes a listener. The subscription
returns an unsubscribe function:

```ts
import { subscribe } from './lifecycle/emitter'

const unsubscribe = subscribe((event) => {
  // event is a typed LifecycleEvent
  if (event.type === 'turn_completed') {
    // ...
  }
})

// Later, stop receiving events.
unsubscribe()
```

Listeners receive events in sequence order as they are produced. Removing the
last listener returns the emitter to the no-subscriber no-op state.

### NDJSON sink

A consumer that runs in another process can configure an NDJSON sink. When a
sink is configured, the emitter writes each event as one UTF-8 JSON object on
one line, terminated by a newline (`\n`). There is no array wrapper, no
pretty-printing, and no other text in the stream. `serializeLifecycleEvent` in
`cli/src/lifecycle/events.ts` produces exactly one line for one event:

```ts
serializeLifecycleEvent(event) // '{"seq":1,"ts":...,"type":"session_started",...}\n'
```

A reader can parse each line with `JSON.parse` and check it with
`isLifecycleEvent` before use. An incomplete final line (no trailing newline)
means the process ended while writing; the reader can ignore it. Sinks are
disabled by default. Once the sink is removed or unconfigured and no in-process
listener remains, emission returns to a strict no-op.

### Socket transport for external consumers

An external consumer (for example a plugin or supervisor process) receives
the stream over a Unix socket. When the environment variable
`FREEBUFF_LIFECYCLE_SOCKET` names a Unix socket path, the CLI uses the
lifecycle v2 stream from [`docs/lifecycle-events-v2.md`](./lifecycle-events-v2.md)
by default. Set `FREEBUFF_LIFECYCLE_V2=0` to keep the v1 stream described in
this section. With v1 selected, the emitter connects
to the socket and streams NDJSON: one JSON object per line. The first line is a
handshake, exactly of this form:

```json
{
  "type": "lifecycle_hello",
  "version": 1,
  "context": { "paneId": "<pane id>" },
  "pid": 1234,
  "cwd": "/repo"
}
```

`context.paneId` comes from `FREEBUFF_LIFECYCLE_PANE_ID` when that variable
is set and is omitted otherwise (`"context":{}`). The context is generic:
it carries opaque routing hints from whoever launched the CLI, and no
consumer name ever appears in it. `pid` is the CLI process id and `cwd`
its working directory at connect time. Every following line is one
lifecycle event as defined above, in `seq` order. A consumer must ignore
lines whose `type` it does not know, so the handshake and future event
types stay forward-compatible.

Transport guarantees:

- With `FREEBUFF_LIFECYCLE_SOCKET` absent, there is no socket, no timer,
  and no I/O: the no-subscriber no-op guarantee above applies unchanged.
- The connection is opened lazily on the first event. Events emitted
  before the connection completes are buffered and delivered in order
  after the handshake. The buffer is bounded (256 lines); beyond that,
  new lines drop rather than block the CLI.
- A failed connect or a dropped consumer is retried with capped
  exponential backoff (50 ms to 5 s) while events are pending, so a
  restarted consumer receives the buffered events after a fresh handshake.
  Writes never block or throw into the CLI.
- `session_ended` is flushed best-effort before that connection is ended,
  so a consumer that stays connected sees the final event and then EOF.
  Events emitted after it (for example the next chat session after a
  reset) open a new connection with a new handshake.

`FREEBUFF_LIFECYCLE_FD` (a numeric file descriptor) remains available as
a plain NDJSON sink without the handshake, for a parent process that
already owns the stream. The socket transport takes precedence when both
are set.

## Example event stream

Below is one event stream for one prompt. It shows a turn that blocks on a
permission prompt and then completes. Each line is one NDJSON event; the
example is split into lines for reading.

```
{"seq":1,"ts":1766300000000,"type":"session_started","sessionId":"s-1","cwd":"/repo"}
{"seq":2,"ts":1766300000100,"type":"session_ready","sessionId":"s-1"}
{"seq":3,"ts":1766300000101,"type":"state_changed","state":"idle"}
{"seq":4,"ts":1766300005000,"type":"prompt_accepted","turnId":"t-1"}
{"seq":5,"ts":1766300005010,"type":"state_changed","state":"working"}
{"seq":6,"ts":1766300005020,"type":"turn_started","turnId":"t-1"}
{"seq":7,"ts":1766300009000,"type":"turn_blocked","turnId":"t-1","kind":"permission"}
{"seq":8,"ts":1766300009001,"type":"state_changed","state":"blocked"}
{"seq":9,"ts":1766300014000,"type":"turn_resumed","turnId":"t-1"}
{"seq":10,"ts":1766300014001,"type":"state_changed","state":"working"}
{"seq":11,"ts":1766300020000,"type":"turn_completed","turnId":"t-1","outcome":"done"}
{"seq":12,"ts":1766300020010,"type":"state_changed","state":"idle"}
{"seq":13,"ts":1766300030000,"type":"session_ended","sessionId":"s-1","reason":"user_exit"}
```

## Decision: store-derived events versus transition-point emits

There are two ways to produce these events:

- **Transition-point emits:** add an explicit emit call at each point in core
  code where state changes. This gives exact semantics, but it puts lifecycle
  calls across many core files, grows the diff in the control flow, and makes
  core code care about event timing. It is the shape the prototype is meant to
  avoid.
- **Store-derived events:** keep core code unchanged, observe the store state
  that core already updates, and derive events by comparing observable state
  across observations. This stays fully outside core control flow and keeps
  the prototype small and easy to review.

**Decision:** the prototype derives events from observable store state. It does
not add transition-point emits to core code.

**Superseded by v2:** the v2 contract replaces store-derived state with one
ordered spine of domain facts and a reducer projection; see
[`docs/lifecycle-events-v2.md`](./lifecycle-events-v2.md).

### Gaps this accepts

- A submitted prompt that has not started working yet can read as `idle`.
  Between prompt submission and the first observable working state, derived
  events can report `idle` (or delay `turn_started`). Consumers must treat
  `idle` as a coarse display state, not as proof that no prompt is queued.
- Rapid or transient transitions can be coalesced or missed between
  observations. A state that exists for less than one observation interval can
  produce no separate event. A short working period can be seen as idle, or
  its `turn_blocked` can be derived late.

These are acceptable because the stream is an observability aid and the
prototype pays no core-coupling cost to get it.

### Gaps this must not accept

- **`session_ready` must stay distinct from `turn_completed`.** Startup must
  never read as a finished turn. A session that has started but has no turn
  yet emits `session_started` and `session_ready`, and no `turn_completed`.
  A `turn_completed` requires a real `turnId` that was previously
  accepted and started.
- **Turn completion must be reported exactly once.** For each `turnId`, the
  derived stream must contain exactly one `turn_completed`, with exactly one
  outcome, and must not repeat it or omit it when the turn finishes. A
  completed turn must not be re-reported on later observations, and a turn
  must not complete more than once.

The ordering and sequence rules above also remain mandatory. If store-derived
events cannot meet a rule that must not be accepted, the prototype must reject
the derivation rather than weaken the contract. In that case the smallest
fix is a minimal, consumer-neutral emit at the missing transition point in the
isolated lifecycle boundary, not a consumer-specific hook in core code.
