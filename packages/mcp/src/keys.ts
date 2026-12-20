// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {BindingKey, type Context} from '@agentback/context';
import type {AuthInfo, Icon, ServerContext} from '@modelcontextprotocol/server';
import type {ConfirmationStore} from '@agentback/common';
import {MetadataAccessor} from '@agentback/metadata';
import type {SchemaLike} from '@agentback/openapi';
// Re-exported so tool handlers can type the injected `MCPBindings.REQUEST_AUTH`
// principal (`auth?: AuthInfo`) without reaching into the MCP SDK internals.
export type {AuthInfo, Icon} from '@modelcontextprotocol/server';
import type {
  EventDelivery,
  EventAccessCheck,
  McpEventEmitter,
  SubscriptionStore,
} from './events/ports.js';
import type {MetaObject, ToolAnnotationsInput} from './fragments.js';
import type {MCPServer, ToolBinding} from './mcp.server.js';
import type {Elicitor, RequestClient} from './elicit.js';

/**
 * The raw SDK per-request context handed to a tool handler. In SDK v2 this is
 * the structured `ServerContext`: the abort `signal`, request id and `_meta`
 * live under `ctx.mcpReq`, and the HTTP-transport extras (`authInfo`, the Web
 * `req`) under `ctx.http`. Escape hatch for advanced tools (elicitation via
 * `ctx.mcpReq.send`, custom notifications). See {@link MCPBindings.REQUEST_EXTRA}.
 */
export type ToolRequestExtra = ServerContext;

/**
 * The transport's HTTP request, surfaced to tools at
 * {@link MCPBindings.REQUEST_INFO}. SDK v2 hands a Web `Request` on both hosts
 * (the Node/Express transport converts `IncomingMessage` for you), so this is
 * the standard global type — not an AgentBack shim. Read headers with
 * `info.headers.get('x-payment')`; `Headers` lookups are case-insensitive, so
 * the casing a client sent does not matter.
 */
export type McpRequestInfo = Request;

/**
 * Per-request progress reporter for `@tool` methods. Relays
 * `notifications/progress` to the caller when (and only when) the caller asked
 * for progress by sending a `progressToken`; otherwise it is a no-op — tool
 * code never branches. See {@link MCPBindings.PROGRESS}.
 */
export type ProgressFn = (p: {
  progress: number;
  total?: number;
  message?: string;
}) => Promise<void>;

/** The do-nothing {@link ProgressFn} used when no caller asked for progress. */
export const noopProgress: ProgressFn = async () => {};

export namespace MCPBindings {
  export const SERVER = BindingKey.create<MCPServer>('servers.MCPServer');
  /**
   * Per-request authenticated identity (scopes, clientId, …) for the current
   * MCP tool invocation, when the server is exposed over an authenticated
   * transport (see `@agentback/mcp-http`). Inject it into a `@tool`
   * method parameter: `@inject(MCPBindings.REQUEST_AUTH, {optional: true})`.
   * Undefined for stdio / unauthenticated calls.
   */
  export const REQUEST_AUTH = BindingKey.create<AuthInfo>('mcp.request.auth');
  /**
   * The current MCP request's transport info — `headers` and `url` for HTTP
   * transports (see `@agentback/mcp-http`). Lets middleware-style concerns
   * read request headers from a tool's context (e.g. payment proof in
   * `@agentback/payments`). Undefined for stdio.
   */
  export const REQUEST_INFO =
    BindingKey.create<McpRequestInfo>('mcp.request.info');
  /**
   * The raw SDK `ServerContext` for the current MCP tool invocation — the
   * escape hatch for capabilities the framework has not wrapped yet
   * (elicitation via `extra.mcpReq.send`, abort `extra.mcpReq.signal`, the Web
   * `Request` at `extra.http?.req`, …).
   * Only bound on transport-driven calls; inject it optionally:
   * `@inject(MCPBindings.REQUEST_EXTRA, {optional: true})`. Undefined for
   * direct `callTool` / inspector invocations. There is deliberately no
   * app-level default for this key.
   */
  export const REQUEST_EXTRA =
    BindingKey.create<ToolRequestExtra>('mcp.request.extra');
  /**
   * Per-request progress reporter. Inject into a `@tool` method parameter:
   * `@inject(MCPBindings.PROGRESS) progress: ProgressFn`. Relays
   * `notifications/progress` when the caller sent a `progressToken`;
   * otherwise (no token, direct `callTool`, inspector) it resolves to a
   * no-op — {@link MCPComponent} binds {@link noopProgress} as the app-level
   * default, so injection never fails.
   */
  export const PROGRESS = BindingKey.create<ProgressFn>('mcp.request.progress');
  /**
   * Store backing `confirm:` tools. Optional — the server falls back to a
   * per-process in-memory store; bind a shared implementation (Redis, …)
   * for multi-instance deployments.
   */
  export const CONFIRMATION_STORE = BindingKey.create<ConfirmationStore>(
    'mcp.confirmationStore',
  );
  /**
   * Ask the user something mid-call. Inject into a `@tool` method parameter:
   * `@inject(MCPBindings.ELICIT) elicit: Elicitor`. Bound per request on the
   * SDK path; {@link MCPComponent} binds an app-level default whose asks
   * throw `elicitation_unavailable`, so injection never fails.
   *
   * @experimental Phase 2 of docs/proposals/host-extensions.md.
   */
  export const ELICIT = BindingKey.create<Elicitor>('mcp.request.elicit');
  /**
   * What the server knows about the client behind the current request (era,
   * declared capabilities, whether a round trip is possible). Bound per
   * request on the SDK path; absent on an in-process `callTool`, so inject it
   * optionally. See {@link hasClientExtension}.
   *
   * Client-asserted: select presentation with it, never authorize. For a
   * per-host difference you can configure instead, prefer one HTTP mount per
   * host and read {@link MCPBindings.REQUEST_MOUNT}.
   *
   * @experimental Phase 1b of docs/proposals/host-extensions.md.
   */
  export const REQUEST_CLIENT =
    BindingKey.create<RequestClient>('mcp.request.client');
  /**
   * The key (at least 32 bytes) that signs the framework's `requestState`
   * envelope for `confirm:` and elicitation. {@link MCPComponent} binds
   * `AGENTBACK_MCP_STATE_KEY` when set, else a random per-process key; **a
   * multi-instance deployment must share one key**, or a retry landing on
   * another instance is refused (and logged as a verification failure).
   */
  export const REQUEST_STATE_KEY = BindingKey.create<string | Uint8Array>(
    'mcp.requestStateKey',
  );
  /**
   * The current request's `params._meta` as the client sent it, frozen —
   * host keys such as `openai/resource` live here. The 2026 envelope keys
   * (`io.modelcontextprotocol/*`) are lifted out by the SDK; read those
   * through {@link MCPBindings.REQUEST_CLIENT}. Bound per request on the SDK
   * path (an empty object when the request carried none); absent on an
   * in-process `callTool`, so inject it optionally.
   *
   * **Client-asserted:** use it to select presentation, never to authorize.
   *
   * @experimental Phase 1b of docs/proposals/host-extensions.md.
   */
  export const REQUEST_META =
    BindingKey.create<Readonly<Record<string, unknown>>>('mcp.request.meta');
  /**
   * The HTTP mount the current request arrived on ({@link McpMount}). Bound
   * per request when the server was built for a mount (`@agentback/mcp-http`);
   * absent on stdio and in-process calls, so inject it optionally.
   *
   * @experimental Phase 1b of docs/proposals/host-extensions.md.
   */
  export const REQUEST_MOUNT = BindingKey.create<McpMount>('mcp.request.mount');
  /**
   * Webhook subscriptions to `@event` types (MCP Events). Bound app-level by
   * {@link MCPComponent} to an in-memory store, for the same reason as
   * {@link CONFIRMATION_STORE}: under `protocol: 'both'` a fresh `MCPServer`
   * is built per request, so `events/subscribe` and the later emit must find
   * one store by walking the context chain. Bind a shared store for
   * multi-instance deployments.
   */
  export const SUBSCRIPTION_STORE = BindingKey.create<SubscriptionStore>(
    'mcp.subscriptionStore',
  );
  /**
   * The emit side of MCP Events: `events.emit('comment.created', data)`
   * validates `data` against the event's `payload` schema, runs each live
   * subscription's `match`, and hands the occurrence to
   * {@link EVENT_DELIVERY}. Bound app-level by {@link MCPComponent}.
   */
  export const EVENTS = BindingKey.create<McpEventEmitter>('mcp.events');
  /**
   * The webhook delivery port: endpoint verification and signed POSTs. The
   * network code lives in `@agentback/mcp-events` (`installMcpEvents`), so
   * this package stays host-neutral. Unbound ⇒ `events/subscribe` answers
   * `-32014 Unsupported` and `events/list` still works.
   */
  export const EVENT_DELIVERY =
    BindingKey.create<EventDelivery>('mcp.eventDelivery');
  /**
   * Optional revocation hook for MCP Events, consulted before every delivery
   * (after the event method's `@authorize` voters). Return `false` and the
   * subscription is deleted: the principal's access was revoked during the
   * subscription's lifetime. Bind one that asks whatever issued the
   * principal's credentials (token introspection, a revocation list).
   */
  export const EVENT_ACCESS_CHECK = BindingKey.create<EventAccessCheck>(
    'mcp.eventAccessCheck',
  );
}

/**
 * Extension-point name for classes that contribute MCP tools/resources/prompts.
 * `@mcpServer()` tags a class `extensionFor: MCP_SERVERS`; the server discovers
 * them with `extensionFilter(MCP_SERVERS)`.
 */
export const MCP_SERVERS = 'mcpServers';

/**
 * Extension-point name for capability contributions: constant (`.to()`)
 * bindings whose value is `{extensions?, experimental?}`, merged with
 * `MCPServerConfig.capabilities` on every server build. Bind them with
 * {@link contributeCapabilities}.
 *
 * @experimental Phase 1b of docs/proposals/host-extensions.md.
 */
export const MCP_CAPABILITIES = 'mcpCapabilities';

/**
 * Which HTTP mount a request arrived on — server configuration, never client
 * data. `host` is the per-mount hint `installMcpHttp({host})` sets, so one
 * mount per host (`/mcp/claude`, `/mcp/chatgpt`) can vary presentation
 * without trusting what the client says it is.
 */
export interface McpMount {
  /** The mount path, e.g. `/mcp`. */
  path?: string;
  /** The host this mount serves, e.g. `'claude'`; free-form. */
  host?: string;
}

/**
 * Binding tag for {@link McpDispatchHook} values. Bind a hook value and tag
 * it to wrap every tool dispatch:
 *
 * ```ts
 * app
 *   .bind('hooks.audit')
 *   .to(myHook)
 *   .tag(MCP_DISPATCH_HOOK_TAG);
 * ```
 *
 * Hooks compose as an onion in **bind order** — the first-bound hook is the
 * outermost. They wrap the WHOLE `dispatchTool` body, including principal
 * mapping and authorization, so denials surface to hooks as thrown errors.
 * A subclass that overrides `MCPServer.dispatchTool` and calls
 * `super.dispatchTool` runs *outside* the hook chain (subclass first, then
 * hooks, then the tool invocation) — the two seams compose.
 *
 * The resolved hook list is cached on the first dispatched call: hooks must
 * be bound before `app.start()`; later bindings are not picked up.
 */
export const MCP_DISPATCH_HOOK_TAG = 'mcp.dispatchHook';

/** Per-call info passed to an {@link McpDispatchHook}. */
export interface McpDispatchInfo {
  tool: ToolBinding;
  /** The raw (not yet validated) tool input. */
  input: unknown;
  /**
   * The per-request child context. `MCPBindings.REQUEST_AUTH` (and
   * transport extras) are already bound when present; principals
   * (`SecurityBindings.USER`) are bound by the wrapped body, so hooks can
   * read them after `next()` resolves (optional get).
   */
  ctx: Context;
  /**
   * Set once `next()` resolves: true when the call suspended to ask the user
   * (a `confirm:` prompt or an elicitation) instead of producing a result.
   * Each round of a multi-round call is its own dispatch; a hook that bills
   * or records outcomes should act only when this is false.
   */
  inputRequired?: boolean;
}

/**
 * A cross-cutting wrapper around {@link MCPServer.dispatchTool}. Call
 * `next()` exactly once to run the inner chain (remaining hooks, then the
 * tool); return its result (possibly transformed) or rethrow its errors.
 */
export type McpDispatchHook = (
  info: McpDispatchInfo,
  next: () => Promise<unknown>,
) => Promise<unknown>;

/**
 * Where a host may surface an MCP Apps widget (SEP-1865). `'model'` lets the
 * model reference the widget; `'app'` lets the host render it in the app
 * surface. Omitted → host default policy.
 */
export type ToolUiVisibility = 'model' | 'app';

/**
 * MCP Apps (SEP-1865) UI link for a tool. Declared via `@tool(..., {ui})` and
 * emitted on the tool's `tools/list` entry as `_meta.ui`. The `resourceUri`
 * names a `@resource('ui://…', {mimeType: MCP_APP_MIME_TYPE})` that returns the
 * widget HTML; the widget renders the tool result's `structuredContent` (so the
 * tool should also declare an `output:` schema).
 */
export interface ToolUiMeta {
  /**
   * `ui://` resource URI of the widget HTML this tool renders. Optional: a
   * tool may set only `visibility` (e.g. `['app']` for a tool the host calls
   * but the model never sees) without linking a widget.
   */
  resourceUri?: string;
  /**
   * Where the host may surface the tool; omitted → host default policy.
   *
   * A rendering hint, NOT authorization: an `['app']`-only tool is still
   * callable by any caller the tool's `@authorize` policy admits.
   *
   * MCP `tools/list` lists every tool and leaves the filtering to the host.
   * The projections built on `selectTools` (`@agentback/agents`'
   * `toHostTools` and `@agentback/command`'s `buildCli`) leave out a tool
   * whose list is set and omits `'model'`.
   */
  visibility?: ToolUiVisibility[];
}

/**
 * MIME type marking an HTML `@resource` as an MCP Apps widget (SEP-1865).
 * Use it on the `@resource('ui://…', {mimeType: MCP_APP_MIME_TYPE})` that a
 * tool's `ui.resourceUri` points at, so conformant hosts render it in an
 * iframe instead of treating it as opaque text.
 */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

export interface ToolMetadata {
  name: string;
  description?: string;
  title?: string;
  /**
   * MCP Apps (SEP-1865) UI link. When set, the tool's `tools/list` entry
   * carries `_meta.ui.resourceUri` (+ optional `visibility`) so a conformant
   * host renders the named `ui://` widget for this tool's results.
   */
  ui?: ToolUiMeta;
  /**
   * Optional schema for the tool's single input argument — a Zod object or
   * any Standard Schema V1 (`~standard`) vendor able to emit JSON Schema
   * (native capability or a registered converter; see
   * `schemaToOpenApiSchema` in `@agentback/openapi`).
   * When set, the validated input is passed to the method at slot 0 and
   * `@inject(...)` parameters may only appear at slot 1+. When omitted,
   * the tool takes no validated input and slot 0 is free for `@inject`.
   */
  input?: SchemaLike;
  /** Optional schema for the tool's structured output (same kinds as input). */
  output?: SchemaLike;
  /**
   * Optional OAuth scope required to see and call this tool. When the MCP
   * server is exposed over an authenticated transport (see
   * `@agentback/mcp-http`), a session only sees tools whose `scope` is
   * covered by the caller's granted scopes. Tools without a `scope` are always
   * available.
   */
  scope?: string;
  /**
   * Dangerous tool: the first call is refused with a `confirmation_required`
   * error carrying a single-use token bound to the exact input; retrying the
   * identical call with the token in the `confirmationToken` input property
   * executes. `{ttlMs}` overrides the 5-minute token lifetime.
   */
  confirm?: boolean | {ttlMs?: number};
  /**
   * Tool annotations (`readOnlyHint`, `destructiveHint`, …), merged from the
   * `annotations:` option and `extend` fragments; `confirm:` implies
   * `destructiveHint: true` unless set explicitly.
   */
  annotations?: ToolAnnotationsInput;
  /** Icons for the tool's `tools/list` entry (e.g. host sidebar icons). */
  icons?: Icon[];
  /** Extra `_meta` keys merged from `extend` fragments (never `ui`). */
  meta?: MetaObject;
  methodName: string | symbol;
}

export interface ResourceMetadata {
  name: string;
  uri: string;
  description?: string;
  mimeType?: string;
  /** Display title on the `resources/list` entry. */
  title?: string;
  /** Icons on the `resources/list` entry. */
  icons?: Icon[];
  /** Standard annotations on the `resources/list` entry, already checked. */
  annotations?: {
    audience?: ('user' | 'assistant')[];
    priority?: number;
    lastModified?: string;
  };
  /**
   * Static `_meta` placed on every content item `resources/read` returns —
   * where MCP Apps puts `_meta.ui` (csp, domain, prefersBorder).
   */
  meta?: MetaObject;
  /**
   * `@appResource({domain: fn})`: resolves `_meta.ui.domain` per
   * `resources/read`, merged over {@link meta}.
   */
  uiDomain?: AppDomainResolver;
  methodName: string | symbol;
}

/**
 * An MCP Events event type, declared with `@event(name, {...})` on an
 * `@mcpServer` class. The decorated method is the subscription filter:
 * `match(args, data)` returns `true` to deliver an occurrence to a
 * subscription.
 */
export interface EventMetadata {
  name: string;
  description?: string;
  title?: string;
  /**
   * Schema for the subscription `arguments` (filters a client subscribes
   * with) — the event's `inputSchema`. Must lower to an object root, as
   * `@tool`'s `input:` does. Omitted ⇒ the event takes no arguments.
   */
  input?: SchemaLike;
  /**
   * Schema for the occurrence's `data` — the event's `payloadSchema`.
   * Validated at emit time, so a delivered payload matches it by
   * construction.
   */
  payload: SchemaLike;
  /**
   * OAuth scope required to see the event in `events/list` and to subscribe
   * to it, exactly as `@tool({scope})`. `@authorize({scopes})` on the method
   * works too.
   */
  scope?: string;
  methodName: string | symbol;
}

/** What an `@appResource({domain})` function sees about one request. */
export interface AppDomainRequest {
  /** The client, as it describes itself — client-asserted. */
  client?: RequestClient;
  /** The HTTP mount the request arrived on — server configuration. */
  mount?: McpMount;
  /** The request's `params._meta` — client-asserted. */
  meta?: Readonly<Record<string, unknown>>;
  /** The Web `Request`, on HTTP transports. */
  request?: McpRequestInfo;
  /** The per-request DI context, for anything else. */
  context: Context;
}

/**
 * Resolves an MCP Apps widget's sandbox `domain` for one request. Return
 * `undefined` for the host's default.
 */
export type AppDomainResolver = (
  request: AppDomainRequest,
) => string | undefined | Promise<string | undefined>;

export interface PromptMetadata {
  name: string;
  description?: string;
  methodName: string | symbol;
}

export namespace MCPKeys {
  export const TOOL = MetadataAccessor.create<ToolMetadata, MethodDecorator>(
    'mcp:tool',
  );
  export const RESOURCE = MetadataAccessor.create<
    ResourceMetadata,
    MethodDecorator
  >('mcp:resource');
  export const PROMPT = MetadataAccessor.create<
    PromptMetadata,
    MethodDecorator
  >('mcp:prompt');
  export const EVENT = MetadataAccessor.create<EventMetadata, MethodDecorator>(
    'mcp:event',
  );
}
