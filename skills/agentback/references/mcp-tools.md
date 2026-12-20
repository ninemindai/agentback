# MCP Tool Servers

## Table of Contents

- [Overview](#overview)
- [Defining an MCP Server Class](#defining-an-mcp-server-class)
- [The `@tool` Decorator](#the-tool-decorator)
- [Resources and Prompts](#resources-and-prompts)
- [MCP Apps Widgets (ui:)](#mcp-apps-widgets-ui)
- [Transport: stdio (MCPApplication)](#transport-stdio-mcpapplication)
- [Transport: HTTP (installMcpHttp)](#transport-http-installmcphttp)
- [Stateless serving (2026-07-28)](#stateless-serving-2026-07-28)
- [Scope-Gated Tools](#scope-gated-tools)
- [Auth and Rate Limiting over HTTP](#auth-and-rate-limiting-over-http)
- [Tool Dispatch Flow](#tool-dispatch-flow)
- [In-Process Inspector](#in-process-inspector)
- [Key Rules](#key-rules)

## Overview

`@agentback/mcp` provides decorator-driven MCP servers. Define a plain
class, annotate it with `@mcpServer()`, declare tools/resources/prompts with
method decorators, and hand the class to the DI container. `MCPServer` discovers
every tagged class at startup, registers its surface with the official
`@modelcontextprotocol/server`, and connects a transport.

The two layers are independent: REST and MCP share the same `Application` and DI
container but have no runtime dependency on each other. Both use the same
`@inject` mechanism for constructor and parameter injection.

```bash
pnpm add @agentback/mcp zod
# HTTP transport (optional):
pnpm add @agentback/mcp-http
# In-process inspector UI (optional):
pnpm add @agentback/mcp-inspector
```

## Defining an MCP Server Class

`@mcpServer()` is built on `@injectable`: it marks the class as an _extension_ of
the `MCP_SERVERS` extension point (`extensionFor: MCP_SERVERS`) and defaults it to
singleton scope, so `MCPServer` finds it via `extensionFilter(MCP_SERVERS)` at
startup. Pass options to customize — `@mcpServer({scope, tags})` or
`@mcpServer('name')`. Never call `.tag()` manually — the decorator does it.

```ts
import {z} from 'zod';
import {inject} from '@agentback/core';
import {mcpServer, tool} from '@agentback/mcp';

const ForecastInput = z.object({city: z.string().min(1)});
const ForecastOutput = z.object({forecast: z.string(), unit: z.string()});

@mcpServer()
class WeatherTools {
  constructor(@inject('services.weather') private weather: WeatherService) {}

  @tool('get_forecast', {
    input: ForecastInput,
    output: ForecastOutput,
    description: 'Current weather for a city',
  })
  async getForecast(input: z.infer<typeof ForecastInput>) {
    return this.weather.forecast(input.city);
  }
}
```

Register it with **`app.service(WeatherTools)`** — a tool is a DI service. The
MCP server discovers it as an `MCP_SERVERS` extension and resolves the instance
through its binding (`MCPServer.resolveMember`), so constructor `@inject` is
honored regardless of namespace — `service`, `controller`, or a manual
`bind().apply(extensionFor(MCP_SERVERS))` all work.

**Dual REST + MCP class** (one class carrying both `@api` and `@mcpServer`):
register it with **both** `app.restController(C)` _and_ `app.service(C)`.
`restController` serves the REST routes; `service` registers it as the MCP
extension. `restController` tags it for REST only, so drop `service` and the MCP
surface goes dark.

## The `@tool` Decorator

```ts
@tool(name, options?)
```

`options` fields:

| field         | type                          | required | meaning                                                                                                                            |
| ------------- | ----------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `input`       | `ZodObject`                   | no       | Zod schema for slot 0; drives the SDK inputSchema                                                                                  |
| `output`      | `ZodObject`                   | no       | Zod schema for the return; validated at runtime                                                                                    |
| `description` | `string`                      | no       | Shown in tools/list                                                                                                                |
| `title`       | `string`                      | no       | Human-readable display name                                                                                                        |
| `scope`       | `string`                      | no       | OAuth scope required to see/call the tool                                                                                          |
| `confirm`     | `boolean \| {ttlMs?}`         | no       | Dangerous tool: native `elicitation` prompt on `2026-07-28` hosts that declare it, else a `confirmation_required` token round-trip |
| `ui`          | `{resourceUri?, visibility?}` | no       | MCP Apps (SEP-1865) widget link, emitted as `_meta.ui` — see [MCP Apps Widgets](#mcp-apps-widgets-ui)                              |
| `icons`       | `Icon[]`                      | no       | Tool icons (host entrypoints, e.g. a sidebar)                                                                                      |
| `annotations` | `{readOnlyHint?, …}`          | no       | MCP tool annotations — presentation hints, never authorization; `confirm:` implies `destructiveHint: true`                         |
| `extend`      | `ToolFragment[]`              | no       | Host `_meta` fragments (`toolFragment({meta, check})`), checked at decoration — see [Host extensions](#host-extensions)            |

### Slot 0 = `z.infer<typeof input>` when input is declared

When `input` is set, **slot 0 of the method receives the Zod-validated input
bundle**. `@inject(...)` parameters must go at slot 1+. Putting `@inject` at slot
0 alongside an `input` throws at decoration time with the class, method, and
decorator named.

```ts
@tool('get_forecast', {input: ForecastInput, output: ForecastOutput})
async getForecast(
  input: z.infer<typeof ForecastInput>,            // slot 0 — validated input
  @inject(MCPBindings.REQUEST_AUTH, {optional: true}) auth?: AuthInfo, // slot 1 — injected
) { … }
```

### No-input tools are valid

When `input` is omitted, all slots are unconstrained and typically carry
`@inject` parameters.

```ts
@tool('ping')
async ping(): Promise<{ok: boolean}> {
  return {ok: true};
}

@tool('whoami')
async whoami(
  @inject('services.identity') id: IdentityService,
) {
  return id.current();
}
```

### Output validation

When `output` is declared, the return type is constrained at compile time via
`TypedPropertyDescriptor` and validated at invocation time via `output.safeParse`.
A mismatch throws (unlike REST, which only logs). The SDK additionally surfaces
`structuredContent` alongside the text frame for clients that consume typed
payloads.

### Elicitation — asking the user mid-call

`@inject(MCPBindings.ELICIT) elicit: Elicitor` (slot 1+ with an `input:`, slot 0
without) and `await elicit.ask(key, {message, standard: FlatZodObject, extended?})`
or `elicit.askAll({...})`. **Experimental.**

- The tool **re-runs from the top** each round; earlier answers replay from a
  signed `requestState` envelope. Ask before side effects.
- Works for a 2026 client that declared `elicitation` (MRTR) and a 2025 session
  or stdio client that declared it (the SDK shim sends `elicitation/create`).
  A stateless 2025 request, a client without the capability, and in-process
  `callTool` get `elicitation_unavailable`.
- Declined/cancelled → `elicitation_declined`; schema-invalid answer →
  `invalid_input`; only an `extended` form for a client that is not 2026-era
  with `extensions["openai/elicitation"].form` → `elicitation_unsupported`.
- **`await elicit.url(key, {message, url})`** asks the client to open a page
  (OAuth consent, payment). The link never enters the tool result. It resolves
  on accept, and **accept is not completion**: look the outcome up, ask only
  if missing, look it up again, else throw a retryable `AgentError`. `https:`
  only (`http:` on loopback). Needs `capabilities.elicitation.url`; without it
  → `elicitation_unavailable` naming the path. Never return the link as text
  instead. Not available through `mcp-host`.
- Modes are separate: `clientElicitModes(client)` → `{form, url}`. A bare
  `elicitation: {}` means forms only; a `{url: {}}`-only client gets
  `elicitation_unavailable` for `ask` and the token dance for `confirm:`.
- Guards throw (`ElicitMisuseError` or a swallowed-signal error): catching the
  signal without `if (isInputRequired(e)) throw e`, asking after a stream tool
  yielded, the reserved key `confirm`, a repeated key, a non-flat form.
- Inject as a **method parameter** only (a singleton's constructor gets the
  app-level default, whose asks fail). The MCP Inspector and the default
  stateless HTTP mount (for 2025 clients) cannot answer; the error names the
  cause. The MCP Inspector can: it runs an asking tool through a real 2026
  client and renders each question as a form.
- `MCPBindings.REQUEST_STATE_KEY` — share one key across instances (bind it
  or set `AGENTBACK_MCP_STATE_KEY`); verification failures are logged. The
  envelope is signed, bound to tool + input + caller, valid for an hour, and
  readable by the client (not encrypted).
- Work before an `ask` re-runs every round and only the final round is
  metered; the rate limiter debits every round. Wrap expensive pre-ask work
  in `elicit.once(key, fn)`: its JSON result is replayed from the signed
  envelope (readable by the client — never a secret; 32 KiB per call).
- `MCPBindings.REQUEST_CLIENT` — `{era, capabilities?, info?, canRoundTrip}`;
  `hasClientExtension(client, id)`. `MCPBindings.REQUEST_META` /
  `REQUEST_MOUNT` — the request's frozen `_meta` and its HTTP mount.
- Dispatch hooks see `info.inputRequired` after `next()`; metering bills only
  the final round. Agents/CLI projections exclude ELICIT-injecting tools.
- Test with `createTestApp(App, {mcpEra: 'modern', mcpElicit: answerFn})`;
  `mcpElicitUrl: req => ({action: 'accept'})` answers URL questions. The test
  client declares only the modes it has handlers for.

### `confirm:` — dangerous tools

`confirm: true` (or `{ttlMs}`) gates a destructive tool behind a two-phase
round-trip. **One mechanism, two presentations, chosen per request:**

- **Native prompt** — when the caller is on the `2026-07-28` era **and declared
  the `elicitation` capability**, the tool returns an `input_required` result
  and a conformant host renders a real confirmation dialog. From the caller's
  side this is still a single `callTool`; the SDK completes the round trip.
- **Token dance** — everyone else (the 2025 era, a modern client that cannot
  prompt, and every programmatic path: `callTool`, the CLI, agents). The first
  call is refused with a `confirmation_required` error carrying a single-use
  token; retrying the **identical** call with that token in the
  `confirmationToken` input property executes it. The property is added to the
  advertised `inputSchema` automatically (don't declare it in `input:`) and is
  stripped before schema validation, so the handler never sees it.

Being on the new era is **not** sufficient — the SDK rejects an elicitation a
client never declared support for, which would turn a confirmation into a hard
protocol error. An explicit `confirmationToken` always wins, on either era, so
a caller that already speaks the token dance keeps working.

**The `ConfirmationStore` is the sole authority on both paths.** Under the
native flow the token rides in the framework's signed MRTR `requestState`
envelope, which the client echoes back and the spec therefore treats as
attacker-controlled: a signature proves the server minted it, not that it was
used once. A forged or replayed `requestState` fails
`store.verify` exactly as a forged input token does.

On the elicitation path an **affirmative answer is required**, not merely the
absence of a refusal: the retry's `inputResponses.confirm` must be an
elicitation, `action: 'accept'`, carrying `confirm: true`. A missing, malformed,
declined or cancelled response does not run the tool even with a valid token —
otherwise "native confirmation" would mean nothing stronger than "the client
echoed the state back", and a client that never showed the prompt would pass.

```ts
@tool('delete_dataset', {input: DatasetRef, confirm: true})
async deleteDataset(input: z.infer<typeof DatasetRef>) { … }
```

- The token is bound to a fingerprint of the exact input — a retry whose
  arguments differ, an expired token, or a reused token fails with
  `confirmation_invalid`. Default lifetime 5 minutes; `{ttlMs}` overrides.
- The REST twin is the `confirm:` route option (`x-confirmation-token`
  header) — see
  [rest-and-openapi.md](rest-and-openapi.md#confirmation-and-idempotency).
- The token store defaults to in-memory; for multi-instance HTTP deploys bind
  a shared `ConfirmationStore` (port in `@agentback/common`) to
  `MCPBindings.CONFIRMATION_STORE`.
- Projections that cannot carry the round-trip **exclude** `confirm:` tools
  entirely: `@agentback/agents` (host-tool projection) and the operator CLI
  refuse to project them — see [agents.md](agents.md) and
  [command.md](command.md).

## Resources and Prompts

`@resource` and `@prompt` follow the same class-decoration pattern.

```ts
import {resource, prompt} from '@agentback/mcp';

@mcpServer()
class WeatherTools {
  // @resource wraps the return in {contents:[{uri, mimeType, text}]}
  @resource('climate_zones', 'weather://climate-zones', {
    description: 'Static climate zone reference',
    mimeType: 'application/json',
  })
  async climateZones() {
    return [{zone: 'tropical', lat: '0-23.5°'}];
  }

  // @prompt wraps the return in {messages:[{role:'user', content:{type:'text', text}}]}
  @prompt('forecast_prompt', {
    description: 'Prompt template for weather queries',
  })
  async forecastPrompt() {
    return 'Describe the weather in {city} in plain English.';
  }
}
```

Resources and prompts have no Zod validation on their return values; the
framework JSON-serializes any non-string result.

`@resource(..., {annotations: {audience?, priority?, lastModified?}})` (also on
`@appResource`) emits MCP resource annotations on the `resources/list` entry:
`audience` ⊆ `['user', 'assistant']`, `priority` 0–1, `lastModified` a `Date`
or ISO 8601 string. Checked at decoration. Hints only, never access control.

## MCP Apps Widgets (`ui:`)

`@tool(..., {ui})` links an interactive HTML widget (**MCP Apps**, SEP-1865)
that a conformant host (Claude Desktop, Goose, VS Code) renders inline for the
tool's result instead of raw JSON. It composes the primitives above — a
`@tool` plus a `@resource` — with one option:

```ts
import {MCP_APP_MIME_TYPE, mcpServer, resource, tool} from '@agentback/mcp';

const UI_URI = 'ui://weather/forecast';

@mcpServer()
class WeatherTools {
  @tool('get_forecast', {
    input: ForecastInput,
    output: ForecastOutput, // REQUIRED in practice: feeds the widget
    ui: {resourceUri: UI_URI, visibility: ['model', 'app']},
  })
  async getForecast(input: z.infer<typeof ForecastInput>) { … }

  @resource(UI_URI, {name: 'forecast-widget', mimeType: MCP_APP_MIME_TYPE})
  forecastWidget(): string {
    return WIDGET_HTML;
  }
}
```

- **`ui: {resourceUri, visibility?}`** is emitted as `_meta.ui` on the
  `tools/list` entry — that's the entire framework seam (no new capability
  flag; `resources` is already advertised). `visibility`: `'model'` lets the
  model reference the widget, `'app'` lets the host surface it in its UI;
  omit to defer to host policy. Types `ToolUiMeta`/`ToolUiVisibility` and
  `MCP_APP_MIME_TYPE` (`text/html;profile=mcp-app`) export from
  `@agentback/mcp`.
- **Declare `output:`** — the host feeds the tool result's
  `structuredContent` to the widget; without an output schema there is
  nothing typed to bind.
- **The widget MUST connect through the official
  `@modelcontextprotocol/ext-apps` `App` bridge** (versioned `ui/initialize`
  handshake). A hand-rolled raw-`postMessage` widget renders **blank** in
  real hosts. Register `app.ontoolresult` **before** `app.connect()` — the
  host pushes the initiating tool result right after the handshake.
- Since the widget imports an npm package, **bundle it** (esbuild) and inline
  the bundle into the served HTML — an inline `<script>` can't resolve the
  import.
- The wire shape is testable in-process with the in-memory MCP client (no
  host): assert `tool._meta.ui.resourceUri`, the resource `mimeType`, and
  `structuredContent` on `tools/call`.

Full walkthrough: `docs/guides/mcp-apps-widgets.md`; runnable example:
`examples/hello-mcp-apps` (bundles the widget at server startup).

### Host extensions

ChatGPT (`openai/*` keys) and Claude (host conventions) read extra metadata on
top of MCP Apps. The framework carries it through generic, checked seams —
never a host vocabulary:

```ts
import {appResource, resourceFragment, tool, toolFragment} from '@agentback/mcp';

const sidebar = toolFragment({
  meta: {'openai/ui': {entrypoints: [{type: 'global'}]}},
  check: ({input}) => { /* throw if input: does not accept {} */ },
});

@tool('parts_library', {
  output: Library,
  icons: [{src: 'https://example.com/lib.svg', mimeType: 'image/svg+xml'}],
  annotations: {readOnlyHint: true},
  ui: {resourceUri: 'ui://bits/library'},
  extend: [sidebar],
})

@appResource('ui://bits/library', {
  csp: {connectDomains: ['https://api.example.com']}, // omit when fully inlined
  prefersBorder: true,
  extend: [resourceFragment({meta: {'openai/ui': {preferredDisplayMode: 'fullscreen'}}})],
})
```

- `extend` fragments merge into the tool's `ui`/`annotations`/`_meta`; a
  conflicting value, a duplicate key, `meta.ui`, `io.modelcontextprotocol/*`
  or non-JSON throws **at decoration**, as does a fragment `check`.
- `ui: {visibility: ['app']}` with no `resourceUri` is valid (a tool the host
  calls but the model does not see) — it is NOT authorization.
- `tools/list` still lists an app-only tool (the host filters). The
  projections that hand tools to a model or a terminal, `toHostTools` and
  `buildCli`, leave out any tool whose `ui.visibility` is set and omits
  `'model'`, and throw if one is named in `include`.
- `@appResource` puts `_meta.ui` on the `resources/read` **content item**.
  `resourceContent({blob})` serves binary (base64) and per-call `_meta`.
- Server-level: `MCPServerConfig.{title, icons, websiteUrl}` and
  `capabilities: {extensions, experimental}` (e.g. `openai/settings`); a
  framework-owned capability key throws.
- From code: `contributeCapabilities(app, {extensions})` → `Installed`
  (constant `MCP_CAPABILITIES` binding; an entry declared differently
  elsewhere throws at the call, and `start()` re-checks).
- Per host: mount once per host —
  `installMcpHttp(app, {path: '/mcp/claude', host: 'claude'})` — and read `MCPBindings.REQUEST_MOUNT` (server config).
  `@appResource({domain: ({mount, client}) => …})` resolves the widget domain
  per request. `MCPBindings.REQUEST_META` is the frozen request `_meta`
  (client-asserted: presentation only, never authorization).
- Duplicate tool names throw at `start()` (the same class bound twice is
  fine). `buildServer()` never throws on them: a duplicate mounted later (a
  `perSession` binder, a plugin) is served root-nearest first — an app-level
  tool wins — and logged once. To replace an app tool, unbind it.
- Non-`ui` `_meta` keys need a vendor prefix (`openai/x`, `com.example/x`).
- `toolFragment`, `resourceFragment`, `@appResource` and `resourceContent` are
  **experimental** — shapes may change in a minor release.

ChatGPT — `@agentback/mcp-openai` (experimental, tracks OpenAI's spec):

- Tracks spec **0.3.0**. `openaiUi({entrypoints: [{type:
'global'|'thread'|'file'|'deepLink', …}]})` (or `globalEntrypoint()`,
  `deepLinkEntrypoint({patterns})` etc.) — needs `ui.resourceUri`; `{}` must
  pass the `input:` (file: `FileEntrypointIn`; deepLink:
  `DeepLinkEntrypointIn`, patterns http(s) + a real hostname, `*.` leading
  only). **One `openaiUi` per tool** — two would set `openai/ui` twice.
  Removed, and refused with the replacement named: the `settings` entrypoint
  (→ `installSettings`), `quickAction`, `preferredModelDisplayMode`
  (→ `openaiResourceUi`).
- `mentionSearch()` with `input: MentionSearchIn, output: MentionSearchOut`
  (items are **resource links only**) **plus**
  `installMentions(app, {searchTool, searchHint?})`, which advertises
  `openai/mentions` and checks at `start()` that the tool exists and carries
  the fragment.
- `openaiResourceUi({displayModes?, permissions?})` on `@appResource` (no
  `pip`; permissions `localNetwork` / `loopbackNetwork`). `displayModes(x)`
  is shorthand. **One per resource.**
- `openaiForm({...textField/choiceField/resourceField}, {required?, groups?,
acceptOptions?})` → the `extended` of `elicit.ask` (2026 clients declaring
  `extensions["openai/elicitation"].form` only; `standard` must accept what
  it submits). `groups` = steps; `acceptOptions` = a single-choice field
  whose options become the accept buttons.
- A settings layout `{kind: 'tool', tool}` has no `title`: the button shows
  the tool's own `title`.
- `resourcePath(ctx, {roots})` — confined `_meta["openai/resource"].path`;
  refused over HTTP unless `allowHttp`.
- `installSettings(app, {schema, store, layout})` — `settings_read` /
  `settings_update` + `openai/settings`. Fields: primitive, `.default()`,
  `.meta({title})`. Keyed per **verified** user (`isVerifiedPrincipal` — never
  a `clientId`-synthesized principal, `$anonymous`, or `localPrincipal`); else
  update → `settings_identity_required`, read → defaults. A raw OAuth verifier
  gives no user: use `strategyAuth` or `principalKey: (_u, auth) =>
auth?.extra?.sub`. `shared: true` (single-user stdio), `authorize:`.
- Inspector "Call as" (ChatGPT/Claude profiles) previews per-host
  presentation; tests use `callTool(name, input, {simulate})`.
- `mcp-host` relays upstream elicitation to its downstream client
  (`relayElicitation`, on; `elicitationTimeoutMs`, 10 min) and, opt-in,
  vendor request `_meta` (`relayMeta: ['openai/resource']` — off by default,
  since upstreams authenticate the gateway, not the end client). Prefixed names
  inside host metadata and upstream capabilities still do not survive — use
  `prefix: false` or expose such servers directly.

Recipes (Claude's `domain`, per-host mounts) and the host-connection checklist:
`docs/guides/mcp-apps-widgets.md`.

## Transport: stdio (MCPApplication)

`MCPApplication` is an `Application` subclass with `MCPComponent` pre-mounted.
Use it for stdio-only servers. After `app.start()` the process communicates over
stdin/stdout using JSON-RPC; **any `console.log` or other stdout write corrupts
the protocol** — log to `stderr` instead.

```ts
import {MCPApplication, mcpServer, tool} from '@agentback/mcp';

const EchoInput = z.object({text: z.string().min(1).max(280)});

@mcpServer()
class EchoTools {
  @tool('echo', {input: EchoInput, description: 'Echoes back the text.'})
  async echo(input: z.infer<typeof EchoInput>) {
    return {echoed: input.text, at: new Date().toISOString()};
  }
}

const app = new MCPApplication();
app.configure('servers.MCPServer').to({name: 'my-server', version: '1.0.0'});
app.service(EchoTools);
await app.start(); // blocks until stdin closes
process.stderr.write('stdio transport ready\n'); // stderr only
```

For a hybrid REST + stdio server, mount `MCPComponent` on a `RestApplication`
instead of using `MCPApplication`.

## Transport: HTTP (installMcpHttp)

`@agentback/mcp-http` exposes the same tool surface over the MCP
**Streamable HTTP** transport. Each client session gets its own underlying SDK
server (`buildServer({scopes})`), connected to a
`StreamableHTTPServerTransport`, keyed by `Mcp-Session-Id`. This is required
because a single `McpServer` can only be connected to one live transport at a
time.

Endpoints mounted at `/mcp` (configurable via `path`):

| method   | meaning                                              |
| -------- | ---------------------------------------------------- |
| `POST`   | client → server JSON-RPC (initialize, tools/call, …) |
| `GET`    | SSE stream for server → client messages              |
| `DELETE` | terminate a session                                  |

```ts
import {RestApplication} from '@agentback/rest';
import {MCPComponent} from '@agentback/mcp';
import {installMcpHttp} from '@agentback/mcp-http';

const app = new RestApplication();
app.configure('servers.MCPServer').to({name: 'my-server', version: '1.0.0'});
app.component(MCPComponent);
app.service(MyTools);

await installMcpHttp(app); // call before app.start()
await app.start();
```

`installMcpHttp` throws if no MCP server is bound — add `MCPComponent` first.
For a non-`RestApplication` Express app use `mountMcpHttp(mcpServer, expressApp, opts)`.

### Stateless serving (`2026-07-28`) — the default since 0.9.0

`protocol: 'both'` swaps the session machinery for the SDK's
`createMcpHandler`, which serves the **2026-07-28** revision **and** 2025-era
traffic from the same endpoint. **This is the default** — you do not need to
set it. Pin back with `protocol: 'legacy'`:

```ts
await installMcpHttp(app); // 2026-07-28 + 2025, stateless
await installMcpHttp(app, {protocol: 'legacy'}); // 2025-era sessions only
```

Backward compatibility is by construction, not by promise: a 2025-era client is
served from the same URL. Verified against `@modelcontextprotocol/sdk` 1.11.0,
1.17.0 and 1.29.0 — covering every 2025 revision — in
`legacy-client-interop.integration.ts`.

There is no session: no `Mcp-Session-Id`, `GET`/`DELETE` answer `405`, and each
request builds its own server — so the endpoint scales behind a plain
round-robin load balancer with no shared storage. Works on both hosts (the
Express mount adapts the handler via `toNodeHandler`).

Consequences to know before enabling:

- **`perSession` becomes per-request.** Same binder contract, but it now runs on
  every request instead of once per session. Wrap an expensive lookup in
  `cachedPerPrincipal` (below) or it tracks request volume.
- **`eventStore` does not apply.** Resumable SSE replay is a session feature.
  Setting it **without** naming a protocol keeps the endpoint on `'legacy'`
  (logged), so the default never deletes a capability you asked for by name; an
  explicit `protocol: 'both'` alongside it warns and drops resumability.
- **`confirm:` is unaffected** — it is userland (tool error + input property), so
  it round-trips across separate stateless requests unchanged.

Stdio has the same switch and the same default: `protocol: 'both'` routes it
through `serveStdio`, pinning the era per connection. The stdio flip is strictly
additive — no session concept there, so a 2025 client is unaffected.

```ts
app.configure('servers.MCPServer').to({protocol: 'legacy'}); // pin back
```

### Caching a per-request binder

```ts
import {cachedPerPrincipal} from '@agentback/mcp-http';
import {addTool} from '@agentback/mcp';

await installMcpHttp(app, {
  protocol: 'both',
  perSession: cachedPerPrincipal(
    principal => entitlements.toolsFor(principal?.extra?.sub), // cached
    (ctx, classes) => classes.forEach(C => addTool(ctx, C)), // every request
    {
      // REQUIRED. This key is a security boundary, so the framework will not
      // guess it. Do NOT use `clientId`: under OAuth that is the client
      // APPLICATION id, shared by every end user of that app.
      keyOf: p => `${p?.extra?.sub ?? 'anon'}|${[...(p?.scopes ?? [])].sort()}`,
      ttlMs: 60_000,
    },
  ),
});
```

Only the lookup is cached; `apply` runs fresh per request. **Never cache a
`Context`** — it is closed when its request ends.

`keyOf` is **required**. Do NOT key on `AuthInfo.clientId`: under OAuth that is
the client _application_ id, shared by every end user of that app, so keying on
it leaks one user's tool list to another. Use your IdP's subject claim plus
granted scopes. `ttlMs` is the entitlement-revocation window.

### List changes

Mounting or retracting an `@mcpServer` class at runtime sends
`notifications/{tools,prompts,resources}/list_changed` to connected clients —
2025 sessions directly, 2026-07-28 clients through `subscriptions/listen`. No
code needed. A connection that cannot be notified is told `listChanged: false`:
a 2025 client on the stateless mount, and a 2026-07-28 client over stdio. To
react to changes yourself, use `mcp.onListsChanged(fn)` (returns an unsubscribe
function).

### Resumable sessions

Pass `eventStore` to replay missed events when a dropped SSE stream reconnects
with `Last-Event-ID`. The bundled `InMemoryEventStore` suits a single process
and keeps at most `maxEvents` (default 10,000) messages across all streams,
evicting the oldest. The cap counts messages, not bytes, so size it to your
largest results. A resume from an evicted event re-attaches to its stream and
replays what is kept (the evicted events are lost, with a warning). Implement
`EventStore` over Redis for multi-instance. The mount scopes the one store per
session (stream ids arrive as `<sessionId>/<streamId>`), so a resume replays
only that session's events.

```ts
import {installMcpHttp, InMemoryEventStore} from '@agentback/mcp-http';
await installMcpHttp(app, {eventStore: new InMemoryEventStore()});
```

### DNS rebinding protection

A browser-reachable MCP endpoint is a DNS-rebinding target. Pin the
`allowedHosts` / `allowedOrigins` allowlists in production; setting either
automatically enables the protection check.

```ts
await installMcpHttp(app, {
  allowedHosts: ['mcp.example.com'],
  allowedOrigins: ['https://app.example.com'],
});
```

## Scope-Gated Tools

Tag a tool with `scope` to restrict which sessions see and can call it. A
session's server is built with `buildServer({scopes: callerScopes})`, which only
registers tools whose `scope` the caller holds. Tools without a `scope` are
always registered. The gating is **by construction** — both `tools/list` and
`tools/call` are filtered; there is no separate ACL check at call time.

```ts
@tool('admin_ping', {
  description: 'Admin-only tool.',
  scope: 'admin',
})
async adminPing(): Promise<{ok: boolean}> {
  return {ok: true};
}
```

Scope gating is active only when `auth` or `strategyAuth` is configured on
`installMcpHttp`. On unauthenticated transports (stdio, or HTTP without auth)
`buildServer()` receives no scopes and every tool is registered.

## Auth and Rate Limiting over HTTP

### SDK OAuth (resource server)

Pass `auth` to protect `/mcp` as an OAuth 2.1 resource server. Every request
must carry a valid `Authorization: Bearer <token>`. Supply a `verifier` that
validates tokens against your authorization server's JWKS.

```ts
await installMcpHttp(app, {
  auth: {
    verifier: {
      async verifyAccessToken(token) {
        const claims = await verifyJwtAgainstJwks(token); // your impl
        return {
          token,
          clientId: claims.azp,
          scopes: (claims.scope ?? '').split(' '),
          expiresAt: claims.exp,
        };
      },
    },
    resource: 'https://api.example.com/mcp',
    authorizationServers: ['https://auth.example.com'],
    scopesSupported: ['mcp:tools', 'admin'],
  },
});
```

### Framework-strategy auth (`strategyAuth`)

Authenticate `/mcp` with the same `@agentback/authentication` strategies
used on REST routes — `jwt`, `api-key`, `client-credentials`, `anonymous`, or a
custom strategy. The authenticated principal's scopes drive the per-session tool
ACL, and the principal is bound to `MCPBindings.REQUEST_AUTH` for injection into
tool handlers.

```ts
import {
  ApiKeyAuthenticationStrategy,
  API_KEY_VERIFIER,
  AuthenticationBindings,
} from '@agentback/authentication';
import {securityId} from '@agentback/security';

// Wire up the api-key strategy
app.bind(API_KEY_VERIFIER).to((key: string) => {
  const principals: Record<string, {scopes: string[]}> = {
    'admin-key': {[securityId]: 'admin', scopes: ['admin', 'mcp:tools']},
    'user-key': {[securityId]: 'user', scopes: ['mcp:tools']},
  };
  return principals[key]; // undefined → 401
});
app
  .bind('strategies.apiKey')
  .toClass(ApiKeyAuthenticationStrategy)
  .tag(AuthenticationBindings.AUTH_STRATEGY);

await installMcpHttp(app, {
  strategyAuth: {strategy: ['api-key', 'jwt']}, // tried in order; 401 if none pass
  rateLimit: {
    points: 60, // 60 calls per tool per caller per minute (default)
    durationSecs: 60,
    perTool: {
      expensive_report: {points: 5, durationSecs: 60}, // tighter for one tool
    },
  },
});
```

Set `strategyAuth.required: false` for optional auth (anonymous sessions receive
an unscoped tool set). Override the scope derivation via
`strategyAuth.scopes(auth)`.

### Injecting the caller identity

A `@tool` handler can receive the caller's auth info at any slot after 0:

```ts
@tool('get_forecast', {input: ForecastInput})
async getForecast(
  input: z.infer<typeof ForecastInput>,
  @inject(MCPBindings.REQUEST_AUTH, {optional: true}) auth?: AuthInfo,
) {
  console.log('caller clientId:', auth?.clientId);
  return this.weather.forecast(input.city);
}
```

`MCPBindings.REQUEST_AUTH` is `undefined` on stdio / unauthenticated calls, so
always mark it `{optional: true}`.

### Per-tool rate limiting

`rateLimit` throttles `tools/call` with a separate bucket per **(caller, tool)**,
keyed by `clientId` from `auth`/`strategyAuth` or by client IP. Non-tool methods
(`initialize`, `tools/list`) are never rate-limited. On exceed the server returns
`429` with a JSON-RPC error and `Retry-After`.

Pass a `store` (ioredis-compatible) to share buckets across instances; omitting
it uses in-memory storage. Store failures fail open.

## Tool Dispatch Flow

For each `tools/call` the SDK delivers to `MCPServer`:

1. **Confirmation gate** — for `confirm:` tools, `enforceConfirmation` runs
   first: no/invalid `confirmationToken` → `confirmation_required` /
   `confirmation_invalid`; a valid token is verified against the input
   fingerprint and stripped before validation.
2. **Parse input** — `input.safeParse(rawInput)` if an `input` schema is
   declared; throws with Zod issue details on failure.
3. **Build per-request context** — when `authInfo` is present on the SDK `extra`
   object, a child `Context` is created and `MCPBindings.REQUEST_AUTH` is bound
   into it.
4. **Weave `@inject` arguments** — `resolveInjectedArguments` resolves slots 1+
   against the (possibly per-request) context; the parsed input occupies slot 0.
5. **Invoke the method** — `instance[methodName].apply(instance, args)`. A
   returned async iterable is drained: each item relays as a progress
   notification and the collected array becomes the result (declare `output:`
   as the collected shape, e.g. `z.array(Item)`).
6. **Validate output** — `output.safeParse(result)` if an `output` schema is
   declared; throws on mismatch.
7. **Serialize** — non-string results are `JSON.stringify`-ed into a `{type:
'text', text}` content frame. When `output` is declared, the raw object is
   also surfaced as `structuredContent` for clients that consume typed payloads.

## In-Process Inspector

`@agentback/mcp-inspector` mounts a React SPA at `/mcp-inspector` that
lists tools, resources, and prompts and lets you invoke them without going
through an MCP transport.

```ts
import {installInspector} from '@agentback/mcp-inspector';

await installInspector(app); // before app.start()
await app.start();
// UI at http://host:port/mcp-inspector/
```

`installInspector` throws if `MCPComponent` has not been mounted. The inspector
calls `MCPServer.callTool` / `readResource` / `getPrompt` directly, so it
exercises the same Zod validation + DI dispatch path as the real transport. The
`/mcp-inspector/api` endpoints (`GET /manifest`, `POST /tools/{name}/call`, etc.)
are declared via `@api`-decorated REST controllers registered in the DI container.

## Key Rules

- `@mcpServer()` is built on `@injectable` — tags the class `extensionFor: MCP_SERVERS` (singleton by default). Never tag manually.
- **Slot 0 = `z.infer<typeof input>`** when `input` is declared; `@inject` at
  slot 1+. Violation throws at decoration time.
- **No `input`** → tool takes no validated input; all slots free for `@inject`.
- **`output` validation throws** on mismatch (unlike REST, which logs).
- **`confirm:` tools need a two-phase call** — first call returns a
  `confirmation_required` token, the identical retry with `confirmationToken`
  executes. Agents/CLI projections exclude such tools.
- **MCP Apps widgets must use the `@modelcontextprotocol/ext-apps` `App`
  bridge** — a hand-rolled raw-`postMessage` widget renders blank in real
  hosts. Bundle the widget and inline it into the `ui://` resource's HTML.
- **Host metadata is presentation, not policy** — `ui.visibility`,
  annotations and host entrypoints never gate a call; `@authorize` does.
  `ui.visibility` does decide which tools the agents and CLI projections
  list (app-only tools are left out), but a call to the tool over MCP is not
  affected.
- **Tool names are unique** — a duplicate throws at `start()`; one mounted later
  is served root-nearest first (app-level wins) and logged once.
- **Stdio stdout is the transport wire** — all logging after `app.start()` must
  go to `stderr`.
- **HTTP transport = per-session servers** built by `buildServer({scopes})`;
  scope gating is by construction (both list and call).
- `MCPBindings.REQUEST_AUTH` is `undefined` on stdio / unauthenticated calls —
  always inject `{optional: true}`.
- `installMcpHttp` must be called before `app.start()`.
- `pnpm build` is required before tests; tests run against `dist/`, not `src/`.
