<!-- /autoplan restore point: "/Users/rfeng/Projects/ninemind/agentback/.claude/worktrees/mcp-spec-2026-12/.gstack/tmp/autoplan/worktree-mcp-spec-2026-12-autoplan-restore-20261219-135243.md" -->

## Implementation plan

# Plan 008 — MCP spec refresh: SDK 2.6.0, Events SEP-3415 profile, resource annotations, URL elicitation, OpenAI 0.3.0

**Written against commit:** `dd8f466b`.
**Spec:** [docs/proposals/mcp-spec-2026-12.md](../docs/proposals/mcp-spec-2026-12.md)
(PU-2), backed by [the survey](../docs/proposals/mcp-spec-survey-2026-12.md).
This plan builds that proposal's "adopt now" items in one branch.
**Package(s):** `@agentback/mcp`, `@agentback/mcp-events`,
`@agentback/mcp-http`, `@agentback/mcp-openai`, `@agentback/mcp-inspector`,
`@agentback/testing`, `examples/hello-mcp-apps` (dependency range only).
**Status:** DRAFT, under review.

**Not built here (design docs only, per the proposal):** Tasks (§6) and Events
push mode (§3.3). Each gets a short design proposal in `docs/proposals/`.

**The ChatGPT acceptance pass is not available** (no account; see `TODOS.md`).
The plan therefore uses the proposal's fallback: every Events change this
plan writes is additive or gated behind a profile that today's clients never
select. One change comes with the SDK and is not gated: a 2026-era
`events/subscribe` or `events/unsubscribe` now needs the `Mcp-Name` header
(Step 1, items 3 and 5).

**Who needs each step** (added in review; both reviewers found the plan
argued from the spec and not from a user):

| Step                   | Who needs it                                                                           | What they cannot do today                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1 SDK bump             | every app on `@agentback/mcp`                                                          | get five minors of SDK fixes; the later steps need 2.6.0 APIs                                                          |
| 2 Events `sep` profile | an app whose client follows SEP-3415, such as one built on the MCP SDK's Events client | subscribe at all: that client looks only at `capabilities.extensions`                                                  |
| 3 Resource annotations | an app whose host ranks or filters resources                                           | say which resources are for the user and which for the model                                                           |
| 4 URL elicitation      | an app with a consent or payment page                                                  | send the user to a URL without passing it through the model                                                            |
| 5 OpenAI 0.3.0         | every app that targets ChatGPT with `@agentback/mcp-openai`                            | show an extended form (ChatGPT reports the old shape as unsupported), use deep links, declare mentions the current way |

No step has a named adopter waiting for it. Steps 1 and 5 are maintenance of
shipped packages. Steps 2 to 4 are new surface, shipped as `@experimental`.

**Why Tasks and Events push/poll get documents and not code.** Both need a
standing server-to-client channel or a durable task store, which is a design
decision for the stateless default, and the SDK's server halves of both are
`@experimental`. The design docs state the trigger to build each.

---

## Spike result (done before this plan was written)

The four MCP SDK packages were bumped by hand (`server`/`client` 2.1.0 → 2.6.0,
`node` 2.1.0 → 2.1.3, `express` 2.0.1 → 2.0.3). `pnpm build` passed. The
existing suites of `mcp`, `mcp-http`, `mcp-events`, `mcp-host`, `mcp-client`,
`mcp-connect`, `mcp-openai`, `mcp-inspector`, `testing`, `agents`, `command`
and `introspection` passed unchanged: 74 files, 938 tests.

What that settles:

| Question from the proposal (§2)                            | Answer                                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a server still register its own `events/*` handlers?   | Yes. The existing integration test subscribes on both eras on 2.6.0.                                                                                                      |
| Does top-level `capabilities.events` still reach the wire? | Yes. The bytes-on-the-wire test passes.                                                                                                                                   |
| Does any path connect one server twice (2.3.0 rule)?       | No failure in any suite.                                                                                                                                                  |
| Is `sessionEventStore` now wrong?                          | No. Its tests pass. It is now defence in depth: 2.6.0 names each session's stream uniquely, and the wrapper still refuses a replay that resolves to another session.      |
| Who is hit by the `Mcp-Name` rule?                         | Only a **2026-era** request. The SDK source says the check is "never enforced on legacy traffic". A 2026 client already sends `Mcp-Name` for `tools/call` under SEP-2243. |

---

## Step 1 — SDK bump

1. Keep the range edits from the spike. Bump `@modelcontextprotocol/ext-apps`
   to `^2.2.0` in `examples/hello-mcp-apps` (it is what still resolves
   `server@2.1.0` in the lockfile).
2. Leave `mcp-client-1-*` pins and every peer range alone.
   `packages/testing` keeps its `^2.0.0` peer.
3. New test (`mcp-events` integration, stateless mount): a raw 2026-era `events/subscribe`
   POST **without** `Mcp-Name` answers `400` / `-32020`; the same POST with
   the header reaches our handler. This pins the one behaviour change a
   deployed client can meet.
4. Update the comment on `sessionEventStore` (the `_GET_stream` sentence is
   stale) and the matching CLAUDE.md sentence.
5. Release note, under **Breaking**: "`events/subscribe` and
   `events/unsubscribe` from a 2026-07-28 client now need the `Mcp-Name`
   header (SDK 2.6.0, SEP-3415). A 2025-era client is not affected. Nobody
   has tested ChatGPT against this. Rollback: `protocol: 'legacy'`."
6. Read the SDK changelog for 2.2 through 2.6 once. List each behaviour
   change in the Review record as "covered by test X" or "does not apply".
   The spike shows nothing broke; this shows what changed.

## Step 2 — Events: the SEP-3415 profile

The `sep` profile is `@experimental` in JSDoc, the guide and the release
note: the extension is Beta and the SDK's own halves are experimental, so its
wire may still move.

**Exit rules** (also a TODOS.md entry):

- The `sketch` profile is removed when OpenAI's Events documentation moves to
  the SEP shape (capability under `extensions`, a random `webhook-id`), or
  when a ChatGPT acceptance pass shows the `sep` profile works there.
- The hand-written protocol layer is compared against the SDK's server
  `EventsExtension` when that loses `@experimental`. What AgentBack keeps
  either way is what the SEP leaves to the server: the pinned transport, the
  per-user principal, the `@authorize` voters before every delivery, and the
  verification budgets. The guide leads with that list.

Events stay **best-effort notifications**. There is no replay, and a later
success clears the failure fields, so a healthy status does not prove that no
event was missed. The guide says a receiver that needs completeness must
reconcile against the source. On subscribe, the selected wire is logged at
debug.

### 2.1 Profile selection

```
EventsWire = 'sketch' | 'sep'

request is 2026-era AND declares capabilities.extensions["io.modelcontextprotocol/events"]
   → 'sep'
anything else
   → 'sketch'   (today's bytes, unchanged)
```

- The era test comes free: the SEP defines the extension for `2026-07-28`
  only, so a 2025 connection is always `sketch`.
- The check is a new `declaresExtension(client, id)` in `elicit.ts`, beside
  `hasClientExtension`. It reads `capabilities.extensions[id]` only. The
  existing `hasClientExtension` also accepts `experimental` and stays as it
  is for its current callers. Step 5b uses the same new function.
- A subscription stores its `wire` (new optional field on
  `EventSubscription`; absent means `sketch`, so stored records stay valid).
  A refresh from the other kind of client rewrites it.

### 2.2 What each profile changes

| Surface                       | `sketch` (unchanged) | `sep`                                                                                   |
| ----------------------------- | -------------------- | --------------------------------------------------------------------------------------- |
| Error codes                   | `-32011`…`-32015`    | `-32023`…`-32027` (same five meanings, mapped in `wireError`)                           |
| `webhook-id` on a delivery    | the `eventId`        | `msg_<random>`, minted once at enqueue and stored in the job, so retries reuse it       |
| `deliveryStatus` on a refresh | omitted              | `{active: true, lastDeliveryAt?, lastError, failedSince?}` when the store can supply it |
| `terminated` envelope         | not sent             | sent once, best effort, when a subscription is revoked                                  |

Both profiles, additive:

- Advertise `capabilities.extensions["io.modelcontextprotocol/events"] = {}`
  **and** keep top-level `capabilities.events`. If the app contributed the
  same extension key itself, the existing conflict check decides.
- `events/list` entries already carry `title` and `delivery: ["webhook"]`.

`sep` details that the SDK reference client depends on (found by reading its
source in review):

- **Error `data` is mapped, not only the code.** The SDK client retries a
  verification limit only when `data.limit === 'verification'`, and reads
  `data.retryAfterMs`. Today's `data.limit` values are `'verifications'` and
  `'failed_verifications'`. On `sep`, `toWireError(wire, err)` rewrites both
  to `'verification'` and passes `retryAfterMs` through when the budget knows
  it. `sketch` data is unchanged.
- **`deliveryStatus.lastError` uses only the SEP's six delivery error
  categories.** They are the same six values as our `CallbackFailureReason`.
  The one internal reason outside that set is `'error'` (an unclassified
  failure), and the SDK's result schema rejects an unknown value, which would
  fail the whole refresh. So for `'error'` the status carries `failedSince`
  and **no** `lastError` (the schema allows that). The subscription still
  reads as failing.
- **`recordDelivery` semantics.** The store holds the **internal** reason;
  `deliveryStatus` is mapped to the wire when a refresh is answered.
  `delivered` sets `lastDeliveryAt` and clears the failure fields.
  `final_failure` sets the reason and, if `failedSince` is not set, sets it
  to that time. A retryable failure records nothing. `failedSince` is
  omitted, never `null`.
- **Status lifetime.** Status is keyed by subscription id. A refresh rewrites
  the subscription record and never clears the status. Deleting the
  subscription removes it.
- `resultType: "complete"` needs no work: the SDK stamps it on every
  2026-era result, custom handlers included, on both profiles. One bytes test
  pins it.

### 2.3 Code shape

- `packages/mcp/src/events/wire.ts` (new): the one module that knows both
  profiles. `wireFor(client)`, `toWireError(wire, err)` (code and `data`), the SEP code table,
  `EVENTS_EXTENSION_ID`. `McpEventErrorCodes` stays the internal vocabulary;
  `SepEventErrorCodes` is exported beside it.
- `registerEventsOn`: pass the SDK server to `requestContextFor` (it already
  derives the era from the envelope), compute the wire per request, and hand
  it to `wireError` and `subscribeEvent`.
- `SubscriptionStore` gains two **optional** methods, so a custom store keeps
  compiling:
  `recordDelivery?(id, {at, ok, reason?})` and `deliveryStatus?(id)`.
  `InMemorySubscriptionStore` implements both. `WebhookEventDelivery.attempt`
  calls `recordDelivery` on `delivered` and on `final_failure`.
- `EventDelivery` gains an **optional** `terminate?(sub, error)`.
  `WebhookEventDelivery` implements it: one signed POST of
  `{"type":"terminated","error":{code,message,data}}` with id
  `msg_terminated_<random>`, through the same pinned transport, no retry.
  The emitter calls it (not awaited, errors logged) **after** deleting a
  revoked `sep` subscription, with
  `{code: -32024, message: "Forbidden", data: {reason: "Access revoked"}}`.
  Why no retry: the subscription is gone, so a retry job would have to carry
  the signing secret in the queue payload, which `QueueAdmin` can list.
- `WEBHOOK_DELIVERY_QUEUE` schema gains optional `messageId`. `deliver()`
  sets it for a `sep` subscription; `attempt()` uses `messageId ?? eventId`.
  The dedup job id stays `(subscription, eventId)`.
- Re-emit. Dedup covers pending jobs only (as today). A re-emit of one
  `eventId` after its job finished is a new message on `sep` and gets a new
  `msg_` id: the SEP requires a random id that is not derived from the
  `eventId`. The receiver then dedupes on the body's `eventId`, which is what
  the SEP assigns to the application level. The guide says so.

### 2.4 Deliberately not built

- **`gap` envelope and `truncated: true`.** The proposal called `gap` cheap.
  The SEP says otherwise for us: "For event types that do not support replay,
  where `cursor` is always `null`, `truncated` SHOULD be `false`", and a `gap`
  body carries a fresh cursor we do not have. A dropped delivery shows up in
  `deliveryStatus.lastError` / `failedSince` instead.
- **Suspension** (`active: false`), throttling fields, `v1a` signatures,
  poll, push, `notifications/events/list_changed`.
- **Using the SDK's `EventsExtension`.** Still experimental.

### 2.5 Tests

- Unit (`mcp`): `wireFor` truth table; code mapping is total and one-to-one;
  both capability keys on `server/discover` and `initialize` bytes; a 2026
  client that declares the extension gets `-32023` for an unknown event and a
  client that does not gets `-32011`; a stored subscription without `wire`
  reads as `sketch`.
- Unit (`mcp-events`): `sep` delivery uses `msg_…`, identical across two
  attempts, and still verifies under `verifyWebhook`; `sketch` delivery still
  uses the `eventId`; `terminate` sends one signed envelope and never throws;
  `recordDelivery` gets the internal reason; the wire mapping has a row for
  every internal reason, and `'error'` yields `failedSince` without
  `lastError`.
- Integration (`mcp-events`): a declaring 2026 client subscribes, an emit
  delivers with a `msg_` id, a refresh returns `deliveryStatus`, and a voter
  that flips to deny produces one `terminated` POST and removes the
  subscription. The existing two-era test must pass **unmodified**: that is
  the proof the sketch profile did not move.
- Interop (`mcp-events`, accepted in review as X1): the SDK's own
  `EventsClientExtension` (`@modelcontextprotocol/client/ext/events`, 2.6.0)
  subscribes by webhook to an AgentBack server on the default
  `protocol: 'both'`.
  - Client: the SDK `Client` over `StreamableHTTPClientTransport` to the
    test app's `/mcp`, with a bearer token and
    `versionNegotiation: {mode: 'auto'}` (the SDK client supports Events only
    on the modern era). The app uses the same test
    verifier as the existing integration test, so the principal is a real
    per-user `sub`.
  - Callback: `delivery.url` is `https://receiver.test/hook`. The delivery
    transport is an injected test transport that hands each request to the
    client's `webhookHandler` in process. No `trustedCallbackOrigins`: the
    verification challenge must run.
  - Asserts: the client finds the capability; the challenge reaches the
    client's handler and the subscribe succeeds; one emitted event arrives
    at the client's listener exactly once; a re-delivery of the same job
    is dropped by the client (the test transport hands the first POST to the
    handler, then answers `503`; `backoffMs` is set small); after a delivery
    that fails for good, a refresh returns a `deliveryStatus` the client
    parses; a voter flipped to deny produces a `terminated` envelope the
    client reports through its error path.
  - If the SDK client rejects a server response, that is a finding about the
    `sep` profile, not a reason to weaken the test.
- Each new test is checked once against the reverted fix.

## Step 3 — Resource annotations

The schema puts `annotations` on `Resource` and `ResourceTemplate` (list
entries), on `EmbeddedResource`, and on text, image and audio content blocks.
It does **not** put them on `resources/read` content items. So, unlike the
proposal's sketch, `resourceContent()` gets no `annotations` option.

- `@resource` and `@appResource` take
  `annotations?: {audience?: ('user' | 'assistant')[]; priority?: number; lastModified?: string | Date}`.
- Checked at decoration, with the decorator, class and method in the message:
  `audience` non-empty and only the two roles; `priority` a finite number in
  0–1; `lastModified` a valid date, stored as an ISO 8601 string; no other
  keys.
- Emitted on the `resources/list` entry. The package serves no resource
  templates, so there is nothing else to annotate.
- Tests: the entry carries the annotations; each invalid shape throws at
  decoration; a resource without the option emits no `annotations` key.

## Step 4 — URL-mode elicitation

`elicit.url(key, {message, url})` asks the user to open a URL (a consent or
payment page the model must not see). It resolves when the user accepts, and
throws `elicitation_declined` otherwise, exactly as `ask` does.

- Same rules as `ask`: reserved key `confirm`, one use per key, the tool body
  re-runs from the top, not after a stream tool's first `yield`.
- `url` must parse and be `https:` (or `http:` on a loopback host, for
  development). Checked when called. This is a server-authored URL shown to a
  user; the check stops an accidental `javascript:` or relative value.
- Who can be asked: the same ladder as `ask`, with the mode-aware capability
  the SDK enforces: the client must declare `elicitation.url`. A client that
  declares only `elicitation: {}` or `{form: {}}` gets
  `elicitation_unavailable` (`no-capability`), decided before the SDK would
  raise.
- Wire: `inputRequired.elicitUrl({message, url})` on both eras. On a 2025
  session the SDK shim adds the `elicitationId` that revision needs.
- The accepted answer has no content. It is stored in the envelope's
  `answers` as `true`, so a later round does not ask again.
- Mixed rounds. A pending entry carries its kind (`form` or `url`).
  `suspendForInput` checks the capability **per entry** and builds each with
  `inputRequired.elicit` or `inputRequired.elicitUrl`. If any entry in a round
  cannot be asked, the whole round fails with `elicitation_unavailable`
  before anything is sent. The test client has one `elicitation/create`
  handler that dispatches on `params.mode`.
- **Accept means the user agreed to open the URL. It does not mean the flow
  at that URL finished.** `elicit.url` resolves on accept; the tool then
  checks the outcome itself (for example, looks the payment up) and returns
  an `AgentError` if it is not there. The JSDoc and the guide say this in
  those words. `elicitation/complete` notifications are not built.
- The form path becomes mode-aware too. Today `ask` and `confirm:` test only
  that `capabilities.elicitation` is present. A client that declares only
  `{url: {}}` passes that test and the SDK then refuses the form. One helper,
  `clientElicitModes(client)`, returns `{form, url}` (bare `{}` means form
  only, as the SDK reads it), and `ask`, `confirm:` and `url` all use it.
- `@agentback/testing`: `createTestApp({mcpElicitUrl})` answers URL requests.
  What the test client declares follows the options given: `mcpElicit` alone
  declares `elicitation: {form: {}}` (today it declares bare `{}`, which
  means the same), `mcpElicitUrl` alone declares `{url: {}}`, both declare
  `{form: {}, url: {}}`. That is how a test builds a url-only client.
- `@agentback/mcp-inspector`: a URL question renders the message, the link
  and Accept / Decline, in place of a form. The inspector's manual-mode
  client now declares `elicitation: {form: {}, url: {}}`; without that the
  new gate would answer `elicitation_unavailable` before anything renders.
- `selectTools` already excludes any tool that injects `MCPBindings.ELICIT`.
- One complete flow is tested and is the guide's example: the tool asks by
  URL, the user accepts **before** the external flow finished, the tool finds
  no outcome and returns a retryable `AgentError`; the next call finds the
  outcome and succeeds without asking again.
- Tests: accept, decline and cancel; no `elicitation.url` capability; a
  client with only `elicitation.url` gets `elicitation_unavailable` from
  `ask` and the token dance from a `confirm:` tool;
  in-process call; non-https URL; a form `ask` and a `url` in one call across
  two rounds; a 2025 session through the shim.

## Step 5 — `@agentback/mcp-openai` refresh to spec 0.3.0

Scope is the **server-emitted** wire only, from a field-by-field diff of
`docs/spec.md` between `900032d` and `8ffe0f6` (35 changed sections read; 8
need code) plus OpenAI's `CHANGELOG.md` for what its SDKs removed.
Widget-side APIs (`ui/*` messages, navigation, the Browser Annotation API,
occluding rects) are out of scope.

| #   | Area                 | Spec change (0.3.0)                                                                                                                                                    | Change here                                                                                                                                                                                                                                                               | Breaking? |
| --- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 5a  | Extended forms       | On `2026-07-28` the core `requestedSchema` MUST be `{type:"object",properties:{}}` and the real schema MUST be in `params._meta["openai/elicitation"].requestedSchema` | `@agentback/mcp`: `requestedSchemaFor` becomes `elicitParamsFor`, returning `{requestedSchema, _meta?}`. A test proves `inputRequired.elicit` keeps `_meta` on the wire.                                                                                                  | Wire fix  |
| 5b  | Extended forms       | Server MUST require `elicitation.form` and `extensions["openai/elicitation"].form`                                                                                     | The extended form is sent only when `capabilities.extensions["openai/elicitation"].form` is defined (no `experimental` fallback: this is 2026-only). Otherwise the `standard` form, as today.                                                                             | Narrower  |
| 5c  | Forms                | New `x-openai-groups` and `x-openai-accept-options-property`                                                                                                           | `openaiForm(fields, {groups?, acceptOptions?})`, with the spec's rules checked when the form is built: names exist, unique across groups, non-empty, the accept-options field is a single-select with at least one option and is in no group.                             | No        |
| 5d  | Mentions             | New server capability `openai/mentions: {searchTool, searchHint?}`; the tool marker is deprecated but still read when the capability is absent                         | New `installMentions(app, {searchTool, searchHint?})`: contributes the capability under `extensions` and `experimental` (as settings does), checks at `start()` that the tool exists, returns `Installed`. `mentionSearch()` keeps the marker, so older hosts still work. | No        |
| 5e  | Mentions             | "Mention search now accepts only MCP resource links"; the `["app"]` visibility sentence was deleted                                                                    | Remove `MentionResource` (the `type: 'resource'` item) from `MentionSearchOut`. Keep `visibility: ['app']` (it also keeps the tool out of the agent and CLI projections); fix the JSDoc that says the spec requires it.                                                   | Yes       |
| 5f  | Entrypoints          | New `{type:"deepLink", patterns}`; the tool MUST accept `{url}`                                                                                                        | Add the type, `deepLinkEntrypoint({patterns})` and `DeepLinkIn`. Patterns checked at decoration: http/https, a hostname with a dot, `*.` only as a leading label.                                                                                                         | No        |
| 5g  | Entrypoints          | OpenAI's SDKs removed the `settings` entrypoint (0.2.0), quick actions and `preferredModelDisplayMode` (0.3.0). None was ever in the spec text.                        | Remove `settingsEntrypoint`, `quickAction` and `preferredModelDisplayMode`. A JavaScript caller that still passes one gets a decoration error naming the replacement.                                                                                                     | Yes       |
| 5h  | Settings             | Layout item `kind: "tool"` lost `title`; the button shows the tool's own title                                                                                         | The layout item's `title` becomes optional and deprecated and is never emitted. `start()` warns when the **referenced tool** has no `title` of its own, because that is now the button label.                                                                             | Soft      |
| 5i  | Resource `openai/ui` | New `permissions: {localNetwork?, loopbackNetwork?}` beside the display-mode keys; omitted `availableDisplayModes` now means all modes, fullscreen first               | New `openaiResourceUi({displayModes?, permissions?})`, because one resource can carry only one `openai/ui` fragment. `displayModes(x)` stays as shorthand. JSDoc states the new defaults.                                                                                 | No        |
| 5j  | Docs                 | Spec is 0.3.0 at `8ffe0f6`; "Plugin Onboarding" section removed; icon SHOULD removed                                                                                   | README, JSDoc `@experimental` lines, CLAUDE.md. The missing-icon warning stays as advice, reworded.                                                                                                                                                                       | No        |

Readings of ambiguous text, recorded so a reviewer can disagree:

- "On connections that negotiate an earlier protocol version, MCP Servers
  MUST use `openai/elicitation/create`" sits in the extended-forms section.
  It is read as a rule for **extended** forms. A 2025 client keeps getting the
  `standard` form over plain `elicitation/create`.
- `_meta` goes on the embedded request's `params`, as the spec's example
  shows. The sentence itself does not say which object.
- A group object has `properties` only. The spec defines no step title.
- Not built: a helper for `/.well-known/openai-deep-link-association.json`.
  That file lives on the linked site, which may not be the MCP server.

Details the rows leave open:

- 5c. `openaiForm(fields, {required?, groups?, acceptOptions?})`: the
  existing `required` option stays. "Single-select" means a field whose
  schema is `type: 'string'` with a non-empty `oneOf` of `{const, title}` or a
  non-empty `enum`. That is what `choiceField` without `multiple` builds. A
  `resourceField` or any other shape is refused as an accept-options target.
- 5f. A deep-link entrypoint gets its own input check (`{url}`); it is exempt
  from the "must accept `{}`" check the other non-file entrypoints have.
- 5g. Three decoration errors from `openaiUi`, each with its own test:
  `{type: 'settings'}` → "removed in OpenAI 0.2.0; declare settings with
  installSettings()"; `quickAction` → "removed in OpenAI 0.3.0; there is no
  replacement"; `preferredModelDisplayMode` → "removed in OpenAI 0.3.0; set
  display modes on the resource with openaiResourceUi()". The
  `settingsEntrypoint` export is deleted, so a caller of it fails at import
  or compile time; the release note points to `installSettings()`.

### Step 5 tests

- 5a: on a 2026 client that declares the extension form, the `input_required`
  bytes carry the empty core schema and the real schema under
  `params._meta["openai/elicitation"].requestedSchema`. This test runs first.
  If the SDK drops `_meta`, stop.
- 5b: a client that declares `openai/elicitation` without `.form`, or only
  under `experimental`, gets the `standard` form.
- 5c: each group rule and each accept-options rule throws when the form is
  built; a valid form emits both keys.
- 5d: `installMentions` contributes the capability on `initialize` and
  `server/discover`; an unknown `searchTool` fails `start()`; `uninstall()`
  retracts it. The `searchTool` check also runs when it is installed after
  `start()`, as `installSettings` does. It serves no HTTP path, so its retraction is unit-tested, as
  `installSettings` is.
- 5e: `MentionSearchOut` rejects a `type: 'resource'` item.
- 5f: each invalid pattern throws at decoration; a tool whose input rejects
  `{url}` throws; a valid one emits the entrypoint.
- 5g: a caller that passes a removed option gets the decoration error.
- 5h: the emitted layout has no `title` on a tool item; the warning fires
  only when the tool has no title.
- 5i: permissions alone, display modes alone, and both, on one `openai/ui`
  object.

### Release notes (`docs/releases/unreleased.md`)

- Breaking, `@agentback/mcp-openai` (experimental): `settingsEntrypoint`,
  `quickAction`, `preferredModelDisplayMode` and the `type: 'resource'`
  mention item are removed, following OpenAI 0.2.0 and 0.3.0. Each line names
  the replacement.
- Changed: extended OpenAI forms now travel under `_meta`; the settings
  layout tool `title` is deprecated.
- Changes that compile and fail quietly, each named in the note: a layout
  tool `title` is no longer shown (the tool's own title is); a client that
  declares `openai/elicitation` without `.form` now gets the standard form;
  ChatGPT's default display mode for an `openai/ui` resource is now
  fullscreen. A layout item that still passes `title` logs one deprecation
  warning at `start()`.
- No `agentback update` advisory: the package is experimental and the
  removals fail loudly at decoration or at compile time.
- The package README gets a "what is verified" table: verified by test
  against the spec text, verified against the SDK client, **not verified
  against ChatGPT** (every row, until an acceptance pass runs).

## Step 6 — Design docs and doc surfaces

- `docs/proposals/mcp-tasks.md` and `docs/proposals/mcp-events-push.md`:
  design only. The second covers both stream modes the SEP defines beside
  webhook: push and poll. It also holds the comparison with the SDK's
  server `EventsExtension` (what it lacks, what it would remove) and the
  condition to switch to it.
- `TODOS.md`: X2 (audience annotation on the text twin); the exit rules for
  the `sketch` profile; the three OpenAI readings, each tied to the ChatGPT
  acceptance pass. `plans/README.md` gets the row for this plan.
- Per CLAUDE.md: package READMEs, `docs/packages.md` if a row changes,
  `docs/guides/mcp-events.md`, the elicitation and MCP Apps guides,
  `skills/agentback` references, CLAUDE.md itself, then `pnpm agents-md`.
- `docs/proposals/mcp-events.md` and `mcp-spec-2026-12.md` get a status line
  pointing here, and the proposal's `gap` claim is corrected.

## Step 7 — Developer-experience fixes (from the DX review)

These amend the steps above. Where one conflicts with earlier text, this
section wins.

1. **A runnable five-minute path.** `examples/hello-console` (it already
   mounts the console and the inspector, zero credentials) gets one tool that
   asks by URL, with a local page as the destination. Its README gives the
   exact commands and clicks: start, open the inspector, run the tool, Accept,
   run again.
2. **The URL example checks the outcome first.** Step 4's "next call succeeds
   without asking again" is wrong for a new call: answers live only for the
   rounds of one call. The tool pattern is: look the outcome up; if it is
   there, return; otherwise `elicit.url(...)`, look it up again, and return a
   retryable `AgentError` if it is still missing. The example, the JSDoc and
   the guide all show that order. The Step 4 test follows it.
3. **Capability errors say which capability.** `elicitation_unavailable`
   keeps its code. Its message and `hint` name the tool, the key, the missing
   path (`capabilities.elicitation.url` or `.form`) and the fallback (return
   the link as text; use the `standard` form). Today's text says "the client
   did not declare the elicitation capability", which becomes false for a
   form-only client. Tests assert the path appears in the message.
4. **Every new validation error has a fixed shape**:
   `<api>(<identity>): <field> <constraint> (got <value>). <correction>.`
   This covers resource annotations, the `elicit.url` URL, form groups and
   accept-options, deep-link patterns, and `installMentions` (an unknown
   `searchTool` lists the registered tool names). Each "throws" test asserts
   the field and the correction, not only that it threw.
5. **Migrations, not only replacement names.** The release note and the
   `mcp-openai` README carry before/after code for: the `settings`
   entrypoint → `installSettings({schema, store, layout})`; a mention result
   `{type: 'resource', resourceUri}` → a resource link `{type:
'resource_link', uri, name}`; `preferredModelDisplayMode` →
   `openaiResourceUi({displayModes})`; `quickAction` → delete it.
6. **Mentions recipe.** The README shows `mentionSearch()` on the tool and
   `installMentions(app, {searchTool})` together, and says what each checks.
   `installMentions` also fails `start()` when the named tool does not carry
   the `mentionSearch()` fragment.
7. **One `openai/ui` per resource.** Using `displayModes()` and a second
   `openai/ui` fragment on one resource throws at decoration with a message
   that names `openaiResourceUi({displayModes, permissions})`.
8. **A typed contract for custom Events stores.** `recordDelivery(id, {at:
Date, ok: boolean, reason?: CallbackFailureReason | 'error'}):
Promise<void>` and `deliveryStatus(id): Promise<{lastDeliveryAt?: Date,
lastError?: ..., failedSince?: Date} | undefined>`. `undefined` or a
   missing method means "no status": the wire field is omitted. A rejection
   is logged and never fails a delivery. The guide shows a durable store
   sketch and says a store without these methods loses only `deliveryStatus`.
9. **Names.** The strict helper is `declaresExtensionCapability`; its JSDoc
   and `hasClientExtension`'s each point at the other and state the
   difference. The deep-link input type is `DeepLinkEntrypointIn`, matching
   `FileEntrypointIn`.
10. **Update advisory at release cut.** TODOS.md gets: "when the version is
    cut, add an `agentback update` advisory for the `mcp-openai` 0.3.0
    removals and the `Mcp-Name` rule". A migration is keyed by its target
    version, and this plan does not pick one.

## Step 8 — Engineering fixes (from the Eng review)

These amend the steps above. Where one conflicts with earlier text, this
section wins.

1. **Wire selection lives in the handler closure.** `registerEventsOn` does
   not need the SDK server passed to `requestContextFor`. Each `events/*`
   handler computes the wire from its own `extra` (the request envelope
   carries era and client capabilities for every handler), before anything
   can throw, so errors raised before a subscription exists (`eventPrincipal`,
   unsubscribe not-found) also use the right codes. `subscribeEvent` keeps its
   signature and takes the wire as an optional argument.
2. **The extension key goes through `resolveCapabilities`**, not
   `server.registerCapabilities`. That is where the conflict check lives. An
   app that contributed the same key with the same value is fine; a different
   value fails at `contributeCapabilities` or `start()`, never per request.
3. **`terminate` fires only when `store.delete(id)` returns `true`.** Two
   concurrent emits, or two instances, both reach the delete; one wins. The
   record handed to `terminate` is the one that was checked. If the POST is
   lost, the client learns on its next refresh (Forbidden); the guide says so.
4. **`recordDelivery` has an ordering rule.** `at` is taken **after** the HTTP
   exchange. A store ignores an update when the subscription does not exist,
   when `at` is before the subscription's `createdAt`, or when `at` is not
   later than the last update it applied. So a late write from a slow worker
   cannot undo a later success, and a finished job cannot recreate status for
   a deleted or re-created subscription. The store keeps times as numbers
   (ms), as the rest of `EventSubscription` does; the wire gets ISO strings.
   This replaces the `Date` types in 7.8.
5. **`toWireError` keeps `data` it does not own.** It rewrites `limit` and
   nothing else; `data.feature: 'deliveryMode'` must survive, because the SDK
   client's mode fallback reads it. `retryAfterMs` is new work: the
   verification budget reports the time until its window resets.
6. **No "return the link as text" advice.** It would put a consent or payment
   URL into model-visible output, which is the thing `elicit.url` exists to
   prevent. The `elicitation_unavailable` hint for a URL question says the
   client does not support URL questions and names the capability path. This
   replaces that clause in 7.3.
7. **The inspector's question DTO carries `mode` and `url`.** Today it keeps
   only `message` and `requestedSchema`. `QuestionForm` branches on `mode`.
8. **Interop test API.** The SDK client's receiver is
   `createWebhookHandler()`. Declaring the extension is automatic when the
   extension is installed on the client.
9. **Tests added.**
   - Exact-bytes fixtures for the `sketch` subscribe result, challenge and
     delivery (the existing two-era test uses `toMatchObject`, so an extra
     field would pass it).
   - `sep` codes on the two pre-subscription error paths.
   - A refresh from the other profile rewrites `wire`; a job queued before it
     keeps its id.
   - `terminate`: not sent for a `sketch` subscription; sent once under two
     concurrent emits.
   - A store without `recordDelivery`; one whose `recordDelivery` rejects;
     reversed write completion (failure applied after a later success).
   - An app that contributes the Events extension key.
   - One round that holds a form and a URL question for a form-only client:
     nothing is sent.
   - An extended form is not sent to a 2025 client.
   - The inspector URL round trip through `/tools/{name}/answer`.
10. **Mutation checks rebuild.** Tests run from `dist/`. "Fails once with the
    fix reverted" means: revert, `pnpm -F <pkg> build`, run, restore, build.
11. **Documented limits** (guide): in-memory delivery status is per process;
    a call through `@agentback/mcp-host` cannot ask by URL (the gateway
    declares form only); a client that declares `openai/elicitation.form` and
    ignores `_meta` shows an empty form (unverifiable without ChatGPT, in the
    "what is verified" table).

## Verification

`pnpm verify` green at the end. Each new test fails once with its fix
reverted. No commit and no push unless the owner asks. When the owner asks
for commits, the work is committed one plan step per commit.

## STOP conditions

- The existing two-era Events integration test needs any edit to pass.
- The SDK bump needs a source change outside tests and comments.
- A step needs a new runtime dependency.
- The SDK drops `_meta` from an `input_required` elicitation (Step 5a's
  first test).

<!-- autoplan-accepted:ceo -->

- X1: add an interop test in `packages/mcp-events` where the SDK's `EventsClientExtension` (client 2.6.0) subscribes by webhook to an AgentBack server on the default `protocol: 'both'`, passes the verification challenge, and receives one emitted event exactly once. Verified by that test passing, and by it failing once when the `sep` capability key is removed.
- Commit one plan step per commit, so each of the six steps can be reviewed apart.
- X2 (audience annotation on the text twin of `structuredContent`) is deferred: add a TODOS.md entry; no code in this plan.
- Replaces the commit line above: nothing is committed unless the owner asks. When commits are made, one plan step per commit.
- Adds to X1: the callback is an `https` URL routed by an injected test transport to the client's `webhookHandler`, with no trusted-origin allowlist, so the verification challenge runs.
- X4: the inspector renders a URL-mode question (message, link, Accept / Decline). Verified by an inspector test that answers one.
- Spec review 1 fixes, as replaced in the Implementation plan: `declaresExtension` (extensions key only); `clientElicitModes` makes `ask`, `confirm:` and `url` mode-aware, with a test for a url-only client; `elicit.url` accept is not completion and the tool checks the outcome; a `sep` re-emit gets a new `msg_` id; Step 5 gets one test per row and release notes for the breaking rows; the push design doc covers push and poll.
- Spec review 2 fixes, as replaced in the Implementation plan: on `sep` the error `data` is mapped (`limit: 'verification'`, `retryAfterMs`); `deliveryStatus.lastError` carries only SEP categories and `failedSince` is never null; `recordDelivery` semantics are fixed; the interop test also covers a retry, a `deliveryStatus` refresh and a `terminated` envelope, with `versionNegotiation: {mode: 'auto'}`; the test harness can build a url-only client; the inspector client declares `elicitation.url`; a dropped `_meta` is a STOP condition.
- Spec review 3 fixes, as replaced in the Implementation plan: an unclassified delivery failure reports `failedSince` without `lastError`; the store holds the internal reason and the wire mapping happens on read; delivery status survives a refresh and is removed with the subscription; `resultType` needs one bytes test and no code; a pending elicitation entry carries its kind and the capability gate runs per entry, failing the whole round before anything is sent; 5c defines "single-select" and keeps `required`; 5f has its own input check; 5g has three named decoration errors, each tested.
- Dual-voice fixes, as replaced in the Implementation plan: a "who needs each step" table and the reason Tasks and push/poll are documents; the `Mcp-Name` change is a Breaking release note with `protocol: 'legacy'` as the rollback; an SDK changelog read for 2.2 to 2.6; the `sep` profile is `@experimental`; exit rules for the `sketch` profile and for the hand-written layer, also in TODOS.md; Events are documented as best-effort and the selected wire is logged at debug; one complete URL flow (accept before completion, retryable error, success on the next call) is tested and is the guide's example; release notes name the quiet behaviour changes and a deprecated layout `title` logs once; the `mcp-openai` README says what is and is not verified against ChatGPT.
- Close-check fixes, as replaced in the Implementation plan: the push/poll design doc holds the comparison with the SDK's server `EventsExtension` and the switch condition; TODOS.md gets X2, the `sketch` exit rules and the three OpenAI readings; `plans/README.md` gets this plan's row; the `Mcp-Name` test lives in the `mcp-events` integration suite.

<!-- /autoplan-accepted:ceo -->

## Review record

### CEO phase (Phase 1), Step 0

Methodology read: `plan-ceo-review` ranges 1-600, 601-1200, 1201-1800,
1801-2223 of 2223 (EOF reached). Mode: SELECTIVE EXPANSION (autoplan
override). Review depth: implementation-ready. Landscape research: Aside is
not installed; the sourced survey
(`docs/proposals/mcp-spec-survey-2026-12.md`) is the landscape evidence.

Prior learnings applied: `test-pinned-to-nondefault-config-hides-defect`
(9/10): every new Events and elicitation test runs on the default
`protocol: 'both'`.

#### 0A. Premise challenge

The real problem: three wire contracts moved under AgentBack in the last five
weeks. (1) SEP-3415 went Final and differs from the sketch AgentBack ships.
(2) OpenAI's extension spec reached 0.3.0 and changed where an extended form's
schema travels. (3) The MCP SDK is five minors ahead. The do-nothing cost is
silent: ChatGPT reports an extended form as "unsupported" with no error on the
server side, and a SEP client finds no Events capability where it looks.

The plan fixes the pain directly for (2) and (3). For (1) it fixes it for SEP
clients and keeps the sketch for ChatGPT, whose behaviour nobody here can
test.

| Premise | Claim                                                                          | Receipt                                                                                                     | Verdict                                         |
| ------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| P1      | SDK 2.6.0 needs no source change                                               | spike: 74 files, 938 tests passed `[measured: test2.log]`                                                   | verified                                        |
| P2      | Events capability is top-level today                                           | `packages/mcp/src/mcp.server.ts:2385`                                                                       | verified                                        |
| P3      | `webhook-id` is the `eventId` today                                            | `packages/mcp-events/src/delivery.ts:406`                                                                   | verified                                        |
| P4      | The secret is client-supplied, as the SEP requires                             | `packages/mcp/src/mcp.server.ts:2667`                                                                       | verified                                        |
| P5      | Extended forms go out as the core `requestedSchema`                            | `packages/mcp/src/elicit.ts:472`, `mcp.server.ts:1445`                                                      | verified                                        |
| P6      | Mentions use only the deprecated marker                                        | `packages/mcp-openai/src/mentions.ts:63`                                                                    | verified                                        |
| P7      | ChatGPT still reads top-level `capabilities.events` and `webhook-id = eventId` | OpenAI Events page (survey §Events); no live run, `TODOS.md:400`                                            | **unverified**                                  |
| P8      | A SEP reference client exists to test against                                  | `@modelcontextprotocol/client/ext/events` (`EventsClientExtension`, `@experimental`) in the installed 2.6.0 | verified                                        |
| P9      | `inputRequired.elicit` keeps `_meta` on the wire                               | typed in the SDK; not run                                                                                   | **unverified**; Step 5a's first test settles it |

unverified=2. P7 is why the sketch profile stays the default. P9 is a
test-first item, and a failure there is a STOP.

#### 0B. Existing code leverage

Every step extends a seam that exists: `registerEventsOn` and `wireError`
(Events), `resourceFragment` and the decoration-time checks (annotations),
`Elicitor` and `suspendForInput` (URL elicitation), `contributeCapabilities`
and `installSettings` (the model for `installMentions`). Nothing is rebuilt.
The SDK's server `EventsExtension` is not adopted: it is `@experimental`, it
serves only the SEP shape, and adopting it would drop the sketch profile that
ChatGPT uses.

REALITY: premise-table pass 9 premises, unverified=2 plans/008-mcp-spec-refresh.md:260
REALITY: already-done pass no commit on main touches SEP-3415, `elicitUrl` or `openai/mentions` packages/mcp/src/mcp.server.ts:2374
REALITY: surface-check pass named commands are `pnpm build`, `pnpm test`, `pnpm verify`, `pnpm agents-md` package.json:1
REALITY: binding-decisions pass no branch decisions recorded; CLAUDE.md rules kept (no host vocabulary in the core) CLAUDE.md:1
REALITY: numbers pass 938 tests [measured: spike run] plans/008-mcp-spec-refresh.md:62
REALITY: deferred-asks pass no linked issue plans/008-mcp-spec-refresh.md:1
REALITY: pr-count finding one PR, but six separable steps: commit one step per commit so a reviewer can read them apart plans/008-mcp-spec-refresh.md:43

#### 0C. Dream state

```
CURRENT                      THIS PLAN                       12-MONTH IDEAL
sketch Events only;          SEP profile beside the sketch;  one SEP-conformant Events
SDK 2.1; OpenAI 0.1.x;  -->  SDK 2.6; OpenAI 0.3.0; URL  --> surface in all three modes;
no URL elicitation;          elicitation; annotations;       Tasks; the sketch profile
no resource annotations      Tasks and push designed         retired once ChatGPT moves
```

#### 0D-0G. Scope decisions (auto-decided)

No approach choice was needed in 0D: the two-profile design was fixed by the
proposal and by P7.

HOLD checks: the plan touches more than 8 files, which is inherent in six
wire changes across five packages. Nothing in it can be deferred without
leaving a known wire defect (5a, 5b) or a half-moved package (5g).

| #   | Proposal                                                                                                                                    | Effort | Decision | Principle | Reasoning                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X1  | Interop test: the SDK's own `EventsClientExtension` subscribes to an AgentBack server over the `sep` profile and receives a signed delivery | S      | ACCEPTED | P1, P2    | It is the only independent check of the SEP profile, and it replaces part of the missing ChatGPT pass. One test file; the client is already a dev dependency of `mcp-events`. |
| X2  | Set `annotations.audience: ["assistant"]` on the text twin of `structuredContent` (OpenAI SHOULD)                                           | S      | DEFERRED | P3        | It changes every tool result on every host. That is a core behaviour change that needs its own review.                                                                        |
| X3  | Helper that serves `/.well-known/openai-deep-link-association.json`                                                                         | S      | SKIPPED  | P4        | The file belongs to the linked site, not to the MCP server.                                                                                                                   |
| X4  | Inspector renders a URL-mode question                                                                                                       | S      | KEPT     | P1        | Without it the inspector shows an empty form for a `elicit.url` tool.                                                                                                         |
| X5  | Split into several PRs                                                                                                                      | -      | SKIPPED  | P6        | One branch, one commit per step (REALITY pr-count).                                                                                                                           |

<!-- AUTONOMOUS DECISION LOG -->

## Decision Audit Trail

| #   | Phase | Decision                                                                              | Classification | Principle         | Rationale                                                 | Rejected                               |
| --- | ----- | ------------------------------------------------------------------------------------- | -------------- | ----------------- | --------------------------------------------------------- | -------------------------------------- |
| 1   | CEO   | Mode SELECTIVE EXPANSION                                                              | Mechanical     | autoplan override | fixed by the pipeline                                     | other modes                            |
| 2   | CEO   | X1 interop test with the SDK Events client: accept                                    | Mechanical     | P1, P2            | only independent check of the `sep` profile               | no interop test                        |
| 3   | CEO   | X2 audience annotation on the text twin: defer to TODOS.md                            | Taste          | P3                | changes every tool result on every host                   | build now                              |
| 4   | CEO   | X3 deep-link association helper: skip                                                 | Mechanical     | P4                | file lives on another host                                | build                                  |
| 5   | CEO   | X5 keep one PR, one commit per step                                                   | Mechanical     | P6                | steps share the SDK bump                                  | split PRs                              |
| 6   | CEO   | Apply all 35 spec-review issues                                                       | Mechanical     | P1                | each cited source and changed the build or the tests      | leave as written                       |
| 7   | CEO   | "Who needs it" table; drop no step                                                    | Mechanical     | P1                | both voices; the owner asked for the whole proposal       | drop Step 3                            |
| 8   | CEO   | `Mcp-Name` as a Breaking note with a named rollback                                   | Mechanical     | P1                | the one ungated change                                    | plain note                             |
| 9   | CEO   | `sep` profile `@experimental`; exit rules for `sketch`                                | Mechanical     | P1                | both voices                                               | no exit rule                           |
| 10  | CEO   | No published conformance statement                                                    | Taste          | P3                | tests carry the value; a statement is marketing           | publish one                            |
| 11  | CEO   | Events documented best-effort; no recovery workflow                                   | Taste          | P3                | replay is out of scope                                    | build recovery                         |
| 12  | CEO   | Do not file questions on OpenAI's repository                                          | Mechanical     | owner's call      | outward-facing action                                     | file them                              |
| 13  | CEO   | UC1 split releases: not decided, owner's direction kept                               | User Challenge | -                 | both voices recommend a split                             | -                                      |
| 14  | CEO   | Log the selected wire at debug on subscribe                                           | Mechanical     | P2                | one line, answers a support question                      | none                                   |
| 15  | DX    | Persona: backend developer with a running MCP app; mode DX POLISH; target Competitive | Mechanical     | P6                | an enhancement to a shipped product                       | EXPANSION                              |
| 16  | DX    | Accept all 9 Codex DX findings as Step 7.1 to 7.9                                     | Mechanical     | P1                | each is in the blast radius and small                     | leave errors unspecified               |
| 17  | DX    | Runnable path lives in `examples/hello-console`                                       | Mechanical     | P4                | it already mounts the inspector                           | a new example                          |
| 19  | Eng   | Keep the original file arrangement                                                    | Mechanical     | owner's direction | a smaller one drops a step                                | drop Step 3                            |
| 20  | Eng   | Accept all native and Codex Eng findings as Step 8                                    | Mechanical     | P1, P5            | each has file:line evidence                               | leave as written                       |
| 21  | Eng   | Do not fix the pre-existing refresh-versus-revocation race here                       | Taste          | P3                | not introduced or worsened by this plan                   | conditional delete by revision         |
| 18  | DX    | `agentback update` advisory deferred to the release cut                               | Taste          | P3                | a migration is keyed by a version this plan does not pick | write it now against a guessed version |

<!-- autoplan-accepted:ceo -->

- X1: add an interop test in `packages/mcp-events` where the SDK's `EventsClientExtension` (client 2.6.0) subscribes by webhook to an AgentBack server on the default `protocol: 'both'`, passes the verification challenge, and receives one emitted event exactly once. Verified by that test passing, and by it failing once when the `sep` capability key is removed.
- Commit one plan step per commit, so each of the six steps can be reviewed apart.
- X2 (audience annotation on the text twin of `structuredContent`) is deferred: add a TODOS.md entry; no code in this plan.
- Replaces the commit line above: nothing is committed unless the owner asks. When commits are made, one plan step per commit.
- Adds to X1: the callback is an `https` URL routed by an injected test transport to the client's `webhookHandler`, with no trusted-origin allowlist, so the verification challenge runs.
- X4: the inspector renders a URL-mode question (message, link, Accept / Decline). Verified by an inspector test that answers one.
- Spec review 1 fixes, as replaced in the Implementation plan: `declaresExtension` (extensions key only); `clientElicitModes` makes `ask`, `confirm:` and `url` mode-aware, with a test for a url-only client; `elicit.url` accept is not completion and the tool checks the outcome; a `sep` re-emit gets a new `msg_` id; Step 5 gets one test per row and release notes for the breaking rows; the push design doc covers push and poll.
- Spec review 2 fixes, as replaced in the Implementation plan: on `sep` the error `data` is mapped (`limit: 'verification'`, `retryAfterMs`); `deliveryStatus.lastError` carries only SEP categories and `failedSince` is never null; `recordDelivery` semantics are fixed; the interop test also covers a retry, a `deliveryStatus` refresh and a `terminated` envelope, with `versionNegotiation: {mode: 'auto'}`; the test harness can build a url-only client; the inspector client declares `elicitation.url`; a dropped `_meta` is a STOP condition.
- Spec review 3 fixes, as replaced in the Implementation plan: an unclassified delivery failure reports `failedSince` without `lastError`; the store holds the internal reason and the wire mapping happens on read; delivery status survives a refresh and is removed with the subscription; `resultType` needs one bytes test and no code; a pending elicitation entry carries its kind and the capability gate runs per entry, failing the whole round before anything is sent; 5c defines "single-select" and keeps `required`; 5f has its own input check; 5g has three named decoration errors, each tested.
- Dual-voice fixes, as replaced in the Implementation plan: a "who needs each step" table and the reason Tasks and push/poll are documents; the `Mcp-Name` change is a Breaking release note with `protocol: 'legacy'` as the rollback; an SDK changelog read for 2.2 to 2.6; the `sep` profile is `@experimental`; exit rules for the `sketch` profile and for the hand-written layer, also in TODOS.md; Events are documented as best-effort and the selected wire is logged at debug; one complete URL flow (accept before completion, retryable error, success on the next call) is tested and is the guide's example; release notes name the quiet behaviour changes and a deprecated layout `title` logs once; the `mcp-openai` README says what is and is not verified against ChatGPT.
- Close-check fixes, as replaced in the Implementation plan: the push/poll design doc holds the comparison with the SDK's server `EventsExtension` and the switch condition; TODOS.md gets X2, the `sketch` exit rules and the three OpenAI readings; `plans/README.md` gets this plan's row; the `Mcp-Name` test lives in the `mcp-events` integration suite.

<!-- /autoplan-accepted:ceo -->

#### 0H. Spec review loop

Review 1 (independent subagent, both inputs read in full): 6/10, FAIL on
Completeness, Consistency, Clarity and Feasibility; Scope PASS. 17 issues.
All 17 accepted and applied to the Implementation plan:

| Issue                                                                                | Fix applied                                                                                                  |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| X1 not buildable: callback must be `https`, and a trusted origin skips the challenge | `https` URL + injected transport to the client's handler, no allowlist; client transport and principal named |
| Step 5 had no tests                                                                  | "Step 5 tests" added, one line per row                                                                       |
| Breaking rows had no release note                                                    | "Release notes" added                                                                                        |
| Re-emit on `sep` undefined                                                           | stated: new `msg_` id, receiver dedupes on `eventId` (SEP: the id must not derive from `eventId`)            |
| Form mode not mode-aware (`{url: {}}` only client)                                   | `clientElicitModes` used by `ask`, `confirm:` and `url`; test added                                          |
| `elicit.url` completion unspecified                                                  | accept is not completion; the tool checks the outcome                                                        |
| Commit rule contradiction                                                            | no commit unless asked; one step per commit when asked                                                       |
| "Additive or gated" overclaim                                                        | reworded: the `Mcp-Name` rule is not gated                                                                   |
| Poll not designed                                                                    | the push design doc covers push and poll                                                                     |
| X4 missing from accepted scope                                                       | added                                                                                                        |
| `extensions`-only check unnamed                                                      | `declaresExtension`                                                                                          |
| Templates clause                                                                     | deleted: no templates served                                                                                 |
| 5h warning looked inverted                                                           | warns when the referenced tool has no title                                                                  |
| 5e symbol unnamed                                                                    | `MentionResource`                                                                                            |

The reviewer also confirmed from source that `normalizeElicitInputParams`
spreads its input, so `_meta` should survive (premise P9 stays "unverified
until run"), and that the challenge POST carries the four headers the SDK
receiver needs.

Review 2 (same instructions, amended inputs): 7/10, not PASS. 10 issues,
all accepted and applied. The ones that change the build: `sep` must map
error `data`, not only codes (the SDK client retries only on
`data.limit === 'verification'`); an internal `'error'` reason in
`deliveryStatus.lastError` would fail the SDK client's refresh; the inspector
client must declare `elicitation.url` or X4 can never render; the test harness
needed a way to build a url-only client. The reviewer confirmed from source
that the in-process callback routing, the challenge, the wire shapes, the
retry dedupe, `clientElicitModes` and the `confirm:` fallback are feasible.

Review 3 (last of the three allowed): 7/10, FAIL on Consistency and
Clarity; Completeness had 1 issue; Scope and Feasibility PASS. 8 issues, all
accepted and applied. issues verified: 8 of 8 (applied edits checked against
the plan text, not a new verdict). The spec was not re-reviewed after these
edits. Totals over three reviews: 35 issues found, 35 applied, 0 remaining
as reported; latest score 7/10.

#### 0H approval and 0I

Documents approved for the pipeline (auto-decided, P6). 0I, what the
implementer hits by hour: hour 1, the baseline-clean worktree and the 2.6.0
type surface; hours 2-3, `wireFor` needs the client capabilities inside the
`events/*` handlers, which today do not build a request context with the SDK
server; hours 4-5, the interop test (the SDK client's expectations found in
review); hour 6+, doc surfaces. Human team: about 5 days. CC: about 4 hours.

#### CEO dual voices

Claude subagent: 11 findings (0 critical, 5 high, 6 medium). Codex
(gpt-6-astra, completed): 6 findings (4 high, 2 medium).

```
CEO DUAL VOICES — CONSENSUS TABLE:
  Dimension                            Claude    Codex     Consensus
  1. Premises valid?                   partly    partly    CONFIRMED: two premises rest on an untested ChatGPT
  2. Right problem to solve?           partly    no        DISAGREE: both want a user named; Codex doubts the thesis
  3. Scope calibration correct?        split it  split it  CONFIRMED: both would separate maintenance from new surface
  4. Alternatives explored?            no        no        CONFIRMED: SDK EventsExtension dismissed too briefly
  5. Competitive risks covered?        no        no        CONFIRMED: the SDK is the competitor
  6. 6-month trajectory sound?         no exit   no exit   CONFIRMED: two profiles with no retirement rule
```

| Finding                                               | Voices | Disposition                                                                                                                                                          |
| ----------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No user named for any step                            | both   | Accepted: "who needs each step" table. No step is dropped.                                                                                                           |
| Split into two releases (maintenance first)           | both   | **User Challenge UC1.** Not auto-decided. The owner asked for the whole proposal; that stands. One commit per step keeps the split cheap.                            |
| Ungated `Mcp-Name` change, untestable client          | Claude | Accepted: Breaking note + named rollback.                                                                                                                            |
| `sep` has no user on day one; wire may move           | Claude | Accepted: `@experimental`.                                                                                                                                           |
| Two profiles, no exit                                 | both   | Accepted: exit rules in the plan and TODOS.md.                                                                                                                       |
| SDK `EventsExtension` dismissed in two words          | both   | Accepted: comparison and switch trigger go in the push/poll design doc.                                                                                              |
| Spike shows no breakage, not no change                | Claude | Accepted: changelog read (Step 1, item 6).                                                                                                                           |
| Ambiguous readings decide host wire                   | Claude | Partly accepted: TODOS.md entry ties each reading to the acceptance pass. Filing questions on OpenAI's repository is an outward action for the owner; not done here. |
| Interop as the frame, published conformance statement | Claude | Taste: the tests are kept; no marketing statement is written.                                                                                                        |
| Events status can hide a missed event                 | Codex  | Accepted: documented as best-effort; no recovery workflow is built (replay is out of scope).                                                                         |
| URL elicitation stops before the outcome              | Codex  | Accepted: one complete flow tested and documented.                                                                                                                   |
| "Fails loudly" misses quiet changes                   | Codex  | Accepted: release notes name them; one deprecation warning.                                                                                                          |
| OpenAI package cannot be validated                    | Codex  | Accepted: "what is verified" table in the README.                                                                                                                    |

#### CEO review sections

**Current scope.** Mode SELECTIVE EXPANSION. Accepted: X1, X4 and the fixes
above. Deferred: X2. Rejected: X3, X5. Pending for the owner: UC1.

1. **Architecture.** One new module (`events/wire.ts`) holds everything that
   differs between the two Events profiles; the handlers, the store and the
   delivery worker stay single. URL elicitation extends the existing
   suspend/re-run loop and adds no second mechanism. No new coupling between
   packages: `mcp-events` still depends on `mcp`, never the reverse. First
   thing to break at 10x load is unchanged (the in-memory queue). Rollback is
   `protocol: 'legacy'` for the SDK-level change and a version pin otherwise.
   No issues found beyond those already fixed.

```
 2026 client --declares ext--> registerEventsOn --wireFor()--> 'sep'    : SEP codes, msg_ id,
 2025 / other ---------------> registerEventsOn                'sketch'   deliveryStatus, terminated
                                      |
                               subscribeEvent --store(wire)--> SubscriptionStore <-- recordDelivery
                                      |                                               ^
                               EVENT_DELIVERY (port) --> WebhookEventDelivery --------+
                                      ^                    (pinned transport, signing)
                               emitter: voters -deny-> delete -> terminate? (sep only)
```

2. **Error and rescue.** See the registry below. One gap found and fixed in
   the plan: an unclassified failure would have reported healthy.
3. **Security.** New inputs: the URL in `elicit.url` (server-authored,
   scheme-checked), deep-link patterns (checked at decoration), `permissions`
   keys (fixed set). The `terminated` POST goes through the pinned transport
   and is signed, so it adds no new SSRF path. No secret enters a queue
   payload: that is why `terminated` is not retried. A `/cso` pass runs on the
   code. No High findings at plan level.
4. **Data flow and edge cases.** Refresh from the other kind of client
   rewrites `wire`; a delivery already queued keeps the id it was minted
   with. Status survives refresh. Mixed form and URL rounds fail as a whole
   before anything is sent. A double accept of a URL question is covered by
   the envelope's `answers`. All mapped; none unhandled.
5. **Code quality.** The plan reuses the settings pattern for mentions and
   the fragment pattern for annotations. Risk: `registerEventsOn` grows;
   keep the profile branches inside `wire.ts`. No new abstraction with one
   user except `EventsWire` itself, which has two.
6. **Tests.** Each step lists its tests; every new test is checked once
   against the reverted fix; all run on the default `protocol: 'both'`. The
   2am test is the interop test. Gap closed in review: Step 5 had none.
7. **Performance.** `recordDelivery` is one store write per final outcome,
   not per attempt. `wireFor` reads capabilities already parsed. No new
   connection or query. No issues found.
8. **Observability.** `terminate` failures and status-mapping drops log under
   the existing events namespaces; `onDeliveryResult` already reports every
   attempt. One addition accepted: log the selected wire at debug on
   subscribe, so "which profile did this client get" has an answer.
9. **Deployment.** No migration. Stored subscriptions without `wire` read as
   `sketch`. The one mixed-version risk: an old process delivering a `sep`
   subscription uses the `eventId` as `webhook-id`; acceptable during a
   rolling deploy and noted in the release note.
10. **Trajectory.** Reversibility 4/5: every change is additive or gated,
    except the mcp-openai removals (experimental). Debt: two Events profiles,
    with exit rules written. Retrospective on cherry-picks: X1 carried the
    review; reading the SDK client for it found four defects before any code
    was written.

#### Error & Rescue Registry

| Codepath              | What can go wrong                               | Class / code                         | Rescued?                                 | Caller sees                          |
| --------------------- | ----------------------------------------------- | ------------------------------------ | ---------------------------------------- | ------------------------------------ |
| `wireFor`             | no capabilities on the request (2025 stateless) | none                                 | yes: `sketch`                            | today's bytes                        |
| `toWireError`         | an internal code with no SEP row                | none                                 | yes: unit test proves the table is total | n/a                                  |
| `recordDelivery`      | store throws                                    | any                                  | yes: logged, delivery outcome unchanged  | nothing                              |
| `deliveryStatus` read | store lacks the method                          | none                                 | yes: field omitted                       | no status                            |
| `terminate`           | callback unreachable                            | transport error                      | yes: logged, not retried                 | nothing (subscription already gone)  |
| `elicit.url`          | bad URL                                         | `ElicitMisuseError`                  | no: programmer error, thrown at call     | 500 `internal_error`                 |
| `elicit.url`          | client lacks `elicitation.url`                  | `AgentError elicitation_unavailable` | yes                                      | typed error                          |
| `elicitParamsFor`     | SDK drops `_meta`                               | none                                 | STOP condition, caught by the first test | n/a                                  |
| `installMentions`     | unknown `searchTool`                            | `Error` at `start()`                 | no: fails start, by design               | start failure                        |
| `openaiUi`            | removed option passed                           | decoration `Error`                   | no: by design                            | start failure naming the replacement |

#### Failure Modes Registry

| Codepath        | Failure mode                   | Rescued? | Test? | User sees                                       | Logged?           |
| --------------- | ------------------------------ | -------- | ----- | ----------------------------------------------- | ----------------- |
| `sep` delivery  | unclassified failure           | yes      | yes   | `failedSince`, no `lastError`                   | yes               |
| `sep` subscribe | verification budget hit        | yes      | yes   | `-32025`, `limit: 'verification'`               | yes               |
| revocation      | `terminated` POST fails        | yes      | yes   | nothing; next refresh fails                     | yes               |
| URL round       | one entry unsupported          | yes      | yes   | `elicitation_unavailable`                       | no (caller error) |
| extended form   | client lacks `.form`           | yes      | yes   | standard form                                   | no                |
| rolling deploy  | old worker, `sep` subscription | no       | no    | `webhook-id` is the `eventId` for that delivery | no                |

The last row is visible to the receiver as a non-`msg_` id and ends with the
deploy. 0 critical gaps.

#### NOT in scope

- Deferred (TODOS.md): X2 audience annotation on the text twin; the ChatGPT
  acceptance pass; the three OpenAI readings; exit rules for `sketch`.
- Rejected: X3 deep-link association helper; X5 several PRs; a published
  conformance statement; an Events recovery workflow; filing upstream issues.
- Design only: Tasks; Events push and poll.

#### What already exists

`registerEventsOn`, `wireError`, `SubscriptionStore`, `WebhookEventDelivery`,
the pinned transport and signing (Events); `Elicitor`, `suspendForInput`, the
signed envelope (elicitation); `resourceFragment` and decoration checks
(annotations); `contributeCapabilities`, `installSettings`, `openaiUi`,
`openaiForm` (OpenAI). All reused.

#### Dream state delta

After this plan: webhook Events conform to the SEP for a client that asks,
tested against the SDK's client; push, poll and Tasks are designed; the
OpenAI package is at 0.3.0. Still missing against the 12-month ideal: the
other two delivery modes, Tasks, a live ChatGPT check, and the retirement of
the sketch profile.

REALITY rows are listed under 0B above. PLAN_REALITY: phase=ceo rows=7/7
missing=none unverified=2 verdict=complete.

```
+====================================================================+
|            MEGA PLAN REVIEW — COMPLETION SUMMARY                   |
+====================================================================+
| Mode selected        | SELECTIVE EXPANSION                         |
| System Audit         | clean worktree, baseline verify green       |
| Step 0               | 9 premises, 2 unverified; 5 scope proposals |
| Section 1  (Arch)    | 0 issues found                              |
| Section 2  (Errors)  | 10 error paths mapped, 0 GAPS               |
| Section 3  (Security)| 0 issues found, 0 High severity             |
| Section 4  (Data/UX) | 5 edge cases mapped, 0 unhandled            |
| Section 5  (Quality) | 1 issue found (keep branches in wire.ts)    |
| Section 6  (Tests)   | per-step lists, 0 gaps after review         |
| Section 7  (Perf)    | 0 issues found                              |
| Section 8  (Observ)  | 1 gap found (log the wire), accepted        |
| Section 9  (Deploy)  | 1 risk flagged (rolling deploy id)          |
| Section 10 (Future)  | Reversibility: 4/5, debt items: 1           |
| Section 11 (Design)  | SKIPPED (no UI scope)                       |
+--------------------------------------------------------------------+
| NOT in scope         | written (11 items)                          |
| What already exists  | written                                     |
| Dream state delta    | written                                     |
| Error/rescue registry| 10 rows, 0 CRITICAL GAPS                    |
| Failure modes        | 6 total, 0 CRITICAL GAPS                    |
| TODOS.md updates     | 4 items proposed                            |
| Scope proposals      | 5 proposed, 2 accepted                      |
| CEO plan             | written                                     |
| Outside voice        | codex completed (6 findings)                |
| Lake Score           | N/A                                         |
| Diagrams produced    | 2 (architecture, dream state)               |
| Stale diagrams found | 0                                           |
| Unresolved decisions | 1 (UC1, for the owner)                      |
| Reality rows         | 7/7 rows, 2 unverified                      |
+====================================================================+
```

#### Phase 1 close, and what the guard certified

Phase 1 (CEO) was closed by the procedure: close packet prepared, read in
full twice (`autoplan-ceo-QILBU4`, `autoplan-ceo-DqoVuG`), three omissions
fixed. The report text was written twice next to the `autoplan-published`
marker; the harness may have stored that text as narration, not as a
message, so the owner gets the Phase 1 outcome again in the final report. Phase 2 (Design) is skipped: no UI scope.

The autoplan publication guard then refused the Phase 2.5 driver Read with
`close_required` on Claude Code 2.1.351, both times. It did not count either
close-packet Read. I did not work around it. Phases 2.5 (DX) and 3 (Eng) run
through the standalone `plan-devex-review` and `plan-eng-review` skills.
**The autoplan guard certified nothing after Phase 1.**

### DX review (standalone `plan-devex-review`, DX POLISH)

Every gate question was auto-decided with the recommended option, on the
owner's instruction to accept recommendations where confident. Nothing was
asked. Product type: Library/SDK (framework). Mode: DX POLISH.

```
TARGET DEVELOPER PERSONA
========================
Who:       a backend developer who already runs an AgentBack MCP server for
           a host such as ChatGPT or Claude; second lens, the coding agent
           that edits that app
Context:   upgrading for one of the new surfaces (URL question, SEP Events,
           OpenAI 0.3.0)
Tolerance: about 10 minutes to see the new feature work locally
Expects:   a runnable example, typed APIs, errors that say what to change
```

**Developer perspective (prediction from the plan and the repository, not an
observation).** I bump the packages and my ChatGPT app fails at start:
`openaiUi` no longer takes my settings entrypoint. The message tells me a
function name. It does not tell me that the function needs a schema and a
store, so I go and read the README. Then I try the new URL question. The
guide has a snippet, but `examples/hello-mcp` serves its elicitation tool
over stdio only, so I cannot click through it. I write my own tool, accept
the question in the inspector, and the tool says the payment is missing. I
run it again and it asks again. I do not know if that is my bug.

**Competitive benchmark.** No web research was run; the comparison is of DX
choices, not measured times.

| Tool                      | Start → result                                   | Evidence                                        | DX choice                                               |
| ------------------------- | ------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------- |
| MCP TypeScript SDK 2.6    | install → `inputRequired.elicitUrl` in a handler | docs read, not timed                            | low-level builder; the developer writes the re-run loop |
| AgentBack today           | upgrade → no URL question possible               | source                                          | n/a                                                     |
| AgentBack after this plan | upgrade → URL question answered in the inspector | estimate: 4 min with Step 7.1, about 15 without | `elicit.url` + a runnable example                       |

Target: Competitive (2 to 5 minutes), on the clock "packages upgraded → URL
question answered in the built-in inspector". Magical moment: the inspector
renders the question and the link with no host and no credentials, delivered
by `examples/hello-console` (Step 7.1).

**Journey map**

```
STAGE          | DEVELOPER DOES                         | FRICTION                          | STATUS
1. Discover    | reads release notes                    | quiet changes were unnamed        | fixed (dual voices)
2. Install     | bumps @agentback/*                     | none                              | ok
3. Hello World | runs hello-console, clicks the tool    | no runnable path existed          | fixed (7.1)
4. Real Usage  | writes a consent tool                  | repeated-consent loop             | fixed (7.2)
5. Debug       | reads elicitation_unavailable          | message named the wrong cause     | fixed (7.3, 7.4)
6. Upgrade     | hits the mcp-openai removals           | a name, not a migration           | fixed (7.5); advisory deferred (7.10)
```

**First-time developer report (prediction).** T+0:00 bumps packages, start
fails with the removed-option error. T+2:00 finds the before/after in the
README. T+4:00 runs `hello-console`, opens the inspector, runs the URL tool,
sees the link. T+5:00 accepts; the tool reports the outcome missing with
`retryable`; runs it again after finishing the page; it returns without
asking. Addressed by 7.1, 7.2, 7.5.

**Passes**

| #   | Pass            | Before | After | What changed                                                       |
| --- | --------------- | ------ | ----- | ------------------------------------------------------------------ |
| 1   | Getting started | 5      | 8     | 7.1 runnable path                                                  |
| 2   | API design      | 7      | 8     | 7.7, 7.9                                                           |
| 3   | Error messages  | 5      | 8     | 7.3, 7.4                                                           |
| 4   | Documentation   | 7      | 8     | 7.5, 7.6, 7.8                                                      |
| 5   | Upgrade path    | 5      | 7     | 7.5; advisory deferred to the release cut                          |
| 6   | Dev environment | 8      | 8     | `createTestApp({mcpElicitUrl})`, typed surfaces; no issues         |
| 7   | Community       | 6      | 6     | out of scope for this plan                                         |
| 8   | DX measurement  | 4      | 4     | out of scope; `/devex-review` after shipping can time the 7.1 path |

```
ERROR PATH MATRIX (agent-ready-v1), as planned after Step 7
Path                               | Class      | what | fix  | recovery | code | context | trace | redaction | channel | Cap
elicit.url bad URL                 | usage      | pass | pass | N/A      | pass | N/A     | N/A   | pass      | pass    | -
elicit.url, client lacks .url      | usage      | pass | pass | pass     | pass | pass    | N/A   | pass      | pass    | -
openaiUi removed option            | usage      | pass | pass | N/A      | fail | N/A     | N/A   | pass      | pass    | - (no stable code on a decoration Error; existing convention)
events/subscribe over budget (sep) | runtime    | pass | pass | pass     | pass | pass    | N/A   | pass      | pass    | -
recordDelivery store throws        | unexpected | pass | N/A  | pass     | N/A  | pass    | pass  | pass      | pass    | - (logged; delivery outcome unchanged)
```

Before Step 7, the second row was CAP6 (the fix named the wrong capability)
and the first, third and `installMentions` paths had no specified text.

**Outside voice (Codex, completed): 9 findings (4 high, 4 medium, 1 low).**
All nine are in scope for DX POLISH and all are accepted: they became 7.1 to
7.9. No cross-model tension: my own pass had found 7.1, 7.3, 7.4 and 7.10;
Codex added the repeated-consent loop (7.2), which is the most valuable DX
finding in this review.

**NOT in scope (DX).** Telemetry or a TTHW timer; a hosted playground; a
codemod for the removals (they are few and each needs judgement); community
channels.

**What already exists (DX).** `AgentError` with `hint`/`retryable`;
decoration-time errors that name class and method; the inspector's question
UI; `createTestApp`; `examples/hello-console`; the release-notes file.

## DX Review Scorecard

```
+====================================================================+
|              DX PLAN REVIEW — SCORECARD                             |
+====================================================================+
| Dimension            | Score  | Prior  | Trend  |
|----------------------|--------|--------|--------|
| Getting Started      |  8/10  |   —    |   —    |
| API/CLI/SDK          |  8/10  |   —    |   —    |
| Error Messages       |  8/10  |   —    |   —    |
| Documentation        |  8/10  |   —    |   —    |
| Upgrade Path         |  7/10  |   —    |   —    |
| Dev Environment      |  8/10  |   —    |   —    |
| Community            |  6/10  |   —    |   —    |
| DX Measurement       |  4/10  |   —    |   —    |
+--------------------------------------------------------------------+
| TTHW                 | ~4 min (estimate) | ~15 min (estimate) |      |
| Competitive Rank     | Competitive                                  |
| Magical Moment       | designed via examples/hello-console          |
| Product Type         | Library/SDK                                  |
| Mode                 | POLISH                                       |
| Overall DX           |  7/10  (initial 6/10)                        |
+====================================================================+
| Zero Friction      | covered (7.1)                                  |
| Learn by Doing     | covered (7.1, 7.2)                             |
| Fight Uncertainty  | covered (7.3, 7.4)                             |
| Opinionated + Escape Hatches | covered (`protocol: 'legacy'`)       |
| Code in Context    | covered (7.5, 7.6)                             |
| Magical Moments    | covered                                        |
| Agents Are Users   | covered (typed codes, hints)                   |
+====================================================================+
```

DX Measurement is below 6: the plan adds no way to measure onboarding time.
That is accepted debt for a 0.x framework; `/devex-review` after shipping is
the check. Unresolved decisions from this review: none.

```
DX IMPLEMENTATION CHECKLIST
============================
[ ] hello-console URL tool runs with zero credentials (7.1)
[ ] The URL example checks the outcome before asking (7.2)
[ ] elicitation_unavailable names the missing capability path (7.3)
[ ] Every new validation error follows the fixed shape, asserted in tests (7.4)
[ ] Before/after migrations in the release note and README (7.5)
[ ] Mentions recipe; installMentions checks the fragment (7.6)
[ ] Second openai/ui fragment names openaiResourceUi (7.7)
[ ] Typed store contract + durable-store sketch in the guide (7.8)
[ ] declaresExtensionCapability, DeepLinkEntrypointIn (7.9)
[ ] TODOS.md: update advisory at release cut (7.10)
```

### Eng review (standalone `plan-eng-review` method, run by hand)

The `plan-eng-review` skill is not registered with the Skill tool in this
session, so its method was read from the installed skill files and run by
hand. Every decision was auto-decided on the owner's instruction. Two
reviewers: a native source-checking reviewer (37 tool uses, file:line
evidence) and Codex (completed).

**Step 0, scope challenge.** About 30 changed files and 1 new module
(`events/wire.ts`), 3 new helpers. The complexity gate trips on file count.
Structure question, auto-decided: keep the original arrangement. A smaller
one would drop a step, and the owner asked for the whole proposal (UC1 is
still open). Scope accepted as-is. What already solves each sub-problem is
listed under "What already exists". Search check: no new architectural
pattern, infrastructure or concurrency approach; skipped.

REALITY: premise-table pass 9 premises, unverified=2 (ChatGPT behaviour; a host that ignores `_meta`) plans/008-mcp-spec-refresh.md:1
REALITY: already-done pass `git log dd8f466b..origin/main` over the six packages is empty (fetched 2026-12-19) packages/mcp/src/mcp.server.ts:2374
REALITY: surface-check finding the plan named `webhookHandler`; the SDK API is `createWebhookHandler()`; fixed in 8.8 (SDK source: `@modelcontextprotocol/client@2.6.0` `dist/ext/events/index.mjs`, line 1704) packages/mcp-events/src/**tests**/integration/sdk-events-client.integration.ts:72
REALITY: binding-decisions pass no branch decisions recorded; owner direction "whole proposal, no commits" kept plans/008-mcp-spec-refresh.md:23
REALITY: numbers pass 938 tests [measured: spike run] plans/008-mcp-spec-refresh.md:62
REALITY: deferred-asks pass no linked issue plans/008-mcp-spec-refresh.md:1
REALITY: pr-count pass one PR, one commit per step; a split is UC1 for the owner plans/008-mcp-spec-refresh.md:457

**1. Architecture: 5 issues, all accepted.** Wire computed in the wrong place
(8.1). Capability registered around the conflict check (8.2). `terminate`
could fire twice (8.3). `toWireError` could drop `data.feature` (8.5).
`recordDelivery` had no ordering or lifetime rule (8.4). Confirmed sound:
select the profile at subscribe, store it, read it at delivery; today's
challenge, signature and delivery bytes are already what the SDK client
accepts, so `sep` changes only codes, ids, status and `terminated`.

```
events/subscribe ─▶ handler(extra) ─▶ wireFor(extra) ─┬─▶ toWireError(wire, err)   (every throw)
                                                       └─▶ subscribeEvent(…, wire) ─▶ store.put({…, wire})
emit ─▶ emitter ─▶ voters ─ deny ─▶ store.delete(id) ─ true ─▶ delivery.terminate?(sub)   (sep only)
                     └ allow ─▶ delivery.deliver(sub, occ) ─▶ job{messageId?} ─▶ attempt ─▶ POST
                                                                                    └─▶ store.recordDelivery?(id,{at,ok,reason})
refresh ─▶ subscribeEvent ─▶ store.deliveryStatus?(id) ─▶ wire mapping ─▶ result.deliveryStatus   (sep only)
```

**2. Code quality: 2 issues, accepted.** One `sep` flag on the signing path
is simpler than a second code path for the message id. The plan's
`declaresExtension…` helper and `hasClientExtension` differ by one rule;
they stay two functions because their callers need different answers, with
cross-referenced JSDoc (7.9).

**3. Tests: diagram produced, 10 gaps found, all closed in 8.9.**

```
CODEPATH                                   TEST                                   STATUS
wireFor: 2026+ext / 2026 / 2025            unit truth table                        planned
toWireError: 5 codes, limit, feature       unit, total mapping                     planned (+feature: 8.5)
pre-subscription errors on sep             unit                                    added 8.9
capability via resolveCapabilities         bytes test + app-conflict test          added 8.9
sep delivery id stable across attempts     unit                                    planned
sketch bytes unchanged                     exact fixtures + untouched 2-era test   added 8.9
recordDelivery ordering / lifetime         unit, reversed completion               added 8.9
store without / rejecting recordDelivery   unit                                    added 8.9
terminate once, sep only                   unit, concurrent emits                  added 8.9
SDK client end to end                      interop (X1)                            planned
annotations emit / reject                  unit                                    planned
elicit.url ladder, mixed round             unit + same-round test                  added 8.9
inspector URL round trip                   integration                             added 8.9
5a-5i                                      one per row                             planned
extended form not sent to 2025             unit                                    added 8.9
hello-console flow                         manual recipe in README                 manual
```

Test plan on disk:
`~/.gstack/projects/ninemindai-agentback/008-mcp-spec-refresh-test-plan.md`.

**4. Performance: no issues found.** `recordDelivery` is one write per final
outcome. `wireFor` reads an envelope the SDK already parsed. `deliveryStatus`
is one read per refresh.

**Outside voice (Codex, completed): 6 findings (2 high, 4 medium), all
accepted.** Double `terminate` and stale-snapshot delete (8.3); status
lifetime and ordering (8.4); the URL-as-text hint leaks the URL (8.6); the
conflict check bypass (8.2); the two-era test proves less than claimed, and
mutation checks must rebuild (8.9, 8.10). Cross-model: both reviewers found
8.2 and 8.3 independently. One part of Codex's first finding is not taken:
a refresh that lands while voters run can be deleted by the older snapshot.
That race exists today and is not made worse here; it goes to TODOS.md.

**Failure modes**

| Path              | Production failure                                 | Test                   | Handling               | Seen as                                 |
| ----------------- | -------------------------------------------------- | ---------------------- | ---------------------- | --------------------------------------- |
| `sep` delivery    | old worker in a rolling deploy sends the `eventId` | no                     | none needed            | a non-`msg_` id for that delivery       |
| `terminated`      | POST lost                                          | yes                    | not retried, logged    | Forbidden on the next refresh           |
| `deliveryStatus`  | several instances, in-memory store                 | no                     | documented             | status differs per instance             |
| URL question      | call arrives through `mcp-host`                    | yes (form-only client) | typed error            | `elicitation_unavailable`               |
| 5a                | host ignores `_meta`                               | no (needs ChatGPT)     | none                   | empty form; in the "not verified" table |
| `installMentions` | tool retracted after start                         | no                     | none, same as settings | capability names a dead tool            |

No row is untested, unhandled and silent with a consequence for a user's
data. 0 critical gaps. The 5a row is the open risk and is why the package
says "not verified against ChatGPT".

**NOT in scope (Eng).** Conditional delete by revision in the emitter (the
refresh race above; TODOS.md). A durable `SubscriptionStore`. Teaching
`mcp-host` to relay URL questions. Liveness for `installMentions`.

**Parallelization.** Sequential implementation. Steps 2, 4 and 5 all edit
`packages/mcp/src/mcp.server.ts` and `elicit.ts`, so worktree lanes would
conflict.

**Completion summary**

- Step 0: Scope Challenge — scope accepted as-is
- Reality rows: 7/7 applicable rows emitted, 2 unverified premises
- Architecture Review: 5 issues found
- Code Quality Review: 2 issues found
- Test Review: diagram produced, 10 gaps identified
- Performance Review: 0 issues found
- NOT in scope: written
- What already exists: written (CEO section)
- TODOS.md updates: 2 items (emitter refresh race; update advisory)
- Failure modes: 0 critical gaps flagged
- Unresolved decisions: 0 in this review (UC1 from the CEO phase is open)
- Outside voice: codex, completed
- Parallelization: 1 lane, sequential
- Lake Score: N/A

Reality check (eng): `PLAN_REALITY: phase=eng rows=7/7 missing=none unverified=2 verdict=complete` (re-run 2026-12-19 after two receipts were repaired: the `numbers` row keeps one measured figure per receipt, and the `surface-check` row cites the interop test that calls `createWebhookHandler()`).

### Decisions held for the owner

- **UC1 (User Challenge).** Both CEO reviewers recommend two releases:
  first the SDK bump and the OpenAI wire fixes, then the new surface. The
  owner asked for the whole proposal in one piece; that stands. One commit
  per step keeps a split cheap.
- **Taste.** No published conformance statement (decision 10). Events stay
  best-effort with no recovery workflow (decision 11). The `agentback update`
  advisory waits for the release cut (decision 18).

## Implementation record (2026-12-19)

Steps 1 to 8 are built in the working tree. Nothing is committed. Where the
build differs from the text above, this section is correct.

**Differences from the plan text**

- **8.2.** The Events extension key is advertised with
  `extensions[EVENTS_EXTENSION_ID] ??= {}` after the app's contributions are
  resolved. An app that declares the key itself keeps its value. Nothing
  throws: `buildServer` runs per request under stateless HTTP, and a throw
  there would fail every connection.
- **8.4.** The lifetime guard is an equality token, not a time comparison. A
  delivery outcome carries the subscription's `createdAt`. The store applies
  it only when a live subscription has that same `createdAt` and `at` is
  later than the last one applied. `recordDelivery` is called on every
  attempt, on both profiles; only `sep` reports the result.
- **8.9, mixed round.** "One round that holds a form and a URL question"
  cannot be reached through the public API: `ask` and `url` each suspend at
  once, and `askAll` takes forms only. The per-entry mode check stays as a
  defence. The tests cover form → URL and URL → form across rounds.
- **7.9.** The strict test is named `declaresExtensionCapability(client, id,
member)`.
- **7.10.** No `agentback update` advisory. `mcp-openai`, `mcp-events` and
  elicitation are in no git tag (latest: `v0.13.0`), so the removals break no
  published consumer. The release notes carry a migration table for people
  on `main`.
- **5.** `settingsEntrypoint`, `OpenAIQuickAction` and `MentionResource` are
  deleted exports. The removed options are refused at decoration with the
  replacement named.
- **Added, not in the plan.** `conflictHint` on `toolFragment` /
  `resourceFragment` (the "set twice" error names the fix);
  `installMentions`; `mcp-openai`'s `warn` reaches `onLog` hooks; the
  `share_calendar` URL example in `examples/hello-console`.
- **Not built.** A test for the limiter refund on a `Mcp-Name` 400. The
  refund on a transport 4xx is existing behaviour with its own tests, and
  the SDK owns the `Mcp-Name` check.

**SDK changelog read (2.1.0 → 2.6.0).** Recorded in the survey, §5.2. The
changes that touch code we own: unique standalone stream ids (2.6.0), the
`Mcp-Name` rule on events methods, `inputRequired.elicitUrl`, and the
`ext/events` and `ext/tasks` subpaths. The bump needed no source change
outside tests and comments.

**Checks.** Each new test was mutation-checked: revert the fix, rebuild,
watch the named test fail, restore, rebuild. Lists: M1–M10 and D1–D8
(Events), R1–R6 (annotations), U1–U9 (URL questions), I1–I2 and H1–H2
(inspector, harness), O1–O19, E1–E4 and F1 (`mcp-openai`, extended forms,
fragments). Three mutations first survived (O13, O17, E4); each got a
sharper test and then failed as it should. The final `pnpm verify` result is
in the session report.

**Design documents.** `docs/proposals/mcp-events-push.md`,
`docs/proposals/mcp-tasks.md`.

## Code review record (2026-12-19)

The gstack `/review` skill ran five times on the uncommitted working tree.

The first run had five native reviewers (testing, maintainability, security,
performance and simplification, adversarial) and one Codex outside review.
None found a critical defect. It used three fix cycles, the limit the skill
sets, and stopped without a zero-edit pass.

The second run fixed three small items in one cycle (a displaced doc
comment, a missing rotation test for `terminated`, an aborted attempt
recorded as an endpoint failure). Its confirming pass had one specialist and
a narrow adversarial brief, so it does not count as a full pass.

The third run was a full pass with five separate reviewers (testing,
maintainability, security, performance, adversarial). None found a critical
defect and no edit was made. It left eleven informational items, and the
adversarial reviewer recommended a merge after two of them. The owner's
instruction is to accept confident recommendations, so those items did not
stay open.

The fourth run applied them. Before it, eight of the eleven items were
fixed: `delivery.terminate` is bounded at 30 s, the SDK interop test has a
longer grant, a 2 s real-time wait became a fake-timer wait, the tie rule is
in the `recordDelivery` doc, `STATUS_IO_TIMEOUT_MS` became
`STORE_IO_TIMEOUT_MS`, the annotations type is declared once, three stale
comments are corrected, and a duplicate test is gone. Its first full pass
(five reviewers, all recommending a merge, zero critical) found four more
informational items. All four were fixed in one cycle: the `terminated` POST
is cancelled through an `AbortSignal` when its bound fires, the
`WebhookEventDelivery` class doc states the `webhook-id` per wire profile,
a `describe` block is renamed, and the SDK interop test grants 8 s. Its
second full pass ran on the edited tree with the same five reviewers and no
edit. Testing, maintainability, security and performance reported no
findings. The adversarial reviewer reported two Low items and recommended
"merge as is". The review converged with one fix cycle.

Reviewer coverage in that last pass, as reported: the testing, security,
maintainability and adversarial reviewers read the whole code diff and the
five untracked files, tests included. The performance reviewer read the
source hunks and scanned the tests for timers only. Nobody built or ran
anything inside a review; the checks below did that.

The fifth run answered the two Low items of the fourth. The `Elicitor.url`
JSDoc, the `hello-console` comment and the guide now say to keep the URL
stable across rounds. `advertisedCapabilities()`, `buildServer` and `start()`
now take the Events extension key from one private method,
`resolvedCapabilities()`; two new tests failed before the change. That took
two full passes of the same five reviewers. The first found that `start()`
still used the old resolver (fixed in one cycle). The second made no edit
and converged: maintainability, security and performance reported no
findings, and all five recommended a merge. Coverage in that last pass, as
reported: every reviewer read the whole code diff and the five untracked
files, tests included; nobody built or ran anything inside the review.

That last pass left two notes. The testing reviewer found an error branch
with no test (an extended-only form refused with `elicitation_unsupported`).
The test was added after the pass, and a mutation check shows it fails when
the error code changes. It is the only code change the reviewers did not
read: one fixture tool and one test case in `elicit.unit.ts`. The
adversarial reviewer found an unguarded `registerCapabilities` call that is
older than this plan; it is in `TODOS.md`. Still open in `TODOS.md` with
reasons: enforcing the stable URL (it changes the signed envelope, so it
needs its own design), merging `settleWithin` into the `@agentback/common`
helper (that helper has its own defect), and a 2025-session capability edge
the reviewer rated at confidence 6. The Markdown files (guides, `TODOS.md`,
this plan) changed after the passes; the reviewers did not cover `.md`.

Fixed, each with a test that fails when the fix is removed:

- `emit` no longer waits for the `terminated` POST. The messages go out one
  at a time, and one is skipped when its subscription id is live again.
- Delivery-status writes and the refresh's status read are bounded at 2 s. A
  failed or hung read no longer fails a stored refresh.
- `retryAfterMs` is a number with a budget of zero. A success wins a
  same-millisecond tie in the in-memory store.
- A stored URL accept is not returned as a form answer under the same key.
- `annotations.lastModified` accepts ISO 8601 strings only.
- The deep-link input check accepts a schema limited to its declared origins.
- The `hello-console` consent page grants on a POST, not on a GET.
- `installMentions` has an uninstall test. The SDK interop test covers the
  `terminated` message and uses a 2 s grant.

Not taken: deriving the `sep` `webhook-id` from the `eventId` (SEP-3415
forbids it; the guide now says to dedupe on the body's `eventId`). The
findings recorded and not built are in `TODOS.md`, "Review 2026-12-19".

Also added after the advisor's check: two tests that send `elicit.url`
through the default stateless HTTP mount (`mcp-http`
`elicit.integration.ts`).

Added in the second run, each with a test that fails when the fix is removed:

- An aborted delivery attempt (a queue `cancel`) is not written to
  `deliveryStatus` as an endpoint failure.
- A `terminated` message is signed with the previous secret while that
  secret is still valid.

The gstack `/cso` audit ran twice on the working-tree diff, in daily
(static) mode. The first run (`1797724249914-23b04c4f730892ef`) stopped
early: it opened seven files and searched them by keyword, so its "no
supported findings" result has little weight. The second run
(`1797724664251-76ca0292fba23ef7`) used three workers that read through the
audit helper: 23 of the 27 changed non-test source files in full, and four
in part (`mcp.server.ts` by region, `ConnectBar.tsx`, `test-app.ts` and
`keys.ts` by search). Its coverage is recorded as partial. It has one
supported finding, low severity: one subscriber could stall and grow the
serial `terminated` queue. A fix is applied: the queue holds 1,000
pending messages at most and drops past that with a warning, the store read
before each message is bounded at 2 s, and the POST is bounded at 30 s and
then cancelled. Six mutation checks (the cap, the store-read bound, the
counter release, the POST bound, the abort, the signal reaching the
transport) were each caught by a test.

The fix was rechecked through the audit helper (run
`1797726277496-e950bad0dac5cb32`, `recheck` of finding
`17745b5d90539b68e420a29574508c39`). Three workers read every line of all 27
changed non-test source files through the helper, `mcp.server.ts` lines 1 to
3076 included; the helper redacted seven lines. They found no new supported
finding. The fresh source shows the bound at `emitter.ts` lines 80, 85, 191
to 207 and 273. The recheck read the tree before the `AbortSignal` change, so those line
numbers are from that snapshot; only the `/review` security reviewer read
the later cancel edit. The helper did not record the finding as closed: its own
snapshot record is partial (it withholds 11 binary files), and it refuses a
`resolved` outcome from a partial run. The recheck is therefore recorded
with outcome `unknown`, and the helper's ledger still lists the finding.
Two candidates from the recheck did not qualify and are in `TODOS.md`:
verification budgets keyed by host and port (older than this plan), and the
inspector's `window.open` on a remote server's authorization URL.

Checks after the last source edit: `pnpm verify` exit 0, 356 test files,
4253 tests passed, 54 skipped. The gate scan listed 41 hunks and all 21
eligible ones were read: each removed assertion follows an intended behaviour
change and has a replacement.

Exploratory QA (the skill's step 4.7) ran at smoke depth after the last
source edit (probe set `final7`): five probes of the `hello-console` consent flow and the six
affected suites (62 files, 980 tests). The evidence tool's verdict is
`pass`. The report is `.gstack/tmp/qa-reports/run-20261219T233834Z/report.md`
(not tracked).

An army run of `/review` on PR #94 followed the commit `bd1233c3`: six
specialists, an edge-case agent and a Codex edge-case pass. The Codex
structured review was unavailable (quota). It found two blocking defects in
the `terminated` queue and 23 informational items. First, the queue had no
stop path: `app.stop()` and the `installMcpEvents` uninstall closed only the
delivery worker. Second, a refresh that landed while a `terminated` POST was
on its way was ended at the receiver. Both were then fixed, test first. Each
queued message has its own cancel (`cancelTerminations(id?)`, optional on the
emitter port). The emitter is a lifecycle observer, so `app.stop()` cancels
every message and an emit still running queues none. The uninstall cancels
every pending message. `events/subscribe` cancels the message owed to the id
it stores. Six tests were seen to fail before the fix, one of them with the
SDK's own `EventsClientExtension`. The second defect is narrowed, not closed:
a POST the endpoint has already received cannot be taken back, and the SDK's
client acts on it even when its subscribe result arrives later. No reviewer
other than the author has read this fix. The informational items are not
built; the ones not already in `TODOS.md` are in the review report of
2026-12-19.

## GSTACK REVIEW REPORT

| Review         | Trigger                                   | Why                             | Runs | Status      | Findings                                                                               |
| -------------- | ----------------------------------------- | ------------------------------- | ---- | ----------- | -------------------------------------------------------------------------------------- |
| CEO Review     | `/autoplan` (Phase 1)                     | Scope & strategy                | 1    | issues_open | 5 proposals, 2 accepted, 1 deferred; 1 User Challenge open                             |
| Outside Review | Codex, three phases                       | Independent 2nd opinion         | 3    | completed   | 6 + 9 + 6 findings, all dispositioned                                                  |
| Eng Review     | `plan-eng-review` method, by hand         | Architecture & tests (required) | 1    | clean       | 17 issues, 0 critical gaps, all applied to the plan                                    |
| Design Review  | —                                         | UI/UX gaps                      | 0    | skipped     | no UI scope                                                                            |
| DX Review      | `/plan-devex-review`                      | Developer experience gaps       | 1    | issues_open | score: 6/10 → 7/10, TTHW: ~15 min → <5 min (estimates)                                 |
| Code Review    | `/review`, five runs and one `--army` run | Pre-landing diff review         | 6    | fixed       | army run: 2 critical, both fixed test first and not re-reviewed; 23 informational open |
| Security       | `/cso --code --diff`, 2 + recheck         | Static security audit           | 3    | partial     | 1 low finding, fixed; recheck read 27 of 27 files, closure not granted                 |

- **OUTSIDE COVERAGE:** Codex completed in the CEO, DX and Eng phases. The autoplan guard certified nothing after Phase 1; DX and Eng ran standalone.
- **CROSS-MODEL:** native and Codex agreed on 5 of 6 CEO dimensions, and independently found the capability-conflict bypass and the double `terminate`.
- **VERDICT:** ENG CLEARED — ready to implement. CEO has one User Challenge open for the owner.

**UNRESOLVED DECISIONS:**

- UC1: one release or two. The owner's direction (one) stands until the owner says otherwise.
