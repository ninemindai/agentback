// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  createClient,
  type Client,
  type RouteCallOptions,
  type RouteHandle,
  type RouteOutput,
  type RouteSchemas,
} from '@agentback/client';
import type {Client as McpSdkClient} from '@modelcontextprotocol/client';
import type {Application} from '@agentback/core';
import type {FetchHost, RestServer} from '@agentback/rest';
import {createRestAppClient} from '@agentback/testlab';
const REST_SERVER_KEY = 'servers.RestServer';
const MCP_SERVER_KEY = 'servers.MCPServer';

export interface TestAppOptions {
  /**
   * Binding overrides applied AFTER the application constructor runs —
   * rebinding by key wins. Values are bound with `.to(value)`; classes
   * (detected via `class` syntax) with `.toClass(Ctor)`.
   */
  overrides?: Record<string, unknown>;
  /**
   * Per-binding-key configuration merged over whatever the app configured
   * (`app.configure(key).to(...)`). e.g. `{'servers.RestServer': {basePath: '/api'}}`.
   */
  config?: Record<string, Record<string, unknown>>;
  /**
   * Scopes for the in-memory MCP session — exercises `@authorize`/scope
   * filtered tool visibility exactly like an authenticated HTTP session.
   */
  mcpScopes?: string[];
  /**
   * Which MCP protocol era the in-memory client speaks. Default `'legacy'`
   * (a 2025 `initialize`); `'modern'` negotiates the 2026-07-28 revision.
   */
  mcpEra?: 'legacy' | 'modern';
  /**
   * Answer the server's elicitations (`elicit.ask`, `confirm:` prompts). When
   * set, the client declares the `elicitation` capability and the SDK client
   * completes each round automatically — on the 2026 era by retrying with
   * the answers, on a 2025 session by answering `elicitation/create`. This is
   * the only way an in-process test sees a tool re-run with its answers,
   * since `callTool` refuses elicitation.
   */
  mcpElicit?: (request: {
    message: string;
    requestedSchema: Record<string, unknown>;
  }) =>
    | {action: 'accept'; content: Record<string, ElicitValue>}
    | {action: 'decline' | 'cancel'}
    | Promise<
        | {action: 'accept'; content: Record<string, ElicitValue>}
        | {action: 'decline' | 'cancel'}
      >;
  /**
   * Answer URL-mode elicitation (`elicit.url`) on the in-memory MCP client.
   * What the client declares follows the options given: `mcpElicit` alone
   * declares `elicitation: {form: {}}`, this alone declares `{url: {}}`
   * (a url-only client), and both declare both.
   */
  mcpElicitUrl?: (request: {
    message: string;
    url: string;
    /** Present on a 2025-era session, where the revision requires it. */
    elicitationId?: string;
  }) =>
    | {action: 'accept' | 'decline' | 'cancel'}
    | Promise<{action: 'accept' | 'decline' | 'cancel'}>;
}

/** A value an elicitation form field can hold. */
export type ElicitValue = string | number | boolean | string[];

/** Supertest instance type without importing supertest types directly. */
type SupertestClient = ReturnType<typeof createRestAppClient>;

export interface TestApp<
  A extends Application = Application,
> extends AsyncDisposable {
  /** The application under test — use `app.getSync(...)` for DI assertions. */
  readonly app: A;
  /** Base URL of the (ephemeral-port) REST server. Throws if none is bound. */
  readonly url: string;
  /** A `@agentback/client` Client pointed at the test server. */
  readonly client: Client;
  /** Raw supertest, for header/status-level assertions. */
  readonly http: SupertestClient;
  /**
   * In-process Web `Request`→`Response` via the app's runtime-neutral fetch
   * handler (the Workers/Bun/Deno surface) — no socket. A string/relative
   * `input` resolves against the booted app's `url`; a `Request` passes through.
   */
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  /**
   * In-memory MCP client (SDK `Client`), connected to a session built with
   * `mcpScopes`. Throws if the app has no MCP server bound.
   */
  readonly mcp: McpSdkClient;
  /** Execute a typed route handle against the test server. */
  call<S extends RouteSchemas>(
    handle: RouteHandle<S>,
    input?: Parameters<RouteHandle<S>['call']>[1],
    options?: RouteCallOptions,
  ): Promise<RouteOutput<S>>;
  /** Stop the app and close MCP transports. Idempotent. */
  stop(): Promise<void>;
}

function isClass(fn: unknown): fn is new () => unknown {
  return typeof fn === 'function' && /^class[\s{]/.test(fn.toString());
}

/** Merge config over whatever the app already configured for `key`. */
function mergeConfig(
  app: Application,
  key: string,
  patch: Record<string, unknown>,
) {
  let existing: Record<string, unknown> = {};
  try {
    existing = (app.getConfigSync(key) as Record<string, unknown>) ?? {};
  } catch {
    // No existing config (or it needs async resolution) — start fresh.
  }
  app.configure(key).to({...existing, ...patch});
}

/**
 * Boot an application for tests: apply binding overrides, force an
 * ephemeral REST port and a disabled MCP stdio transport, start, and hand
 * back typed REST + raw HTTP + in-memory MCP clients.
 *
 * ```ts
 * await using t = await createTestApp(MyApplication, {
 *   overrides: {[DB_KEY]: fakeDb},
 * });
 * const order = await t.call(getOrder, {path: {id: '42'}});
 * ```
 */
export async function createTestApp<A extends Application>(
  appOrFactory: A | (new () => A) | (() => A | Promise<A>),
  options: TestAppOptions = {},
): Promise<TestApp<A>> {
  // 1. Materialize the app.
  let app: A;
  if (typeof appOrFactory === 'function') {
    app = isClass(appOrFactory)
      ? new (appOrFactory as new () => A)()
      : await (appOrFactory as () => A | Promise<A>)();
  } else {
    app = appOrFactory;
  }

  // 2. Test-friendly server config: ephemeral port; never grab stdin.
  if (app.isBound(REST_SERVER_KEY)) {
    mergeConfig(app, REST_SERVER_KEY, {
      host: '127.0.0.1',
      port: 0,
      ...(options.config?.[REST_SERVER_KEY] ?? {}),
    });
  }
  if (app.isBound(MCP_SERVER_KEY)) {
    const userCfg = options.config?.[MCP_SERVER_KEY] ?? {};
    mergeConfig(app, MCP_SERVER_KEY, {
      ...userCfg,
      transports: {
        ...(userCfg.transports as object | undefined),
        stdio: false,
      },
    });
  }
  for (const [key, cfg] of Object.entries(options.config ?? {})) {
    if (key === REST_SERVER_KEY || key === MCP_SERVER_KEY) continue;
    mergeConfig(app, key, cfg);
  }

  // 3. Overrides — after the constructor, so rebinding wins.
  for (const [key, value] of Object.entries(options.overrides ?? {})) {
    if (isClass(value)) {
      app.bind(key).toClass(value as new () => object);
    } else {
      app.bind(key).to(value);
    }
  }

  await app.start();

  // 4. REST side.
  let restServer: RestServer | undefined;
  if (app.isBound(REST_SERVER_KEY)) {
    restServer = await app.get<RestServer>(REST_SERVER_KEY);
  }
  const url = restServer?.url;
  const client = url ? createClient({baseURL: url}) : undefined;
  const http = restServer ? createRestAppClient({restServer}) : undefined;

  // 5. MCP side — lazy so apps without @agentback/mcp installed never
  // load it. Type-only imports above carry no runtime dependency.
  let mcpClient: McpSdkClient | undefined;
  let mcpCleanup: (() => Promise<void>) | undefined;
  const initMcp = async (): Promise<McpSdkClient> => {
    if (mcpClient) return mcpClient;
    if (!app.isBound(MCP_SERVER_KEY)) {
      throw new Error(
        `createTestApp: no MCP server bound at '${MCP_SERVER_KEY}' — ` +
          `add MCPComponent to the application to use t.mcp.`,
      );
    }
    // v2 collapses the v1 `client/index.js` + `inMemory.js` entry points into
    // one package barrel, so this is a single dynamic import.
    const {InMemoryTransport, Client: SdkClient} =
      await import('@modelcontextprotocol/client');
    const mcpServer = (await app.get(MCP_SERVER_KEY)) as {
      serveTransport(
        transport: unknown,
        opts?: {scopes?: string[]},
      ): {close(): Promise<void>};
    };
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    // Serves both eras; the client's opening exchange picks one.
    const session = mcpServer.serveTransport(serverTransport, {
      scopes: options.mcpScopes,
    });
    const sdk = new SdkClient(
      {name: 'testing-client', version: '0.0.0'},
      {
        ...(options.mcpEra === 'modern'
          ? {versionNegotiation: {mode: 'auto' as const}}
          : {}),
        ...(options.mcpElicit || options.mcpElicitUrl
          ? {
              capabilities: {
                elicitation: {
                  ...(options.mcpElicit ? {form: {}} : {}),
                  ...(options.mcpElicitUrl ? {url: {}} : {}),
                },
              },
            }
          : {}),
      },
    );
    if (options.mcpElicit || options.mcpElicitUrl) {
      const {mcpElicit, mcpElicitUrl} = options;
      // One handler for both modes, as a real client has: it dispatches on
      // `params.mode`.
      sdk.setRequestHandler('elicitation/create', async request => {
        const params = request.params as {
          mode?: string;
          message: string;
          url?: string;
          elicitationId?: string;
          requestedSchema?: Record<string, unknown>;
        };
        if (params.mode === 'url') {
          if (!mcpElicitUrl) {
            throw new Error(
              'createTestApp: the server sent a URL elicitation but ' +
                'mcpElicitUrl is not set',
            );
          }
          return mcpElicitUrl({
            message: params.message,
            url: params.url ?? '',
            ...(params.elicitationId !== undefined
              ? {elicitationId: params.elicitationId}
              : {}),
          });
        }
        if (!mcpElicit) {
          throw new Error(
            'createTestApp: the server sent a form elicitation but ' +
              'mcpElicit is not set',
          );
        }
        return mcpElicit({
          message: params.message,
          requestedSchema: params.requestedSchema ?? {},
        });
      });
    }
    await sdk.connect(clientTransport);
    mcpClient = sdk;
    mcpCleanup = async () => {
      await sdk.close();
      await session.close();
    };
    return sdk;
  };
  // Eagerly connect when an MCP server is present so `t.mcp` is sync.
  if (app.isBound(MCP_SERVER_KEY)) await initMcp();

  // In-process Web fetch surface — lazily grab the RestServer's runtime-neutral
  // fetch host on first call.
  let fetchHost: FetchHost | undefined;
  const fetchVia = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    if (!restServer || !url) {
      throw new Error('createTestApp: no REST server is bound.');
    }
    if (!fetchHost) fetchHost = restServer.fetchHandler();
    const request =
      input instanceof Request ? input : new Request(new URL(input, url), init);
    return fetchHost.fetch(request);
  };

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (mcpCleanup) await mcpCleanup();
    await app.stop();
  };

  return {
    app,
    get url(): string {
      if (!url) throw new Error('createTestApp: no REST server is bound.');
      return url;
    },
    get client(): Client {
      if (!client) throw new Error('createTestApp: no REST server is bound.');
      return client;
    },
    get http(): SupertestClient {
      if (!http) throw new Error('createTestApp: no REST server is bound.');
      return http;
    },
    fetch: fetchVia,
    get mcp(): McpSdkClient {
      if (!mcpClient) {
        throw new Error(
          `createTestApp: no MCP server bound at '${MCP_SERVER_KEY}'.`,
        );
      }
      return mcpClient;
    },
    call(handle, input, callOptions) {
      if (!client) throw new Error('createTestApp: no REST server is bound.');
      return handle.call(
        client,
        input as Parameters<typeof handle.call>[1],
        callOptions,
      );
    },
    stop,
    [Symbol.asyncDispose]: stop,
  };
}
