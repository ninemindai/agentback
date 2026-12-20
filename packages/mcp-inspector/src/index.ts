// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {existsSync} from 'node:fs';
import {
  Client,
  InMemoryTransport,
  isInputRequiredResult,
} from '@modelcontextprotocol/client';
import {fileURLToPath} from 'node:url';
import express from 'express';
import {z} from 'zod';
import {api, get, post, schemaToOpenApiSchema} from '@agentback/openapi';
import {
  BindingScope,
  inject,
  injectable,
  type Installed,
  unbindOwned,
} from '@agentback/core';
import {
  MCPBindings,
  toolAsksUser,
  toolEntryMeta,
  type MCPServer,
  type SimulatedRequest,
} from '@agentback/mcp';
import {BindingKey} from '@agentback/core';
import {AgentError, ErrorCodes} from '@agentback/openapi';
import {
  installMcpConnect,
  type McpConnectOptions,
} from '@agentback/mcp-connect';
import {THEME_CSS, THEME_FONTS_HREF} from '@agentback/console-theme';
import type {RestApplication, RestServer} from '@agentback/rest';
import {AssetSource, fromDisk, installGate} from '@agentback/rest';
import {composeTeardown} from '@agentback/common';

const API_BASE = '/mcp-inspector/api';
const DEFAULT_CONNECT_PATH = '/mcp-connect';

export interface InspectorOptions {
  /** URL path where the inspector UI is mounted. Default `/mcp-inspector`. */
  path?: string;
  /** Page title. Default `MCP Inspector`. */
  title?: string;
  /**
   * Enable **remote-connect mode**: a target switcher + "add remote server"
   * panel that connects to external MCP servers (none/bearer/OAuth) and proxies
   * their tools, via `@agentback/mcp-connect`. `true` mounts mcp-connect at
   * its default `/mcp-connect`; pass {@link McpConnectOptions} to customize the
   * path or reuse an existing registry. Omit to keep the inspector local-only.
   */
  connect?: boolean | McpConnectOptions;
  /**
   * Override the static asset source. Defaults to reading from the package's
   * bundled `client/` directory on disk (`fromDisk`). Pass a custom
   * {@link AssetSource} to serve from a CDN or edge KV store.
   */
  assets?: AssetSource;
}

/** Where the UI finds the mcp-connect API + OAuth callback (null = disabled). */
interface ConnectShellConfig {
  base: string;
  callbackPath: string;
}

const DEFAULTS = {
  path: '/mcp-inspector',
  title: 'MCP Inspector',
};

// ---- Client profiles --------------------------------------------------------

/**
 * A host to preview presentation as: calls and reads made "as" a profile see
 * its simulated `REQUEST_CLIENT` / `REQUEST_MOUNT` / `REQUEST_META`, so form
 * selection, a widget `domain` function and capability checks show what that
 * host would get — without deploying. Presentation only: identity and
 * authorization are unchanged, and no round trip opens.
 */
export interface InspectorClientProfile extends SimulatedRequest {
  /** Shown in the inspector's "Call as" picker. */
  label: string;
}

/**
 * Bind a `Record<id, InspectorClientProfile>` here to replace the built-in
 * profiles (`{}` hides the picker).
 */
export const INSPECTOR_CLIENT_PROFILES = BindingKey.create<
  Record<string, InspectorClientProfile>
>('mcpInspector.clientProfiles');

/**
 * Representative host profiles. The declared capabilities follow each host's
 * published docs (OpenAI's MCP extensions spec; MCP Apps); the `clientInfo`
 * names and the mount `host` hints are illustrative — match them to what your
 * `domain` function or `installMcpHttp({host})` mounts key on, or bind
 * {@link INSPECTOR_CLIENT_PROFILES} with your own.
 */
export const DEFAULT_CLIENT_PROFILES: Record<string, InspectorClientProfile> = {
  chatgpt: {
    label: 'ChatGPT',
    client: {
      era: 'modern',
      capabilities: {
        elicitation: {form: {}},
        extensions: {
          'openai/elicitation': {form: {}},
          'io.modelcontextprotocol/ui': {},
        },
      },
      info: {name: 'chatgpt', version: '0'},
      canRoundTrip: false,
    },
    mount: {host: 'chatgpt'},
  },
  claude: {
    label: 'Claude',
    client: {
      era: 'modern',
      capabilities: {
        elicitation: {form: {}},
        extensions: {'io.modelcontextprotocol/ui': {}},
      },
      info: {name: 'claude-ai', version: '0'},
      canRoundTrip: false,
    },
    mount: {host: 'claude'},
  },
};

// ---- Schemas ----------------------------------------------------------------

const NamePath = z.object({name: z.string()});

// Tool input is dynamic (validated per-tool by the tool's own Zod schema inside
// callTool); accept any JSON object here.
const CallBody = z.record(z.string(), z.unknown());

/**
 * The answers to a tool's questions, sent back with the call's arguments and
 * the opaque `requestState` the previous round returned.
 */
const AnswerBody = z.object({
  arguments: z.record(z.string(), z.unknown()).default({}),
  requestState: z.string().optional(),
  inputResponses: z.record(
    z.string(),
    z.object({
      action: z.enum(['accept', 'decline', 'cancel']),
      content: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

/** `?as=<profile id>` — call or read as a {@link InspectorClientProfile}. */
const AsQuery = z.object({as: z.string().optional()});

// Permissive manifest schema: tool input/output schemas are arbitrary JSON
// Schema objects, so they are left untyped.
const Manifest = z
  .object({
    server: z.object({
      name: z.string(),
      version: z.string(),
      title: z.string().optional(),
      icons: z.array(z.record(z.string(), z.unknown())).optional(),
      capabilities: z.record(z.string(), z.unknown()).optional(),
    }),
    tools: z.array(
      z.object({
        name: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
        inputSchema: z.any().optional(),
        outputSchema: z.any().optional(),
        annotations: z.record(z.string(), z.unknown()).optional(),
        icons: z.array(z.record(z.string(), z.unknown())).optional(),
        _meta: z.record(z.string(), z.unknown()).optional(),
      }),
    ),
    resources: z.array(
      z.object({
        name: z.string(),
        uri: z.string(),
        description: z.string().optional(),
        mimeType: z.string().optional(),
        title: z.string().optional(),
        icons: z.array(z.record(z.string(), z.unknown())).optional(),
        /** Static `_meta` placed on each content item `resources/read` returns. */
        contentMeta: z.record(z.string(), z.unknown()).optional(),
      }),
    ),
    prompts: z.array(
      z.object({name: z.string(), description: z.string().optional()}),
    ),
    /** Client profiles a call or read can be made "as". */
    profiles: z.array(z.object({id: z.string(), label: z.string()})).optional(),
    /**
     * Tool names a runtime-mounted duplicate collides with. Only the served
     * member appears in `tools`; absent when there are none.
     */
    conflicts: z
      .array(
        z.object({
          name: z.string(),
          served: z.string(),
          ignored: z.array(z.string()),
        }),
      )
      .optional(),
  })
  .loose();

// ---- Controller (dogfooded REST API over the MCP server) --------------------

/**
 * JSON API the inspector UI consumes, built with the framework's own
 * `@api`/`@get`/`@post` decorators and registered via `app.restController(...)`.
 * Injects the in-process MCP server — no MCP transport is involved.
 */
// Stateless, read-only: request state arrives via method params, never the
// constructor, so one shared instance is safe and avoids a per-request alloc.
@injectable({scope: BindingScope.SINGLETON})
@api({basePath: API_BASE})
export class McpInspectorController {
  constructor(
    @inject(MCPBindings.SERVER) private readonly mcp: MCPServer,
    @inject(INSPECTOR_CLIENT_PROFILES, {optional: true})
    private readonly profiles: Record<
      string,
      InspectorClientProfile
    > = DEFAULT_CLIENT_PROFILES,
  ) {}

  /** The simulation for `?as=`, or a 400 naming the known profiles. */
  private simulateAs(as?: string): SimulatedRequest | undefined {
    if (as === undefined || as === '') return undefined;
    const p = Object.hasOwn(this.profiles, as) ? this.profiles[as] : undefined;
    if (!p) {
      throw Object.assign(
        new Error(
          `Unknown client profile '${as}'. Known: ${Object.keys(this.profiles).join(', ') || 'none'}`,
        ),
        {statusCode: 400},
      );
    }
    const {label: _label, ...simulate} = p;
    return simulate;
  }

  @get('/manifest', {response: Manifest})
  async manifest(): Promise<z.infer<typeof Manifest>> {
    const tools = this.mcp.servedTools().map(t => ({
      name: t.meta.name,
      title: t.meta.title,
      description: t.meta.description,
      ...(t.meta.input
        ? {inputSchema: schemaToOpenApiSchema(t.meta.input)}
        : {}),
      ...(t.meta.output
        ? {outputSchema: schemaToOpenApiSchema(t.meta.output)}
        : {}),
      ...(t.meta.annotations ? {annotations: {...t.meta.annotations}} : {}),
      ...(t.meta.icons ? {icons: t.meta.icons.map(i => ({...i}))} : {}),
      ...(toolEntryMeta(t.meta) ? {_meta: toolEntryMeta(t.meta)} : {}),
    }));
    const resources = this.mcp.listResources().map(r => ({
      name: r.meta.name,
      uri: r.meta.uri,
      description: r.meta.description,
      mimeType: r.meta.mimeType,
      ...(r.meta.title !== undefined ? {title: r.meta.title} : {}),
      ...(r.meta.icons ? {icons: r.meta.icons.map(i => ({...i}))} : {}),
      ...(r.meta.meta ? {contentMeta: r.meta.meta} : {}),
    }));
    const conflicts = this.mcp.toolConflicts();
    const capabilities = this.mcp.advertisedCapabilities();
    const prompts = this.mcp.listPrompts().map(p => ({
      name: p.meta.name,
      description: p.meta.description,
    }));
    return {
      server: {
        name: this.mcp.config.name,
        version: this.mcp.config.version,
        ...(this.mcp.config.title !== undefined
          ? {title: this.mcp.config.title}
          : {}),
        ...(this.mcp.config.icons
          ? {icons: this.mcp.config.icons.map(i => ({...i}))}
          : {}),
        ...(Object.keys(capabilities).length ? {capabilities} : {}),
      },
      tools,
      resources,
      prompts,
      ...(conflicts.length ? {conflicts} : {}),
      ...(Object.keys(this.profiles).length
        ? {
            profiles: Object.entries(this.profiles).map(([id, p]) => ({
              id,
              label: p.label,
            })),
          }
        : {}),
    };
  }

  @post('/tools/{name}/call', {
    path: NamePath,
    body: CallBody,
    query: AsQuery,
    response: z.any(),
  })
  async call(input: {
    path: z.infer<typeof NamePath>;
    body: z.infer<typeof CallBody>;
    query: z.infer<typeof AsQuery>;
  }): Promise<unknown> {
    // A tool that asks the user goes through a real MCP client: an
    // in-process call has nobody to ask.
    if (this.asks(input.path.name)) {
      if (input.query.as) {
        throw Object.assign(
          new Error(
            `'${input.path.name}' asks the user, so it runs through a real ` +
              `MCP client and cannot be called as a client profile — call ` +
              `it without ?as=`,
          ),
          {statusCode: 400},
        );
      }
      return this.invoke(() =>
        this.askingCall({name: input.path.name, arguments: input.body}),
      );
    }
    const simulate = this.simulateAs(input.query.as);
    return this.invoke(() =>
      this.mcp.callTool(
        input.path.name,
        input.body,
        simulate ? {simulate} : undefined,
      ),
    );
  }

  /**
   * Continue a call that asked the user: the arguments again, the answers,
   * and the previous round's `requestState`. Answers another question the
   * same way until the tool returns.
   */
  @post('/tools/{name}/answer', {
    path: NamePath,
    body: AnswerBody,
    response: z.any(),
  })
  async answer(input: {
    path: z.infer<typeof NamePath>;
    body: z.infer<typeof AnswerBody>;
  }): Promise<unknown> {
    return this.invoke(() =>
      this.askingCall({
        name: input.path.name,
        arguments: input.body.arguments,
        inputResponses: input.body.inputResponses,
        ...(input.body.requestState !== undefined
          ? {requestState: input.body.requestState}
          : {}),
      }),
    );
  }

  /**
   * True when `name` is a served tool that can ask the user: one that injects
   * the elicitor, or a `confirm:` tool (which a 2026 client is asked natively
   * instead of being handed a confirmation token).
   */
  private asks(name: string): boolean {
    const t = this.mcp.servedTools().find(x => x.meta.name === name);
    return t !== undefined && (toolAsksUser(t) || Boolean(t.meta.confirm));
  }

  /**
   * Run one round of an asking tool through an in-memory 2026-era MCP client
   * in manual multi-round-trip mode. A question comes back as
   * `{inputRequired: {questions, requestState}}` for the page to render; the
   * page answers through {@link answer}. The tool sees a real client that
   * declared `elicitation`, so `elicit.ask` and `confirm:` behave as they do
   * for a conformant host — only the human is the page.
   */
  private async askingCall(params: Record<string, unknown>): Promise<unknown> {
    if ((this.mcp.config as {protocol?: string}).protocol === 'legacy') {
      // A 2025 server asks with a server→client request mid-call, which a
      // page cannot answer inside one HTTP request.
      throw new AgentError(
        `The MCP Inspector answers questions only on the 2026 protocol; ` +
          `this server is configured with protocol: 'legacy'. Call ` +
          `'${String(params.name)}' through an MCP client instead.`,
        {code: 'elicitation_unavailable', status: 422, retryable: false},
      );
    }
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    let served: {close(): Promise<void>};
    try {
      served = this.mcp.serveTransport(serverSide);
    } catch (err) {
      await clientSide.close().catch(() => {});
      throw err;
    }
    const client = new Client(
      {name: 'mcp-inspector', version: '0.0.0'},
      {
        versionNegotiation: {mode: 'auto'},
        // Both modes: without `url` a tool's `elicit.url` is refused before
        // anything reaches the page.
        capabilities: {elicitation: {form: {}, url: {}}},
        inputRequired: {autoFulfill: false},
      },
    );
    try {
      await client.connect(clientSide);
      const result = await client.callTool(params as never, {
        allowInputRequired: true,
      });
      if (isInputRequiredResult(result)) {
        const questions: Record<
          string,
          {
            message?: string;
            requestedSchema?: unknown;
            mode?: 'url';
            url?: string;
          }
        > = {};
        for (const [key, req] of Object.entries(result.inputRequests ?? {})) {
          const p = (req as {params?: Record<string, unknown>}).params ?? {};
          questions[key] =
            p.mode === 'url'
              ? {
                  message: p.message as string | undefined,
                  mode: 'url',
                  url: typeof p.url === 'string' ? p.url : undefined,
                }
              : {
                  message: p.message as string | undefined,
                  requestedSchema: p.requestedSchema,
                };
        }
        return {
          inputRequired: {
            questions,
            ...(result.requestState !== undefined
              ? {requestState: result.requestState}
              : {}),
          },
        };
      }
      return unwrapToolResult(result);
    } finally {
      await client.close().catch(() => {});
      await served.close().catch(() => {});
    }
  }

  @post('/resources/{name}/read', {
    path: NamePath,
    query: AsQuery,
    response: z.any(),
  })
  async read(input: {
    path: z.infer<typeof NamePath>;
    query: z.infer<typeof AsQuery>;
  }): Promise<unknown> {
    const simulate = this.simulateAs(input.query.as);
    return this.invoke(() =>
      this.mcp.readResource(input.path.name, simulate ? {simulate} : {}),
    );
  }

  @post('/prompts/{name}/get', {path: NamePath, response: z.any()})
  async getPrompt(input: {path: z.infer<typeof NamePath>}): Promise<unknown> {
    return this.invoke(() => this.mcp.getPrompt(input.path.name));
  }

  /**
   * Run an MCP operation; on failure rethrow as a 400 carrying any Zod issues
   * as `details`, which `RestServer.sendError` serializes as
   * `{error: {statusCode: 400, message, details}}`.
   */
  private async invoke<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      // An AgentError already carries its status and code (a declined
      // question is a 409, not a validation failure); keep them.
      if (err instanceof AgentError) throw err;
      const e = err as Error & {statusCode?: number; details?: unknown};
      e.statusCode = 400;
      const issues = (err as {issues?: unknown}).issues;
      if (issues) e.details = issues;
      throw e;
    }
  }
}

/** HTTP status for an MCP error envelope's `code`, which carries none. */
const STATUS_FOR_CODE: Record<string, number> = {
  [ErrorCodes.UNAUTHORIZED]: 401,
  [ErrorCodes.PAYMENT_REQUIRED]: 402,
  [ErrorCodes.FORBIDDEN]: 403,
  [ErrorCodes.NOT_FOUND]: 404,
  [ErrorCodes.CONFLICT]: 409,
  [ErrorCodes.ELICITATION_DECLINED]: 409,
  [ErrorCodes.ELICITATION_UNAVAILABLE]: 422,
  [ErrorCodes.ELICITATION_UNSUPPORTED]: 422,
  [ErrorCodes.RATE_LIMITED]: 429,
  [ErrorCodes.INTERNAL_ERROR]: 500,
  [ErrorCodes.SERVICE_UNAVAILABLE]: 503,
};

/**
 * The tool's value from a `tools/call` result, the shape the in-process path
 * returns: `structuredContent`, else the parsed single text item. An error
 * result throws with its message, so the page shows it like any failure.
 */
function unwrapToolResult(result: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}): unknown {
  const items = (result.content ?? []) as {type?: string; text?: string}[];
  const text =
    items.length === 1 && items[0].type === 'text' ? items[0].text : undefined;
  if (result.isError) {
    // The tool's error envelope, rethrown with its own status and code.
    let env: {error?: {message?: string; code?: string; statusCode?: number}} =
      {};
    try {
      env = JSON.parse(text ?? '{}');
    } catch {
      // Plain text error.
    }
    throw new AgentError(env.error?.message ?? text ?? 'The tool failed.', {
      ...(env.error?.code ? {code: env.error.code} : {}),
      // The MCP envelope omits the HTTP status; recover it from the code.
      status: env.error?.code ? (STATUS_FOR_CODE[env.error.code] ?? 400) : 400,
    });
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (text !== undefined) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return result.content;
}

// ---- Install / mount --------------------------------------------------------

/**
 * Register {@link McpInspectorController} and mount the React inspector UI on a
 * RestApplication. The controller resolves the MCP server from DI
 * (`MCPBindings.SERVER`), so it must be bound (e.g. via `MCPComponent`). Call
 * BEFORE `app.start()`.
 */
export async function installInspector(
  app: RestApplication,
  options: InspectorOptions = {},
): Promise<Installed> {
  const opts = {...DEFAULTS, ...options};
  const api = await installInspectorApi(app, {connect: options.connect});
  const server: RestServer = await app.restServer;
  const td = composeTeardown();
  td.push(() => api.uninstall());
  try {
    const mounted = mountInspector(server, opts, api.connect);
    td.push(() => mounted.uninstall());
  } catch (err) {
    // A failed install cleans up its partial footprint before rethrowing
    // (revertible-installs.md) — a missing client bundle must not leave the
    // API controller (and any nested mcp-connect mount) behind.
    await td.run().catch(() => {});
    throw err;
  }
  return {uninstall: () => td.run()};
}

/**
 * Server half of {@link installInspector}: registers {@link
 * McpInspectorController} and, when `connect` is set, mounts mcp-connect — but
 * mounts **no** UI shell. Used by the unified console's MCP feature (which
 * supplies its own shell). Returns the remote-connect shell config (or null).
 */
export interface InstalledInspectorApi extends Installed {
  connect: ConnectShellConfig | null;
}

export async function installInspectorApi(
  app: RestApplication,
  options: {connect?: boolean | McpConnectOptions} = {},
): Promise<InstalledInspectorApi> {
  if (!app.isBound(MCPBindings.SERVER)) {
    throw new Error(
      '@agentback/mcp-inspector: no MCP server bound at ' +
        `'${MCPBindings.SERVER.key}'. Add MCPComponent and configure the ` +
        'MCP server before installing the inspector.',
    );
  }
  const controllerBinding = app.restController(McpInspectorController);
  const unbindController = async () => unbindOwned(app, controllerBinding);
  if (!options.connect) return {connect: null, uninstall: unbindController};
  const copts: McpConnectOptions =
    options.connect === true ? {} : options.connect;
  let connectInstalled;
  try {
    connectInstalled = await installMcpConnect(app, copts);
  } catch (err) {
    await unbindController().catch(() => {});
    throw err;
  }
  const cpath = copts.path ?? DEFAULT_CONNECT_PATH;
  return {
    connect: {base: cpath + '/api', callbackPath: cpath + '/oauth/callback'},
    uninstall: async () => {
      // Reverse of install order: retract the nested mcp-connect mount first,
      // then the controller.
      await connectInstalled.uninstall();
      await unbindController();
    },
  };
}

/**
 * Server-side contribution for `@agentback/console`: registers the
 * inspector API (and, by default, remote-connect) and advertises the panel's
 * `apiBase` + `connect` config. Paired with the `./console` client page.
 */
export function mcpConsoleFeature(
  options: {connect?: boolean | McpConnectOptions} = {},
) {
  const connectOpt = options.connect ?? true; // remote-connect on by default
  const copts: McpConnectOptions =
    connectOpt === true || connectOpt === false ? {} : connectOpt;
  const cpath = copts.path ?? DEFAULT_CONNECT_PATH;
  const connect: ConnectShellConfig | null = connectOpt
    ? {base: `${cpath}/api`, callbackPath: `${cpath}/oauth/callback`}
    : null;
  return {
    id: 'mcp',
    apiBase: API_BASE,
    css: INSPECTOR_CSS,
    ...(connect ? {extra: {connect}} : {}),
    install(app: RestApplication): Promise<InstalledInspectorApi> {
      return installInspectorApi(app, {connect: connectOpt});
    },
  };
}

/**
 * Lower-level form: mount the static UI on a RestServer whose context already
 * has {@link McpInspectorController} registered. Pass `connect` to point the UI
 * at an mcp-connect mount you wired up yourself.
 */
export function mountInspector(
  server: RestServer,
  options: InspectorOptions = {},
  connect: ConnectShellConfig | null = null,
): Installed {
  const opts = {...DEFAULTS, ...options};
  const app = server.expressApp;
  const clientDir = fileURLToPath(new URL('./client/', import.meta.url));

  if (!existsSync(clientDir + 'main.js')) {
    throw new Error(
      '@agentback/mcp-inspector: client bundle not found at ' +
        clientDir +
        'main.js. Run `pnpm build` (or `pnpm -F @agentback/mcp-inspector build:client`) first.',
    );
  }

  // Express cannot unmount a layer; the three layers share one gate (see
  // revertible-installs.md, option 1).
  const td = composeTeardown();
  const g = installGate();
  td.push(() => g.off());
  app.use(
    opts.path + '/assets',
    g.wrap(express.static(clientDir, {index: false})),
  );

  const html = indexHtml(opts, connect);

  // Server-rendered shell at both <path> and <path>/. No user data is
  // interpolated except the (escaped) title; the React tree renders client-side.
  app.get([opts.path, opts.path + '/'], g.gate, (_req, res) => {
    res.type('html').send(html);
  });

  // Neutral fetch path (Bun/Deno/Fastify hosts via fetchHandler()).
  const serveAsset = options.assets ?? fromDisk(clientDir);
  const htmlResponse = async () =>
    new Response(html, {headers: {'content-type': 'text/html; charset=utf-8'}});
  td.push(server.addFetchHandler('GET', opts.path, htmlResponse));
  td.push(server.addFetchHandler('GET', opts.path + '/', htmlResponse));
  td.push(
    server.addFetchPrefix(opts.path + '/assets', suffix => serveAsset(suffix)),
  );
  return {uninstall: () => td.run()};
}

// ---- Static shell -----------------------------------------------------------

function indexHtml(
  opts: {path: string; title: string},
  connect: ConnectShellConfig | null,
): string {
  const cfg = JSON.stringify({
    apiBase: API_BASE,
    title: opts.title,
    connect,
  }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(opts.title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="${THEME_FONTS_HREF.replace(/&/g, '&amp;')}">
  <style>${THEME_CSS}${INSPECTOR_CSS}</style>
</head>
<body>
  <div id="root"></div>
  <script>window.__MCP_INSPECTOR__=${cfg}</script>
  <script type="module" src="${escapeAttr(opts.path)}/assets/main.js"></script>
</body>
</html>`;
}

// Tokens, reset, body/paper-grain, @keyframes rise, button.btn/.ghost and base
// .badge/.empty live in @agentback/console-theme (THEME_CSS), injected
// before this block. Only mcp-inspector-specific rules remain here.
const INSPECTOR_CSS = `
header { padding:.85rem 1.5rem; border-bottom:1px solid var(--line-2); display:flex; align-items:baseline; gap:1rem; flex-wrap:wrap; position:sticky; top:0; z-index:30; background:rgba(243,239,228,.86); backdrop-filter:blur(8px) saturate(1.1); }
header h1 { font-family:var(--serif); font-weight:600; font-size:1.5rem; letter-spacing:-.01em; margin:0; }
header .server { color:var(--muted); font-size:.8rem; font-family:var(--mono); }
header .filter { margin-left:auto; padding:.42rem .65rem; border:1px solid var(--line-2); border-radius:5px; background:var(--card); color:var(--ink); font:inherit; min-width:180px; }
header .filter:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(154,51,36,.12); }
main { padding:1.75rem; max-width:1040px; }
section { margin-bottom:2.25rem; }
section > h2 { font-family:var(--serif); font-weight:500; font-size:1.25rem; letter-spacing:0; color:var(--ink); margin:0 0 .9rem; text-transform:none; }
.section-head { display:flex; align-items:center; gap:.5rem; cursor:pointer; user-select:none; padding-bottom:.4rem; border-bottom:1px solid var(--line); }
.section-head .fold { font-size:.75rem; width:.9em; color:var(--accent); }
.section-head > button.ghost { margin-left:auto; }
.fold { color:var(--accent); }
.card { border:1px solid var(--line-2); border-radius:6px; padding:1.1rem 1.2rem; margin-bottom:1rem; background:var(--card); box-shadow:0 1px 0 rgba(34,29,22,.03), 0 12px 28px -22px rgba(34,29,22,.4); animation:rise .4s cubic-bezier(.2,.7,.3,1) both; }
section .card:nth-child(2){animation-delay:.04s}section .card:nth-child(3){animation-delay:.08s}section .card:nth-child(4){animation-delay:.12s}section .card:nth-child(5){animation-delay:.16s}section .card:nth-child(n+6){animation-delay:.2s}
.card h3 { margin:0 0 .35rem; font-family:var(--mono); font-weight:500; font-size:14px; display:flex; align-items:center; gap:.5rem; color:var(--accent); }
.card-head { cursor:pointer; user-select:none; }
.card-head .head-desc { font-family:var(--sans); font-weight:400; color:var(--muted); font-size:13px; margin-left:.25rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.card .desc { color:var(--muted); margin:0 0 .85rem; font-size:13px; max-width:62ch; }
.field { display:grid; grid-template-columns:150px 1fr; gap:.4rem .85rem; align-items:start; margin-bottom:.6rem; }
.field > label { font-family:var(--mono); font-size:13px; padding-top:.45rem; color:var(--ink); }
.field .req { color:var(--accent); }
.field .hint { color:var(--faint); font-size:11px; margin-top:.25rem; font-family:var(--mono); }
.field .ferr { color:var(--err); font-size:12px; margin-top:.25rem; }
.field input[type=text], .field input[type=number], .field select, .field textarea { width:100%; padding:.45rem .55rem; font-family:var(--mono); font-size:13px; border:1px solid var(--line-2); border-radius:4px; background:var(--paper); color:var(--ink); }
.field input:focus, .field select:focus, .field textarea:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(154,51,36,.12); }
.field textarea { min-height:64px; resize:vertical; }
.banner { color:var(--err); font-size:12px; margin:.5rem 0; font-family:var(--mono); }
.question { border:1px solid var(--line-2); border-radius:5px; background:var(--card); padding:.6rem .75rem; margin:.5rem 0; }
.question-set { border:0; padding:0; margin:.5rem 0; }
.question-set legend { font-weight:600; padding:0; margin-bottom:.25rem; }
.collapse { margin-top:.7rem; }
.collapse summary { cursor:pointer; color:var(--muted); font-size:12px; font-family:var(--mono); }
pre.json { background:var(--paper); border:1px solid var(--line-2); padding:.8rem; border-radius:5px; white-space:pre-wrap; word-break:break-word; font-size:12px; font-family:var(--mono); margin:.6rem 0 0; }
pre.json.err { border-color:var(--err); background:#f7ece6; }
.meta { color:var(--faint); font-size:11px; margin-top:.4rem; font-family:var(--mono); }
.meta .ok { color:var(--ok); font-weight:500; }
.meta .bad { color:var(--err); font-weight:500; }
.history { position:fixed; top:0; right:0; width:380px; max-width:92vw; height:100vh; background:var(--card); border-left:1px solid var(--line-2); box-shadow:-18px 0 40px -24px rgba(34,29,22,.5); padding:1.1rem 1.3rem; overflow:auto; z-index:70; }
.history h2 { font-family:var(--serif); font-weight:600; margin:0 0 .9rem; font-size:1.3rem; }
.history .close { position:absolute; top:.9rem; right:1.1rem; }
.hentry { border:1px solid var(--line); border-radius:5px; padding:.55rem .65rem; margin-bottom:.5rem; background:var(--paper); }
.hentry .top { display:flex; gap:.5rem; align-items:center; font-family:var(--mono); font-size:12px; }
.hentry .name { word-break:break-all; }
.hentry .top .ok { color:var(--ok); font-weight:500; }
.hentry .top .bad { color:var(--err); font-weight:500; }
.hentry time { color:var(--faint); margin-left:auto; font-size:11px; }
.connectbar { display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; position:relative; }
.connect-target { display:flex; align-items:center; gap:.4rem; }
.connect-target .ct-label { font-family:var(--mono); font-size:11px; color:var(--faint); text-transform:uppercase; letter-spacing:.06em; }
.connect-target select { padding:.34rem .5rem; border:1px solid var(--line-2); border-radius:5px; background:var(--card); color:var(--ink); font:inherit; font-size:13px; max-width:240px; }
.connect-target select:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(154,51,36,.12); }
.ct-check { display:flex; align-items:center; gap:.4rem; font-family:var(--mono); font-size:12px; color:var(--muted); padding-top:.45rem; }
.ct-check input { width:auto; }
.add-panel { position:absolute; top:calc(100% + .55rem); left:0; z-index:40; width:min(420px,90vw); background:var(--card); border:1px solid var(--line-2); border-radius:7px; padding:1.05rem 1.15rem; box-shadow:0 18px 44px -22px rgba(34,29,22,.55); animation:rise .25s cubic-bezier(.2,.7,.3,1) both; }
.add-panel .field { grid-template-columns:84px 1fr; margin-bottom:.7rem; }
.add-panel .field > label { padding-top:.5rem; font-size:12px; }
.add-panel .btn { margin-top:.3rem; }
`;

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    c =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c]!,
  );
}

function escapeAttr(s: string): string {
  return s.replace(/["&]/g, c => ({'"': '&quot;', '&': '&amp;'})[c]!);
}
