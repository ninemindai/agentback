// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

// hello-console — one app, one unified developer console composing the
// context explorer, the REST/OpenAPI (Swagger) explorer, and the MCP inspector
// behind a single shell at /console.
//
//   GET  /console/                 (the unified console UI)
//   GET  /context-explorer/api/*   (context panel API)
//   GET  /explorer/                (API panel, embedded as an iframe)
//   GET  /mcp-inspector/api/*      (MCP panel API)
//   POST /mcp/                     (Streamable HTTP MCP transport)
//   GET  /consent                  (the page the `share_calendar` tool links to)
//   POST /consent/grant            (the page's button)

import {z} from 'zod';
import {inject, isMain} from '@agentback/core';
import {AgentError, api, get, post} from '@agentback/openapi';
import {RestApplication, fileResponse} from '@agentback/rest';
import {
  MCPBindings,
  MCPComponent,
  MCPServer,
  mcpServer,
  prompt,
  resource,
  tool,
  type Elicitor,
} from '@agentback/mcp';
import {installConsole} from '@agentback/console';

// ---- REST controller ----

const Greeting = z.object({greeting: z.string()});
const HelloPath = z.object({name: z.string().min(1).max(64)});
const EchoIn = z.object({text: z.string().min(1).max(280)});
const EchoOut = z.object({echoed: z.string(), at: z.string()});

@api({basePath: '/greet'})
class GreetingController {
  @get('/hello/{name}', {path: HelloPath, response: Greeting})
  async hello(input: {
    path: z.infer<typeof HelloPath>;
  }): Promise<z.infer<typeof Greeting>> {
    return {greeting: `Hello, ${input.path.name}!`};
  }

  @post('/echo', {body: EchoIn, response: EchoOut})
  async echo(input: {
    body: z.infer<typeof EchoIn>;
  }): Promise<z.infer<typeof EchoOut>> {
    return {echoed: input.body.text, at: new Date().toISOString()};
  }
}

// ---- A consent page, for the tool that asks by URL ----

// Demo state: one "user", kept in memory. The point here is only that the
// grant happens on a page the server owns, outside the model's sight.
//
// A real consent page does three things this one does not:
//   - it signs the user in, and stores the grant for that user;
//   - it ties the grant to one request, with a single-use value the tool
//     puts in the URL and checks after `elicit.url` resolves (the tool
//     runs again after the accept, so it stores that value and reuses it:
//     a new one on each run is not the one the user opened);
//   - it protects the POST against cross-site requests.
// What this one does keep: opening the link changes nothing. A GET is sent
// by link previews and prefetchers, so the grant needs the button's POST.
let calendarGranted = false;
// Where the consent page lives. Set once the server is listening.
let publicUrl = 'http://127.0.0.1:3000';

const Consent = z.object({granted: z.boolean(), next: z.string()});

const CONSENT_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>hello-console: calendar access</title>
<body style="font: 16px system-ui; max-width: 32rem; margin: 3rem auto">
<h1>Calendar access</h1>
<p>hello-console asks to read your calendar.</p>
<button id="grant">Allow</button> <button id="revoke">Remove access</button>
<p id="out" role="status"></p>
<script>
  for (const id of ['grant', 'revoke']) {
    document.getElementById(id).onclick = async () => {
      const res = await fetch('/consent/' + id, {method: 'POST'});
      document.getElementById('out').textContent = (await res.json()).next;
    };
  }
</script>
</body>`;

@api({basePath: '/consent'})
class ConsentController {
  @get('/')
  async page() {
    return fileResponse(Buffer.from(CONSENT_PAGE), {
      contentType: 'text/html; charset=utf-8',
    });
  }

  @post('/grant', {response: Consent})
  async grant(): Promise<z.infer<typeof Consent>> {
    calendarGranted = true;
    return {granted: true, next: 'Go back to the console and press Answer.'};
  }

  @post('/revoke', {response: Consent})
  async revoke(): Promise<z.infer<typeof Consent>> {
    calendarGranted = false;
    return {granted: false, next: 'Run share_calendar again to be asked.'};
  }
}

// ---- MCP tools ----

const McpEchoInput = z.object({text: z.string().min(1).max(280)});
const McpAddInput = z.object({a: z.number().int(), b: z.number().int()});

@mcpServer()
class EchoTools {
  @tool('echo', {
    description: 'Echoes back the text you send.',
    input: McpEchoInput,
  })
  async echo(input: z.infer<typeof McpEchoInput>) {
    return {echoed: input.text, at: new Date().toISOString()};
  }

  @tool('add', {description: 'Adds two integers.', input: McpAddInput})
  async add(input: z.infer<typeof McpAddInput>) {
    return {sum: input.a + input.b};
  }

  // Asks the user to open a URL (`elicit.url`). The order matters:
  //   1. look the outcome up first — an earlier call may have finished it;
  //   2. ask only when it is missing;
  //   3. look it up again — "Accept" means the user agreed to open the link,
  //      not that they finished what the page asks;
  //   4. if it is still missing, fail with a retryable error.
  // The link goes to the user's client, never into the tool result, so the
  // model does not see it.
  @tool('share_calendar', {
    title: 'Share calendar',
    description: 'Shares the calendar after the user grants access on a page.',
  })
  async shareCalendar(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    if (!calendarGranted) {
      await elicit.url('consent', {
        message: 'Open this page to let hello-console read your calendar.',
        url: `${publicUrl}/consent`,
      });
      if (!calendarGranted) {
        throw new AgentError(
          'Access is not granted yet. Open the page, then run the tool again.',
          {code: 'consent_pending', status: 409, retryable: true},
        );
      }
    }
    return {shared: true, events: ['09:00 stand-up', '13:00 design review']};
  }

  @resource('hello://motd', {
    name: 'motd',
    description: 'Message of the day.',
    mimeType: 'text/plain',
  })
  motd() {
    return 'Hello from the hello-console MCP server.';
  }

  @prompt('welcome', {description: 'A short welcome prompt.'})
  welcome() {
    return 'Welcome! Browse the bindings, the API, and the MCP tools.';
  }
}

// ---- Bootstrap ----

/**
 * Build and start the app. Shared by the CLI entry (below) and the Vercel
 * serverless handler (`api/index.ts`).
 *
 * `listen: false` makes `app.start()` mount every route but bind no TCP port —
 * the serverless platform owns the listener and drives the returned app's
 * `expressApp` directly. Default `true` is the normal long-running server.
 */
export async function buildApp(opts: {listen?: boolean} = {}) {
  const app = new RestApplication({rest: {listen: opts.listen ?? true}});

  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({
    name: 'hello-console',
    version: '0.0.0',
    transports: {stdio: false},
  });
  app.restController(GreetingController);
  app.restController(ConsentController);
  app.service(EchoTools);
  // Ensure the MCP server is instantiated/bound before the console installs
  // the MCP panel feature (which resolves it from DI).
  await app.get<MCPServer>('servers.MCPServer');

  // One call mounts the whole console: the context, API, and MCP panels behind
  // a shared shell at /console. This is a public showcase with no secrets, so
  // we allow unauthenticated access; gate with `auth` in any real deployment —
  // the console aggregates DI internals and outbound MCP connections.
  await installConsole(app, {
    title: 'hello-console',
    unsafeAllowUnauthenticated: true,
  });

  await app.start();
  const url = (await app.restServer).url;
  // A wildcard bind address is not an address a browser can open, and
  // `elicit.url` allows plain http on loopback only.
  if (url) publicUrl = url.replace(/\/\/(0\.0\.0\.0|\[::\])/, '//127.0.0.1');
  return app;
}

async function main() {
  const app = await buildApp();
  const server = await app.restServer;
  console.log(`hello-console listening at ${server.url}`);
  console.log(`  Console:  ${server.url}/console/`);
  console.log(`  (panels: Context · API · MCP — switch via the sidebar)`);
}

if (isMain(import.meta)) {
  try {
    await main();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}
