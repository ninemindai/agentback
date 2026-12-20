# Proposal PU-2a: MCP Events push and poll delivery

**Status:** **Design only. Nothing built.** Filed 2026-12-19. Parent:
[PU-2](mcp-spec-2026-12.md) §3.3. Spec facts come from
[the December 2026 survey](mcp-spec-survey-2026-12.md) §2.2 (SEP-3415 at
`4f01812`). SDK facts were read from `@modelcontextprotocol/server@2.6.0`'s
`dist/ext/events/index.d.mts` on the same day.

**Recommendation:** build **push** (`events/stream`) first, without replay, on
our own `@event` registry. Build **poll** only when a named client needs it.
Do not adopt the SDK's `EventsExtension` yet; §5 gives the condition that
changes this.

---

## 1. Why push

Webhook delivery needs a public `https` callback and a per-user principal. A
local coding agent on stdio has neither. So today `@event` cannot reach most
of this framework's own audience. Push delivery needs only the connection the
client already has.

SEP-3415 says no delivery mode is mandatory. Each event type lists the modes
it supports in `delivery`.

## 2. What push is on the wire

`events/stream` is one long-lived request for one subscription.

```
client → events/stream {name, arguments, cursor, maxAgeMs?, heartbeatMs?}
server → notifications/events/active    {cursor, truncated, heartbeatMs}
server → notifications/events/event     {eventId, name, timestamp, data, cursor?}
server → notifications/events/heartbeat {cursor}
server → notifications/events/error     (recoverable; the stream stays open)
server → notifications/events/terminated {error}   (the subscription ended)
```

Every notification carries the request id in
`_meta["io.modelcontextprotocol/subscriptionId"]`. The server MUST send
heartbeats. The stream ends when the client cancels the request, the server
terminates the subscription, or the connection closes. There is no
subscription record: the open request is the subscription.

## 3. Design

### 3.1 One registry, one emit, a second fan-out

`@event` and `MCPBindings.EVENTS.emit` do not change. `emit` already does
this for each matching webhook subscription: validate `data`, run the event
method as the filter, re-run `@authorize` voters and `EVENT_ACCESS_CHECK`,
then hand the occurrence to delivery. Push adds a second set of subscribers
that goes through the same steps.

```
emit(name, data)
  ├─ webhook subscriptions (SubscriptionStore)  → EVENT_DELIVERY (queue, HTTP)
  └─ live streams (StreamRegistry, this process) → notification on the request
```

- **`StreamRegistry`** is a new app-level binding, bound by `MCPComponent`.
  It holds `{name, args, principal, profile, send, signal}` per open stream.
  It is in memory by nature: a stream belongs to the process that holds the
  socket.
- **The handler** for `events/stream` validates `arguments` against `input`,
  applies scope and `@authorize` as `events/subscribe` does, sends `active`
  with `cursor: null`, registers the stream, and returns only when the
  request's signal aborts. It removes the stream in a `finally`.
- **Revocation** is the same check as webhook mode. A `false` sends
  `terminated` with Forbidden and ends the request.
- **Cancellation** uses `CoreBindings.ABORT_SIGNAL`, which
  `requestContextFor` already binds from the SDK's request signal.
  `app.stop()` ends every stream with `terminated`.

### 3.2 Principal

Webhook mode requires a per-user principal because the subscription outlives
the request and the identity tuple must not be guessable. A stream does not
outlive its request, and the SEP requires a principal only for
`events/subscribe` and `events/unsubscribe`. So push accepts every caller the
event's `scope` and `@authorize` accept, including `localPrincipal` on stdio
and an anonymous caller of an event with no `scope`. The per-emit voter
re-check still runs against the profile captured when the stream opened.

### 3.3 Multi-instance

An emit on instance A does not reach a stream held by instance B. Two
options:

1. **Document it** and require the app to emit on every instance (for example
   from an `@agentback/messaging` `EventBus` subscriber). The app owns the
   fan-out.
2. **Bridge inside the framework**: `emit` publishes to an `EventBus` topic
   when one is bound, and each instance's `StreamRegistry` subscribes.

Take option 2, and only when an `EventBus` is bound. With none bound the
behaviour is option 1 and the guide says so. This matches how
`SUBSCRIPTION_STORE` works: in-memory by default, shared when the app binds
one.

### 3.4 Transports

| Connection                                | Push works?   | Why                                                        |
| ----------------------------------------- | ------------- | ---------------------------------------------------------- |
| 2026-07-28 over HTTP (`createMcpHandler`) | Yes           | The response to `events/stream` is an SSE stream held open |
| 2026-07-28 over stdio (`serveStdio`)      | Yes           | Notifications tied to an open request need no event bus    |
| 2025 session or stdio                     | No            | The extension is not defined before 2026-07-28             |
| Through `@agentback/mcp-host`             | No, first cut | The gateway does not relay `events/*`                      |

The SEP says server SDKs MUST exempt `events/stream` from a general cap on
concurrent requests. Two of our own limits need the same care:

- **The rate limiter** debits the request once when it opens. It must not
  hold a slot for the stream's life.
- **A stream cap.** Add `events.maxStreams` (server-wide) and
  `events.maxStreamsPerPrincipal`. Past either, answer ResourceExhausted
  (`-32025`). An unbounded number of held sockets is the same risk that
  `rest.resumable.maxLiveStreams` covers for SSE routes.

### 3.5 Heartbeats and backpressure

- The server sends `heartbeat` every `heartbeatMs` (default 30 s, clamped to
  5 s – 5 min). The client's suggestion is granted inside the clamp, the same
  way a TTL is.
- A slow reader must not grow memory without bound. Each stream gets a small
  bounded queue (default 256 occurrences). When it overflows, the server
  sends `error` once with a "dropped" reason and discards until the queue
  drains. With no replay, that is the honest signal.

### 3.6 `delivery` on the descriptor

Today every event lists `delivery: ["webhook"]`. With push built, an event
lists `["push", "webhook"]` when delivery is installed and `["push"]` when it
is not. `@event(name, {delivery?})` can narrow the list. An app-level event
is required for both modes, as today.

## 4. Poll, later

`events/poll` is stateless on the wire but needs a per-event-type log with
cursors on the server: `{events[], cursor, truncated, hasMore, nextPollMs}`.
That log is also what `cursor`, `maxAgeMs`, `truncated` and the `gap`
envelope need in the other two modes. So poll and replay are one piece of
work:

- an `EventLog` port: `append(name, occurrence) → cursor`,
  `read(name, cursor, {maxAgeMs, maxEvents})`;
- an in-memory ring per event type as the reference;
- a Redis Streams adapter, following `actors-redis`'s journal.

The per-subscriber filter and the voter re-check run at read time, so the log
stores unfiltered occurrences. That makes retention a data-handling decision
for the app, which is one more reason to wait for a real need.

## 5. Our registry or the SDK's `EventsExtension`

SDK 2.6.0 ships `EventsExtension` (experimental). It serves all three modes.

|                   | Ours                                                                       | SDK `EventsExtension`                                  |
| ----------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| Modes             | webhook                                                                    | poll, push, webhook                                    |
| Eras              | 2025 and 2026 (`sketch` and `sep`)                                         | 2026-07-28 only; 2025 answers `-32601`                 |
| Capability        | top-level and `extensions`                                                 | `extensions` only                                      |
| Event filter      | the `@event` method, DI-injected, `=== true`                               | a `check` function, or `emitOnly` plus `emit()`        |
| Access control    | `scope`, `@authorize` at subscribe and at every emit, `EVENT_ACCESS_CHECK` | `getPrincipal`; no per-emit re-check hook              |
| Webhook transport | `createPinnedTransport` (IP pinned at connect)                             | a `WebhookSender` the host supplies                    |
| Retries           | `@agentback/messaging` jobs                                                | in process, or a `webhookRetryQueue` the host supplies |
| Replay            | none                                                                       | `emitBuffer`                                           |

Adopting it today would drop ChatGPT's wire shape, the per-emit voter
re-check and DI in the filter. Those are the three things an app picks this
framework's Events for.

**Switch condition.** Revisit when all three hold: the SDK extension is no
longer marked experimental; it exposes a hook that can deny a delivery per
subscriber at emit time; and the `sketch` profile is gone (see `TODOS.md`).
At that point `@event` becomes a thin registration layer over the SDK
extension, and `mcp-events` keeps the pinned transport as its
`WebhookSender`.

**What we take now.** The interop test against the SDK's
`EventsClientExtension` stays the contract for `sep`. Push must pass the same
client's `stream()` before it ships.

## 6. Tests the build must have

- Push over the stateless HTTP mount and over stdio, driven by the SDK's
  `EventsClientExtension`.
- A filter that returns non-`true` delivers nothing to the stream.
- A voter that turns `false` between two emits ends the stream with
  `terminated`.
- Client cancel and `app.stop()` both remove the stream from the registry.
- The stream cap answers ResourceExhausted.
- A reader that never reads does not grow the queue past its bound.
- A 2025 connection gets Unsupported for `events/stream`.

## 7. Open questions

1. Does any shipping client use push against a server it does not own? The
   SEP's client matrix lists OpenCode and Docker Agent. Check one before
   building.
2. Should an anonymous caller be allowed to open a stream on a `scope`-less
   event over HTTP? §3.2 says yes, bounded by the stream cap. A stricter
   default is `events.allowAnonymousStreams: false`.
3. Cost: medium. About one new module in `packages/mcp/src/events/`, one
   handler, and the tests above. No new dependency.
