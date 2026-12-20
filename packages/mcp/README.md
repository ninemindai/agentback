# @agentback/mcp

> Decorator-driven MCP server: `@mcpServer`, `@tool`, `@resource`, `@prompt` — Zod schemas on the decorator, `@inject` inside the method, the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`) on the wire.

Define an MCP server as a plain DI-managed class. The `MCPServer` discovers every class tagged `mcpServer` at startup, registers its tools/resources/prompts with the SDK, and connects a stdio transport by default. For HTTP transport see `@agentback/mcp-http`.

```bash
pnpm add @agentback/mcp zod
```

## What it provides

- `@mcpServer()` — class decorator; shorthand for `@bind({tags:{mcpServer:true}})`. Marks the class as a tool/resource/prompt contributor.
- `@tool(name, {input?, output?, description?, title?, scope?, confirm?, ui?, icons?, annotations?, extend?})` — method decorator. `input` and `output` are `ZodObject` schemas. When `input` is set, slot 0 of the method is the validated `z.infer<typeof input>` bundle; `@inject(...)` lives at slot 1+. When `output` is set, the return type is constrained at compile time and validated at runtime.
- `@resource(uri, {name?, description?, mimeType?, title?, icons?, annotations?, extend?})` — method decorator. `annotations: {audience?, priority?, lastModified?}` (also on `@appResource`) are MCP resource annotations on the `resources/list` entry, checked at decoration: hints, never access control. Method return value is wrapped in the MCP `{contents:[…]}` shape; return `resourceContent({text} | {blob}, {mimeType?, meta?})` items for binary content or per-call `_meta`.
- `@appResource(uri, {csp?, permissions?, domain?, prefersBorder?, title?, icons?, extend?})` — an MCP Apps (SEP-1865) widget resource: fixes the `text/html;profile=mcp-app` MIME type, requires a `ui://` URI, and emits the typed `_meta.ui` on the `resources/read` content item.
- Elicitation (**experimental**) — `@inject(MCPBindings.ELICIT) elicit: Elicitor`, then `await elicit.ask(key, {message, standard: FlatZodObject, extended?})` / `elicit.askAll({...})` asks the user mid-call, and `elicit.once(key, fn)` runs expensive pre-ask work once per call (its JSON result replays from the envelope; never a secret, 32 KiB cap). The tool re-runs from the top each round; answers replay from a signed `requestState` envelope (`MCPBindings.REQUEST_STATE_KEY` — bind one shared key across instances). Works for 2026 clients and 2025 sessions/stdio that declared `elicitation`; others get `elicitation_unavailable`. `await elicit.url(key, {message, url})` asks the client to open a page (consent, payment) without putting the link in the result; accept is not completion, so look the outcome up before and after. It needs `capabilities.elicitation.url`, and `clientElicitModes(client)` reads which of form and URL a client can show. `MCPBindings.REQUEST_CLIENT` (`{era, capabilities?, info?, canRoundTrip}`) and `hasClientExtension()` describe the caller; `serveTransport(transport)` serves both eras over any transport. See [build-an-mcp-server.md](../../docs/guides/build-an-mcp-server.md#ask-the-user-mid-call-elicitation).
- Host extensions — `toolFragment({ui?, annotations?, meta?, check?})` / `resourceFragment({meta?, check?})` carry host-specific `_meta` (ChatGPT `openai/*`, …) via `extend:`, checked when the decorator is applied; `MCPServerConfig.{title, icons, websiteUrl, capabilities}` sets server info and `capabilities.extensions`/`experimental`. **Experimental:** `toolFragment`, `resourceFragment`, `@appResource` and `resourceContent` may change in a minor release. Non-`ui` `_meta` keys need a vendor prefix (`openai/x`, `com.example/x`); there is no opt-out before phase 3. `capabilities` accepts only `extensions`/`experimental`; `contributeCapabilities(app, {extensions?, experimental?})` adds more from code (an `MCP_CAPABILITIES` contribution, constant-bound, returns an `Installed`; an entry declared differently elsewhere throws at the call, and `start()` re-checks). `@appResource({domain: fn})` resolves the widget domain per `resources/read` from `{client, mount, meta, request, context}`. Per request, `MCPBindings.REQUEST_META` is the frozen `params._meta` and `MCPBindings.REQUEST_MOUNT` the HTTP mount (`{path, host?}`, set by `installMcpHttp({host})`) — client-asserted and server-configured respectively. `callTool(name, input, {simulate: {client?, mount?, meta?}})` / `readResource(name, {simulate})` bind those per call to preview a host's presentation (never opens a round trip). `isSynthesizedPrincipal(user)` tells a principal `authInfoToPrincipals` synthesized from a token's `clientId` (the host app, shared by its users); `isVerifiedPrincipal(user)` is the check for per-user state: false for that, the `anonymous` strategy's `$anonymous`, and the `localPrincipal` fallback (bound as a marked copy). Duplicate tool names throw at `start()`. `buildServer()` never throws on them: a duplicate mounted later (a `perSession` binder, a plugin) is served root-nearest first, so an app-level tool wins, and the conflict is logged once. If the winner is scope-hidden from a caller, the name is hidden, not served by the loser. To replace an app tool, unbind it — shadowing is not supported. `servedTools()` / `toolConflicts()` show what a runtime duplicate suppressed (also in `toolCostReport().suppressed` and the inspector). A child binding with the same key overrides its parent (container semantics), and the same class bound at app and child level resolves through the nearest binding. See [docs/guides/mcp-apps-widgets.md](../../docs/guides/mcp-apps-widgets.md#host-extensions-chatgpt-claude).
- `@prompt(name, {description?})` — method decorator. Method return value is wrapped in the MCP `{messages:[…]}` shape.
- `@event(name, {payload, input?, description?, title?, scope?})` — method decorator declaring an **MCP Events** event type (see [MCP Events](#mcp-events)). The method is the subscription filter `match(args, data)`.
- `MCPComponent` — registers `MCPServer` as the application's `Server`; mount with `app.component(MCPComponent)`.
- `MCPApplication` — `Application` subclass with `MCPComponent` pre-mounted; for stdio-only servers.
- `MCPServer` — the server class. Exposes `listTools()`, `listResources()`, `listPrompts()`, `listEvents()`, `callTool()`, `readResource()`, `getPrompt()` for in-process introspection (used by `@agentback/mcp-inspector`). Also `buildServer(options)` to produce a fresh SDK `McpServer` per session for Streamable HTTP transports.
- `MCPBindings.SERVER`, `MCPBindings.REQUEST_AUTH` — DI binding keys. MCP Events adds `SUBSCRIPTION_STORE`, `EVENTS` (the emitter), `EVENT_DELIVERY` (the delivery port `@agentback/mcp-events` binds) and `EVENT_ACCESS_CHECK` (optional revocation hook).
- Per-call cancellation: `CoreBindings.ABORT_SIGNAL` is bound into every tool/resource/prompt request context from the SDK's own signal (so `notifications/cancelled` and a dropped connection reach the tool body). `callTool(name, input, {signal})` supplies one on the programmatic path; it shadows a signal inherited from `{ctx}`. See [docs/concepts/cancellation.md](../../docs/concepts/cancellation.md).
- `ToolMetadata`, `ResourceMetadata`, `PromptMetadata` — types stored on the decorator and read by `MCPServer`.

## Usage

```ts
import {z} from 'zod';
import {MCPApplication} from '@agentback/mcp';
import {mcpServer, tool, resource, prompt} from '@agentback/mcp';
import {inject} from '@agentback/context';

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

  @resource('climate_zones', 'weather://climate-zones', {
    description: 'Static climate zone reference',
    mimeType: 'application/json',
  })
  async climateZones() {
    return [{zone: 'tropical', lat: '0-23.5°'}];
  }

  @prompt('forecast_prompt', {
    description: 'Prompt template for weather queries',
  })
  async forecastPrompt() {
    return 'Describe the weather in {city} in plain English.';
  }
}

const app = new MCPApplication();
app.configure('servers.MCPServer').to({name: 'weather', version: '1.0.0'});
app.service(WeatherTools);
await app.start(); // stdio transport connects; blocks until stdin closes
```

**Hybrid REST + MCP** — mount on a `RestApplication` instead:

```ts
import {RestApplication} from '@agentback/rest';
import {MCPComponent} from '@agentback/mcp';

const app = new RestApplication();
app.component(MCPComponent);
app.service(WeatherTools);
await app.start();
```

**Scope-gated tools** (authenticated HTTP transport via `@agentback/mcp-http`):

```ts
@tool('admin_stats', {input: StatsIn, scope: 'admin',
                      description: 'Only visible to sessions with the admin scope'})
async adminStats(input: z.infer<typeof StatsIn>,
                 @inject(MCPBindings.REQUEST_AUTH, {optional: true}) auth?: AuthInfo) { … }
```

## Tool dispatch

```mermaid
sequenceDiagram
    participant SDK as MCP SDK transport
    participant Server as MCPServer.dispatchTool
    participant Zod as input.safeParse
    participant DI as resolveInjectedArguments
    participant Method as @tool method
    participant Out as output.safeParse

    SDK->>Server: tool call (name, rawInput)
    Server->>Zod: validate rawInput
    Zod-->>Server: parsed input (or throw)
    Server->>DI: weave @inject slots (1+)
    DI-->>Server: full args array
    Server->>Method: apply(args)
    Method-->>Server: result
    Server->>Out: validate result (if output declared)
    Out-->>SDK: {content:[{type:'text',text}], structuredContent?}
```

## Streaming tools

A `@tool` method that returns an **async iterable** (an async generator) is **drained** when invoked over MCP: each yielded item is relayed to the caller as a `notifications/progress` notification via the per-request `MCPBindings.PROGRESS` fn (a no-op when the caller sent no `progressToken`), and the **collected items become the tool result**. This lets a single method that is also a `@get(..., {streamOf: X})` SSE route "stream" over MCP with no new metadata — the same generator pumps items through progress here and frames them as SSE on the REST path (a separate `sendStream` code path that is untouched by this).

```ts
@tool('count_up', {input: CountIn, output: z.array(Item)})
async *countUp(input: z.infer<typeof CountIn>) {
  for (let i = 1; i <= input.n; i++) yield {n: i};
}
```

Notes:

- **`output:` describes the COLLECTED shape**, not a single item — typically `z.array(ItemSchema)`. Output validation runs against the collected array.
- **Progress shape**: `progress` is the 1-based item index; `total` is omitted (unknown for a generator); `message` is a short JSON preview of the item.
- **Cleanup**: the generator's `return()` is called in a `finally`, so a `try/finally` inside the method runs even if a later step throws.
- **Empty generator** → `[]`. Strings and arrays are not async-iterable, so plain results are unaffected.
- A streaming method's return type is an `AsyncGenerator`, which the typed `output:` overload (constraining the return to the collected array) does not statically describe — expect a localized cast at the `@tool` line.

## MCP Events

> **Experimental:** `@event`, `events/*` and `@agentback/mcp-events` track
> SEP-3415 and OpenAI's webhook subset, and may change in a minor release.

`@event` declares an event type a client can subscribe to by webhook
(`events/list`, `events/subscribe`, `events/unsubscribe`). The capability is
advertised top-level (`capabilities.events`, where ChatGPT reads it) and under
`capabilities.extensions["io.modelcontextprotocol/events"]` (SEP-3415). It is the `@tool` shape — a name and Zod schemas —
and the method is the server-side filter:

```ts
const Filter = z.object({document_id: z.string()});
const Created = z.object({document_id: z.string(), comment_id: z.string()});

@mcpServer()
class DocEvents {
  @event('comment.created', {
    input: Filter,
    payload: Created,
    scope: 'docs:read',
  })
  matches(args: z.infer<typeof Filter>, e: z.infer<typeof Created>) {
    return e.document_id === args.document_id; // only `true` delivers
  }
}

// anywhere: emit — `data` is validated against `payload` first
const events = await app.get(MCPBindings.EVENTS);
await events.emit('comment.created', {document_id: 'd1', comment_id: 'c1'});
```

This package holds the protocol half and no network code: the handlers,
validation (`-32602`/`-32011`…`-32015`), the identity tuple
`(principal, url, name, arguments)` with its deterministic `sub_` id, TTL
grants and secret rotation (`MCPServerConfig.events`), the app-level
`SubscriptionStore` (in-memory default), and the emitter with its revocation
check. **Delivery** — endpoint verification, the IP-pinned transport, Standard
Webhooks signing, retries — is `@agentback/mcp-events` (`installMcpEvents`);
until it is installed, `events/subscribe` answers `-32014 Unsupported`.
Subscribing requires an authenticated, per-user principal — `AuthInfo.extra.user`
or `extra.sub`, never the OAuth `clientId`; `localPrincipal` only off HTTP —
and `-32012` otherwise.

Two wire profiles, picked per request by `eventsWireFor(client)`: **`sep`**
(SEP-3415: codes `-32023`…`-32027`, `deliveryStatus` on a refresh, a
`terminated` message on revocation) for a 2026-07-28 client that declares the
extension, and **`sketch`** (the codes above) for everyone else. `sketch` is
the default and its bytes are unchanged. See
[docs/guides/mcp-events.md](../../docs/guides/mcp-events.md).

## List changes

Binding or unbinding an `@mcpServer` class at runtime (a plugin mounting or
retracting, say) announces `notifications/{tools,prompts,resources}/list_changed`
to every connection that can carry it. `mcp.onListsChanged(fn)` is the signal —
one call per burst of changes — and `sendListsChanged(server)` sends all three
notifications on a connected SDK server. `buildServer({listChanged: true})`
advertises the capability; it defaults to `false`, so a server only promises
notifications its owner actually forwards.

Over stdio a 2025-era connection is notified; a 2026-07-28 connection is told
`listChanged: false`, because the SDK's `serveStdio` exposes no event bus for its
`subscriptions/listen`. `@agentback/mcp-http` forwards the signal to its own
connections.

## Layering

Depends on: `@agentback/context`, `@agentback/core`, `@agentback/metadata`, `@modelcontextprotocol/server`, `zod`.

Sits between the DI container (`context`/`core`) and the MCP SDK. The REST layer has no dependency on this package; the two servers coexist independently on the same `Application`.

## Protocol eras over stdio

`protocol` selects which protocol revisions stdio speaks. **Default `'both'` as
of 0.9.0.**

- `'both'` (default) — served through the SDK's `serveStdio`: the **opening
  exchange** selects the era and one instance is pinned for the connection's
  lifetime, so a 2026-07-28 client and a 2025-era client are both served by the
  same binary.
- `'legacy'` — the 2025-era `initialize` handshake only. The rollback switch:

  ```ts
  app.configure('servers.MCPServer').to({protocol: 'legacy'});
  ```

The stdio flip is **strictly additive**: unlike HTTP there is no session concept
here, so serving the modern era costs a 2025-era client nothing. Both directions
are covered against real spawned child processes in `stdio-eras.integration.ts`.

On a 2026-pinned connection there is no `initialize`, so the SDK's
`getClientCapabilities()` / `getClientVersion()` return `undefined`. Per-request
identity lives in `ctx.mcpReq.envelope` instead.

The HTTP counterpart is [`@agentback/mcp-http`](../mcp-http/README.md)'s
`protocol: 'both'`. See
[docs/proposals/mcp-2026-stateless.md](../../docs/proposals/mcp-2026-stateless.md).
