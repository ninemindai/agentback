// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  config,
  Context,
  ContextView,
  inject,
  resolveInjectedArguments,
} from '@agentback/context';
import {
  AuthorizationDecision,
  AuthorizationKeys,
  buildAuthorizationContext,
  getAuthorizationMetadata,
  runAuthorization,
  type AuthorizationMetadata,
} from '@agentback/authorization';
import {
  SecurityBindings,
  securityId,
  type UserProfile,
} from '@agentback/security';
import {
  serveStdio,
  StdioServerTransport,
  type StdioServerHandle,
} from '@modelcontextprotocol/server/stdio';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  inputRequired,
  inputResponse,
  isInputRequiredResult,
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
} from '@modelcontextprotocol/server';
import type {
  CallToolResult,
  Server as SdkServer,
  Icon,
  Implementation,
  InputRequiredResult,
  ListToolsResult,
  ServerCapabilities,
  Transport,
} from '@modelcontextprotocol/server';
import {CoreBindings, extensionFilter, Server} from '@agentback/core';
import {MetadataAccessor, MetadataInspector} from '@agentback/metadata';
import {
  AgentError,
  buildErrorEnvelope,
  ErrorCodes,
  schemaToOpenApiSchema,
  standardParse,
  type ParseIssue,
  type SchemaLike,
} from '@agentback/openapi';
import {
  AbortReasons,
  InMemoryConfirmationStore,
  abortError,
  loggers,
  notifyLogHooksAlways,
  stableStringify,
  type ConfirmationStore,
} from '@agentback/common';
import type {ZodType} from 'zod';
import {
  MCP_DISPATCH_HOOK_TAG,
  MCP_SERVERS,
  MCPBindings,
  MCPKeys,
  noopProgress,
  PromptMetadata,
  ResourceMetadata,
  ToolMetadata,
  type McpDispatchHook,
  type McpDispatchInfo,
  type McpMount,
  type ProgressFn,
  type ToolRequestExtra,
} from './keys.js';
import {
  authInfoToPrincipals,
  LOCAL_PRINCIPAL,
  requiredScopesForMember,
  requiredScopesForTool,
} from './policy.js';
import {
  DEFAULT_MCP_CONFIG,
  type MCPServerConfig,
  type MCPServerOptionalKeys,
} from './types.js';
import {
  toolCostReport,
  type ToolConflict,
  type ToolCostReport,
} from './tool-cost.js';
import {assertIcons, type JsonValue, type MetaObject} from './fragments.js';
import {
  resolveCapabilities,
  type McpCapabilityContribution,
} from './capabilities.js';
import {
  CONFIRM_REQUEST_KEY,
  createElicitSession,
  randomRequestStateKey,
  ElicitMisuseError,
  clientElicitModes,
  describePending,
  elicitationUnavailable,
  isInputRequired,
  elicitParamsFor,
  requestStateCodec,
  type ElicitSession,
  type RequestClient,
  type RequestStatePayload,
} from './elicit.js';
import {
  toResourceContents,
  type ResourceContentItem,
} from './resource-content.js';
import {
  assertUniqueEventNames,
  servedEvents,
  visibleEvents,
  type EventBinding,
} from './events/registry.js';
import {
  McpEventError,
  McpEventErrorCodes,
  type EventSubscription,
  type SubscriptionStore,
} from './events/ports.js';
import {
  grantTtl,
  invalidParams,
  parseSubscribeParams,
  parseUnsubscribeParams,
  resolveEventsConfig,
  subscriptionId,
  toProfile,
  type ResolvedEventsConfig,
} from './events/subscriptions.js';
import {
  EVENTS_EXTENSION_ID,
  eventsWireFor,
  settleWithin,
  STORE_IO_TIMEOUT_MS,
  toWireDeliveryStatus,
  toWireError,
  type EventsWire,
} from './events/wire.js';

const log = loggers('agentback:mcp:server');

/** MCP Events operator hints already logged, per application. */
const warnedEvents = new WeakMap<Context, Set<string>>();

/**
 * In-flight endpoint verifications, keyed by store then `(principal, url)`.
 * Module-level (keyed on the app-level store) because a stateless server is
 * built per request: concurrent subscribes would each build their own.
 */
const inflightVerifications = new WeakMap<
  SubscriptionStore,
  Map<string, Promise<void>>
>();

/** Tail of each principal's lock chain, keyed by store then principal. */
const principalLocks = new WeakMap<
  SubscriptionStore,
  Map<string, Promise<unknown>>
>();

/** Run `fn` exclusively per `(store, principal)` within this process. */
async function withLock<T>(
  store: SubscriptionStore,
  principal: string,
  fn: () => Promise<T>,
): Promise<T> {
  let locks = principalLocks.get(store);
  if (!locks) principalLocks.set(store, (locks = new Map()));
  const prior = locks.get(principal) ?? Promise.resolve();
  const run = prior.then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(principal, tail);
  try {
    return await run;
  } finally {
    if (locks.get(principal) === tail) locks.delete(principal);
  }
}

export interface ToolBinding {
  ctor: Function;
  meta: ToolMetadata;
}

/**
 * The binding key {@link MCPServer.resolveMember} would resolve `ctor`
 * through, or `undefined` when the class is not (or no longer) bound.
 *
 * The MCP counterpart of REST's `findControllerBindingKey`. Tool maps are
 * baked into a server at build time, so dispatch consults this per request:
 * an unbound tool is retracted (absent from `tools/list`, not found on
 * `tools/call`) instead of being served by a class the container no longer
 * knows about. That is what lets an install helper or a plugin uninstall
 * retract a tool with `unbind()`.
 */
export function findToolBindingKey(
  ctx: Context,
  ctor: Function,
): string | undefined {
  return ctx
    .find(extensionFilter(MCP_SERVERS))
    .find(b => b.valueConstructor === ctor)?.key;
}

/** One tool's `tools/list` entry, as published to clients. */
interface ToolListEntry {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  icons?: Icon[];
  _meta?: Record<string, unknown>;
}

/**
 * A tool's registration data that cannot vary by caller: the published
 * `tools/list` entry (including emitted JSON Schema) and the scopes that gate
 * it. Only *visibility* varies per caller, and that is a cheap array check
 * against these scopes.
 */
interface CompiledTool {
  entry: ToolListEntry;
  requiredScopes: string[];
}

/**
 * Compiled-tool cache, keyed `ctor -> methodName`.
 *
 * **Why those keys:** `collectMembers` rebuilds the `{ctor, meta}` binding and
 * spreads `meta` into a fresh object on every call, so neither the binding nor
 * the metadata is a stable identity to key on. The class constructor plus the
 * method name is, and everything compiled here is fixed at decoration time.
 *
 * **Why module-level, not a field:** every session already resolves its *own*
 * `MCPServer` under `perSession`, and the 2026-07-28 stateless revision builds
 * one per *request* (see docs/proposals/mcp-2026-stateless.md). An instance
 * cache would miss in exactly the cases that matter. A `WeakMap` on the ctor
 * keeps this GC-safe: when a tool class becomes unreachable, so does its entry.
 */
const compiledTools = new WeakMap<Function, Map<string, CompiledTool>>();

/** Recursively freeze a compiled entry — it is shared across every caller. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * Build (or reuse) a tool's caller-invariant registration data.
 *
 * JSON Schema emission is the expensive half of registering a tool and is
 * deterministic per tool, so it is computed once per `(class, method)` for the
 * life of the process. A failure is deliberately **not** cached: the object-root
 * guard below must keep throwing on every `buildServer()`, so a bad schema still
 * fails at `app.start()` rather than at the first `tools/list`.
 */
/** Two tool bindings that resolve to the same class method. */
function isSameMember(a: ToolBinding, b: ToolBinding): boolean {
  return a.ctor === b.ctor && a.meta.methodName === b.meta.methodName;
}

/**
 * What the server knows about the client behind one request.
 *
 * The 2026 era carries the client's capabilities in every request's `_meta`
 * envelope. The 2025 era declared them once, at `initialize`, which only a
 * connection-holding server saw: a session, or stdio. A stateless 2025
 * request builds a fresh server that never saw `initialize`, so its
 * capabilities are unknown and it cannot receive a server→client request.
 */
function requestClientFor(
  extra: ToolRequestExtra,
  sdkServer?: SdkServer,
): RequestClient {
  const envelope = (
    extra.mcpReq as {envelope?: Record<string, unknown>} | undefined
  )?.envelope;
  if (envelope) {
    const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY] as
      Record<string, unknown> | undefined;
    const info = envelope[CLIENT_INFO_META_KEY] as
      RequestClient['info'] | undefined;
    return {
      era: 'modern',
      ...(capabilities ? {capabilities} : {}),
      ...(info ? {info} : {}),
      canRoundTrip: true,
    };
  }
  const capabilities = sdkServer?.getClientCapabilities() as
    Record<string, unknown> | undefined;
  const info = sdkServer?.getClientVersion() as
    RequestClient['info'] | undefined;
  return {
    era: 'legacy',
    ...(capabilities ? {capabilities} : {}),
    ...(info ? {info} : {}),
    canRoundTrip: capabilities !== undefined,
  };
}

/**
 * The request's `params._meta`, copied and frozen so one handler cannot change
 * what the next reads. The SDK has already lifted the 2026 envelope keys out.
 */
function requestMetaFor(
  extra: ToolRequestExtra,
): Readonly<Record<string, unknown>> {
  const meta = extra.mcpReq?._meta as Record<string, unknown> | undefined;
  return deepFreeze(meta ? structuredClone(meta) : {});
}

/** `meta` with `ui.domain` set. */
function withUiDomain(
  meta: MetaObject | undefined,
  domain: string,
): MetaObject {
  const ui = (meta?.ui ?? {}) as Record<string, JsonValue>;
  return {...(meta ?? {}), ui: {...ui, domain}};
}

/** Hops from `ctx` to the root of its chain (the root is 0). */
function contextDepth(ctx: Context | undefined): number {
  let depth = 0;
  for (let c = ctx?.parent; c; c = c.parent) depth++;
  return ctx ? depth : Infinity;
}

/** The root of `ctx`'s chain: the app context, for any server it builds. */
function rootContext(ctx: Context): Context {
  let c = ctx;
  while (c.parent) c = c.parent;
  return c;
}

/**
 * Duplicate-name conflicts already logged, per root (app) context. Stateless
 * HTTP builds a server per request, so without this one runtime conflict
 * would log on every request. Keyed by the conflicting PAIR, so a different
 * class later colliding on the same name is reported again.
 */
const loggedDuplicates = new WeakMap<Context, Set<string>>();

function memberName(t: ToolBinding): string {
  return `${t.ctor.name}.${String(t.meta.methodName)}`;
}

/** The input with any `confirmationToken` stripped, stably serialized. */
function inputFingerprint(input: unknown): string {
  const raw =
    input && typeof input === 'object'
      ? {...(input as Record<string, unknown>)}
      : {};
  delete raw.confirmationToken;
  return stableStringify(raw);
}

/** How long a request-state envelope stays valid (covers several rounds). */
const REQUEST_STATE_TTL_SECONDS = 3600;

/** Store scope of a token issued for the native confirmation prompt. */
function promptScope(tool: ToolBinding): string {
  return `tool:${tool.meta.name}#prompt`;
}

/** Store scope of the token carried after an accepted confirmation. */
function confirmedScope(tool: ToolBinding): string {
  return `tool:${tool.meta.name}#confirmed`;
}

/**
 * `REQUEST_EXTRA` bound on this very context, never inherited. The SDK handler
 * binds it on the request's own context; a tool called in-process from inside
 * that request gets a child context and must not read the outer request's
 * state or answers as its own.
 */
function ownExtra(reqCtx: Context): ToolRequestExtra | undefined {
  return reqCtx.contains(MCPBindings.REQUEST_EXTRA)
    ? reqCtx.getSync(MCPBindings.REQUEST_EXTRA)
    : undefined;
}

/**
 * Who the request state is minted for: the transport client, else the
 * authenticated principal, else `anonymous`. Bound into the envelope so state
 * one caller obtained cannot be spent by another.
 */
function requestSubject(
  user: UserProfile | undefined,
  reqCtx: Context,
): string {
  const auth = reqCtx.getSync(MCPBindings.REQUEST_AUTH, {optional: true});
  if (auth?.clientId) return `client:${auth.clientId}`;
  const id = user?.[securityId];
  return id ? `user:${String(id)}` : 'anonymous';
}

function confirmTtlMs(tool: ToolBinding): number | undefined {
  return typeof tool.meta.confirm === 'object'
    ? tool.meta.confirm.ttlMs
    : undefined;
}

function confirmationInvalid(): Error {
  const err = new Error(
    'The confirmation token is invalid, expired, or was issued for a ' +
      'different input.',
  );
  const e = err as Error & {code: string; publicMessage: string};
  e.code = ErrorCodes.CONFIRMATION_INVALID;
  e.publicMessage = err.message;
  return err;
}

/** A `requestState` that fails verification or belongs to another call. */
function invalidRequestState(tool: ToolBinding): Error {
  if (tool.meta.confirm) return confirmationInvalid();
  return new AgentError(
    `The request state for ${tool.meta.name} is invalid, expired, or was ` +
      `issued for a different call. Repeat the call without it.`,
    {code: ErrorCodes.INVALID_INPUT},
  );
}

/** A tool that kept running after an ask suspended it. */
function swallowedSignal(tool: ToolBinding, session: ElicitSession): Error {
  return new Error(
    `@tool('${tool.meta.name}') on ${memberName(tool)}: ${describePending(
      session.pending,
    )} ` +
      `suspended the call but the tool swallowed the signal — rethrow errors ` +
      `where isInputRequired(e).`,
  );
}

/** Data-URI server icons above this size log a warning (sent per result). */
const SERVER_ICON_WARN_BYTES = 1024;

/** The server info advertised to clients, from the config. */
function buildServerInfo(config: MCPServerConfig): Implementation {
  if (config.icons) {
    try {
      assertIcons(config.icons, 'icons');
    } catch (err) {
      throw new Error(`MCPServerConfig.${(err as Error).message}`, {
        cause: err,
      });
    }
  }
  for (const icon of config.icons ?? []) {
    if (
      icon.src.startsWith('data:') &&
      icon.src.length > SERVER_ICON_WARN_BYTES
    ) {
      log.warn(
        'MCP server icon is a %d-byte data URI; on protocol 2026-07-28 server ' +
          'info rides on every result — prefer an https URL',
        icon.src.length,
      );
    }
  }
  return {
    name: config.name ?? DEFAULT_MCP_CONFIG.name,
    version: config.version ?? DEFAULT_MCP_CONFIG.version,
    ...(config.title !== undefined ? {title: config.title} : {}),
    ...(config.icons ? {icons: structuredClone(config.icons)} : {}),
    ...(config.websiteUrl !== undefined ? {websiteUrl: config.websiteUrl} : {}),
  };
}

/**
 * The `_meta` a tool publishes on its `tools/list` entry: MCP Apps (SEP-1865)
 * `ui` — linking the tool to its `ui://` widget and/or setting its
 * visibility — plus any host keys merged from `extend` fragments (`ui` itself
 * is reserved to the `ui:` option, so the two never collide). `undefined`
 * when the tool publishes none. Shared with the inspector so both show the
 * same bytes.
 */
export function toolEntryMeta(
  meta: ToolMetadata,
): Record<string, unknown> | undefined {
  const ui = meta.ui
    ? {
        ...(meta.ui.resourceUri !== undefined
          ? {resourceUri: meta.ui.resourceUri}
          : {}),
        ...(meta.ui.visibility ? {visibility: meta.ui.visibility} : {}),
      }
    : undefined;
  if (!ui && !meta.meta) return undefined;
  return {...(meta.meta ?? {}), ...(ui ? {ui} : {})};
}

function compileTool(t: ToolBinding): CompiledTool {
  const methodName = t.meta.methodName as string;
  let perClass = compiledTools.get(t.ctor);
  const hit = perClass?.get(methodName);
  if (hit) return hit;

  // JSON Schema emission happens EAGERLY so a schema that can validate but not
  // describe itself (no native emission, no registered converter) fails at
  // registration time (`app.start()` / `buildServer`), not at `tools/list`.
  const inputSchema = t.meta.input
    ? (schemaToOpenApiSchema(t.meta.input) as Record<string, unknown>)
    : {type: 'object'};
  // MCP requires inputSchema to be an object with named properties at the
  // root. A union/intersection/primitive lowers to anyOf/oneOf/allOf or a
  // scalar `type` — which has no `properties`, breaks tools/list, and would
  // be corrupted further by the confirmation-token injection below. Reject
  // it loudly at registration rather than emit a malformed schema. Note a
  // `.refine()` on a z.object() is fine (it lowers to the object schema),
  // but the refinement itself is validated at runtime only — it is NOT
  // reflected in the published inputSchema.
  if (t.meta.input && inputSchema.type !== 'object') {
    throw new Error(
      `MCP tool '${t.meta.name}': input schema must be an object ` +
        `(z.object(...)), but it lowered to ${describeNonObjectRoot(
          inputSchema,
        )}. MCP tool inputs need named properties at the root — a ` +
        `top-level union/intersection/primitive can't be expressed. ` +
        `Use a single z.object(); for cross-field rules add .refine() ` +
        `(validated at runtime, but not reflected in inputSchema).`,
    );
  }
  if (t.meta.confirm) {
    // Advertise the confirmation flow in the inputSchema so callers
    // discover it from tools/list, not from the first error.
    inputSchema.properties = {
      ...((inputSchema.properties as object | undefined) ?? {}),
      confirmationToken: {
        type: 'string',
        description:
          'This tool requires confirmation. Call once without this ' +
          'property to receive a single-use token in a ' +
          "'confirmation_required' error, then retry the identical " +
          'call with the token here.',
      },
    };
  }
  const outputSchema = t.meta.output
    ? (schemaToOpenApiSchema(t.meta.output) as Record<string, unknown>)
    : undefined;
  // Guarded: the argument formatting below is not free, and this used to run
  // per tool on every buildServer() whether or not debug logging was on.
  if (log.debug.enabled) {
    log.debug(
      'compiled tool %s%s%s',
      t.meta.name,
      t.meta.input
        ? ` with input keys ${JSON.stringify(
            Object.keys((inputSchema.properties as object | undefined) ?? {}),
          )}`
        : ' (no input)',
      outputSchema
        ? ` output keys ${JSON.stringify(
            Object.keys((outputSchema.properties as object | undefined) ?? {}),
          )}`
        : '',
    );
  }

  const _meta = toolEntryMeta(t.meta);
  const compiled: CompiledTool = {
    requiredScopes: requiredScopesForTool(t.ctor, t.meta),
    // Frozen because this object is now shared by every session/request that
    // lists the tool — an accidental downstream mutation would leak across
    // callers. Freezing turns that into a loud throw instead of silent bleed.
    entry: deepFreeze({
      name: t.meta.name,
      ...(t.meta.title !== undefined ? {title: t.meta.title} : {}),
      ...(t.meta.description !== undefined
        ? {description: t.meta.description}
        : {}),
      inputSchema,
      ...(outputSchema ? {outputSchema} : {}),
      ...(t.meta.annotations ? {annotations: t.meta.annotations} : {}),
      ...(t.meta.icons ? {icons: t.meta.icons} : {}),
      ...(_meta ? {_meta} : {}),
    }),
  };
  if (!perClass) {
    perClass = new Map();
    compiledTools.set(t.ctor, perClass);
  }
  perClass.set(methodName, compiled);
  return compiled;
}

/**
 * Options for a direct (in-process) {@link MCPServer.callTool} invocation —
 * the seam `@agentback/agents` projects host tools through.
 */
export interface CallToolOptions {
  /**
   * Principal the call runs as, when the in-process caller (an agent turn,
   * a job worker, a test) already knows it. Precedence: a transport-bound
   * `MCPBindings.REQUEST_AUTH` still wins (real authentication is never
   * overridden); the explicit principal pre-empts only the
   * `config.localPrincipal` fallback; with neither, the call is anonymous.
   */
  principal?: UserProfile;
  /**
   * Parent for the per-call request child context — e.g. an agent turn's
   * context carrying a turn id. Bindings on it stay visible to dispatch
   * hooks and method-level `@inject`s via the context chain walk.
   */
  ctx?: Context;
  /**
   * Pre-resolved tool binding (from {@link MCPServer.listTools}), skipping
   * the per-call container scan + linear name search. Sound while tool
   * registration is static after boot.
   */
  binding?: ToolBinding;
  /**
   * Cancellation for this call — bound as {@link CoreBindings.ABORT_SIGNAL} in
   * the per-call context, so the tool body and anything it injects can stop.
   * Overrides a signal inherited from {@link ctx}; omit it to inherit.
   *
   * The MCP transports pass the SDK's own per-request signal here
   * automatically; this option is for the in-process callers (an agent turn,
   * `@agentback/command`, a job worker) that own the unit of work themselves.
   */
  signal?: AbortSignal;
  /**
   * What a transport request would have said about its client, `_meta` and
   * mount — bound as `REQUEST_CLIENT` / `REQUEST_META` / `REQUEST_MOUNT` for
   * this call only. For tools that preview per-host presentation (the
   * inspector's client profiles, tests). It changes presentation inputs only:
   * identity still comes from {@link principal} and authorization runs as
   * usual, and it opens no round trip (an `elicit.ask` still answers
   * `elicitation_unavailable`).
   */
  simulate?: SimulatedRequest;
}

/** A transport request's client facts, simulated for an in-process call. */
export interface SimulatedRequest {
  client?: RequestClient;
  mount?: McpMount;
  meta?: Record<string, unknown>;
}

/** Bind (or shadow with `undefined`) the request keys a simulation sets. */
function bindSimulated(ctx: Context, simulate: SimulatedRequest | undefined) {
  if (!simulate) return;
  if (simulate.client) {
    ctx.bind(MCPBindings.REQUEST_CLIENT).to(structuredClone(simulate.client));
  }
  if (simulate.mount) {
    ctx.bind(MCPBindings.REQUEST_MOUNT).to(Object.freeze({...simulate.mount}));
  }
  if (simulate.meta) {
    ctx
      .bind(MCPBindings.REQUEST_META)
      .to(deepFreeze(structuredClone(simulate.meta)));
  }
}

export class MCPServer implements Server {
  private mcp: McpServer;
  private _listening = false;
  private stdioTransport?: StdioServerTransport;
  private stdioHandle?: StdioServerHandle;
  /** Listeners of {@link onListsChanged}, and the view that feeds them. */
  private readonly listsChangedListeners = new Set<() => void>();
  private listsChangedView?: ContextView;
  private listsChangedTimer?: ReturnType<typeof setTimeout>;
  /**
   * Long-lived 2025-era connections this server serves itself (stdio,
   * {@link serveTransport}) — told about list changes until they close.
   */
  private readonly pushTargets = new Set<McpServer>();
  private offPush?: () => void;
  /** Tools already reported as class-level-gated (one log line per tool). */
  private warnedClassGated = new Set<string>();
  readonly config: Required<Omit<MCPServerConfig, MCPServerOptionalKeys>> &
    Pick<
      MCPServerConfig,
      | 'localPrincipal'
      | 'title'
      | 'icons'
      | 'websiteUrl'
      | 'capabilities'
      | 'events'
    > & {
      transports: NonNullable<MCPServerConfig['transports']>;
      localPrincipal?: UserProfile;
    };
  /** Server info advertised to clients; derived once from the config. */
  private readonly serverInfo: Implementation;
  /** MCP Events subscription policy, defaults applied; validated at boot. */
  private readonly eventsConfig: ResolvedEventsConfig;

  constructor(
    // Inject the binding's own resolution context rather than the app root.
    // For the app-level singleton this still resolves to the application
    // context (a singleton resolves against its owner context), so existing
    // behavior is unchanged. But when MCPServer is bound request/user-scoped
    // in a child context, `this.context` becomes that child — so tool
    // discovery (`find(extensionFilter(MCP_SERVERS))`, a chain walk) and the
    // per-request children built off it (`requestContextFor`) see both the
    // shared app-level tools AND any tools bound into the user context.
    @inject.context()
    protected context: Context,
    @config()
    cfg: MCPServerConfig = {},
  ) {
    this.config = {
      ...DEFAULT_MCP_CONFIG,
      ...cfg,
      transports: {
        ...DEFAULT_MCP_CONFIG.transports,
        ...(cfg?.transports ?? {}),
      },
    };
    this.serverInfo = buildServerInfo(this.config);
    this.eventsConfig = resolveEventsConfig(this.config.events);
    // Validates the config's own capabilities eagerly; contributions bound
    // later join at each server build (and `start()`).
    this.mcp = new McpServer(this.serverInfo, {
      capabilities: resolveCapabilities(this.config),
    });
  }

  get listening(): boolean {
    return this._listening;
  }

  /**
   * The `extensions` / `experimental` capabilities this server advertises
   * now: the config merged with every {@link contributeCapabilities}
   * contribution, plus the SEP-3415 Events extension key when an event is
   * declared (an app's own declaration of that key wins). Throws on a
   * conflict, as `start()` does.
   */
  advertisedCapabilities(): McpCapabilityContribution {
    const {extensions, experimental} =
      this.resolvedCapabilities() as McpCapabilityContribution;
    return {
      ...(extensions ? {extensions} : {}),
      ...(experimental ? {experimental} : {}),
    };
  }

  /**
   * The config and contributions, plus SEP-3415's capability beside the
   * sketch's top-level `events` that `registerEventsOn` adds. An app's own
   * declaration of the key wins, so this never conflicts and a per-request
   * build never throws on it.
   */
  private resolvedCapabilities() {
    const capabilities = resolveCapabilities(this.config, this.context);
    if (servedEvents(this.context).length > 0) {
      const extensions = ((
        capabilities as {extensions?: Record<string, unknown>}
      ).extensions ??= {});
      extensions[EVENTS_EXTENSION_ID] ??= {};
    }
    return capabilities;
  }

  /** The underlying MCP SDK server (escape hatch). */
  get sdkServer(): McpServer {
    return this.mcp;
  }

  /**
   * Public introspection: list every registered tool, root-nearest first.
   * Includes a runtime-mounted duplicate; see {@link servedTools} for what
   * callers actually get.
   */
  listTools(): ToolBinding[] {
    return this.collectAllTools();
  }

  /**
   * The tools callers are served, one per name: the root-nearest member when
   * a runtime-mounted duplicate collides (scope filtering aside — that is
   * per caller). Pair with {@link toolConflicts} to see what was suppressed.
   */
  servedTools(): ToolBinding[] {
    return this.resolveToolNames().served;
  }

  /**
   * Tool names a runtime-mounted duplicate collides with, and which member
   * wins. Empty in a healthy app: `start()` refuses duplicates, so a conflict
   * means a tool was mounted afterwards (a `perSession` binder, a plugin).
   */
  toolConflicts(): ToolConflict[] {
    return this.resolveToolNames().conflicts;
  }

  /** Dedupe tool names root-nearest first, recording each conflict. */
  private resolveToolNames(): {
    served: ToolBinding[];
    conflicts: ToolConflict[];
  } {
    const winners = new Map<string, ToolBinding>();
    const ignored = new Map<string, string[]>();
    for (const t of this.collectAllTools()) {
      const prior = winners.get(t.meta.name);
      if (!prior) {
        winners.set(t.meta.name, t);
      } else if (!isSameMember(prior, t)) {
        const list = ignored.get(t.meta.name) ?? [];
        list.push(memberName(t));
        ignored.set(t.meta.name, list);
      }
    }
    return {
      served: [...winners.values()],
      conflicts: [...ignored].map(([name, list]) => ({
        name,
        served: memberName(winners.get(name)!),
        ignored: list,
      })),
    };
  }

  /**
   * Price the tool surface: estimated token cost of every tool's
   * `tools/list` entry (name + description + emitted JSON Schemas) and the
   * total a caller's context window pays per `tools/list`. Render with
   * {@link formatToolCostReport}.
   */
  toolCostReport(): ToolCostReport {
    // Reuses the compiled entries rather than re-emitting: this used to be a
    // second, duplicate JSON Schema emission site for the whole tool surface.
    // Price what callers are served: a suppressed duplicate never reaches a
    // `tools/list`, so it costs nothing and is reported separately.
    const {served, conflicts} = this.resolveToolNames();
    const report = toolCostReport(
      served.map(t => {
        const {entry} = compileTool(t);
        return {
          name: entry.name,
          title: entry.title,
          description: entry.description,
          inputSchema: entry.inputSchema,
          outputSchema: entry.outputSchema,
          icons: entry.icons,
        };
      }),
    );
    return conflicts.length ? {...report, suppressed: conflicts} : report;
  }

  /** Public introspection: list every registered resource. */
  listResources(): {ctor: Function; meta: ResourceMetadata}[] {
    return this.collectAllResources();
  }

  /** Public introspection: list every registered prompt. */
  listPrompts(): {ctor: Function; meta: PromptMetadata}[] {
    return this.collectAllPrompts();
  }

  /**
   * Public introspection: the `@event` types callers are served, one per
   * name, root-nearest first.
   */
  listEvents(): EventBinding[] {
    return servedEvents(this.context);
  }

  /**
   * Invoke a tool by name with the given input object. Runs the same Zod
   * validation + dispatch path as the SDK-registered handler. Used by the
   * mcp-inspector UI to exercise tools without going through MCP transport,
   * and by `@agentback/agents` to project tools as AI SDK host tools —
   * `opts` carries the per-turn principal/context/pre-resolved binding for
   * that path (see {@link CallToolOptions}).
   */
  async callTool(
    name: string,
    input: Record<string, unknown>,
    opts?: CallToolOptions,
  ): Promise<unknown> {
    const tool =
      opts?.binding ?? this.collectAllTools().find(t => t.meta.name === name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    const reqCtx = new Context(opts?.ctx ?? this.context, 'mcp.request');
    // An in-process call has no MCP request of its own. When `opts.ctx`
    // descends from one (an agent turn run inside a tool), shadow what that
    // request said about its client, `_meta` and mount, so a nested tool never
    // presents itself for someone else's request.
    for (const key of [
      MCPBindings.REQUEST_CLIENT,
      MCPBindings.REQUEST_META,
      MCPBindings.REQUEST_MOUNT,
    ]) {
      if (reqCtx.parent?.isBound(key.key))
        reqCtx.bind(key).to(undefined as never);
    }
    bindSimulated(reqCtx, opts?.simulate);
    // Bound on the child, so it shadows any signal the parent context carries
    // — an explicit per-call signal is a narrower statement than the turn's.
    if (opts?.signal) reqCtx.bind(CoreBindings.ABORT_SIGNAL).to(opts.signal);
    return this.dispatchTool(tool, input, reqCtx, {principal: opts?.principal});
  }

  /**
   * Read a resource by name, returning the same `{contents: [...]}` shape an
   * MCP client receives. Shares the dispatch path with the SDK-registered
   * handler. Used by the mcp-inspector UI.
   */
  async readResource(
    name: string,
    opts: {simulate?: SimulatedRequest} = {},
  ): Promise<{contents: ResourceContentItem[]}> {
    const resource = this.collectAllResources().find(r => r.meta.name === name);
    if (!resource) throw new Error(`Unknown resource: ${name}`);
    if (!opts.simulate) return this.dispatchResource(resource);
    const ctx = new Context(this.context, 'mcp.request');
    bindSimulated(ctx, opts.simulate);
    return this.dispatchResource(resource, ctx);
  }

  /**
   * Get a prompt by name, returning the same `{messages: [...]}` shape an MCP
   * client receives. Shares the dispatch path with the SDK-registered handler.
   * Used by the mcp-inspector UI.
   */
  async getPrompt(name: string): Promise<{
    messages: {role: 'user'; content: {type: 'text'; text: string}}[];
  }> {
    const prompt = this.collectAllPrompts().find(p => p.meta.name === name);
    if (!prompt) throw new Error(`Unknown prompt: ${name}`);
    return this.dispatchPrompt(prompt);
  }

  /**
   * Invoke a resource method and wrap the result in the MCP contents shape.
   * Runs the same principal mapping + `@authorize` voter chain as tools, in
   * a per-request child context — one policy, every member kind.
   */
  protected async dispatchResource(
    resource: {
      ctor: Function;
      meta: ResourceMetadata;
    },
    ctx: Context = this.context,
  ): Promise<{contents: ResourceContentItem[]}> {
    const reqCtx =
      ctx === this.context ? new Context(this.context, 'mcp.request') : ctx;
    const user = await this.bindRequestPrincipals(reqCtx);
    await this.authorizeMember(
      resource.ctor,
      resource.meta.methodName as string,
      user,
      reqCtx,
    );
    const instance = (await this.resolveMember(
      resource.ctor,
      reqCtx,
    )) as Record<string, Function>;
    const result =
      await instance[resource.meta.methodName as string].call(instance);
    const contents = toResourceContents(result, resource.meta);
    // A per-call `resourceContent` domain wins, so the resolver runs only
    // when some item still lacks one — and at most once per read.
    const lacking = resource.meta.uiDomain
      ? contents.filter(
          c => !(c._meta?.ui as {domain?: string} | undefined)?.domain,
        )
      : [];
    if (lacking.length) {
      const domain = await this.resolveUiDomain(resource.meta, reqCtx);
      if (domain !== undefined) {
        for (const item of lacking) {
          item._meta = withUiDomain(
            item._meta as MetaObject | undefined,
            domain,
          );
        }
      }
    }
    return {contents};
  }

  /** Run an `@appResource({domain: fn})` resolver for one request. */
  private async resolveUiDomain(
    resource: ResourceMetadata,
    ctx: Context,
  ): Promise<string | undefined> {
    const opt = <T>(key: {key: string}) =>
      ctx.getSync<T>(key.key, {optional: true});
    const domain = await resource.uiDomain!({
      client: opt<RequestClient>(MCPBindings.REQUEST_CLIENT),
      mount: opt<McpMount>(MCPBindings.REQUEST_MOUNT),
      meta: opt<Readonly<Record<string, unknown>>>(MCPBindings.REQUEST_META),
      request: opt<Request>(MCPBindings.REQUEST_INFO),
      context: ctx,
    });
    if (domain !== undefined && (typeof domain !== 'string' || !domain)) {
      throw new Error(
        `@appResource('${resource.uri}'): the domain function returned ` +
          `${JSON.stringify(domain)}; return a non-empty string or undefined`,
      );
    }
    return domain;
  }

  /**
   * Invoke a prompt method and wrap the result in the MCP messages shape.
   * Same per-request policy pipeline as resources/tools.
   */
  protected async dispatchPrompt(
    prompt: {
      ctor: Function;
      meta: PromptMetadata;
    },
    ctx: Context = this.context,
  ): Promise<{
    messages: {role: 'user'; content: {type: 'text'; text: string}}[];
  }> {
    const reqCtx =
      ctx === this.context ? new Context(this.context, 'mcp.request') : ctx;
    const user = await this.bindRequestPrincipals(reqCtx);
    await this.authorizeMember(
      prompt.ctor,
      prompt.meta.methodName as string,
      user,
      reqCtx,
    );
    const instance = (await this.resolveMember(prompt.ctor, reqCtx)) as Record<
      string,
      Function
    >;
    const result =
      await instance[prompt.meta.methodName as string].call(instance);
    return {
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: typeof result === 'string' ? result : JSON.stringify(result),
          },
        },
      ],
    };
  }

  /**
   * Validate input, weave in `@inject(...)` parameters, invoke the method,
   * validate output. Shared by callTool + SDK handler.
   *
   * Cross-cutting concerns that need to *compose* (tracing + metering + …)
   * should prefer dispatch hooks over subclassing: bind an
   * {@link McpDispatchHook} tagged {@link MCP_DISPATCH_HOOK_TAG} before
   * `app.start()`. Hooks wrap the whole body below — including principal
   * mapping and authorization, so denials surface to hooks as thrown
   * errors — with the first-bound hook outermost. A subclass override that
   * calls `super.dispatchTool` runs outside the hook chain, so both seams
   * work together.
   */
  // `protected` so subclasses can wrap tool dispatch (e.g. usage metering).
  protected async dispatchTool(
    tool: ToolBinding,
    input: unknown,
    ctx: Context = this.context,
    call?: Pick<CallToolOptions, 'principal'>,
  ): Promise<unknown> {
    // Per-request context guarantee: request-scoped state (principals, auth
    // info) must never be bound into the shared app context — that would leak
    // across requests. The SDK handler passes in a child it already created;
    // every other entry path (callTool, inspector, stdio) gets a fresh child
    // here.
    const reqCtx =
      ctx === this.context ? new Context(this.context, 'mcp.request') : ctx;
    const info: McpDispatchInfo = {tool, input, ctx: reqCtx};
    const run = async (): Promise<unknown> => {
      const result = await this.invokeTool(
        tool,
        input,
        reqCtx,
        call?.principal,
      );
      info.inputRequired = isInputRequiredResult(result);
      return result;
    };

    const hooks = await this.resolveDispatchHooks();
    if (hooks.length === 0) return run();

    let next = run;
    for (let i = hooks.length - 1; i >= 0; i--) {
      const hook = hooks[i]!;
      const inner = next;
      next = () => hook(info, inner);
    }
    return next();
  }

  /**
   * Resolve the dispatch hooks bound under {@link MCP_DISPATCH_HOOK_TAG}.
   * The resolved list is cached after the first lookup (first tool call) —
   * hooks must be bound before `app.start()`.
   */
  private dispatchHookCache?: McpDispatchHook[];
  protected async resolveDispatchHooks(): Promise<McpDispatchHook[]> {
    if (!this.dispatchHookCache) {
      const hooks: McpDispatchHook[] = [];
      for (const binding of this.context.findByTag(MCP_DISPATCH_HOOK_TAG)) {
        hooks.push(await this.context.get<McpDispatchHook>(binding.key));
      }
      this.dispatchHookCache = hooks;
    }
    return this.dispatchHookCache;
  }

  /**
   * The core tool pipeline (extracted from `dispatchTool` so hooks can wrap
   * it): principal mapping → authorization → input validation → `@inject`
   * weaving → method invocation → output validation.
   */
  private async invokeTool(
    tool: ToolBinding,
    input: unknown,
    reqCtx: Context,
    explicitPrincipal?: UserProfile,
  ): Promise<unknown> {
    const user = await this.bindRequestPrincipals(reqCtx, explicitPrincipal);

    // Authorization before input validation — same order as REST dispatch, so
    // unauthorized callers learn nothing about a tool's schema.
    await this.authorizeTool(tool, user, reqCtx);

    // The framework's signed request state, shared by `confirm:` and
    // elicitation. Verified before anything reads it; bound to this tool and
    // this exact input.
    const fingerprint = inputFingerprint(input);
    const subject = requestSubject(user, reqCtx);
    const state = await this.readRequestState(
      tool,
      fingerprint,
      subject,
      reqCtx,
    );

    // Safety gate: `confirm:` tools require a confirmation round-trip. The
    // token rides in the optional `confirmationToken` input property
    // (advertised in the inputSchema) and is stripped before validation.
    if (tool.meta.confirm) {
      const gate = await this.enforceConfirmation(
        tool,
        input,
        reqCtx,
        state,
        subject,
      );
      // A native confirmation prompt is a RESULT, not an input: it goes back to
      // the client untouched and the tool body never runs this turn.
      if (isInputRequiredResult(gate)) return gate;
      input = gate;
    }

    const nonInjected: unknown[] = [];
    if (tool.meta.input) {
      const parsedIn = standardParse(tool.meta.input, input);
      if (!parsedIn.success) {
        throw issuesError(
          `Invalid input for tool ${tool.meta.name}`,
          parsedIn.issues,
          'input',
          {code: ErrorCodes.INVALID_INPUT, schema: tool.meta.input},
        );
      }
      nonInjected.push(parsedIn.data);
    }

    // The per-request elicitor. Answers sealed into an earlier round replay
    // first; this round's `inputResponses` answer what is still open.
    const session = createElicitSession(
      state?.answers ?? {},
      this.mrtrContext(reqCtx).responses,
      state?.once ?? {},
    );
    reqCtx.bind(MCPBindings.ELICIT).to(session);
    try {
      const result = await this.runToolBody(tool, nonInjected, reqCtx);
      if (session.pending.size) throw swallowedSignal(tool, session);
      return result;
    } catch (err) {
      // A misuse or a client-facing AgentError (a declined or invalid answer
      // to another question in the same askAll) is never a swallowed signal.
      if (
        !session.pending.size ||
        err instanceof ElicitMisuseError ||
        err instanceof AgentError
      ) {
        throw err;
      }
      if (!isInputRequired(err)) throw swallowedSignal(tool, session);
      return this.suspendForInput(tool, fingerprint, subject, session, reqCtx);
    }
  }

  /**
   * Resolve the method's `@inject` arguments, invoke it, drain a streamed
   * result, and validate the output.
   */
  private async runToolBody(
    tool: ToolBinding,
    nonInjected: unknown[],
    reqCtx: Context,
  ): Promise<unknown> {
    // Resolve method-parameter `@inject(...)` against the per-request child
    // context so handlers can inject `MCPBindings.REQUEST_AUTH`,
    // `SecurityBindings.USER` and other request-scoped values.
    const args = await resolveInjectedArguments(
      tool.ctor.prototype,
      tool.meta.methodName as string,
      reqCtx,
      undefined,
      nonInjected,
    );
    const instance = (await this.resolveMember(tool.ctor, reqCtx)) as Record<
      string,
      Function
    >;
    let result = await instance[tool.meta.methodName as string].apply(
      instance,
      args,
    );

    // Stream-tools bridge: a method returning an async iterable (e.g. an async
    // generator that is also a `@get(..., {streamOf: X})` SSE route) is drained
    // here. Each yielded item is relayed as a progress notification via the
    // per-request `MCPBindings.PROGRESS` fn (no-op when the caller sent no
    // progressToken), and the collected items become the tool result — so a
    // streamOf generator "streams" over MCP with no new metadata. Strings and
    // arrays are NOT async-iterable, so this detection is unambiguous. For such
    // a tool, `output:` describes the COLLECTED shape (typically
    // `z.array(ItemSchema)`); output validation below then applies to the array.
    if (
      result != null &&
      typeof (result as {[Symbol.asyncIterator]?: unknown})[
        Symbol.asyncIterator
      ] === 'function'
    ) {
      const progress =
        (await reqCtx.get(MCPBindings.PROGRESS, {optional: true})) ??
        noopProgress;
      const iterator = (result as AsyncIterable<unknown>)[
        Symbol.asyncIterator
      ]();
      const collected: unknown[] = [];
      try {
        for (let i = 0; ; i++) {
          let step: IteratorResult<unknown>;
          try {
            step = await iterator.next();
          } catch (err) {
            // Every round re-runs the tool from the top, so an ask after the
            // first yield would re-send those items on every round.
            if (isInputRequired(err) && collected.length) {
              throw new ElicitMisuseError(
                `@tool('${tool.meta.name}') on ${memberName(tool)}: ` +
                  `elicit.ask(${err.keys.map(k => `'${k}'`).join(', ')}) ` +
                  `after the tool streamed ${collected.length} item(s) — ` +
                  `ask before the first yield, since each round re-runs the ` +
                  `tool from the top.`,
              );
            }
            throw err;
          }
          if (step.done) break;
          collected.push(step.value);
          // `total` is unknown for a generator — the ProgressFn type leaves it
          // optional, so omit it. `message` is a short JSON preview of the item.
          await progress({
            progress: i + 1,
            message: JSON.stringify(step.value),
          });
        }
      } finally {
        // Run the generator's own cleanup (its `finally` block) even if a later
        // step throws — `return()` resumes the generator at its suspension point
        // so `try/finally` inside the method runs.
        await iterator.return?.();
      }
      result = collected;
    }

    if (!tool.meta.output) return result;
    const parsedOut = standardParse(tool.meta.output, result);
    if (!parsedOut.success) {
      throw issuesError(
        `Invalid output from tool ${tool.meta.name}`,
        parsedOut.issues,
        'output',
        {code: ErrorCodes.INVALID_OUTPUT},
      );
    }
    return parsedOut.data;
  }

  /**
   * MRTR affordances read off the SDK handler context.
   *
   * Two independent gates, and conflating them is a live regression:
   *
   * 1. **Era.** `envelope` is the 2026-07-28 per-request `_meta` envelope and
   *    is **absent on the 2025 era**, so its presence is the era
   *    discriminator — available right here, without threading the era through
   *    `buildServer` and `dispatchTool`. Verified against a live handler on
   *    both eras, not inferred.
   * 2. **Capability.** The SDK REFUSES to emit an elicitation to a client that
   *    did not declare `elicitation`, raising `MissingRequiredClientCapability`
   *    — which would turn a confirmation into a hard protocol error for every
   *    modern client that cannot prompt. Being on the new era does not imply
   *    being able to ask a human anything. Found by the existing confirm tests
   *    failing when this shipped gated on era alone.
   *
   * `canElicit` is therefore the real gate; `modern` alone is never enough.
   */
  private mrtrContext(reqCtx: Context): {
    canElicit: boolean;
    responses?: Record<string, unknown>;
  } {
    const extra = ownExtra(reqCtx) as
      | {
          mcpReq?: {
            envelope?: Record<string, unknown>;
            inputResponses?: Record<string, unknown>;
          };
        }
      | undefined;
    const req = extra?.mcpReq;
    const responses = req?.inputResponses
      ? {responses: req.inputResponses}
      : {};
    if (!req?.envelope) return {canElicit: false, ...responses};
    const caps = req.envelope[CLIENT_CAPABILITIES_META_KEY] as
      {elicitation?: unknown} | undefined;
    // Form mode specifically: the confirm prompt is a form, and a client
    // that declared only `elicitation.url` cannot show one.
    return {
      canElicit: clientElicitModes({capabilities: caps}).form,
      ...responses,
    };
  }

  private fallbackStateKey?: string;
  /**
   * The signing codec for the framework's `requestState` envelope. The key is
   * bound app-level by `MCPComponent`; a server built without it falls back to
   * a per-server random key rather than failing every prompt.
   */
  private async stateCodec() {
    const key =
      (await this.context.get(MCPBindings.REQUEST_STATE_KEY, {
        optional: true,
      })) ?? (this.fallbackStateKey ??= randomRequestStateKey());
    try {
      return requestStateCodec(key, REQUEST_STATE_TTL_SECONDS);
    } catch (err) {
      throw new Error(
        `MCPBindings.REQUEST_STATE_KEY must be at least 32 bytes ` +
          `(${(err as Error).message}). Bind a longer shared key, or set ` +
          `AGENTBACK_MCP_STATE_KEY.`,
        {cause: err},
      );
    }
  }

  /**
   * Verify and decode the framework's `requestState`, or `undefined` when the
   * client sent none. The client echoes it back, so the spec treats it as
   * attacker-controlled: a bad signature, an expired one, or state minted for
   * another tool or another input is refused rather than ignored.
   */
  private async readRequestState(
    tool: ToolBinding,
    fingerprint: string,
    subject: string,
    reqCtx: Context,
  ): Promise<RequestStatePayload | undefined> {
    // Only the request this context was built for. A tool called in-process
    // from inside another MCP request (an agent turn, a nested `callTool`)
    // inherits that request's context chain but not its request state.
    const extra = ownExtra(reqCtx);
    const raw = (
      extra?.mcpReq as {requestState?: () => unknown} | undefined
    )?.requestState?.();
    if (raw === undefined || raw === null || raw === '') return undefined;
    let payload: RequestStatePayload | undefined;
    try {
      if (typeof raw === 'string') {
        payload = await (await this.stateCodec()).verify(raw, extra!);
      }
    } catch (err) {
      payload = undefined;
      log.warn(
        'requestState for tool %s failed verification (%s). If this server ' +
          'runs as several instances, bind one shared ' +
          'MCPBindings.REQUEST_STATE_KEY (or set AGENTBACK_MCP_STATE_KEY).',
        tool.meta.name,
        (err as Error).message,
      );
    }
    if (
      !payload ||
      payload.v !== 1 ||
      payload.tool !== tool.meta.name ||
      payload.fp !== fingerprint ||
      payload.sub !== subject
    ) {
      throw invalidRequestState(tool);
    }
    return payload;
  }

  /**
   * The tool body asked the user something it does not have an answer to:
   * return an `input_required` result carrying every pending question, or
   * fail when this caller cannot be asked.
   *
   * On the 2026 era the client answers and retries. On a 2025 session or
   * stdio, the SDK's legacy shim turns the same result into a real
   * `elicitation/create` request and re-enters this handler. A stateless 2025
   * request and an in-process `callTool` cannot answer, and the framework says
   * so before the SDK would raise a protocol error.
   */
  private async suspendForInput(
    tool: ToolBinding,
    fingerprint: string,
    subject: string,
    session: ElicitSession,
    reqCtx: Context,
  ): Promise<InputRequiredResult> {
    const client = reqCtx.contains(MCPBindings.REQUEST_CLIENT)
      ? reqCtx.getSync(MCPBindings.REQUEST_CLIENT)
      : undefined;
    const what = `@tool('${tool.meta.name}') ${describePending(session.pending)}`;
    // A round trip needs a transport request of this very context; a client
    // simulated for an in-process call (`callTool({simulate})`) has none.
    if (!client || !ownExtra(reqCtx)) {
      throw elicitationUnavailable(what, 'in-process');
    }
    if (!client.canRoundTrip) throw elicitationUnavailable(what, 'stateless');
    // Every question in the round must be askable before any is sent: the
    // SDK refuses a mode the client did not declare, and a half-sent round
    // would show the user some questions and fail the call anyway.
    const modes = clientElicitModes(client);
    if (!modes.form && !modes.url) {
      throw elicitationUnavailable(what, 'no-capability');
    }
    for (const [key, ask] of session.pending) {
      if (modes[ask.kind]) continue;
      throw elicitationUnavailable(
        `@tool('${tool.meta.name}') elicit.${
          ask.kind === 'url' ? 'url' : 'ask'
        }('${key}')`,
        ask.kind === 'url' ? 'no-url' : 'no-form',
      );
    }
    const inputRequests: Record<
      string,
      ReturnType<typeof inputRequired.elicit | typeof inputRequired.elicitUrl>
    > = {};
    for (const [key, ask] of session.pending) {
      inputRequests[key] =
        ask.kind === 'url'
          ? inputRequired.elicitUrl({
              message: ask.request.message,
              url: ask.request.url,
            })
          : inputRequired.elicit({
              message: ask.form.message,
              ...(elicitParamsFor(key, ask.form, client) as {
                requestedSchema: never;
              }),
            });
    }
    const payload: RequestStatePayload = {
      v: 1,
      tool: tool.meta.name,
      fp: fingerprint,
      sub: subject,
      ...(Object.keys(session.answers).length
        ? {answers: session.answers}
        : {}),
      ...(Object.keys(session.memo).length ? {once: session.memo} : {}),
    };
    // A `confirm:` tool that got this far was confirmed this round. The
    // store token that proved it is spent, so carry a fresh one: the next
    // round verifies it (single-use) instead of prompting the human again.
    // It lives as long as the envelope, not the confirm prompt's TTL: the
    // human already said yes, and each question may take minutes to answer.
    if (tool.meta.confirm) {
      payload.confirmed = (await this.confirmationStore()).issue(
        confirmedScope(tool),
        fingerprint,
        REQUEST_STATE_TTL_SECONDS * 1000,
      );
    }
    const extra = ownExtra(reqCtx);
    return inputRequired({
      inputRequests,
      requestState: await (await this.stateCodec()).mint(payload, extra),
    });
  }

  /**
   * `confirm:` tools: a first call is refused, and only an explicitly
   * confirmed retry executes.
   *
   * Two presentations of ONE mechanism:
   *
   * - **2025 era** — the call fails with `confirmation_required` carrying a
   *   single-use token; the identical retry passes it back in the
   *   `confirmationToken` input property.
   * - **2026-07-28, client declares `elicitation`** — the call returns a
   *   native `input_required` result with an elicitation, so a conformant host
   *   renders a real confirmation prompt instead of asking the model to replay
   *   a token. The token rides in the framework's signed `requestState`
   *   envelope (`confirm`).
   *
   * A modern client that cannot elicit falls back to the token dance, because
   * the SDK rejects an elicitation it did not declare support for. The new era
   * is necessary but not sufficient.
   *
   * **The `ConfirmationStore` remains the sole authority on both paths**, and
   * that is the load-bearing decision here. `requestState` is echoed back by
   * the client, so the MCP spec requires treating it as attacker-controlled on
   * re-entry. The envelope is signed, but a signature proves only that this
   * server minted it — not that it was used once. So the envelope merely
   * *transports* a token the store issued — single-use, TTL'd, and
   * fingerprinted against the exact input — and a replayed envelope fails
   * `store.verify` exactly as a replayed input token does.
   *
   * A tool that also asks the user questions carries a fresh store token
   * (`confirmed`) across its question rounds; see {@link suspendForInput}.
   *
   * Returns the input with the token stripped (ready for schema validation),
   * or an `InputRequiredResult` the caller must return to the client verbatim.
   */
  protected async enforceConfirmation(
    tool: ToolBinding,
    input: unknown,
    reqCtx?: Context,
    state?: RequestStatePayload,
    subject = 'anonymous',
  ): Promise<unknown | InputRequiredResult> {
    const raw =
      input && typeof input === 'object'
        ? {...(input as Record<string, unknown>)}
        : {};
    const explicit = raw.confirmationToken;
    delete raw.confirmationToken;
    const scope = `tool:${tool.meta.name}`;
    const fingerprint = stableStringify(raw);
    const store = await this.confirmationStore();

    // Confirmed in an earlier round of this call; the human is not asked
    // again, but the store token still has to verify (single-use).
    if (state?.confirmed) {
      if (!store.verify(state.confirmed, confirmedScope(tool), fingerprint)) {
        throw confirmationInvalid();
      }
      return raw;
    }

    const mrtr = reqCtx ? this.mrtrContext(reqCtx) : {canElicit: false};

    // On the MRTR path the token alone must NOT authorize the call.
    //
    // `requestState` is echoed by the client, so "the client sent the token
    // back" only proves a round trip happened — not that a human was asked or
    // said yes. A client that skipped the prompt entirely and replayed the
    // state would execute the tool, which makes "native confirmation" a
    // strictly weaker claim than the docs make. So an affirmative answer is
    // REQUIRED whenever the client was capable of being prompted: the response
    // must be an elicitation, accepted, carrying `confirm: true`.
    //
    // Rejecting only explicit decline/cancel (the first shape of this code) let
    // a missing, malformed, or `{confirm: false}` response through.
    //
    // Tokens issued for the prompt carry their own store scope and are
    // checked here whatever the retry claims about its capabilities: a client
    // that drops `elicitation` on the retry, or reads the token out of the
    // (signed, not encrypted) envelope and replays it as `confirmationToken`,
    // still needs the human's answer.
    if (state?.confirm) {
      const answer = inputResponse(mrtr.responses ?? {}, CONFIRM_REQUEST_KEY);
      const accepted =
        answer.kind === 'elicit' &&
        answer.action === 'accept' &&
        (answer.content as {confirm?: unknown} | undefined)?.confirm === true;
      if (!accepted) {
        const why =
          answer.kind === 'elicit' && answer.action !== 'accept'
            ? answer.action === 'cancel'
              ? 'was cancelled'
              : 'was declined'
            : 'was not affirmatively accepted';
        const err = new Error(
          `Confirmation for ${tool.meta.name} ${why}. The tool did not run.`,
        );
        const e = err as Error & {code: string; publicMessage: string};
        e.code = ErrorCodes.CONFIRMATION_INVALID;
        e.publicMessage = err.message;
        throw err;
      }
      if (!store.verify(state.confirm, promptScope(tool), fingerprint)) {
        throw confirmationInvalid();
      }
      return raw;
    }

    // The token dance: the explicit input property, on either era.
    const token = typeof explicit === 'string' && explicit ? explicit : '';

    if (!token) {
      if (mrtr.canElicit) {
        const issued = store.issue(
          promptScope(tool),
          fingerprint,
          confirmTtlMs(tool),
        );
        const extra = ownExtra(reqCtx!);
        return inputRequired({
          inputRequests: {
            [CONFIRM_REQUEST_KEY]: inputRequired.elicit({
              message:
                `Confirm running ${tool.meta.name}` +
                `${tool.meta.description ? ` — ${tool.meta.description}` : ''}.`,
              requestedSchema: {
                type: 'object',
                properties: {
                  confirm: {
                    type: 'boolean',
                    description: `Run ${tool.meta.name} with these arguments.`,
                  },
                },
                required: ['confirm'],
              },
            }),
          },
          // Transport only — `store.verify` below is what actually authorizes.
          requestState: await (
            await this.stateCodec()
          ).mint(
            {
              v: 1,
              tool: tool.meta.name,
              fp: fingerprint,
              sub: subject,
              confirm: issued,
            },
            extra,
          ),
        });
      }
      const issued = store.issue(scope, fingerprint, confirmTtlMs(tool));
      const err = new Error(
        `Tool ${tool.meta.name} requires confirmation. Retry the identical ` +
          `call with the issued token in the 'confirmationToken' input ` +
          `property.`,
      );
      const e = err as Error & {
        code: string;
        confirmationToken: string;
        publicMessage: string;
      };
      e.code = ErrorCodes.CONFIRMATION_REQUIRED;
      e.confirmationToken = issued;
      e.publicMessage = err.message;
      throw err;
    }
    if (!store.verify(token, scope, fingerprint)) throw confirmationInvalid();
    return raw;
  }

  private confirmationStoreCache?: ConfirmationStore;
  /**
   * Resolve the confirmation store, which `MCPComponent` binds app-level.
   *
   * The `?? new InMemoryConfirmationStore()` fallback that used to live here
   * was instance-scoped, and a `confirm:` round-trip spans two requests: under
   * the stateless default with a `perSession` binder, request 2 got a brand-new
   * `MCPServer` with a brand-new empty store and rejected every valid token.
   * The fallback now lives on the app context so the chain walk finds ONE
   * instance from any per-request child. Kept optional so a caller who binds
   * their own (Redis, for multi-instance) still wins.
   */
  protected async confirmationStore(): Promise<ConfirmationStore> {
    if (!this.confirmationStoreCache) {
      this.confirmationStoreCache =
        (await this.context.get(MCPBindings.CONFIRMATION_STORE, {
          optional: true,
        })) ?? new InMemoryConfirmationStore();
    }
    return this.confirmationStoreCache;
  }

  /**
   * Collect every `@tool`/`@resource`/`@prompt` method across all `@mcpServer`
   * contributors for one metadata key. `this.context.find(...)` is a chain walk,
   * so a per-session/per-request child context sees both its own tools and the
   * shared app-level ones. Stays on `@inject.context()` (not `@extensions.view`)
   * because `this.context` also builds per-request children, discovers dispatch
   * hooks, and resolves the confirmation store — the view would only cover this
   * one slice while adding a per-session subscription.
   */
  private collectMembers<M extends object>(
    key: MetadataAccessor<M, MethodDecorator>,
  ): {ctor: Function; meta: M & {methodName: string}}[] {
    const out: {ctor: Function; meta: M & {methodName: string}}[] = [];
    for (const b of this.context.find(extensionFilter(MCP_SERVERS))) {
      const ctor = b.valueConstructor;
      if (typeof ctor !== 'function') continue;
      const members =
        MetadataInspector.getAllMethodMetadata<M>(key, ctor.prototype) ?? {};
      for (const [methodName, meta] of Object.entries(members)) {
        if (!meta) continue;
        out.push({ctor, meta: {...meta, methodName}});
      }
    }
    return out;
  }

  /**
   * Every discovered tool, ordered root-nearest first: a tool bound on the app
   * context precedes one bound on a per-session/per-request child, then
   * discovery order. `ctx.find` itself is child-first, so without this a
   * binder could shadow an app tool of the same name. A child binding with
   * the SAME key still overrides its parent binding, as everywhere in the
   * container — this ordering only arbitrates distinct bindings.
   */
  private collectAllTools(): ToolBinding[] {
    const tools = this.collectMembers<ToolMetadata>(MCPKeys.TOOL);
    const depth = new Map<Function, number>();
    for (const b of this.context.find(extensionFilter(MCP_SERVERS))) {
      const ctor = b.valueConstructor;
      if (typeof ctor !== 'function' || depth.has(ctor)) continue;
      depth.set(ctor, contextDepth(this.context.getOwnerContext(b.key)));
    }
    return tools
      .map((t, i) => ({t, i, d: depth.get(t.ctor) ?? Infinity}))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .map(x => x.t);
  }

  private collectAllResources(): {ctor: Function; meta: ResourceMetadata}[] {
    return this.collectMembers<ResourceMetadata>(MCPKeys.RESOURCE);
  }

  private collectAllPrompts(): {ctor: Function; meta: PromptMetadata}[] {
    return this.collectMembers<PromptMetadata>(MCPKeys.PROMPT);
  }

  /**
   * Resolve a tool/resource/prompt class instance. The class is discovered by
   * its `@mcpServer` tag, so resolve it through that **same binding** — whatever
   * namespace it lives in (`services.*`, `controllers.*`, or a manual
   * `bind().tag(mcpServer)`). This runs constructor `@inject` and honors the
   * binding's scope; the registration verb (`app.service`/`app.controller`/…) is
   * irrelevant. `findByTag` walks the context chain, so a per-request child
   * still finds app-level tool bindings, and `ctx.get` resolves request-scoped
   * constructor injects against that child.
   */
  private async resolveMember<T = object>(
    ctor: Function,
    ctx: Context = this.context,
  ): Promise<T> {
    const key = findToolBindingKey(ctx, ctor);
    if (key !== undefined) return ctx.get<T>(key);
    // NO `new ctor()` fallback. Instantiating without DI silently runs user
    // code with un-injected dependencies — strictly worse than a typed error,
    // and after the dispatch-time liveness gate the only way to reach here is
    // a class that was retracted (e.g. by a plugin uninstall).
    throw new Error(
      `MCP member ${ctor.name} is not bound. Register it with ` +
        `app.service(${ctor.name}), or it was retracted after this server ` +
        `was built.`,
    );
  }

  /**
   * Surface the migration-visible case where a tool is gated by a CLASS-level
   * `@authorize` (written with REST in mind) rather than its own method-level
   * one — the "one declaration" semantic makes that gating apply to MCP too.
   */
  private warnOnClassLevelGating(t: ToolBinding) {
    if (this.warnedClassGated.has(t.meta.name)) return;
    const methodMeta =
      MetadataInspector.getAllMethodMetadata<AuthorizationMetadata>(
        AuthorizationKeys.METADATA,
        t.ctor.prototype,
      )?.[t.meta.methodName as string];
    const classMeta = MetadataInspector.getClassMetadata<AuthorizationMetadata>(
      AuthorizationKeys.CLASS_METADATA,
      t.ctor,
    );
    if (!methodMeta && classMeta && !classMeta.skip) {
      this.warnedClassGated.add(t.meta.name);
      log.info(
        'tool %s is gated by class-level @authorize on %s',
        t.meta.name,
        t.ctor.name,
      );
    }
  }

  /**
   * Run the `@authorize` voter chain for a tool method — the same metadata,
   * resolver, and chain REST dispatch uses, so one declaration governs both
   * surfaces. No metadata (or `@authorize.skip`) → allowed, today's behavior.
   */
  protected async authorizeTool(
    tool: ToolBinding,
    user: UserProfile | undefined,
    reqCtx: Context,
  ): Promise<void> {
    return this.authorizeMember(
      tool.ctor,
      tool.meta.methodName as string,
      user,
      reqCtx,
    );
  }

  /**
   * Run the `@authorize` voter chain for any class member — tools,
   * resources, and prompts share one policy pipeline. No metadata (or
   * `@authorize.skip`) → allowed.
   */
  protected async authorizeMember(
    ctor: Function,
    methodName: string,
    user: UserProfile | undefined,
    reqCtx: Context,
  ): Promise<void> {
    const meta = getAuthorizationMetadata(ctor, methodName);
    if (!meta || meta.skip) return;
    const authCtx = buildAuthorizationContext(
      user,
      `${ctor.name}.${methodName}`,
    );
    const decision = await runAuthorization(authCtx, meta, reqCtx);
    if (decision !== AuthorizationDecision.ALLOW) {
      const err = new Error(
        `Forbidden: not authorized for ${authCtx.resource}.`,
      );
      const e = err as Error & {code: string; publicMessage: string};
      e.code = ErrorCodes.FORBIDDEN;
      e.publicMessage = err.message;
      throw err;
    }
  }

  /**
   * Map transport auth (`MCPBindings.REQUEST_AUTH`, deposited by the HTTP
   * layer) onto framework principals and bind them into the per-request
   * context — falling back to the configured `localPrincipal` ambient
   * identity for unauthenticated transports. Shared by tools, resources,
   * and prompts.
   */
  protected async bindRequestPrincipals(
    reqCtx: Context,
    // Explicit caller-supplied principal (an in-process `callTool`). Real
    // transport auth (`REQUEST_AUTH`) always wins; the explicit principal
    // pre-empts only the `localPrincipal` config fallback.
    explicit?: UserProfile,
  ): Promise<UserProfile | undefined> {
    const authInfo = await reqCtx.get(MCPBindings.REQUEST_AUTH, {
      optional: true,
    });
    const {user, clientApplication} = authInfo
      ? authInfoToPrincipals(authInfo)
      : {
          user:
            explicit ??
            (this.config.localPrincipal
              ? // Marked, so per-user state can tell a config-asserted
                // identity (shared by every caller) from a proven one.
                {...this.config.localPrincipal, [LOCAL_PRINCIPAL]: true}
              : undefined),
          clientApplication: undefined,
        };
    if (user) reqCtx.bind(SecurityBindings.USER).to(user);
    if (clientApplication) {
      reqCtx.bind(SecurityBindings.CLIENT_APPLICATION).to(clientApplication);
    }
    return user;
  }

  /**
   * Build the per-request child context for an SDK handler invocation,
   * binding the transport extras (auth, request info, raw extras, progress
   * relay). Shared by the tool/resource/prompt registration closures.
   */
  protected requestContextFor(
    extra: ToolRequestExtra,
    sdkServer?: SdkServer,
    mount?: McpMount,
  ): Context {
    const ctx = new Context(this.context, 'mcp.request');
    ctx.bind(MCPBindings.REQUEST_CLIENT).to(requestClientFor(extra, sdkServer));
    ctx.bind(MCPBindings.REQUEST_META).to(requestMetaFor(extra));
    if (mount)
      ctx.bind(MCPBindings.REQUEST_MOUNT).to(Object.freeze({...mount}));
    // SDK v2 nests the transport extras under `ctx.http` (undefined on stdio).
    if (extra.http?.authInfo) {
      ctx.bind(MCPBindings.REQUEST_AUTH).to(extra.http.authInfo);
    }
    if (extra.http?.req) {
      // The Web `Request` as the SDK hands it over — no flattening. Callers
      // read `info.headers.get(name)` (case-insensitive) and also get the URL
      // and method, which the old header-record shape threw away.
      ctx.bind(MCPBindings.REQUEST_INFO).to(extra.http.req);
    }
    ctx.bind(MCPBindings.REQUEST_EXTRA).to(extra);
    ctx.bind(MCPBindings.PROGRESS).to(progressFnFor(extra));
    // The SDK aborts this when the client sends notifications/cancelled or the
    // connection drops. Republished under the neutral key so a tool body reads
    // the same seam a REST handler does, with no MCP import.
    ctx.bind(CoreBindings.ABORT_SIGNAL).to(ourAbortSignal(extra.mcpReq.signal));
    return ctx;
  }

  /**
   * Build a fresh underlying `McpServer` with every discovered
   * tool/resource/prompt registered. Used to back a per-session Streamable HTTP
   * transport: a single `McpServer` can only be connected to one live transport
   * at a time, so concurrent HTTP sessions each get their own server instance
   * (all exposing the same surface). See `@agentback/mcp-http`.
   */
  buildServer(
    options: {
      scopes?: string[];
      mount?: McpMount;
      /**
       * Whether the connection this server is built for can carry
       * `notifications/{tools,prompts,resources}/list_changed` — that is,
       * whether its owner forwards {@link onListsChanged} to it. Advertised
       * as each list's `listChanged` capability. Default `false`: the SDK
       * would otherwise advertise `true` with nothing ever sent.
       */
      listChanged?: boolean;
    } = {},
  ): McpServer {
    // Contributions are re-read per build, so a capability installed (or
    // retracted) after start reaches the next stateless request.
    const capabilities = this.resolvedCapabilities();
    const server = new McpServer(this.serverInfo, {capabilities});
    this.registerAllOn(server, options.scopes, options.mount);
    const listChanged = options.listChanged ?? false;
    server.server.registerCapabilities({
      tools: {listChanged},
      prompts: {listChanged},
      resources: {listChanged},
    });
    return server;
  }

  /**
   * Call `listener` when the served tool, prompt or resource lists change —
   * an `@mcpServer` class bound or unbound at runtime (a plugin mounting or
   * retracting, say). A burst of changes in one turn of the event loop is
   * reported once. Returns the unsubscribe function.
   *
   * The signal does not say which list changed: a class can contribute to all
   * three, so callers announce all three, and a client re-fetches a list that
   * turns out unchanged at worst. Hosts that serve connections of their own
   * (`@agentback/mcp-http`) forward it; the stdio and {@link serveTransport}
   * connections this server owns are told directly.
   */
  onListsChanged(listener: () => void): () => void {
    this.listsChangedListeners.add(listener);
    if (!this.listsChangedView) {
      const view = this.context.createView(extensionFilter(MCP_SERVERS));
      const schedule = () => {
        if (this.listsChangedTimer) return;
        this.listsChangedTimer = setTimeout(() => {
          this.listsChangedTimer = undefined;
          for (const fn of [...this.listsChangedListeners]) {
            try {
              fn();
            } catch (err) {
              log.warn('list-changed listener failed: %s', err);
            }
          }
        }, 0);
        // A pending announcement must not keep the process alive.
        this.listsChangedTimer.unref?.();
      };
      view.on('bind', schedule);
      view.on('unbind', schedule);
      this.listsChangedView = view;
    }
    return () => {
      this.listsChangedListeners.delete(listener);
      if (this.listsChangedListeners.size === 0) {
        this.listsChangedView?.close();
        this.listsChangedView = undefined;
        clearTimeout(this.listsChangedTimer);
        this.listsChangedTimer = undefined;
      }
    };
  }

  /**
   * Build a server for a long-lived 2025-era connection this MCPServer serves
   * itself, and announce list changes on it until it closes.
   */
  private buildPushedServer(options: {scopes?: string[]} = {}): McpServer {
    const server = this.buildServer({...options, listChanged: true});
    this.pushTo(server);
    const previous = server.server.onclose;
    server.server.onclose = () => {
      previous?.();
      this.pushTargets.delete(server);
    };
    return server;
  }

  private pushTo(server: McpServer): void {
    this.pushTargets.add(server);
    this.offPush ??= this.onListsChanged(() => {
      for (const target of this.pushTargets) sendListsChanged(target);
    });
  }

  /**
   * The factory `serveStdio` calls per connection. Only a 2025-era connection
   * can be told about list changes: the SDK's `serveStdio` exposes no event
   * bus for a 2026-07-28 connection's `subscriptions/listen`, so that era is
   * built advertising `listChanged: false` rather than promising it.
   */
  private stdioFactory(options: {scopes?: string[]} = {}) {
    return (ctx: {era: 'legacy' | 'modern'}) =>
      ctx.era === 'legacy'
        ? this.buildPushedServer(options)
        : this.buildServer({...options, listChanged: false});
  }

  /**
   * Serve MCP over a transport you supply — an in-memory pair in tests, a
   * socket, a custom stream — honouring the configured `protocol`, as stdio
   * does: under `'both'` (the default) the connection's opening exchange picks
   * the era (2026-07-28 via `server/discover`, or a 2025 `initialize`); under
   * `'legacy'` only the 2025 era is served. One server from
   * {@link buildServer} serves the connection.
   */
  serveTransport(
    transport: Transport,
    options: {scopes?: string[]} = {},
  ): {close(): Promise<void>} {
    if (this.config.protocol === 'legacy') {
      const server = this.buildPushedServer(options);
      server.connect(transport).catch(err => {
        // A failed connect never fires `onclose`, which is what untracks it.
        this.pushTargets.delete(server);
        log.error('serveTransport: connect failed: %s', err);
      });
      return {close: () => server.close()};
    }
    return serveStdio(this.stdioFactory(options), {
      transport,
      onerror: err => log.error('serveTransport: %s', err),
    });
  }

  /**
   * Register discovered tools/resources/prompts onto an MCP SDK server. When
   * `scopes` is provided (an authenticated transport), a tool declaring a
   * `scope` is only registered if that scope is present — so `tools/list` and
   * `tools/call` are gated by construction. When `scopes` is undefined (stdio /
   * unauthenticated), every tool is registered.
   */
  /**
   * The visible-tool map for one caller: every discovered tool, minus those
   * whose `@authorize({scopes})` requirement `scopes` does not satisfy.
   *
   * Split out of {@link registerAllOn} so it can be recomputed on a live
   * server — see {@link refreshSurface}. Cheap to repeat: the expensive,
   * caller-invariant half (JSON Schema emission, entry construction, required
   * scopes) is memoized per (class, method) by `compileTool`.
   */
  private computeVisibleTools(
    scopes?: string[],
  ): Map<string, {tool: ToolBinding; entry: ToolListEntry}> {
    const visible = new Map<
      string,
      {tool: ToolBinding; entry: ToolListEntry}
    >();
    // Names already decided — by the root-nearest tool, whether or not it
    // turned out visible to this caller. Deciding BEFORE the scope filter is
    // what keeps a loser from being served under the winner's name to a
    // caller the winner is hidden from.
    const claimed = new Map<string, ToolBinding>();
    for (const t of this.collectAllTools()) {
      // Duplicate names fail `start()` (`assertUniqueToolNames`). One mounted
      // afterwards — by a `perSession` binder, a plugin, an installer — can
      // still collide; `buildServer()` must not throw on it (under stateless
      // HTTP that is every request), so the root-nearest tool wins and the
      // conflict is logged once.
      const prior = claimed.get(t.meta.name);
      if (prior && isSameMember(prior, t)) continue;
      if (prior) {
        this.logDuplicate(prior, t);
        continue;
      }
      claimed.set(t.meta.name, t);
      const compiled = compileTool(t);
      // Visibility: scopes from `@authorize({scopes})` (or the legacy
      // `@tool(..., {scope})`) gate registration on authenticated transports.
      // Roles/voter-gated tools stay visible and are denied at call time.
      const required = compiled.requiredScopes;
      if (
        scopes &&
        required.length &&
        !required.every(s => scopes.includes(s))
      ) {
        log.debug(
          'skipping tool %s (requires scopes %j)',
          t.meta.name,
          required,
        );
        continue;
      }
      this.warnOnClassLevelGating(t);
      visible.set(t.meta.name, {tool: t, entry: compiled.entry});
    }
    return visible;
  }

  /** Log a runtime duplicate tool name once per app context and pair. */
  private logDuplicate(winner: ToolBinding, loser: ToolBinding): void {
    const root = rootContext(this.context);
    let seen = loggedDuplicates.get(root);
    if (!seen) loggedDuplicates.set(root, (seen = new Set()));
    const key = `${winner.meta.name}|${memberName(winner)}|${memberName(loser)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const args = [
      "duplicate MCP tool name '%s': serving %s, ignoring %s. The name is " +
        'suppressed for callers the winner is scope-hidden from. Rename one; ' +
        'app-level tools win — to replace a tool, unbind it.',
      winner.meta.name,
      memberName(winner),
      memberName(loser),
    ];
    log.error(...(args as [string, ...unknown[]]));
    // A silently dropped tool must reach an `onLog` sink even when nobody
    // enabled this DEBUG namespace.
    notifyLogHooksAlways(log.error, args);
  }

  /**
   * Throw when two registered tools share a name. Lists are keyed by name, so
   * a duplicate would otherwise silently shadow one implementation — the
   * usual cause is a class registered twice (e.g. both `app.controller(C)` and
   * `app.service(C)`), or an installer-generated tool clashing with an app's.
   */
  private assertUniqueToolNames(): void {
    const seen = new Map<string, ToolBinding>();
    for (const t of this.collectAllTools()) {
      const prior = seen.get(t.meta.name);
      // The same class bound twice resolves to one implementation through
      // `resolveMember`, so it is a no-op duplicate, not a conflict.
      if (prior && isSameMember(prior, t)) continue;
      if (prior) {
        const where = (b: ToolBinding) =>
          `${b.ctor.name}.${String(b.meta.methodName)}`;
        throw new Error(
          `Duplicate MCP tool name '${t.meta.name}': ${where(prior)} and ` +
            `${where(t)}. Rename one, or register the class once ` +
            `(a class registered as both a controller and a service is ` +
            `bound twice).`,
        );
      }
      seen.set(t.meta.name, t);
    }
  }

  /**
   * Register discovered tools/resources/prompts onto `target`.
   *
   * Registration wires HANDLERS, never a snapshot: what each handler answers is
   * derived from the container at request time. See the comment inside.
   */
  private registerAllOn(
    target: McpServer,
    scopes?: string[],
    mount?: McpMount,
  ): void {
    // Tools register through the SDK's LOW-LEVEL request handlers (the
    // `Server` underneath the high-level `McpServer`): the high-level
    // `registerTool` consumes a `ZodRawShape`, which would lock tool schemas
    // to Zod. Declaring tools as emitted JSON Schema and validating
    // input/output framework-side (`standardParse` in `dispatchTool`)
    // supports any Standard Schema vendor.
    //
    // Resources and prompts register through low-level handlers too, for the
    // SAME reason rather than for schema flexibility: the high-level
    // `registerResource`/`registerPrompt` reject a duplicate name, so anything
    // registered through them is frozen for the life of the server. A plugin
    // mounted at runtime could then contribute a tool that appears and a
    // `ui://` resource that never does — and `@tool({ui})` makes exactly that
    // pairing a shipped feature.
    //
    // Every list is therefore DERIVED PER REQUEST, not baked at build time.
    // That is what makes a long-lived connection see a capability mounted a
    // moment ago, and it is also what retracts one whose binding is gone: both
    // directions fall out of asking the container at request time instead of
    // remembering an answer and maintaining it. `compileTool` memoizes the
    // expensive, caller-invariant half, so the repeat cost is one container
    // walk — which `tools/list` already paid for its liveness check, now
    // deleted as redundant.
    // Deriving per request must NOT also defer schema validation. `compileTool`
    // emits JSON Schema eagerly on purpose, so a schema that can validate but
    // not describe itself fails at `app.start()`/`buildServer()` rather than at
    // some client's first `tools/list` — and moving derivation into the
    // handlers silently moved that failure with it (five guardrail tests
    // caught exactly this). Compile once here, discard the result: it is
    // memoized per (class, method), so the per-request derivations below reuse
    // it, and a failure is deliberately not cached so every build re-throws.
    this.computeVisibleTools(scopes);

    const server = target.server;
    server.setRequestHandler('tools/list', async () => ({
      // SDK v2 types handler returns from the method name, and its `Tool` type
      // requires a literal `type: 'object'` inputSchema. Ours is JSON Schema
      // *emitted* from a Standard Schema, so it is only `Record<string,
      // unknown>` statically — the registration-time guard (which throws
      // unless the schema lowered to an object root) is what actually upholds
      // the invariant, hence the assertion here.
      tools: Array.from(this.computeVisibleTools(scopes).values()).map(
        v => v.entry,
      ) as ListToolsResult['tools'],
    }));
    server.setRequestHandler(
      'tools/call',
      // The SDK v2 handler context stays named `extra` here: `ctx` is already
      // the per-request DI child context built below.
      async (request, extra): Promise<CallToolResult> => {
        try {
          const found = this.computeVisibleTools(scopes).get(
            request.params.name,
          );
          // A retracted tool is treated exactly as an unknown name, so it
          // reuses the error shape callers already handle rather than
          // surfacing a resolver failure from deeper in the pipeline.
          if (
            !found ||
            findToolBindingKey(this.context, found.tool.ctor) === undefined
          ) {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              `Tool ${request.params.name} not found`,
            );
          }
          const t = found.tool;
          const input = (request.params.arguments ?? {}) as Record<
            string,
            unknown
          >;
          // A per-request child context isolates request-scoped bindings
          // (auth, transport headers, principals) from the shared app
          // context. Always created — dispatchTool binds principals into it,
          // and a shared-context write would leak across requests.
          const ctx = this.requestContextFor(extra, server, mount);

          const result = await this.dispatchTool(t, input, ctx);
          // A `confirm:` tool asking for native confirmation (2026-07-28).
          // This is a protocol result, not tool output — returning it verbatim
          // is what lets a conformant host render the prompt.
          if (isInputRequiredResult(result)) return result as never;
          // Pre-shaped MCP content (escape hatch).
          if (
            result &&
            typeof result === 'object' &&
            'content' in (result as object)
          ) {
            return result as CallToolResult;
          }
          const text =
            typeof result === 'string'
              ? result
              : JSON.stringify(result, null, 2);
          // With an output schema set we additionally surface
          // structuredContent so MCP clients consume the typed payload.
          if (t.meta.output) {
            return {
              content: [{type: 'text' as const, text}],
              structuredContent: result as Record<string, unknown>,
            };
          }
          return {content: [{type: 'text' as const, text}]};
        } catch (error) {
          // Tool failures surface as `isError` results, not protocol errors
          // — the same contract the SDK's high-level handler implements. The
          // text is the same machine-actionable envelope REST emits (stable
          // `code`, `issues`, violated `schema`, `retryable`, `hint`), so an
          // agent self-corrects from either surface with one parser.
          const {statusCode: _statusCode, ...envelope} =
            buildErrorEnvelope(error);
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({error: envelope}),
              },
            ],
            isError: true,
          };
        }
      },
    );

    server.setRequestHandler('resources/list', async () => ({
      resources: this.computeVisibleResources(scopes).map(r => ({
        name: r.meta.name,
        uri: r.meta.uri,
        description: r.meta.description,
        mimeType: r.meta.mimeType,
        ...(r.meta.title !== undefined ? {title: r.meta.title} : {}),
        ...(r.meta.icons ? {icons: r.meta.icons} : {}),
        ...(r.meta.annotations ? {annotations: r.meta.annotations} : {}),
      })),
    }));

    // Always empty, and that is not a regression. `@resource`'s doc mentions
    // RFC 6570 templates, but nothing in this package ever expanded one: `@arg`
    // was removed, and the SDK's `registerResource(name, uri, ...)` treated a
    // templated string as a STATIC resource whose URI is the literal template.
    // Exact-URI matching in `resources/read` below therefore preserves the
    // previous behaviour byte for byte. The method is answered rather than left
    // unhandled because an unhandled method is a protocol error, and a client
    // probing templates during discovery should see "none", not a failure.
    server.setRequestHandler('resources/templates/list', async () => ({
      resourceTemplates: [],
    }));

    server.setRequestHandler('resources/read', async (request, extra) => {
      const uri = request.params.uri;
      const found = this.computeVisibleResources(scopes).find(
        r => r.meta.uri === uri,
      );
      // A resource whose binding was retracted is treated exactly as an unknown
      // URI, matching how `tools/call` handles a retracted tool.
      if (!found) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Resource ${uri} not found`,
        );
      }
      return this.dispatchResource(
        found,
        this.requestContextFor(extra, server, mount),
      );
    });

    server.setRequestHandler('prompts/list', async () => ({
      prompts: this.computeVisiblePrompts(scopes).map(p => ({
        name: p.meta.name,
        description: p.meta.description,
      })),
    }));

    server.setRequestHandler('prompts/get', async (request, extra) => {
      const name = request.params.name;
      const found = this.computeVisiblePrompts(scopes).find(
        p => p.meta.name === name,
      );
      if (!found) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Prompt ${name} not found`,
        );
      }
      // Registering through the low-level handler also drops the SDK's
      // high-level `registerPrompt` argument plumbing, which had no
      // zero-argument form and needed a cast to avoid breaking no-arg calls.
      // `@prompt` methods take no arguments, so there is nothing to validate.
      return this.dispatchPrompt(
        found,
        this.requestContextFor(extra, server, mount),
      );
    });

    this.registerEventsOn(target, scopes);
  }

  /**
   * MCP Events (webhook delivery, OpenAI's subset of the WG sketch):
   * `events/list`, `events/subscribe`, `events/unsubscribe`, and the
   * top-level `events` capability.
   *
   * The handlers ride inside `registerAllOn`, so stdio, sessions and the
   * per-request stateless factory share one path — and receive the same
   * `scopes`, which an authenticated transport passes as `[]` (never
   * `undefined`) for an anonymous caller, so a scoped event is hidden from it.
   * Nothing subscription-shaped lives on this instance: subscriptions and the
   * verification cache are in the app-level `SUBSCRIPTION_STORE`, because a
   * stateless server is gone before the first delivery.
   */
  private registerEventsOn(target: McpServer, scopes?: string[]): void {
    // Compile eagerly, as tools do: a schema that cannot describe itself (or
    // a non-object input/payload) fails here, not at a client's first list.
    visibleEvents(this.context, scopes);
    const server = target.server;
    // Advertised when the app declares any event (even one this caller cannot
    // see — a capability is not a list). Top level, as
    // OpenAI's guide places it, not under `extensions`: the SDK does not
    // parse its own outgoing capabilities, so the key survives — a test pins
    // that, since a stricter SDK would strip it with no error anywhere.
    if (servedEvents(this.context).length > 0) {
      server.registerCapabilities({events: {}} as ServerCapabilities);
    }
    // The 3-argument form is the SDK's API for non-spec methods. Params are
    // accepted as-is and validated here, so every refusal carries the
    // extension's own code and message rather than a generic schema error.
    const anyParams = {
      '~standard': {
        version: 1 as const,
        vendor: 'agentback',
        validate: (value: unknown) => ({value}),
      },
    };
    server.setRequestHandler('events/list', {params: anyParams}, async () => ({
      events: [...visibleEvents(this.context, scopes).values()].map(
        v => v.entry,
      ),
    }));
    server.setRequestHandler(
      'events/subscribe',
      {params: anyParams},
      async (params, extra) => {
        const wire = eventsWireFor(requestClientFor(extra));
        return this.wireError(wire, () =>
          this.subscribeEvent(params, extra, scopes, wire),
        );
      },
    );
    server.setRequestHandler(
      'events/unsubscribe',
      {params: anyParams},
      async (params, extra) =>
        this.wireError(eventsWireFor(requestClientFor(extra)), () =>
          this.unsubscribeEvent(params, extra, scopes),
        ),
    );
  }

  /**
   * Re-express an {@link McpEventError} as the JSON-RPC error it names, in
   * the request's wire profile. The profile is computed by the caller from
   * the request itself, before anything can throw, so an error raised before
   * a subscription exists still carries the right code.
   */
  private async wireError<T>(
    wire: EventsWire,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof McpEventError) {
        const e = toWireError(wire, err);
        throw new ProtocolError(e.code, e.message, e.data);
      }
      throw err;
    }
  }

  /**
   * The subscriber's canonical principal, or `-32012`. Webhook mode needs an
   * authenticated principal: the identity tuple is only unguessable with the
   * principal in it, and the per-principal cap only isolates tenants if the
   * principal is a person, not a client application.
   *
   * - **Transport auth** (`REQUEST_AUTH`): the framework principal at
   *   `extra.user` (set by `strategyAuth`), else the subject at `extra.sub`
   *   (set it in an OAuth `verifier`). Never `clientId`: under OAuth that is
   *   the client application every end user shares, so keying on it would
   *   pool every user's subscriptions under one identity.
   * - **No transport auth and no HTTP request** (stdio, in-process): the
   *   configured `localPrincipal`.
   * - **An unauthenticated HTTP request**: refused, even with a
   *   `localPrincipal` configured — that identity is for the local operator,
   *   not for anonymous network callers.
   */
  private async eventPrincipal(
    reqCtx: Context,
    extra: ToolRequestExtra,
  ): Promise<{user: UserProfile; principal: string}> {
    const authInfo = await reqCtx.get(MCPBindings.REQUEST_AUTH, {
      optional: true,
    });
    const user = await this.bindRequestPrincipals(reqCtx);
    let principal: unknown;
    if (authInfo) {
      const claims = (authInfo.extra ?? {}) as {
        user?: UserProfile;
        sub?: unknown;
      };
      principal = claims.user ? claims.user[securityId] : claims.sub;
      if (typeof principal !== 'string' || principal.length === 0) {
        this.warnOnce(
          'no-subject',
          'events/subscribe refused (-32012): the token carries no per-user ' +
            'principal. Set AuthInfo.extra.user (strategyAuth does) or ' +
            'AuthInfo.extra.sub in your OAuth verifier; clientId names the ' +
            'client application, which every user shares.',
        );
        throw new McpEventError(
          McpEventErrorCodes.Forbidden,
          'Forbidden: webhook subscriptions need a per-user principal',
        );
      }
    } else if (extra.http) {
      this.warnOnce(
        'anonymous',
        'events/subscribe refused (-32012): an unauthenticated HTTP caller. ' +
          'Configure installMcpHttp({auth} | {strategyAuth}); localPrincipal ' +
          'applies to stdio and in-process calls only.',
      );
      principal = undefined;
    } else {
      principal = user?.[securityId];
    }
    if (!user || typeof principal !== 'string' || principal.length === 0) {
      throw new McpEventError(
        McpEventErrorCodes.Forbidden,
        'Forbidden: webhook subscriptions require an authenticated principal',
      );
    }
    // A principal taken from `extra.sub` replaces the clientId-synthesized id,
    // so voters and `match` see the subject the subscription is keyed on.
    return {user: {...user, [securityId]: principal}, principal};
  }

  /** Log an operator hint once per application (the wire error is terse). */
  private warnOnce(kind: string, message: string): void {
    const root = rootContext(this.context);
    let seen = warnedEvents.get(root);
    if (!seen) warnedEvents.set(root, (seen = new Set()));
    if (seen.has(kind)) return;
    seen.add(kind);
    log.warn(message);
    notifyLogHooksAlways(log.warn, [message]);
  }

  /** The visible event `name`, or `-32011 {kind: 'event'}`. */
  private visibleEvent(name: string, scopes?: string[]): EventBinding {
    // A scope-hidden event answers exactly like an unknown one, as a hidden
    // tool does: its existence is not disclosed.
    const found = visibleEvents(this.context, scopes).get(name);
    if (!found) {
      throw new McpEventError(
        McpEventErrorCodes.NotFound,
        `Event ${name} not found`,
        {kind: 'event'},
      );
    }
    return found.event;
  }

  /**
   * `events/subscribe`: validate, authorize, verify the endpoint if needed,
   * then upsert by the identity tuple. Idempotent — a refresh re-grants the
   * TTL and may rotate the secret.
   */
  protected async subscribeEvent(
    raw: unknown,
    extra: ToolRequestExtra,
    scopes?: string[],
    wire: EventsWire = 'sketch',
  ): Promise<{
    id: string;
    refreshBefore: string | null;
    cursor: string | null;
    truncated: boolean;
    deliveryStatus?: Record<string, unknown>;
  }> {
    const reqCtx = this.requestContextFor(extra);
    const {user, principal} = await this.eventPrincipal(reqCtx, extra);
    const {params, mode} = parseSubscribeParams(raw);
    const event = this.visibleEvent(params.name, scopes);
    try {
      await this.authorizeMember(
        event.ctor,
        event.meta.methodName as string,
        user,
        reqCtx,
      );
    } catch (err) {
      // Only a denial is a Forbidden; a voter that failed (a database down)
      // is an internal error, not a verdict about this principal.
      if ((err as {code?: unknown}).code === ErrorCodes.FORBIDDEN) {
        throw new McpEventError(
          McpEventErrorCodes.Forbidden,
          `Forbidden: not authorized for event ${params.name}`,
        );
      }
      log.error(
        'events/subscribe %s: authorization failed: %s',
        params.name,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
    if (mode !== undefined && mode !== 'webhook') {
      throw new McpEventError(
        McpEventErrorCodes.Unsupported,
        `Delivery mode ${String(mode)} is not supported`,
        {feature: 'deliveryMode', value: mode},
      );
    }
    if (event.meta.input) {
      const parsed = standardParse(event.meta.input, params.arguments);
      if (!parsed.success) {
        const first = parsed.issues[0];
        const where = first?.path?.length ? first.path.join('.') : 'arguments';
        throw invalidParams(
          `Invalid arguments for event ${params.name}: ${where}: ${
            first?.message ?? 'invalid'
          }`,
        );
      }
    } else if (Object.keys(params.arguments).length > 0) {
      throw invalidParams(`Event ${params.name} takes no arguments`);
    }
    // The emitter discovers events from the app context. An event only a
    // per-session binder contributes is listed to that session but can never
    // be emitted, so a subscription to it would silently never fire.
    const emitterCtx = reqCtx.getOwnerContext(MCPBindings.EVENTS.key);
    if (
      emitterCtx &&
      !servedEvents(emitterCtx).some(
        e =>
          e.ctor === event.ctor && e.meta.methodName === event.meta.methodName,
      )
    ) {
      throw new McpEventError(
        McpEventErrorCodes.Unsupported,
        `Event ${params.name} cannot be emitted from the application context`,
        {feature: 'event', value: params.name},
      );
    }

    const delivery = await reqCtx.get(MCPBindings.EVENT_DELIVERY, {
      optional: true,
    });
    if (!delivery) {
      this.warnOnce(
        'no-delivery',
        'events/subscribe refused (-32014): no MCPBindings.EVENT_DELIVERY is ' +
          'bound. Call installMcpEvents(app) from @agentback/mcp-events.',
      );
      throw new McpEventError(
        McpEventErrorCodes.Unsupported,
        'Webhook delivery is not configured on this server',
        {feature: 'deliveryMode', value: 'webhook'},
      );
    }

    const store = await reqCtx.get(MCPBindings.SUBSCRIPTION_STORE);
    // Resolved here, so the call after `store.put` has no await before it.
    const emitter = await reqCtx.get(MCPBindings.EVENTS, {optional: true});
    const cfg = this.eventsConfig;
    const id = await subscriptionId(
      principal,
      params.url,
      params.name,
      params.arguments,
    );
    const assertUnderCap = async () => {
      if (
        !(await store.get(id)) &&
        (await store.countByPrincipal(principal)) >=
          cfg.maxSubscriptionsPerPrincipal
      ) {
        throw new McpEventError(
          McpEventErrorCodes.ResourceExhausted,
          'Subscription limit reached',
          {limit: 'subscriptions', max: cfg.maxSubscriptionsPerPrincipal},
        );
      }
    };
    // Checked before verifying (no pointless POST) and again right before the
    // write: the verification await reopens the window for concurrent calls.
    await assertUnderCap();

    // Anti-flooding: nothing is delivered to a URL whose owner has not shown
    // intent. Cached per (principal, url), so varying `arguments` cannot
    // multiply verification POSTs at a victim, and one principal's
    // verification never waives another's. Concurrent subscribes for the same
    // pair share ONE in-flight handshake. A configured trusted origin is the
    // sketch's allowlist path: consent was given out of band.
    if (!(await store.isVerified(principal, params.url))) {
      if (cfg.trustedCallbackOrigins.includes(new URL(params.url).origin)) {
        await store.markVerified(principal, params.url, cfg.verificationTtlMs);
      } else {
        const signal = await reqCtx.get(CoreBindings.ABORT_SIGNAL, {
          optional: true,
        });
        let pending = inflightVerifications.get(store);
        if (!pending) inflightVerifications.set(store, (pending = new Map()));
        const key = JSON.stringify([principal, params.url]);
        let handshake = pending.get(key);
        if (!handshake) {
          handshake = (async () => {
            await delivery.verify(
              {
                subscriptionId: id,
                principal,
                url: params.url,
                secret: params.secret,
              },
              {signal},
            );
            await store.markVerified(
              principal,
              params.url,
              cfg.verificationTtlMs,
            );
          })().finally(() => pending.delete(key));
          pending.set(key, handshake);
        }
        await handshake;
      }
    }

    const now = Date.now();
    let {expiresAt, refreshBefore} = grantTtl(params.ttlMs, cfg, now);
    // Never outlive the credential that authorized the subscription: past the
    // token's expiry the client must refresh with a live one.
    const authInfo = await reqCtx.get(MCPBindings.REQUEST_AUTH, {
      optional: true,
    });
    if (
      authInfo?.expiresAt &&
      (expiresAt === null || authInfo.expiresAt * 1000 < expiresAt)
    ) {
      expiresAt = Math.max(authInfo.expiresAt * 1000, now + 1);
      refreshBefore = new Date(expiresAt).toISOString();
    }
    // Check-then-write runs under a per-principal lock, so concurrent
    // subscribes cannot each pass the cap before any of them is stored. (A
    // shared store across processes must enforce the cap itself.)
    return withLock(store, principal, async () => {
      await assertUnderCap();
      const existing = await store.get(id);
      // Rotation: a refresh with a new secret keeps the old one signing beside
      // it for a grace window, so deliveries already in flight still verify.
      let previousSecret = existing?.previousSecret;
      if (existing && existing.secret !== params.secret) {
        previousSecret = {
          secret: existing.secret,
          until: now + cfg.secretRotationGraceMs,
        };
      }
      if (previousSecret && previousSecret.until <= now)
        previousSecret = undefined;
      const sub: EventSubscription = {
        id,
        principal,
        profile: toProfile(user),
        name: params.name,
        arguments: params.arguments,
        url: params.url,
        secret: params.secret,
        ...(previousSecret ? {previousSecret} : {}),
        expiresAt,
        createdAt: existing?.createdAt ?? now,
        refreshedAt: now,
        // Absent means `sketch`, so a sketch record is stored as before.
        ...(wire === 'sep' ? {wire} : {}),
      };
      await store.put(sub);
      // SEP-3415: a `terminated` message still owed to this id is for the
      // grant that ended. It must not reach the receiver now, where it would
      // end this one.
      emitter?.cancelTerminations?.(id);
      const result = {id, refreshBefore, cursor: null, truncated: false};
      // SEP-3415: a refresh reports delivery health. Only a store that
      // records outcomes can; without one the field is left out.
      if (wire !== 'sep' || !existing || !store.deliveryStatus) return result;
      // The grant is already stored. A status read that fails or hangs
      // must not turn it into an error, and holds this principal's lock
      // for STORE_IO_TIMEOUT_MS at most.
      try {
        const status = await settleWithin(
          store.deliveryStatus(id),
          STORE_IO_TIMEOUT_MS,
          'deliveryStatus',
        );
        return {...result, deliveryStatus: toWireDeliveryStatus(status)};
      } catch (err) {
        log.warn(
          'delivery status for %s left out: %s',
          id,
          (err as Error).message,
        );
        return result;
      }
    });
  }

  /**
   * `events/unsubscribe`: eager cleanup by the same identity tuple. The
   * derived `id` is never accepted as input — knowing it authorizes nothing.
   */
  protected async unsubscribeEvent(
    raw: unknown,
    extra: ToolRequestExtra,
    // Unused: a subscription outlives its event's visibility (a scope can be
    // narrowed after subscribing), and deleting one's own subscription needs
    // no visibility.
    _scopes?: string[],
  ): Promise<Record<string, never>> {
    const reqCtx = this.requestContextFor(extra);
    const {principal} = await this.eventPrincipal(reqCtx, extra);
    const params = parseUnsubscribeParams(raw);
    const store = await reqCtx.get(MCPBindings.SUBSCRIPTION_STORE);
    const id = await subscriptionId(
      principal,
      params.url,
      params.name,
      params.arguments,
    );
    if (!(await store.delete(id))) {
      throw new McpEventError(
        McpEventErrorCodes.NotFound,
        'Subscription not found',
        {kind: 'subscription'},
      );
    }
    return {};
  }

  /**
   * The visible resources for one caller. Same scope gate as tools:
   * `@authorize({scopes})` hides a resource on an authenticated transport;
   * roles/voter-gated resources stay visible and are denied at read time.
   */
  private computeVisibleResources(
    scopes?: string[],
  ): {ctor: Function; meta: ResourceMetadata}[] {
    return this.collectAllResources().filter(r => {
      const required = requiredScopesForMember(
        r.ctor,
        r.meta.methodName as string,
      );
      if (
        scopes &&
        required.length &&
        !required.every(s => scopes.includes(s))
      ) {
        log.debug(
          'skipping resource %s (requires scopes %j)',
          r.meta.name,
          required,
        );
        return false;
      }
      return true;
    });
  }

  /** The visible prompts for one caller. See {@link computeVisibleResources}. */
  private computeVisiblePrompts(
    scopes?: string[],
  ): {ctor: Function; meta: PromptMetadata}[] {
    return this.collectAllPrompts().filter(p => {
      const required = requiredScopesForMember(
        p.ctor,
        p.meta.methodName as string,
      );
      if (
        scopes &&
        required.length &&
        !required.every(s => scopes.includes(s))
      ) {
        log.debug(
          'skipping prompt %s (requires scopes %j)',
          p.meta.name,
          required,
        );
        return false;
      }
      return true;
    });
  }

  // NOTE: MCPServer deliberately does NOT implement `RefreshableSurface`.
  // Every list it serves is derived per request (see `registerAllOn`), so a
  // capability mounted at runtime is already visible and there is nothing to
  // refresh. A refresher here would also have been pointed at the wrong
  // object: under the default `protocol: 'both'` this.mcp is never connected
  // to a transport at all — `serveStdio` builds one server per connection.

  async start(): Promise<void> {
    // A request-state key the codec refuses is a startup error, not a 500 on
    // the first prompt.
    await this.stateCodec();
    // Duplicate names are a startup error. They are checked here and not in
    // `buildServer()`, which under stateless HTTP runs per request: a tool
    // mounted later that collides is served root-nearest-first and logged.
    this.assertUniqueToolNames();
    assertUniqueEventNames(this.context);
    // Conflicting or non-constant capability contributions are a startup
    // error too — before any client sees a half-merged surface.
    const capabilities = this.resolvedCapabilities();
    this.registerAllOn(this.mcp);
    // The constructor-built server (`sdkServer`, and stdio under 'legacy')
    // predates any contribution; register the merged set while that is still
    // legal — the SDK refuses it once connected.
    if (!this.mcp.isConnected()) {
      this.mcp.server.registerCapabilities(capabilities);
      // It is told about list changes only when it serves stdio under
      // 'legacy' (pushed below). Anywhere else, including an app connecting
      // `sdkServer` itself, the SDK's default `true` would be a false promise.
      const listChanged =
        this.config.transports.stdio !== false &&
        this.config.protocol !== 'both';
      this.mcp.server.registerCapabilities({
        tools: {listChanged},
        prompts: {listChanged},
        resources: {listChanged},
      });
    }

    if (this.config.transports.stdio !== false) {
      if (this.config.protocol === 'both') {
        // `serveStdio` owns the era decision: the opening exchange selects it
        // and ONE instance from the factory is pinned for the connection's
        // lifetime. Unlike HTTP there is no per-request construction here, so
        // the factory hands back a freshly built server per connection.
        this.stdioHandle = serveStdio(this.stdioFactory());
        log.debug('mcp stdio serving both protocol eras');
      } else {
        this.stdioTransport = new StdioServerTransport();
        // Advertised `listChanged: true` above; this is what honours it.
        this.pushTo(this.mcp);
        await this.mcp.connect(this.stdioTransport);
        log.debug('mcp stdio transport connected');
      }
    }
    this._listening = true;
  }

  async stop(): Promise<void> {
    if (this.stdioHandle) {
      await this.stdioHandle.close();
      this.stdioHandle = undefined;
    }
    if (this.stdioTransport) {
      await this.mcp.close();
      this.stdioTransport = undefined;
    }
    this.offPush?.();
    this.offPush = undefined;
    this.pushTargets.clear();
    this._listening = false;
  }
}

/**
 * Announce `notifications/{tools,prompts,resources}/list_changed` on a
 * connected server — what an {@link MCPServer.onListsChanged} listener sends
 * to each long-lived connection it owns. A send that fails (the connection
 * went away mid-announcement) is logged, never thrown.
 */
export function sendListsChanged(server: McpServer): void {
  if (!server.isConnected()) return;
  const sdk = server.server;
  for (const send of [
    () => sdk.sendToolListChanged(),
    () => sdk.sendPromptListChanged(),
    () => sdk.sendResourceListChanged(),
  ]) {
    send().catch(err => log.debug('list_changed not delivered: %s', err));
  }
}

/**
 * Build the per-request {@link ProgressFn} for a tool invocation: when the
 * caller requested progress (sent `_meta.progressToken`), relay
 * `notifications/progress` via `extra.sendNotification` with that token;
 * otherwise return the shared no-op so tool code never branches.
 */
export function progressFnFor(
  extra: Pick<ToolRequestExtra, 'mcpReq'>,
): ProgressFn {
  const progressToken = extra.mcpReq?._meta?.progressToken;
  if (progressToken === undefined) return noopProgress;
  return async p => {
    await extra.mcpReq.notify({
      method: 'notifications/progress',
      params: {progressToken, ...p},
    });
  };
}

/**
 * Re-express the SDK's request signal as one of ours. The SDK aborts it with
 * `notifications/cancelled`'s `reason` — a client-supplied string, or
 * undefined — so a tool could not rely on the documented `AbortError` shape.
 * The signal cannot tell a cancel from a dropped connection, so both read as
 * {@link AbortReasons.CANCELLED}. Mirrors `linkedAbortSignal` in
 * `@agentback/rest`, which `mcp` cannot import.
 */
function ourAbortSignal(source: AbortSignal): AbortSignal {
  if (source.aborted) {
    return AbortSignal.abort(abortError(AbortReasons.CANCELLED));
  }
  const controller = new AbortController();
  source.addEventListener(
    'abort',
    () => controller.abort(abortError(AbortReasons.CANCELLED)),
    {once: true},
  );
  return controller.signal;
}

/** Describe a non-object JSON Schema root for the inputSchema guardrail. */
function describeNonObjectRoot(schema: Record<string, unknown>): string {
  if ('anyOf' in schema) return 'a union (anyOf)';
  if ('oneOf' in schema) return 'a union (oneOf)';
  if ('allOf' in schema) return 'an intersection (allOf)';
  if (typeof schema.type === 'string') return `a non-object \`${schema.type}\``;
  return 'a non-object schema';
}

function issuesError(
  prefix: string,
  issues: readonly ParseIssue[],
  fallbackPath: string,
  options: {code: string; schema?: SchemaLike} = {code: 'invalid_input'},
): Error {
  const first = issues[0];
  const path = first?.path?.length ? first.path.join('.') : fallbackPath;
  const err = new Error(`${prefix}: ${path}: ${first?.message ?? 'invalid'}`);
  const e = err as Error & {
    issues: unknown;
    code: string;
    publicMessage: string;
    schema?: unknown;
  };
  e.issues = issues;
  e.code = options.code;
  e.publicMessage = err.message;
  if (options.schema) {
    // Best-effort: a schema that validates but cannot describe itself
    // degrades to omitting the fragment (issues still carry expected/received).
    try {
      e.schema = schemaToOpenApiSchema(options.schema);
    } catch {
      // ignore
    }
  }
  return err;
}

// Re-export for downstream code that needs to look up Zod types.
export type {ZodType};
