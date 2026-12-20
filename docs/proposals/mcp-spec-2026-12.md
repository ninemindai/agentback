# Proposal PU-2: MCP spec and extensions refresh (December 2026)

**Status:** **Partly built, not released.** Filed 2026-12-19. Built the same
day under `plans/008-mcp-spec-refresh.md`: the SDK bump (§2), the Events
`sep` profile (§3.2, without `gap`), resource annotations (§4.1), URL-mode
elicitation (§5) and the `mcp-openai` refresh (§8). Design only:
[push and poll](mcp-events-push.md) (§3.3) and [Tasks](mcp-tasks.md) (§6).
The `sketch` profile is still the default, because the ChatGPT acceptance
pass in §3.2 has not been run.

**Sources evaluated:** every spec fact below comes from
[the December 2026 survey](mcp-spec-survey-2026-12.md), which links each claim
to a SHA-pinned primary source. Three claims the verdicts turn on were read
again from the source on 2026-12-19: SEP-3415 is `Status: Final` and says the
top-level `events` key "is not part of this extension"; the draft
`ToolAnnotations` and `Annotations` interfaces have five and three fields; and
`@modelcontextprotocol/server` is at 2.6.0. The local column comes from a grep
of `packages/mcp*/src` on the same day (lockfile: server/client/node 2.1.0,
express 2.0.1).

**Recommendation:** there is **no new core revision to adopt**. `2026-07-28` is
still the latest release, and the next one is targeted for late March 2027. The
work is elsewhere, in this order:

1. **Bump the SDK from 2.1.0 to 2.6.0 as its own change.** Three of its
   behaviour changes touch code we own.
2. **Align `@event` with SEP-3415**, which became the official Events extension
   on 2026-11-19 and disagrees with the OpenAI subset we built on four wire
   points.
3. **Refresh `@agentback/mcp-openai`**, which is 26 commits behind OpenAI's
   spec.
4. **Close two small core gaps**: resource and content `annotations`, and
   URL-mode elicitation.
5. **Write the Tasks design now, build later.** Tasks is the one extension
   marked for promotion to core.

Skip the experimental tool-annotation extensions for now. They already fit
through the existing fragment seams, and one of them was replaced the day
before this survey.

---

## 1. What changed, in one table

"Have" is what the code does today.

| Item                                                      | Upstream status                             | Have                                        | Verdict                           |
| --------------------------------------------------------- | ------------------------------------------- | ------------------------------------------- | --------------------------------- |
| Core revision after `2026-07-28`                          | None. Next target: late March 2027          | `2026-07-28` + all 2025 revisions           | Nothing to do                     |
| Draft: `_meta` restored on 5 types, CIMD `-03`            | Draft                                       | n/a                                         | Arrives with the SDK              |
| SDK 2.6.0 (`ext/events`, `ext/tasks`, `ext/skills`)       | Released 2026-12-17                         | 2.1.0                                       | **Adopt now** (§2)                |
| Events: capability under `extensions`                     | SEP-3415 Final, extension Beta              | Top-level `capabilities.events`             | **Adopt now** (§3)                |
| Events: codes `-32023`…`-32027`, random `webhook-id`      | Same                                        | `-32011`…`-32015`, `webhook-id` = `eventId` | **Adopt now**, per profile        |
| Events: `terminated`, `gap`, `deliveryStatus`, `title`    | Same                                        | None                                        | **Adopt now** (webhook mode)      |
| Events: push (`events/stream`)                            | Same                                        | None                                        | Build next (§3.3)                 |
| Events: poll (`events/poll`), cursor replay               | Same                                        | None                                        | Track                             |
| Core `ToolAnnotations` (5 hints)                          | Unchanged                                   | `@tool({annotations})`                      | Nothing to do                     |
| Core `Annotations` (`audience`/`priority`/`lastModified`) | Unchanged                                   | None                                        | **Adopt now** (§4.1)              |
| `data-labels`, `action-metadata`                          | Experimental drafts                         | Partly expressible (§4.2)                   | Skip, track (§4.2)                |
| OpenAI "Annotations" (comments on app HTML)               | OpenAI 0.3.0, Desktop only                  | n/a                                         | Skip (§4.3)                       |
| URL-mode elicitation                                      | Core, SEP-1036 Final                        | Form mode only                              | **Adopt now** (§5)                |
| Tasks                                                     | SEP-2663 Final, Beta, **to Core**           | None                                        | Design now, build on trigger (§6) |
| Skills over MCP                                           | SEP-2640 Final, Beta                        | None                                        | Track (§7)                        |
| Server Cards                                              | SEP-2127 Final, Beta (README: Experimental) | None                                        | Track (§7)                        |
| OAuth Client Credentials, Enterprise-Managed Auth         | Stable                                      | Server-side strategies only                 | Track (§7)                        |
| MCP Apps draft: `entrypoints`, resource display modes     | Draft spec, in ext-apps 2.2.0               | OpenAI-flavoured, in `mcp-openai`           | Track (§7)                        |
| OpenAI spec 0.2.0–0.3.0                                   | Released by OpenAI                          | Tracks `900032d` (2026-09-30)               | **Adopt now** (§8)                |
| Roots, Sampling, Logging                                  | Deprecated since `2026-07-28` (SEP-2577)    | Not wired                                   | Do not add                        |

---

## 2. SDK 2.1.0 → 2.6.0

Do this alone. The Events work (§3) and URL-mode elicitation (§5) need it; the
annotations work (§4.1) and the `mcp-openai` refresh (§8) do not. Three changes can break
us without a compile error.

| SDK change                                                                                                   | What it touches here                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.6.0: `createMcpHandler` requires `Mcp-Name` on `events/subscribe` and `events/unsubscribe` on `2026-07-28` | Our stateless `/mcp` serves `events/*` through that handler. A client that omits the header gets `400`/`-32020` **before our code runs**. SDK clients up to 2.5.0 omit it. Whether ChatGPT sends it is not verified.   |
| 2.6.0: `EventStore` stream ids are unique per session, no longer `_GET_stream`                               | `sessionEventStore` in `mcp-http` exists because of the old naming. After the bump it may be redundant or wrong. Decide which with a test, and note that streams stored before the bump can fail to resume.            |
| 2.3.0: one connection per `Server`; a second `connect()` rejects                                             | Audit every place that builds a server and connects it: sessions, `serveStdio`, `serveTransport`, the inspector's in-memory client, `createTestApp`. The stateless factory builds one per request and is not affected. |
| 2.6.0: invalid params answer `-32602`, not `-32603`                                                          | Tests that pin the old code.                                                                                                                                                                                           |
| 2.5.0: a result with `structuredContent` and no `content` gains a JSON text block                            | Tests that pin `content: []`; the token cost of duplicated output.                                                                                                                                                     |
| 2.5.0: `@opentelemetry/api ~1.9.0` is a hard dependency of server and client                                 | Check it resolves to one copy with `extension-otel`'s peer.                                                                                                                                                            |
| express 2.0.3: `inflate: false`, compressed bodies get `415`                                                 | Only if a deployment sends compressed MCP requests.                                                                                                                                                                    |

One more check: our top-level `capabilities.events` survives only because the
SDK does not parse its own outgoing capabilities. The existing bytes-on-the-wire
test must still pass on 2.6.0.

**Do not swap our Events code for the SDK's `EventsExtension` in this change.**
Its types in 2.6.0 mark every export `@experimental` ("may change in a minor
release"), and the release note says it omits no-expiry grants and
`list_changed`. It does take a `getPrincipal` hook. Whether it can carry our
per-delivery `@authorize` re-check was not evaluated. Decide that separately,
after the bump. The bump itself must prove one thing §3 depends on: a server
can still register its own `events/*` handlers on 2.6.0. Also compare
`nodeWebhookSender()` against `createPinnedTransport` for anything we missed.

Cost: small to medium. Lands in `mcp`, `mcp-http`, `mcp-client`, `mcp-host`.
Bump `ext-apps` to 2.2.0 in `examples/hello-mcp-apps` in the same change.

---

## 3. Events: align with SEP-3415

### 3.1 The problem

We built OpenAI's webhook subset of the design sketch. The sketch is now a
Final SEP, and the SEP and OpenAI's page (modified 2026-12-19) disagree:

| Point                   | OpenAI page           | SEP-3415                                        | Ours today |
| ----------------------- | --------------------- | ----------------------------------------------- | ---------- |
| Capability              | Top-level `events`    | `extensions["io.modelcontextprotocol/events"]`  | Top-level  |
| `webhook-id`            | Equals `eventId`      | MUST NOT derive from `eventId`                  | `eventId`  |
| `CallbackEndpointError` | `-32015`              | `-32027` (the others move to `-32023`…`-32026`) | `-32015`   |
| Protocol era            | 2025 and `2026-07-28` | `2026-07-28` only                               | Both       |

One wire cannot satisfy both. So the framework needs two **profiles**.

### 3.2 Proposal: two profiles, one registration

- **Advertise both keys.** The `extensions` entry is the standard. The
  top-level key stays because the SEP itself records that a deployed client
  reads it.
- **Pick the profile per request, store it per subscription.** A request that
  declares `io.modelcontextprotocol/events` in its capabilities gets the SEP
  profile. Every other request gets the sketch profile, which is today's
  behaviour byte for byte. The subscription record keeps the profile, so
  deliveries use the same `webhook-id` rule and codes the subscriber was
  promised.
- **SEP profile only:** codes `-32023`…`-32027`, a random `webhook-id` reused
  across retries, `resultType: "complete"`, and refusal on a 2025 connection.
- **Both profiles (additive, safe):** optional `title` on an event type,
  `delivery: ["webhook"]` on each descriptor, and `deliveryStatus` on a refresh.
- **`terminated` and `gap` envelopes, SEP profile.** `terminated` has real
  value today: when a re-run voter revokes a subscription we delete it
  silently, and the receiver never learns. `gap` is **not** cheap, and was
  left out: its body is `{type, cursor}`, and a cursor needs the event log
  that replay needs. See [push and poll](mcp-events-push.md) §4.

The profile switch belongs in the one wire-mapping module the original proposal
already asked for (`mcp-events.md` §5, first risk).

**Open question, blocking the default.** The SEP says a client MAY declare the
key, so "did not declare" does not prove "sketch client". Before this ships,
run the ChatGPT acceptance pass that is still open in `TODOS.md` and record
three facts: which capability key ChatGPT reads, whether it sends `Mcp-Name`,
and whether it declares the extension. That pass is also the gate for the SDK
bump's `Mcp-Name` rule in §2.

### 3.3 Push mode is the next delivery mode, not poll

Webhook mode needs a public `https` callback and a per-user principal. A local
coding agent has neither. The client matrix lists OpenCode and Docker Agent as
push clients, and ChatGPT, Hermes Agent and OpenClaw as webhook clients. So
push (`events/stream`) is what makes `@event` usable from stdio and local
agents, which is most of this framework's own audience.

A first cut needs no replay: the SEP lets an event type answer `cursor: null`.
It needs the long-lived request, heartbeats, the five `notifications/events/*`
messages, and the same per-emit voter re-check. It reuses `emit`'s fan-out.

Poll needs a per-event-type log with cursors. Build it when a named client
needs it. The actors journal already has the shape.

Cost: §3.2 is medium, in `mcp` and `mcp-events`. §3.3 is medium, and should
get its own short design before it starts.

---

## 4. Annotations

The word covers three unrelated things upstream.

### 4.1 Core content and resource annotations: adopt

`Annotations` (`audience`, `priority`, `lastModified`) is unchanged and has
part of the core schema. We emit it nowhere.

Add `annotations` to `@resource` / `@appResource` (list entry) and to
`resourceContent(..., {annotations})` (per read, so `lastModified` can be
real). Validate at decoration: `priority` in 0–1, `audience` a subset of
`user`/`assistant`. Tool results are generated from `output:`, so leave their
content blocks alone until someone asks.

Cost: small. Lands in `@agentback/mcp`.

### 4.2 `data-labels` and `action-metadata`: skip, track

Both are Experimental drafts. `data-labels` replaced `trust-annotations` on
2026-12-18, and the group has not decided whether `action-metadata` supersedes
`readOnlyHint`/`destructiveHint`. Typed helpers now would be rewritten.

An app can emit part of this today, and the gaps are specific:

- **Capability:** `contributeCapabilities` works.
- **Labels on a resource read:** `resourceContent(..., {meta})` works.
- **Labels on a tool result:** no typed seam. `toolFragment({meta})` writes the
  `tools/list` entry, not the result. A `@tool` can set result `_meta` only by
  returning a raw `CallToolResult`, which gives up the `output:` path
  (`mcp.server.ts`, the `'content' in result` branch). A host-neutral
  result-`_meta` helper, the tool-side twin of `resourceContent`, is the small
  core item this would need. The open `cache_hint` SEP (#2419) would use it
  too.
- **`action-metadata` inside `annotations`:** the runtime check
  (`assertAnnotations`) accepts any JSON key and only type-checks `*Hint`
  keys. The TypeScript type `ToolAnnotationsInput` is the SDK's four hints
  (`title` is omitted), so an extra key probably needs a cast. Widen the type
  when the extension settles.

Trigger to revisit: either extension reaches Beta. Typed helpers would then go
in their own package, as `mcp-openai` does.

### 4.3 OpenAI "Annotations": skip

It lets a user comment on HTML inside an MCP App, on Desktop only. It is a
widget-side browser API. A server framework has nothing to emit.

---

## 5. URL-mode elicitation: adopt

`mode: "url"` is in core (SEP-1036, Final). Our `Elicitor` has form mode only.
URL mode is the sanctioned way to send a user out of band for a step the model
must not see: an OAuth consent, a payment page. `@agentback/payments` is the
obvious first consumer.

Shape: `elicit.url(key, {message, url})`, with the same re-run-from-the-top
rule and the same `elicitation_unavailable` answer when nobody can be asked.
Before design, confirm how SDK 2.6.0 carries URL mode over MRTR and through the
legacy shim. That was not read for this proposal.

Cost: small to medium. Lands in `@agentback/mcp`.

---

## 6. Tasks: design now, build on a trigger

Tasks (`io.modelcontextprotocol/tasks`) is Beta and the only extension whose
stated destination is core. A `tools/call` may answer with a task handle
(`resultType: "task"`), and the client follows it with `tasks/get`,
`tasks/update` and `tasks/cancel`. A task in `input_required` carries MRTR
questions answered through `tasks/update`.

We have none of it, and three things we own already cover most of the ground:
`@agentback/messaging` jobs (durable execution, `timeoutMs`, `cancel()`), the
`ABORT_SIGNAL` seam, and the elicitation envelope. The design questions are
ours, not the spec's: where task state lives under stateless HTTP (app-level
store, as with confirmations and subscriptions), how a task binds to its
principal, and what `@tool({task})` means for the `agents` and `command`
projections.

Write the design doc now. Build when either happens: the SDK's `ext/tasks`
leaves experimental, or the March 2027 release candidate includes Tasks.

---

## 7. Track, with a named trigger

| Item                                           | Why not now                                                                                                                                    | Trigger                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Skills over MCP                                | Beta; client support was not verified. Fits `p1-5-skill-generation.md` well: serve the app's skill as `skill://`.                              | One target host lists it in the client matrix                 |
| Server Cards                                   | The overview says Beta, the repo README says Experimental. Cheap: we already hold `title`, `icons`, `websiteUrl`.                              | The stage conflict resolves, or Events `v1a` signing needs it |
| OAuth Client Credentials                       | Stable. `authentication` has a server-side client-credentials strategy; `mcp-client`/`mcp-host` have no client side. SDK support was not read. | A gateway user asks                                           |
| Enterprise-Managed Authorization               | Stable. Mostly an authorization-server and client concern; we are bring-your-own.                                                              | An enterprise deployment asks                                 |
| MCP Apps `entrypoints`, resource display modes | Draft spec only. Upstream now defines what `openaiUi({entrypoints})` and `displayModes()` model in `mcp-openai`.                               | A dated ext-apps revision; then move them into core `ui:`     |
| Events poll, cursor replay, `v1a` signatures   | No named client.                                                                                                                               | A named client                                                |
| SEP-2792 per-request language preference       | Accepted, not merged.                                                                                                                          | Merge into the draft                                          |

---

## 8. `@agentback/mcp-openai` refresh

The package tracks `900032d`. OpenAI's spec is at 0.3.0 (`8ffe0f6`,
2026-12-15). The package is experimental, so breaking changes are allowed.
Known drift:

- **Mentions.** `mentionSearch()` emits
  `_meta["openai/extensions"]["mentions/search"]`, which is now deprecated in
  favour of the server capability `openai/mentions: {searchTool, searchHint?}`.
- **Elicitation.** On `2026-07-28` the real form schema goes in
  `_meta["openai/elicitation"].requestedSchema`, and the server must require
  both `elicitation.form` and `extensions["openai/elicitation"].form`. New:
  form groups (`x-openai-groups`), accept options, `x-openai-thumbnail`.
- **Entrypoints.** New `deepLink` entrypoint, Desktop only.
- **Capabilities.** Named capabilities go under `extensions` on `2026-07-28`.
  `contributeCapabilities` already writes both `extensions` and `experimental`.

Do it as one pass with a field-by-field diff of `docs/spec.md` between the two
commits. Cost: medium.

---

## 9. Out of scope

- Adding Roots, Sampling or Logging. They are deprecated as of `2026-07-28`.
- Replacing our Events implementation with the SDK's experimental one.
- `mcp-host` aggregating upstream events, and AgentBack as an event
  **receiver**. Both stay as `mcp-events.md` §4 left them.
- The experimental extensions whose identifiers the survey could not verify
  (interceptors, variants, file uploads, filesystems, DPoP, workload identity).

## 10. Risks

| Risk                                                                | Mitigation                                                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The SDK bump 400s ChatGPT's `events/subscribe` (missing `Mcp-Name`) | Run the ChatGPT pass before the bump merges; add a test for a subscribe without the header   |
| The profile guess is wrong for a client that omits the declaration  | Sketch profile stays the default; the profile is stored per subscription                     |
| Events is Beta: breaking changes "should be rare and batched"       | Keep the wire mapping in one module; honour the `revision` string if one appears             |
| OpenAI moves to the SEP wire without notice                         | Re-read the OpenAI Events page at each release; the dual advertisement covers the capability |
| Stage labels disagree between the overview and repo READMEs         | Treat the overview as the reference, as it says it is; recheck before each build             |

## 11. Sequence

Two tracks. Only the second waits on a manual step.

**No gate, start now:**

1. Resource annotations (§4.1).
2. `mcp-openai` refresh (§8).
3. Tasks design doc (§6) and push-mode design (§3.3).

**Gated on the ChatGPT acceptance pass** (manual; open in `TODOS.md`, where it
was skipped for want of a ChatGPT account). It records the three facts in §3.2.

4. SDK 2.6.0 bump (§2).
5. Events alignment (§3.2).
6. URL-mode elicitation (§5).

If nobody can run the pass, the bump can still merge under one condition: say
in the release notes that `events/subscribe` on the stateless mount now needs
the `Mcp-Name` header, and that `protocol: 'legacy'` is the expected rollback
for a client that omits it. The rule lives in `createMcpHandler`, which the
session path does not use; confirm that at the bump. The Events alignment can also still ship, because the
sketch profile stays the default and is unchanged.
