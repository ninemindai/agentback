# TODOS

## Examples

### ~~Session caching of introspection builders~~ — CLOSED, measured, not worth it

**Decision (2026-08-02): do not build.** The TODO's own gate was "don't build
until a perf problem is measured." Measured, at three scales (synthetic app,
warm, 10–30 iterations):

| tools | routes | `buildModel` | `buildSchemaInventory` | `buildOkfBundle` |
| ----- | ------ | ------------ | ---------------------- | ---------------- |
| 25    | 10     | 0.07 ms      | 0.08 ms                | 0.26 ms          |
| 100   | 40     | 0.15 ms      | 0.22 ms                | 1.00 ms          |
| 250   | 100    | 0.24 ms      | 0.50 ms                | 3.88 ms          |

There is no perf problem to solve. For scale: `buildServer()` costs 6.04 ms at
100 tools and is paid on **every request** under stateless serving; these
builders cost less and are paid only when an agent explicitly calls
`inventory` / `get` / `get_okf_bundle`, which is a discovery action, not a hot
path.

Caching would trade invalidation correctness — which the original entry
correctly identified as the only real complexity — for under 4 ms on an
infrequent call. That is a bad trade, and a cache that goes stale when a
binding changes would make the introspection surface _lie_ about the app,
which is worse than being slow.

**Revisit if** `buildOkfBundle` exceeds ~50 ms on a real app (roughly 3000+
tools at the measured slope), or if a caller is shown to poll it in a loop.
Reopen with the measurement attached.

### ~~Validate 2026 transport headers before debiting the rate limiter~~ — CLOSED, spec verified, shipped

**Decision (2026-08-03): spec claim confirmed; fixed by ordering, not by
re-keying.** Both this entry and the Origin one below rested on unverified
readings of the `2026-07-28` spec. Both were checked against the published text
before any code changed.

**Verified.** [Streamable HTTP § Standard Request
Headers](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http):
`Mcp-Method` is required for all requests, `Mcp-Name` for `tools/call` /
`resources/read` / `prompts/get`, and "These headers are **REQUIRED** for
compliance." § Server Validation: servers that process the body **MUST** reject
a header/body disagreement with `400` + `-32020` (`HeaderMismatch`), and the
failure conditions explicitly include a _missing_ required header.

The two open questions are answered from the SDK source
(`@modelcontextprotocol/server@2.0.0`, `src-CX2iR2pK.mjs`), which implements a
named 9-rung inbound ladder:

- **Which era?** Modern only — `validateStandardRequestHeaders` is documented
  "Never enforced on legacy traffic".
- **Before or after our limiter?** After. `standard-header-validation` is rung 7
  and runs inside `statelessHandler.fetch()`, which both hosts call _after_
  `rateLimiter.check()`.

**One correction to this entry's own reasoning.** The limiter runs _after_ auth,
so with the default `strategyAuth.required: true` an unauthenticated flood is
401'd and never reaches it. The shared `anon` bucket only exists when anonymous
calls are allowed — and there it is already exhaustible by _well-formed_
requests, so malformed ones are not a privileged vector. This was a
quota-correctness bug, not a distinct DoS hole. What made it worth fixing is
**amplification**: `tallyToolCalls` counts every array element, and a batch
carrying modern elements is refused at rung 2, so one POST debited N points for
zero executed tools.

**Not done as suggested:** keying the debit off `Mcp-Method`/`Mcp-Name` would
contradict the spec's own note that intermediaries rate-limiting on mirrored
headers "SHOULD verify that the `MCP-Protocol-Version` header indicates a
version that requires header–body validation … rather than trusting unvalidated
header values." Ordering was the right fix.

**Shipped:** `rejectedBeforeDispatch` (`tool-rate-limit.ts`) delegates to the
SDK's exported `classifyInboundRequest` and decides _whether to debit_ only — it
never answers, so the SDK stays the sole owner of the wire format. Wired on both
hosts. Covers shape, era classification (both `-32020` cross-check cells) and
envelope rungs; a _missing_ standard header is validated a rung later by an
un-exported SDK function and is deliberately not mirrored — pinned by a test
that fails if a future SDK moves that check earlier.

### ~~Tighten `Origin` matching, and decouple it from `rest.cors`~~ — CLOSED, shipped

**Decision (2026-08-03): diverge from the SDK's flat hostname comparison —
precision follows the source.** The open question this entry recorded was
"whether to diverge from the SDK's comparison semantics". Answer: yes, but
selectively. Rather than one rule for everything, each entry is matched at the
precision it was _declared_ at:

| declared as               | matched                              |
| ------------------------- | ------------------------------------ |
| a CORS origin string      | exact `scheme://host[:port]`         |
| a CORS RegExp             | by testing the pattern               |
| explicit `allowedOrigins` | by hostname (unchanged)              |
| localhost defaults        | by hostname (dev servers move ports) |

**(a) resolved.** `cors: {origin: 'https://app.example.com'}` no longer admits
`http://app.example.com` or `:8443`. Explicit `allowedOrigins` deliberately
KEEPS hostname matching: those are its shipped, documented semantics and
narrowing them would 403 callers who already set the option. The fix lands
exactly where the widening was introduced (the derivation) and nowhere else.

**The bigger win was the case this entry buried at the bottom.** A RegExp
`cors.origin` used to collapse to `'any'` — a _restrictive_ config got LESS
protection than a wildcard, the least defensible of the three cases. Both Codex
passes flagged it independently. Regexes are pure, so they are now evaluated per
request. A **callback** origin still answers `'any'`: `CustomOrigin` is
`(origin, callback) => void`, asynchronous and free to have side effects, so a
transport guard cannot invoke it per request.

**(b) resolved as: keep deriving.** The concern was that CORS governs whether a
browser may _read_ a response while Origin validation governs whether the
request is _accepted_. True, but the precision fix dissolves most of it — the
derived policy now says exactly what CORS said rather than a widened version,
and `allowedOrigins` remains the override for a deployment whose REST and MCP
browser clients genuinely differ. Decoupling would mean asking for the same
origins twice, which is the second-source-of-truth problem this avoided.

**Shipped:** `OriginRule` / `originAllowed` / `describeOriginRules`
(`session.ts`), consumed by both hosts. The characterization test that pinned
the widening now asserts the opposite and is renamed — it did its job.

### ~~Refund rate-limiter points when the transport rejects a request~~ — CLOSED, shipped

**Decision (2026-08-03): built, alongside the pre-check rather than instead of
it.** This entry deferred refund because it is not strictly more complete — it
trades a closed race for an open one. That reasoning still holds, which is why
both mechanisms now run:

- **Predicted** (`rejectedBeforeDispatch`) — no debit at all for the rungs the
  SDK's exported classifier can see. No race, because nothing is spent.
- **Observed** (`RateLimitDecision.refund`, via `reward()`) — covers the rungs
  it cannot see, by reacting to a 4xx from the transport.

The pre-check still carries the amplifying case (a batch debiting N points for
zero executed tools), so the refund's debit-then-refund window applies only to
the narrow remainder — which is what makes the combination worth shipping when
refund alone was not.

**Scoped to transport-level refusals.** A tool that runs and throws answers 200
with a JSON-RPC error and stays debited: that work was performed.

**One robustness bug found while building it.** Registering the refund on
`res.on('finish')` assumed a full Express response; a `res` without an event
emitter threw an _unhandled rejection inside the middleware_, breaking the
request rather than skipping the accounting. Now guarded on
`typeof res.on === 'function'` — refund is best-effort by design and must never
be why a request fails. Caught by an existing unit test's mock, which is exactly
what that mock is for.

### ~~Decide the Origin-validation default for a browser-reachable `/mcp`~~ — CLOSED, spec verified, shipped

**Decision (2026-08-03): confirmed as a MUST, and it predates 2026 — defaulted
on, derived from `rest.cors`.**

**Verified.** [Streamable HTTP §
Security](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http):
"Servers **MUST** validate the `Origin` header on all incoming connections to
prevent DNS rebinding attacks… If the `Origin` header is present and invalid,
servers **MUST** respond with HTTP 403 Forbidden."

**This entry's framing was wrong in our favour, twice:**

1. The clause is **not new in 2026-07-28** — identical wording is in
   [2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
   and has been there since 2025-03-26. The permissive default was never
   conformant on any Streamable HTTP revision; the 0.9.0 flip only made it easy
   to hit. So "verify before acting" resolved in favour of acting.
2. **Default-on is not the breaking change assumed here.** The spec conditions
   the 403 on `Origin` being _present_, and the SDK's `validateOriginHeader` is
   documented "A missing/empty `Origin` header passes: non-browser clients do
   not send one." Every MCP client, `curl` and stdio bridge is unaffected; only
   a browser request can newly fail, which is the case being defended.

**Shipped:** when `allowedOrigins` is unset the stateless mount derives the
allowlist from `rest.cors` — localhost plus the origins CORS names — because
those origins are already the app's statement of which browsers may call it, and
declaring them twice is a second source of truth. A CORS config admitting _any_
origin (`true`, `'*'`, a RegExp or callback) enumerates nothing, so that case
logs a warning and leaves validation off: locking down to localhost there would
break the browser client the app's own config admits.

**Scoped to the stateless mount deliberately.** The two paths read
`allowedOrigins` differently — the session transport exact-matches the raw
`Origin` header (`_allowedOrigins.includes(originHeader)`) while the stateless
path compares hostnames via `toHostnames` — so a derived `localhost` would 403 a
browser on `http://localhost:3000` under sessions. `protocol: 'legacy'` keeps the
old default; closing that gap needs the session path moved onto hostname
matching, which is a separate breaking decision.

### Finish MCP protocol revision `2026-07-28` (S7b only)

**What:** One step remains: retire the session machinery (S7b). S6 (native MRTR
`confirm:`) and S7a (the default flip) shipped in 0.9.0.

**Why:** The 2025 era has a 12-month deprecation window and SDK v1 is on
security-only support. Nothing is on the clock, but the default should
eventually be the era the ecosystem is moving to.

**Context — most of this is DONE.** Shipped and on `main`:

| step    | what landed                                                          |
| ------- | -------------------------------------------------------------------- |
| S1      | memoized tool compilation (63x faster `buildServer` at 100 tools)    |
| S2      | host-neutral `perSession` binder; fixed a live cross-host type bug   |
| S3      | modern-era test harness; proved the design against a running handler |
| S4a/S4b | `protocol: 'both'` on **both** hosts, per-request DI contexts        |
| S5      | `serveStdio` for stdio (`protocol: 'both'` on `MCPServerConfig`)     |
| D3      | `cachedPerPrincipal` — keeps a per-request binder cheap              |

Resolved along the way, so do **not** re-litigate: `perSession` maps to
per-request discovery from the authenticated principal (**not** `requestState`,
which is MRTR flow-state and absent on a first call); `tools/list` cannot
split-brain because discovery is per-request on both eras; `MCPBindings.PROGRESS`
is unaffected (progress is **not** deprecated in 2026-07-28 — verified); the
modern-era test harness exists.

**S6 is an ENHANCEMENT, not a blocker** — `confirm:` was proven to work unchanged
on the modern era, because it is userland (a tool error plus an input property)
with no era-specific machinery. Migrating it to `inputRequired` would give
conformant hosts a native confirmation prompt, but MRTR is modern-only, so it
must run alongside the token dance for as long as the legacy era is served.

**S7 is a release decision, not engineering work.** Flip the default in a minor,
with a deprecation warning one release earlier; delete the session machinery
(~138 refs, the GET/DELETE routes, `event-store.ts`) a release **later**, so the
flip stays reversible while `'legacy'` still works. Gated on the compatibility
matrix below.

**Resolved (2026-10-01):** MCP Apps. `@modelcontextprotocol/ext-apps` 2.x peers SDK v2, so `examples/hello-mcp-apps` no longer pulls a v1 copy into its subtree.

**Design doc:** [`docs/proposals/mcp-2026-stateless.md`](docs/proposals/mcp-2026-stateless.md)
— carries the measured cost budget, the resolved decisions (D1–D7) and what the
spike proved vs what is still assumed.

**Effort:** S6 M / S7 S (the work is sequencing and comms, not code)
**Priority:** P3
**Depends on:** S7's deletion step is blocked by the four removal criteria in
§5.1 of the design doc — the compatibility matrix now exists, and criterion 1
(more than one 1.x release covered) is not yet met.

### Reload consumers when a provider binding is swapped at runtime

**What:** When a plugin providing DI key `K` is retracted and another mounts in
its place, every live plugin that declared `inject: [K]` keeps whatever it
resolved at its own mount time. Cordis solves this by revoking the consumer's
effects and re-running its `apply` against the new implementation.

**Why:** Without it, runtime provider swap is only safe for consumers that
re-resolve through the container on every use. Any SINGLETON that captured the
dependency in its constructor — the common shape — silently keeps the dead one.
This is the last of the four Cordis gaps identified 2026-08-16; the other three
(observer start, derived surfaces, mount atomicity) shipped with the runtime
mount work.

**Context — the blocker is not the mechanism, it is the graph.** `provides` /
`inject` on the plugin marker are **advisory**: `packages/plugin/README.md`
states "the container stays the authority, so under-declaring costs ordering,
not correctness". That is right for mount ordering and fatal for a reload
scheduler, which must reload _exactly_ the dependent set — under-declaring means
reloading too few and leaving stale captures, a silent correctness bug rather
than a missed ordering. Cordis can do this because its `inject` is load-bearing:
a plugin physically cannot start before its declared services exist, so the
graph is complete by construction.

So the real prerequisite is a **status change on the declaration** (advisory →
authoritative), which is a breaking change to the plugin marker contract. Do not
start with the reload machinery.

Worth noting before anyone builds it: DSH ships the reload machinery and then
organises packages specifically to avoid firing it — the Definition/Provider/
Consumer split with a registry `Map` absorbing high-frequency provider changes.
`packages/plugin/README.md` already documents that same three-package shape. The
cheaper answer may be to lean harder on the registry pattern and never reload.

**Effort:** L (breaking marker-contract change + scheduler + re-run primitive)
**Priority:** P3
**Depends on:** a decision to make `provides`/`inject` authoritative. Blocked on
a real use case — nobody has asked to hot-swap an implementation in a live app.

### Per-session plugin scoping (an `isolate` equivalent)

**What:** Plugins mount onto the Application root, so two sessions cannot mount
the same plugin — the second collides on the exclusive binding key. Cordis's
`isolate` gives a group a private resolution namespace for named services.

**Why:** Unlocks per-session plugin trees: different sessions in one process
running different tool/prompt sets, which is how DSH ships its four CLI modes as
four YAML preset directories with zero TypeScript branching.

**Context:** AgentBack already has child contexts, used per request. What is
missing is a private _resolution namespace_ for a mounted subtree, so a
`provide`-style exclusive key resolves within the group rather than globally.
Note DSH's own footgun here, which any implementation should design against: a
preset author who forgets to wrap per-session services in an `isolate` group
gets a duplicate-key error on the second session — the constraint is real and
the type system does not catch it. A konsistent rule is the natural place to
enforce the equivalent here.

**Effort:** M
**Priority:** P3
**Depends on:** nothing technically. Gated on wanting multi-tenant / per-session
plugin trees at all, which today nothing needs.

### ~~Honour backpressure on SSE / JSONL streams~~ — CLOSED, shipped

**Shipped (2026-09-26).** The next item is pulled only when the transport can
take more, on every host: the Express loop waits for `drain`, the Web path is a
pull-based `ReadableStream`, `writeWebResponseToNode` (web dispatch) waits for
`drain` too, and `@hono/node-server` (native listener) already did. The
resumable pump paces itself to an ATTACHED sink only; a detach releases the
wait, so a stream nobody is reading keeps filling its ring. Measured: a
paused reader stops a 200-chunk producer at 6 chunks on all three hosts
(`stream-lifecycle.integration.ts`). The original entry follows.

**What:** Make the stream pumps respect the transport's backpressure — the
`res.write()` return value (await `'drain'`) on the Express path, and the
controller's `desiredSize` on the Web path — for both `resumable:` and plain
`streamOf` routes.

**Why:** Today every item is written as soon as the producer yields it. A slow
attached reader therefore buffers without limit in the socket or the Web
stream's queue — memory the `resumable:` ring cap (`maxEvents`) never sees,
because the ring only bounds what a _detached_ client missed.

**Context:** Pre-existing on the plain streaming path; the resumable path
inherited it. Start at `rest.server.ts` `responseSink` / the `sendStream`
loop and `web/rest-handler.ts` `webSink` / `toStreamResponse`. Awaiting drain
changes producer pacing: a resumable pump must stop writing to a slow sink
without stalling the ring for a later resume.

**Effort:** M
**Priority:** P3
**Depends on:** PR #56 (resumable SSE) merged.

### ~~`app.stop()` hangs while a plain `streamOf` client is connected~~ — CLOSED, shipped

**Shipped (2026-09-26).** The server keeps a set of live plain streams on both
hosts; `stop()` ends each cleanly (EOF) and aborts the handler's signal with
`CANCELLED` via a per-stream stop merged into `ABORT_SIGNAL` with
`AbortSignal.any` (a hangup still reads `CALLER_GONE`). Ordinary requests keep
draining gracefully. Known limit: a client that has stopped reading can still
hold its socket after `stop()` ends the response; forcing that would mean
destroying active connections. The original entry follows.

**What:** Stopping the server with a client connected to a non-resumable
`streamOf` route never resolves: `httpServer.close()` waits on a socket nobody
ends, and the generator keeps running.

**Why:** A deploy restart or test teardown hangs until the client leaves.

**Context:** Pre-existing, found while probing PR #56 (reproduced after it:
`non-resumable stop(): HUNG >3s`). PR #56 fixed the resumable half —
`stop()` disposes live resumable streams with `CANCELLED`, ends their
connections, and re-sweeps idle keep-alive sockets. The plain path has no
server-owned registry of live streams to do the same with; it needs one (or
`stop()` needs a per-stream close hook) on both hosts.

**Effort:** S
**Priority:** P2
**Depends on:** PR #56 (resumable SSE) merged.

### ~~Partial lifecycle notify resolves every observer~~ — CLOSED, narrowed, shipped

**Done (2026-08-21).** `notifyGroups` takes a `partial` flag; the three subset
paths (`startObservers`, `initObservers`, `stopObservers`) set it and now
resolve only the bindings in their own groups instead of the whole observer
view.

**What this fixed.** A TRANSIENT-scoped observer is CONSTRUCTED when resolved,
so resolving the whole view to notify a handful instantiated bystanders and
discarded them — on every plugin mount and every retraction. Pinned by a test
that counts constructions of an unselected TRANSIENT observer and is verified
to fail with the partial route disabled. It also sidesteps an alignment hazard
inherited from the other path: `ContextView.resolve` drops null values from
`observers` while `bindings` keeps them, so `bindings.indexOf(binding)` can
select the wrong observer once anything resolves to null. Pairing each observer
with its own binding cannot drift.

**What this did NOT fix, deliberately.** A TRANSIENT observer still gets a
different instance for `stop()` than ran `start()`. That is inherent to
TRANSIENT plus resolve-per-call, it pre-dates this work, and no narrowing of
the selection changes it. Observers bound through the sanctioned
`app.lifeCycleObserver()` are SINGLETON (`defaultScope`) and unaffected; a
hand-rolled `createBindingFromClass(...).apply(asLifeCycleObserver)` defaults
TRANSIENT (`packages/context/src/binding.ts`) and is exposed. If that ever
matters, the fix is scope, not resolution.

**The whole-app `init`/`start`/`stop` path is byte-identical** — it resolves the
view once and indexes into it, which is correct when every observer is being
notified anyway. That was the constraint this TODO named ("the care is in not
breaking the ported path") and it is why the flag exists rather than a rewrite.

## MCP Events (follow-ups from the plan 007 /autoplan review)

The webhook subset shipped in `@agentback/mcp` + `@agentback/mcp-events`
(plans/007-mcp-events.md). These were reviewed and deliberately left out of
that change.

### Run the ChatGPT acceptance pass (proposal §6.4) — manual, before relying on it

Run `examples/hello-mcp-events` behind an `https` tunnel with a real OAuth
`verifier` that sets `AuthInfo.extra.sub`, connect it in ChatGPT, and walk
OpenAI's "Test in ChatGPT" list: events visible, subscribe, verification echo,
signed delivery, unsubscribe, refresh before `refreshBefore`. Record the date,
ChatGPT build and outcome in the plan's Verification section. Not done in the
build session: no ChatGPT account and `developers.openai.com` was outside its
egress allowlist, so OpenAI's page was also read only through the proposal.

### Durable `SubscriptionStore` + an exported conformance suite — P1, M (needs a go-ahead)

The in-memory store is per process: on several replicas an emit misses
subscriptions held elsewhere and an unsubscribe on one does not stop another.
Ship `runSubscriptionStoreConformance(factory)` (put/get/delete, expiry hiding
in get/list/count, `listByEvent`, `countByPrincipal`, verification TTL, a JSON
round-trip of every field, an atomic per-principal cap) and a Redis store
passing it (PEXPIREAT per subscription, per-event and per-principal index
sets, secrets encrypted at rest). Then a two-replica integration test:
subscribe on A, emit on B, unsubscribe on A stops B. **The proposal (§3.4)
deferred this to "when a multi-instance deployment needs it"; the review
flagged it as the user's call, so confirm before scheduling.**

### Follow-ups from plan 008 (MCP spec refresh, 2026-12)

- **X2 — exact-bytes check against a second SEP-3415 implementation.** The
  `sep` profile is tested against the TypeScript SDK's client only. When
  another client exists (the Python SDK, or ChatGPT), run the same flow.
- **When `sketch` can go.** Remove the `sketch` profile, and the top-level
  `capabilities.events`, once (a) a ChatGPT acceptance pass shows it speaks
  `sep`, or (b) OpenAI's Events page drops the top-level capability. Until
  then it is the default.
- **Three readings of OpenAI 0.3.0 to confirm in ChatGPT**: the "earlier
  protocol version MUST use `openai/elicitation/create`" sentence applies to
  extended forms only; `_meta` goes on the embedded request's `params`; a
  group object has `properties` and no title.
- **Emitter: refresh racing a revocation.** An emit that finds access revoked
  deletes the subscription; a refresh that lands between the check and the
  delete is deleted with it. It predates plan 008. A compare-and-delete on
  `createdAt` in the store port would close it.
  Since the 2026-12-19 review the `terminated` message is skipped when the
  id is live again, so a refresh that lands after the delete is no longer
  ended at the receiver. Since the army review of the same day a subscribe
  also aborts a `terminated` POST that is on its way for its id. The delete
  itself still acts on an old snapshot.
- **Review 2026-12-19, recorded and not built.**
  - `createdAt` is the only generation mark. A delete and a re-subscribe in
    one millisecond let an old attempt write status for the new subscription.
    A generation counter in the store port would close it.
  - The wire profile is last writer wins on one subscription id (documented).
    A `sketch` refresh of a `sep` subscription changes the `webhook-id` style
    and stops the `terminated` message.
  - The Events extension key is advertised when an event is declared, also
    with no `EVENT_DELIVERY` bound. Subscribe then answers Unsupported. The
    top-level `sketch` key has always done the same.
  - `buildServer` reads the events registry three times per request
    (`servedEvents`). Pass one result down.
  - Every delivery attempt writes status, also for a `sketch` subscription
    that never reports it. Kept, so a later `sep` refresh has history.
  - The deep-link pattern check accepts a public-suffix wildcard
    (`https://*.co.uk/*`) and hex IP forms. A public-suffix list is a new
    dependency.
  - `terminated` messages are strictly serial. One revoked principal with
    100 subscriptions on a dead endpoint delays every later message by up to
    100 transport timeouts.
  - The test "a failing envelope does not fail the emit" also passes with
    the envelope awaited; it does not check the warning.
  - `installMentions` hand-writes its rollback. Port it to `installSteps`.
  - `queue.cancel(jobId)` during a POST reports `retry` through
    `onDeliveryResult`, and no final outcome follows. It predates plan 008.
    The comment on the abort check in `delivery.ts` also names a server stop
    and the worker's clock; today only `cancel` reaches that check.
  - `resourcePath` answers 404 or 403 by existence for a path under a symlink
    that sits inside a root and points out of it. No content is returned.
    Resolve the parent before the existence check, or answer both the same.
  - A subscriber that `EVENT_ACCESS_CHECK` denies can subscribe again, since
    `events/subscribe` does not consult that hook. Each emit then revokes it.
  - The request-state subject prefers the client id, which the users of one
    host app share. No way to get another user's envelope is known.
- **Final review passes 2026-12-20, open and not built.** None is critical.
  - A URL accept is stored by key, not by URL (`elicit.ts`). The guide, the
    `Elicitor.url` JSDoc and the `hello-console` comment say to keep the URL
    stable. Sealing a hash of the URL and asking again when it differs would
    enforce it; that changes the envelope, so it needs its own design.
  - `registerEventsOn` calls `registerCapabilities({events: {}})` with no
    `isConnected()` guard (`mcp.server.ts`). An app that connects `sdkServer`
    itself and then calls `start()` gets the SDK's "after connecting" error.
    Older than plan 008 (the same line is at `dd8f466b`).
  - `settleWithin` overlaps `resolvePromiseWithTimeout` in `@agentback/common`
    (which does not clear its timer on a rejection). Keep one, in `common`.
  - Webhook verification budgets are keyed by the URL's host, port included
    (`delivery.ts`). Another port or hostname gets a fresh budget. It
    predates plan 008. Key the budget by the resolved address.
  - The inspector opens a remote server's OAuth `authorizationUrl` with
    `window.open` and no protocol check (`ConnectBar.tsx`). Whether the SDK
    refuses a non-http(s) endpoint is not verified. Check the protocol first.
  - A 2025 session that declares `elicitation` with an unknown member only
    gets the SDK's own error for a form ask, not `elicitation_unavailable`.
  - The misuse message for an ask after a stream tool's first `yield` names
    `elicit.ask(...)` also when the call was `elicit.url(...)`.
  - A store whose `recordDelivery` never answers costs each attempt 2 s. A
    short pause on status writes after a timeout would keep throughput.
  - A `terminated` POST the endpoint has already received when a refresh
    lands cannot be taken back. The SDK's client then ends the new
    subscription on its side, and the server still holds it. The
    server cannot close this by ordering its replies: the client acts on a
    `terminated` message that arrived before its subscribe result.
  - `app.stop()` cancels `terminated` messages only on an app that was
    started. An emit on an app that never started has no stop to run.
  - The `installMcpEvents` uninstall cancels the messages pending at that
    moment. An emit already running holds the old delivery and can still
    queue one through it afterwards. `app.stop()` has a flag for this case;
    the uninstall does not.
  - The cancel of a `terminated` message is per process. On several
    replicas a subscribe on one aborts nothing on another.
  - `annotations.lastModified` checks the ISO 8601 shape, not the calendar:
    `'2026-02-30'` becomes 2 March.
- **`mcp-host` cannot relay a URL question.** The gateway declares
  `elicitation: {form: {}}` upstream. Relaying `elicitation.url` needs the
  downstream client's modes at connect time.
- No `agentback update` advisory is needed for the `mcp-openai` 0.3.0
  removals or the `Mcp-Name` rule: `mcp-openai`, `mcp-events` and elicitation
  have not been in a tagged release (checked against `v0.13.0`).

### Suspend failing subscriptions; report `deliveryStatus` — P2, M

**Partly done in plan 008:** `deliveryStatus` (`active`, `lastDeliveryAt`,
`lastError`, `failedSince`) is reported on a `sep` refresh. Suspension is not
built, so `active` is always `true`.

One subscriber with tarpit endpoints occupies worker slots for `timeoutMs` per
attempt (measured: a healthy subscriber waited ~2× the timeout behind 16 slow
ones at concurrency 8). A per-host in-flight cap was rejected — ChatGPT
delivers to one gateway host for every user, so it would throttle the main
case. Instead: suspend a subscription after a sustained failure rate (the
sketch suggests >95% over 60 min with ≥100 attempts), skip it at emit, and
report `deliveryStatus` (`active`, `lastDeliveryAt`, `lastError`) on refresh;
a refresh reactivates. `onDeliveryResult` already carries the outcomes needed.

### Typed event descriptor: `defineEvent` — P2, S

`events.emit('coment.created', …)` and a wrong payload type both compile. Add
`defineEvent(name, {input?, payload, scope?})` (mirroring messaging's
`defineQueue`/`defineTopic`), accepted by `@event(descriptor)` and
`events.emit(descriptor, data, opts)`, keeping the string overloads.

### Export a dev/test receiver helper — P3, S

`createStubReceiver()` (answers the challenge, records deliveries, optional
printing) to replace the copies in `examples/hello-mcp-events` and the skill
reference.

### Metrics for MCP Events — P2, S

Wire `onDeliveryResult` and subscription counts into `extension-metrics`:
deliveries by outcome, verifications ok/failed, a live-subscriptions gauge.

### `messaging-bullmq`: reject a `:` in `EnqueueOptions.jobId` with a clear error — P2, S

BullMQ 6 throws `Custom Id cannot contain :` unless the id has exactly three
colon-separated parts; the in-memory adapter accepts any id, so a colon id
passes every in-memory test and fails only on Redis (mcp-events shipped one
and caught it in review). Fail fast in the adapter, naming the queue — and
decide whether the in-memory adapter should enforce the same rule (the
`DefaultScheduler`'s `repeat:<queue>:<key>` ids are three-part and legal).

### Bridge an `EventBus` topic to an `@event` — P3, S

The proposal listed `EventBus` as an emit source; today an `EventBus`
subscriber calls `emit` by hand. A `bridgeEventBus(app, {topic, event})`
helper would make that one line.

### AgentBack as an MCP Events _receiver_ — P2, L (proposal first)

Proposal §4: a callback endpoint that verifies Standard Webhooks signatures
(`verifyWebhook` exists) and runs an `agents` turn per event under
`withModelScope`. Its own proposal.

## mcp-host

### End-to-end: an AgentBack upstream behind the gateway re-syncs — P3, S (after #74 and #75 merge)

#74 makes the gateway re-list an upstream's tools on
`notifications/tools/list_changed`; #75 makes AgentBack send it when an
`@mcpServer` class is mounted or retracted. Each is tested against SDK
fixtures, and they only meet in production. Add a `host.integration.ts` case
beside "merges tools from multiple upstreams": boot an AgentBack upstream with
`installMcpHttp` (default `protocol: 'both'`, so the gateway hears the change
through `subscriptions/listen`), `app.service(NewTools)` on it, poll the
gateway's `tools/list` for the prefixed name, and call it. Blocked by both PRs
being on `main`.

## agents

### Map `confirm:` to the AI SDK's tool approval in `toHostTools` — P3, M (build only when a user asks)

Today `selectTools` excludes `confirm:` tools from agent and CLI projections,
and native MCP elicitation is the human gate on the MCP surface (resolved in
[#82](https://github.com/ninemindai/agentback/issues/82); see
[harness.md, Open questions 2](docs/proposals/harness.md#open-questions)). A
projected `confirm:` tool would need a host approver instead. `ai@7.0.114`, the
pinned version, has the mechanism: `toolApproval?: ToolApprovalConfiguration`
on `ToolLoopAgentSettings`, `generateText` and `streamText`. The status
`'user-approval'` stops the loop with a `ToolApprovalRequest`, and the caller
resumes it with a `ToolApprovalResponse`. Two design points:

- `Tool.needsApproval` is `@deprecated` in favour of the loop-level setting,
  and `toHostTools` returns only a `ToolSet`. So it must either return a
  `toolApproval` entry for the developer to pass to the agent, or use the
  deprecated field.
- The server's `confirm:` gate also runs on in-process `callTool` calls. The
  host approver's yes needs a way through it that a model cannot forge.

No user has asked for this yet.
