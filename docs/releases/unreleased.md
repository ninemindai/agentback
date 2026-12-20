# Unreleased

Notes for the next release, collected as changes land. Rename to the version
when it is cut.

## ✨ New

### Host-extension seams for MCP — `@agentback/mcp`

P1-7 phase 1a ([proposal](../proposals/host-extensions.md)). Hosts read metadata
beyond MCP Apps: ChatGPT's `openai/*` keys and Claude's widget `domain`.
`@agentback/mcp` now carries it through generic seams, checked when the
decorator is applied:

- `@tool({icons, annotations, extend})`. `extend` takes
  `toolFragment({ui?, annotations?, meta?, check?})`; a fragment's `check` runs
  against the resolved options, including the real `input:` schema.
- `@resource({title, icons, extend})` and the new **`@appResource`**
  (`csp`, `permissions`, `domain`, `prefersBorder`, …), which emits the typed
  `_meta.ui` on the `resources/read` content item.
- **`resourceContent({text} | {blob}, {mimeType?, meta?})`** for binary
  resources (served base64) and per-call `_meta`.
- `MCPServerConfig.{title, icons, websiteUrl, capabilities}`. `capabilities`
  accepts `extensions`/`experimental` and reaches both `initialize` and
  `server/discover`.
- `toolCostReport()` entries gain `iconBytes`.
- `mcp-inspector` shows annotations, icons, `_meta`, content-item `_meta` and
  server capabilities.
- `examples/hello-mcp-apps` gains `start:http` for remote hosts.
- **`create-agentback --mcp-apps`** (hybrid; also `agentback new --mcp-apps`)
  scaffolds a working widget tool: an ext-apps view bundled with esbuild, an
  `@appResource` serving it, and Claude's `domain` derived from `PUBLIC_URL`.
- `MCPServer.servedTools()` / `toolConflicts()` report what a runtime-mounted
  duplicate tool name suppressed; `toolCostReport()` prices only served tools
  and lists the conflicts as `suppressed`, and `mcp-inspector` shows them as a
  banner.
- Tool, resource and server `icons` need a non-empty `src`, and `*Hint`
  annotations must be booleans — checked at decoration (server icons at
  construction).

`toolFragment`, `resourceFragment`, `@appResource` and `resourceContent` are
**experimental**: their shapes may change in a minor release while the host
specs settle.

See the "Host extensions" section of
[docs/guides/mcp-apps-widgets.md](../guides/mcp-apps-widgets.md).

### Capability contributions and per-host presentation — `@agentback/mcp`, `@agentback/mcp-http`

P1-7 phase 1b ([proposal](../proposals/host-extensions.md) §4.6–4.7):

- **`contributeCapabilities(app, {extensions?, experimental?})`** advertises
  capabilities from code (an installer, a host adapter). It returns an
  `Installed`; contributions merge with `MCPServerConfig.capabilities`, and
  the same entry declared differently by two sources throws at the call
  (and `start()` re-checks).
- **`@appResource({domain: fn})`** resolves the widget sandbox domain per
  `resources/read` from `{client, mount, meta, request, context}`.
- **`installMcpHttp({host})`**: mount the endpoint once per host
  (`/mcp/claude`, `/mcp/chatgpt`); the hint reaches handlers as
  `MCPBindings.REQUEST_MOUNT` on both hosts and every era.
- **`MCPBindings.REQUEST_META`** — the request's `params._meta`, frozen.
- `/llms.txt` lists one MCP section per mount.

### ChatGPT adapters — `@agentback/mcp-openai` (new, experimental)

P1-7 phase 3 ([proposal](../proposals/host-extensions.md) §6–8). Typed
adapters for OpenAI's MCP extensions, built only on `@agentback/mcp`'s generic
seams:

- `openaiUi` / `globalEntrypoint` / `threadEntrypoint` / `fileEntrypoint` /
  `deepLinkEntrypoint`, `mentionSearch()`, `displayModes()` and
  `openaiResourceUi({displayModes, permissions})`, each checked when the
  decorator runs.
- `openaiForm` with `textField` / `choiceField` / `resourceField`, for
  `elicit.ask`'s `extended` form. `groups` splits a form into steps and
  `acceptOptions` turns one choice field into the accept buttons.
- `installMentions(app, {searchTool, searchHint?})` advertises the
  `openai/mentions` capability and checks the tool at `start()`.
- `resourcePath()`, which confines `_meta["openai/resource"].path`.
- `installSettings()`: structured settings keyed per verified user.

The package tracks OpenAI's MCP extensions spec **0.3.0** (commit `8ffe0f6`).
It was written against 0.1.x and updated before its first release. If you
built on it from `main`, four things changed:

| Before                                                  | Now                                                                   |
| ------------------------------------------------------- | --------------------------------------------------------------------- |
| `settingsEntrypoint()` / `{type: 'settings'}`           | `installSettings(app, {schema, store, layout})`                       |
| a mention item `{type: 'resource', resourceUri, title}` | a resource link `{type: 'resource_link', uri, name, title?}`          |
| `openaiUi({preferredModelDisplayMode})`                 | `openaiResourceUi({displayModes: {preferred}})` on the `@appResource` |
| `globalEntrypoint({quickAction})`                       | delete it; OpenAI removed quick actions with no replacement           |

The first, third and fourth fail at decoration with the replacement named;
`settingsEntrypoint` and `MentionResource` fail at import. Three changes
compile and behave differently:

- A settings layout `{kind: 'tool', title}` no longer shows `title`. ChatGPT
  shows the tool's own title. Passing `title` logs one warning; a layout tool
  with no title of its own logs one at `start()`.
- An `openai/ui` resource that sets no `available` display modes now opens
  fullscreen first in ChatGPT.
- The `extended` form needs `extensions["openai/elicitation"].form` (see
  Behaviour changes).

Nobody has run these against ChatGPT. The README's "What is verified" table
says what each claim rests on.

Also new:

- `isSynthesizedPrincipal()` / `isVerifiedPrincipal()` in `@agentback/mcp`.
- `callTool` / `readResource` `{simulate}`.
- **"Call as"** client profiles in `mcp-inspector`.
- **`mcp-host` relays elicitation and, opt-in, request `_meta`.**
  - An upstream tool's question reaches the downstream client
    (`relayElicitation`, on by default; `elicitationTimeoutMs`, 10 minutes).
  - Vendor `_meta` keys are forwarded when listed (`relayMeta`, off by
    default).
  - Upstreams now connect with automatic version negotiation, so a 2026
    upstream is spoken to in its own revision. Per upstream,
    `versionNegotiation: 'legacy'` restores the old handshake.
  - The README lists the two limitations that remain.
- `@agentback/mcp-client` `connectMcp({clientOptions, beforeConnect})`.
- `examples/hello-mcp-apps` gains a ChatGPT entrypoint, display modes, a
  settings page and a `/mcp/claude` per-host mount.

### Elicitation: ask the user mid-call — `@agentback/mcp` (experimental)

P1-7 phase 2 ([proposal](../proposals/host-extensions.md) §5). A tool injects
`MCPBindings.ELICIT` and calls `await elicit.ask(key, {message, standard})`
(or `askAll`). The tool re-runs from the top each round with earlier answers
replayed. Works for 2026 clients and 2025 sessions/stdio that declared
`elicitation`; other callers get `elicitation_unavailable`. Also new:
`MCPBindings.REQUEST_CLIENT`, `hasClientExtension()`,
`MCPBindings.REQUEST_STATE_KEY`, `MCPServer.serveTransport()`,
`McpDispatchInfo.inputRequired`, `createTestApp({mcpEra, mcpElicit})`,
**`elicit.once(key, fn)`** (expensive pre-ask work runs once per call, not
once per round), **question forms in `mcp-inspector`** (an asking or
`confirm:` tool runs through a real 2026 client; `POST /tools/{name}/answer`
continues it; an `AgentError` from the inspector API now keeps its own status
instead of becoming 400), and the
error codes `elicitation_unavailable` / `elicitation_unsupported` /
`elicitation_declined`.

### Ask the user to open a URL — `elicit.url` (`@agentback/mcp`, experimental)

`await elicit.url(key, {message, url})` asks the client to open a page:
OAuth consent, a payment, a credential the server must not see. The link goes
to the client and never into the tool result, so the model does not see it.
It resolves when the user accepts and throws `elicitation_declined` when they
do not.

Accepting means "I agree to open it", not "the page finished". The pattern is:
look the outcome up, ask only when it is missing, look it up again, and fail
with a retryable `AgentError` when it is still missing. `examples/hello-console`
has a tool that does this and a five-step walk-through with no credentials.

- The URL must be absolute `https:`; `http:` is allowed on loopback only.
- The client must declare `capabilities.elicitation.url`. A client that
  declares only forms gets `elicitation_unavailable`, and the message names
  the missing path. The same now holds the other way: a client that declares
  only `url` cannot be shown a form, and a `confirm:` tool falls back to its
  token dance for it. `clientElicitModes(client)` reads the two modes.
- A 2026 client is asked through `input_required`; a 2025 session or stdio
  client through the SDK's `elicitation/create`.
- `mcp-inspector` shows the link and answers it. `createTestApp({mcpElicitUrl})`
  answers it in tests; with only `mcpElicit` the test client declares forms
  only, and with only `mcpElicitUrl` URLs only.
- Not available through `@agentback/mcp-host`: the gateway declares forms only.

### Resource annotations — `@agentback/mcp`

`@resource` and `@appResource` take `annotations: {audience?, priority?,
lastModified?}`, emitted on the `resources/list` entry. `audience` is
`'user'` and/or `'assistant'`, `priority` a number from 0 to 1, and
`lastModified` a `Date` or an ISO 8601 string (other date formats are refused,
because `Date` reads them in the server's timezone). Each is checked when the
decorator is applied. They are hints for a client's ranking and display,
never access control.

### MCP Events — `@agentback/mcp`, `@agentback/mcp-events` (new, experimental)

`@event(name, {input, payload})` on an `@mcpServer` class declares an event
type, `MCPBindings.EVENTS` emits, and `installMcpEvents` delivers signed
webhooks ([guide](../guides/mcp-events.md)). The server speaks two wire
profiles and picks one per request:

- **`sep`** — the MCP Events extension (SEP-3415, `io.modelcontextprotocol/events`),
  for a 2026-07-28 client that declares the extension. Standard error codes
  (`-32023` to `-32027`), a random `webhook-id` that stays the same across
  retries, `deliveryStatus` on a refresh, and a signed `terminated` message
  when access is revoked (sent after `emit` returns, never retried, and
  cancelled by a new subscribe for the same id, by `app.stop()` and by the
  `installMcpEvents` uninstall; a custom `McpEventEmitter` may implement the
  optional `cancelTerminations(id?)` for the same). A
  receiver dedupes on the body's `eventId`. Tested against the SDK's own
  `EventsClientExtension`.
- **`sketch`** — the earlier shape OpenAI documented, for every other client.
  This is the default and its bytes are unchanged.

The capability is advertised in both places. Only webhook delivery is built;
poll and push are a design document
([proposal](../proposals/mcp-events-push.md)).

### Typed turn, actor and run ids on usage events — `@agentback/metering`, `@agentback/agents`, `@agentback/model-gateway`

`UsageEvent` gains three optional fields
([#81](https://github.com/ninemindai/agentback/issues/81)):

- **`turnId`.** An agent turn already stamped its id on its own event, its
  host-tool events and its model token events, but only as
  `meta.correlationId`. It is now a typed field. A scope you open with
  `withModelScope` stamps it only if you set `turnId` on the scope; a
  `correlationId` alone is not taken to be a turn id.
- **`actorKind`.** The only value is `'agent'`. An `@agentback/agents` turn
  stamps it on its own event and on its host-tool calls, where the framework
  runs the agent and so observes the caller. REST requests, external MCP
  clients and model token events get no `actorKind`, because the framework
  cannot tell a person from an agent there.
- **`runId`.** Bind the new `MeteringBindings.RUN_ID` anywhere in a call's
  context chain and the REST hook, the MCP hook and agent turns stamp it.
  The framework never binds it.

Also new: `MeteringBindings.ACTOR_KIND`, the binding a turn sets so the MCP
hook can stamp its tool calls, and `ModelScope.turnId` / `ModelScope.runId`.

### Hybrid template: one function behind both callers — `create-agentback`

The hybrid template's `POST /greet/echo` route and `echo` MCP tool now both
call one exported function, `echo(text)`, in `greeting.controller.ts`. Before,
each method wrote the echo logic itself, so changing one left the two callers
disagreeing. The REST method is renamed `echoRoute`, and the tool declares
`output: EchoOut`, so its result carries `structuredContent`. The template's
test calls both callers and expects the same answer, and the README gains a
"Your first change" step: change `echo`, run `npm test`, then check both
callers. With `--console` the step points at the MCP inspector in `/console`.

## ⚠️ Deprecations

- **`meta.correlationId` on usage events is deprecated.** Read `turnId`
  instead. Events still carry `meta.correlationId` with the same value in this
  release; it will be removed in the next one. `MeteringBindings.CORRELATION_ID`
  stays: it is the binding the MCP hook reads the turn id from.

## 🐛 Fixes

- **mcp-http** — `InMemoryEventStore` is bounded: `maxEvents` (default 10,000
  messages across all streams, oldest evicted first). It used to keep every
  message of every session for the life of the process. A client resuming from
  an evicted event is re-attached to its stream and replayed what is kept.
- **mcp-host** — the gateway re-syncs an upstream's tools when that upstream
  announces `notifications/tools/list_changed` (both protocol eras) and passes
  the change on to its own client. A tool an upstream added after connect used
  to be missing from `tools/list` and answered "unknown tool".
- **mcp**, **mcp-http** — mounting or retracting an `@mcpServer` class at
  runtime now announces `notifications/{tools,prompts,resources}/list_changed`
  to connected clients: 2025 sessions and stdio directly, 2026-07-28 HTTP
  clients through `subscriptions/listen`. Every server advertised
  `listChanged: true` before, but nothing was ever sent.
- **mcp-http** — with `eventStore` set, a session resuming its standalone SSE
  stream (`Last-Event-ID`) was also replayed other sessions' standalone events:
  every session shares the store, and the SDK names every standalone stream
  `_GET_stream`. The mount now scopes the store per session; stream ids reach a
  custom `EventStore` as `<sessionId>/<streamId>`.

## ⚠️ Behaviour changes

- **MCP TypeScript SDK 2.6.0.** `@modelcontextprotocol/server` and `/client`
  move to `^2.6.0`, `/node` to `^2.1.3`, `/express` to `^2.0.3`. One rule
  comes with it: a **2026-07-28** request for a method that names something
  must carry the `Mcp-Name` header, and that now covers `events/subscribe`
  and `events/unsubscribe` (the event name). A request without it answers
  `400` / `-32020`. 2025-era clients are not affected, and the SDK client
  sends the header itself. Nobody has tested ChatGPT against this. Rollback:
  `protocol: 'legacy'`.
- **An `extended` form now travels under `_meta`, and needs `.form`.** For a
  2026 client that declares `capabilities.extensions["openai/elicitation"].form`,
  the core `requestedSchema` is an empty object and the real schema is in
  `params._meta["openai/elicitation"].requestedSchema` (OpenAI 0.3.0). A
  client that declares `openai/elicitation` without `.form`, or only under
  `experimental`, now gets the `standard` form.
- **A bare `elicitation` capability no longer means "any question".** A
  client that declares only `elicitation: {url: {}}` used to be shown forms
  and native `confirm:` prompts it cannot render. It now gets
  `elicitation_unavailable` for a form and the token dance for `confirm:`.
- **`createTestApp({mcpElicit})` declares `elicitation: {form: {}}`**, where
  it declared `elicitation: {}`. Both mean forms only.
- **`mcp-openai` warnings reach `onLog` hooks** whether or not the
  `agentback:mcp-openai:warn` namespace is enabled.

- **`MCPServer.buildServer({listChanged})` defaults to `false`.** A server
  built without it no longer advertises list-change notifications; pass `true`
  only for a connection you forward `mcp.onListsChanged()` to. Two connections
  now advertise `false` because they cannot be told: a 2025-era client on the
  stateless HTTP mount, and a 2026-07-28 client over stdio. `sdkServer`
  advertises `true` only when MCPServer serves stdio with it under
  `protocol: 'legacy'`.
- **An `elicit.ask` `extended` form now goes only to 2026-era clients.** A 2025
  connection that declared `openai/elicitation` used to get the extended
  schema through standard `elicitation/create`. OpenAI's spec puts extended
  forms on its own `openai/elicitation/create` method for that era, so those
  clients now get the `standard` form. An ask with only an `extended` form
  answers `elicitation_unsupported` there.
- **`authInfoToPrincipals` marks the principal it synthesizes from a
  `clientId`** (`isSynthesizedPrincipal`), and the `localPrincipal` fallback
  is now bound as a marked copy of the configured profile. Same fields, not
  the same object. Both are otherwise unchanged.

- **`confirm:`'s native prompt now carries its token in a signed envelope.**
  On the 2026 era the `requestState` is no longer the raw store token; a raw
  token sent as `requestState` is refused (`confirmation_invalid`). The
  envelope is bound to the caller, and the prompt's token can no longer be
  replayed through the `confirmationToken` input property or used on a retry
  that drops the `elicitation` capability (both previously skipped the human
  answer). The `confirmationToken` token dance itself is unchanged.
  **Multi-instance deployments must share one key** — bind
  `MCPBindings.REQUEST_STATE_KEY` (≥ 32 bytes) or set
  `AGENTBACK_MCP_STATE_KEY` — or a retry landing on another instance is
  refused; the refusal is logged. A key shorter than 32 bytes fails
  `start()`.
- **Metering bills a multi-round MCP call once**, on its final round. A
  `confirm:` prompt round used to emit a usage event of its own.
- **`createTestApp`'s in-memory MCP client is served through
  `MCPServer.serveTransport()`** (both eras on one connection). A 2025 client
  is still the default.
- `examples/hello-mcp` gains a `greet` tool that asks the user's name.
- `selectTools` (the agents and CLI projections) now excludes tools that
  inject `MCPBindings.ELICIT`, and throws if one is named in `include`.
- `selectTools` also excludes **app-only tools**: a tool whose MCP Apps
  `ui.visibility` is set and does not contain `'model'` (for example
  `@tool({ui: {visibility: ['app']}})` or `mcp-openai`'s `mentionSearch()`) no
  longer reaches an AI SDK model through `toHostTools` and is no longer a
  `buildCli` command. Naming one in `include` throws. MCP `tools/list` is
  unchanged: it lists the tool and the host filters
  ([#83](https://github.com/ninemindai/agentback/issues/83)).

- **Duplicate tool names now throw at `start()`**, naming both members.
  Before, the last registration silently won. The same class bound twice (e.g.
  `app.controller(C)` + `app.service(C)`) is still accepted. `buildServer()`
  never throws on a duplicate (under stateless HTTP it runs per request): one
  mounted later — by a `perSession` binder or a plugin — is resolved
  root-nearest first, so an app-level tool always wins, and the conflict is
  logged once per app and pair. If the winner is scope-hidden from a caller,
  the name is hidden rather than served by the loser.
- **Host `_meta` keys need a vendor prefix.** Every key a fragment or
  `resourceContent()` contributes outside `ui` must look like `openai/x` or
  `com.example/x`; an unprefixed key throws, since unprefixed keys are reserved
  for MCP.
- **`confirm:` tools now publish `annotations: {destructiveHint: true}`** on
  `tools/list` unless the tool sets `destructiveHint` itself. Snapshot tests of
  `tools/list` change. `confirm:` together with `readOnlyHint: true` throws at
  decoration.
- **`ToolUiMeta.resourceUri` is optional** — `ui: {visibility: ['app']}` with
  no widget is valid. Code that reads `meta.ui.resourceUri` now sees
  `string | undefined`.
- **`MCPServer.readResource()` returns `ResourceContentItem[]`**, a text-or-blob
  union (`text?: never` on the blob branch, so `.text` still type-checks as
  `string | undefined`).
