// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import supertest from 'supertest';
import {z} from 'zod';
import {RestApplication} from '@agentback/rest';
import {inject} from '@agentback/core';
import {
  appResource,
  MCPBindings,
  MCPComponent,
  MCPServer,
  mcpServer,
  prompt,
  resource,
  tool,
  toolFragment,
  type Elicitor,
} from '@agentback/mcp';
import {
  INSPECTOR_CLIENT_PROFILES,
  installInspector,
  type InspectorClientProfile,
} from '../../index.js';

const EchoInput = z.object({text: z.string().min(1)});
const AddInput = z.object({a: z.number().int(), b: z.number().int()});
const AddOutput = z.object({sum: z.number().int()});

@mcpServer()
class EchoTools {
  @tool('echo', {description: 'echo back', input: EchoInput})
  echo(input: z.infer<typeof EchoInput>) {
    return {echoed: input.text};
  }

  @tool('add', {input: AddInput, output: AddOutput})
  add(input: z.infer<typeof AddInput>): z.infer<typeof AddOutput> {
    return {sum: input.a + input.b};
  }

  @resource('demo://greeting', {
    name: 'greeting',
    description: 'a greeting',
    mimeType: 'text/plain',
  })
  greeting() {
    return 'hello from resource';
  }

  @prompt('welcome', {description: 'a welcome prompt'})
  welcome() {
    return 'Welcome!';
  }
}

@mcpServer()
class HostTools {
  @tool('library', {
    annotations: {readOnlyHint: true},
    icons: [{src: 'https://example.com/i.svg'}],
    ui: {resourceUri: 'ui://lib'},
    extend: [toolFragment({meta: {'acme/ui': {entry: 'global'}}})],
  })
  library() {
    return {};
  }

  @appResource('ui://lib', {title: 'Library', prefersBorder: true})
  lib() {
    return '<html></html>';
  }
}

describe('mcp-inspector', () => {
  let app: RestApplication;
  let client: ReturnType<typeof supertest>;

  beforeEach(async () => {
    app = new RestApplication({});
    app.configure('servers.RestServer').to({port: 0, host: '127.0.0.1'});
    app.component(MCPComponent);
    app.configure('servers.MCPServer').to({
      name: 'inspector-test',
      version: '0.0.0',
      transports: {stdio: false},
    });
    app.service(EchoTools);
    // Ensure the MCP server is instantiated/bound before installing.
    await app.get<MCPServer>('servers.MCPServer');
    await installInspector(app, {title: 'MCP Test'});
    await app.start();
    const server = await app.restServer;
    client = supertest(server.url);
  });

  afterEach(async () => app.stop());

  describe('UI surface', () => {
    it('serves the inspector HTML shell at /mcp-inspector and /mcp-inspector/', async () => {
      for (const path of ['/mcp-inspector', '/mcp-inspector/']) {
        const r = await client.get(path).expect(200);
        expect(r.headers['content-type']).toMatch(/text\/html/);
        expect(r.text).toMatch(/<title>MCP Test<\/title>/);
        expect(r.text).toMatch(/<div id="root">/);
        expect(r.text).toMatch(/\/mcp-inspector\/assets\/main\.js/);
      }
    });

    it('serves the esbuild client bundle', async () => {
      const r = await client.get('/mcp-inspector/assets/main.js').expect(200);
      expect(r.headers['content-type']).toMatch(
        /application\/javascript|text\/javascript/,
      );
    });
  });

  describe('manifest API', () => {
    it('returns server info + tool list', async () => {
      const r = await client.get('/mcp-inspector/api/manifest').expect(200);
      expect(r.body.server).toEqual({name: 'inspector-test', version: '0.0.0'});
      expect(r.body.tools.map((t: {name: string}) => t.name).sort()).toEqual([
        'add',
        'echo',
      ]);
    });

    it('emits a Zod-derived inputSchema per tool', async () => {
      const r = await client.get('/mcp-inspector/api/manifest').expect(200);
      const echo = r.body.tools.find((t: {name: string}) => t.name === 'echo');
      expect(echo.inputSchema).toMatchObject({
        type: 'object',
        properties: {text: {type: 'string', minLength: 1}},
        required: ['text'],
      });
    });

    it('emits outputSchema only for tools that declare one', async () => {
      const r = await client.get('/mcp-inspector/api/manifest').expect(200);
      const echo = r.body.tools.find((t: {name: string}) => t.name === 'echo');
      const add = r.body.tools.find((t: {name: string}) => t.name === 'add');
      expect(echo.outputSchema).toBeUndefined();
      expect(add.outputSchema).toMatchObject({
        type: 'object',
        properties: {sum: {type: 'integer'}},
        required: ['sum'],
      });
    });

    it('shows host metadata: annotations, icons, _meta, content _meta, capabilities', async () => {
      await app.stop();
      app = new RestApplication({});
      app.configure('servers.RestServer').to({port: 0, host: '127.0.0.1'});
      app.component(MCPComponent);
      app.configure('servers.MCPServer').to({
        name: 'host-test',
        version: '1.0.0',
        title: 'Host Test',
        transports: {stdio: false},
        capabilities: {extensions: {'acme/settings': {readTool: 'r'}}},
      });
      app.service(HostTools);
      await app.get<MCPServer>('servers.MCPServer');
      await installInspector(app);
      await app.start();
      const c = supertest((await app.restServer).url);
      const r = await c.get('/mcp-inspector/api/manifest').expect(200);
      expect(r.body.server).toEqual({
        name: 'host-test',
        version: '1.0.0',
        title: 'Host Test',
        capabilities: {extensions: {'acme/settings': {readTool: 'r'}}},
      });
      expect(r.body.tools[0]).toMatchObject({
        name: 'library',
        annotations: {readOnlyHint: true},
        icons: [{src: 'https://example.com/i.svg'}],
        _meta: {'acme/ui': {entry: 'global'}, ui: {resourceUri: 'ui://lib'}},
      });
      expect(r.body.resources[0]).toMatchObject({
        uri: 'ui://lib',
        title: 'Library',
        contentMeta: {ui: {prefersBorder: true}},
      });
    });

    it('lists only the served member of a runtime duplicate, and the conflict', async () => {
      @mcpServer()
      class LateEcho {
        @tool('echo')
        echo() {
          return 'late';
        }
      }
      // After start(): the moment a duplicate can still appear.
      app.service(LateEcho);
      const r = await client.get('/mcp-inspector/api/manifest').expect(200);
      expect(
        r.body.tools.filter((t: {name: string}) => t.name === 'echo'),
      ).toHaveLength(1);
      expect(r.body.conflicts).toEqual([
        {name: 'echo', served: 'EchoTools.echo', ignored: ['LateEcho.echo']},
      ]);
    });

    it('omits conflicts when there are none', async () => {
      const r = await client.get('/mcp-inspector/api/manifest').expect(200);
      expect(r.body).not.toHaveProperty('conflicts');
    });

    it('lists resources and prompts', async () => {
      const r = await client.get('/mcp-inspector/api/manifest').expect(200);
      expect(r.body.resources).toEqual([
        {
          name: 'greeting',
          uri: 'demo://greeting',
          description: 'a greeting',
          mimeType: 'text/plain',
        },
      ]);
      expect(r.body.prompts).toEqual([
        {name: 'welcome', description: 'a welcome prompt'},
      ]);
    });
  });

  describe('tool invocation API', () => {
    it('runs a tool and returns the raw result', async () => {
      const r = await client
        .post('/mcp-inspector/api/tools/echo/call')
        .send({text: 'hi'})
        .expect(200);
      expect(r.body).toEqual({echoed: 'hi'});
    });

    it('returns 400 with Zod issues on invalid input', async () => {
      const r = await client
        .post('/mcp-inspector/api/tools/echo/call')
        .send({text: ''})
        .expect(400);
      expect(r.body.error.statusCode).toBe(400);
      expect(r.body.error.message).toMatch(/Invalid input for tool echo: text/);
      expect(r.body.error.details[0]).toMatchObject({code: 'too_small'});
    });

    it('returns 400 on unknown tool', async () => {
      const r = await client
        .post('/mcp-inspector/api/tools/nope/call')
        .send({})
        .expect(400);
      expect(r.body.error.message).toMatch(/Unknown tool/);
    });

    it('routes multi-arg tools correctly', async () => {
      const r = await client
        .post('/mcp-inspector/api/tools/add/call')
        .send({a: 2, b: 40})
        .expect(200);
      expect(r.body).toEqual({sum: 42});
    });
  });

  describe('remote-connect mode', () => {
    it('omits connect config in the shell when not enabled', async () => {
      const r = await client.get('/mcp-inspector').expect(200);
      // The default app (beforeEach) did not pass `connect`.
      expect(r.text).toMatch(/"connect":null/);
    });
  });

  describe('remote-connect mode (enabled)', () => {
    let capp: RestApplication;
    let cclient: ReturnType<typeof supertest>;

    beforeEach(async () => {
      capp = new RestApplication({});
      capp.configure('servers.RestServer').to({port: 0, host: '127.0.0.1'});
      capp.component(MCPComponent);
      capp.configure('servers.MCPServer').to({
        name: 'inspector-connect',
        version: '0.0.0',
        transports: {stdio: false},
      });
      capp.service(EchoTools);
      await capp.get<MCPServer>('servers.MCPServer');
      await installInspector(capp, {connect: true});
      await capp.start();
      cclient = supertest((await capp.restServer).url);
    });
    afterEach(async () => capp.stop());

    it('injects connect base + callback path into the shell config', async () => {
      const r = await cclient.get('/mcp-inspector').expect(200);
      expect(r.text).toContain('"base":"/mcp-connect/api"');
      expect(r.text).toContain('"callbackPath":"/mcp-connect/oauth/callback"');
    });

    it('mounts the mcp-connect target API', async () => {
      const r = await cclient.get('/mcp-connect/api/targets').expect(200);
      expect(r.body).toEqual([]);
    });
  });

  describe('resource & prompt API', () => {
    it('reads a resource into the MCP contents shape', async () => {
      const r = await client
        .post('/mcp-inspector/api/resources/greeting/read')
        .expect(200);
      expect(r.body).toEqual({
        contents: [
          {
            uri: 'demo://greeting',
            mimeType: 'text/plain',
            text: 'hello from resource',
          },
        ],
      });
    });

    it('gets a prompt into the MCP messages shape', async () => {
      const r = await client
        .post('/mcp-inspector/api/prompts/welcome/get')
        .expect(200);
      expect(r.body).toEqual({
        messages: [{role: 'user', content: {type: 'text', text: 'Welcome!'}}],
      });
    });

    it('returns 400 on unknown resource and prompt', async () => {
      const res = await client
        .post('/mcp-inspector/api/resources/nope/read')
        .expect(400);
      expect(res.body.error.message).toMatch(/Unknown resource/);
      const pr = await client
        .post('/mcp-inspector/api/prompts/nope/get')
        .expect(400);
      expect(pr.body.error.message).toMatch(/Unknown prompt/);
    });
  });
});

@mcpServer()
class ProfileTools {
  @tool('whoami')
  whoami(
    @inject(MCPBindings.REQUEST_CLIENT, {optional: true})
    client?: {
      info?: {name?: string};
    },
  ) {
    return {client: client?.info?.name ?? null};
  }

  @appResource('ui://w', {
    domain: ({mount}) =>
      mount?.host === 'claude' ? 'abc.claudemcpcontent.com' : undefined,
  })
  w() {
    return '<html></html>';
  }
}

describe('mcp-inspector client profiles', () => {
  let app: RestApplication;
  let client: ReturnType<typeof supertest>;

  async function boot(profiles?: Record<string, InspectorClientProfile>) {
    app = new RestApplication({});
    app.configure('servers.RestServer').to({port: 0, host: '127.0.0.1'});
    app.component(MCPComponent);
    app.configure('servers.MCPServer').to({transports: {stdio: false}});
    app.service(ProfileTools);
    if (profiles) app.bind(INSPECTOR_CLIENT_PROFILES).to(profiles);
    await app.get<MCPServer>('servers.MCPServer');
    await installInspector(app);
    await app.start();
    client = supertest((await app.restServer).url);
  }

  afterEach(async () => app?.stop());

  it('lists the built-in profiles in the manifest', async () => {
    await boot();
    const r = await client.get('/mcp-inspector/api/manifest').expect(200);
    expect(r.body.profiles).toEqual([
      {id: 'chatgpt', label: 'ChatGPT'},
      {id: 'claude', label: 'Claude'},
    ]);
  });

  it('calls and reads as a profile', async () => {
    await boot();
    const plain = await client
      .post('/mcp-inspector/api/tools/whoami/call')
      .send({})
      .expect(200);
    expect(plain.body).toEqual({client: null});
    const asClaude = await client
      .post('/mcp-inspector/api/tools/whoami/call?as=claude')
      .send({})
      .expect(200);
    expect(asClaude.body).toEqual({client: 'claude-ai'});
    const read = await client
      .post('/mcp-inspector/api/resources/w/read?as=claude')
      .expect(200);
    expect(read.body.contents[0]._meta).toEqual({
      ui: {domain: 'abc.claudemcpcontent.com'},
    });
    const readChatgpt = await client
      .post('/mcp-inspector/api/resources/w/read?as=chatgpt')
      .expect(200);
    expect(readChatgpt.body.contents[0]._meta).toBeUndefined();
  });

  it('answers 400 for an unknown profile, and honours a bound replacement', async () => {
    await boot({
      mine: {
        label: 'Mine',
        client: {era: 'legacy', info: {name: 'mine'}, canRoundTrip: false},
      },
    });
    const r = await client
      .post('/mcp-inspector/api/tools/whoami/call?as=claude')
      .send({})
      .expect(400);
    expect(r.body.error.message).toMatch(
      /Unknown client profile 'claude'. Known: mine/,
    );
    const ok = await client
      .post('/mcp-inspector/api/tools/whoami/call?as=mine')
      .send({})
      .expect(200);
    expect(ok.body).toEqual({client: 'mine'});
  });
});

@mcpServer()
class AskingTools {
  @tool('greet', {input: z.object({greeting: z.string()})})
  async greet(
    input: {greeting: string},
    @inject(MCPBindings.ELICIT) elicit: Elicitor,
  ) {
    const {name} = await elicit.ask('who', {
      message: 'Your name?',
      standard: z.object({name: z.string().min(1)}),
    });
    const {age} = await elicit.ask('age', {
      message: 'Your age?',
      standard: z.object({age: z.number().int()}),
    });
    return {text: `${input.greeting}, ${name} (${age})`};
  }

  @tool('wipe', {confirm: true})
  wipe() {
    return {wiped: true};
  }

  @tool('consent')
  async consent(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    await elicit.url('grant', {
      message: 'Grant access',
      url: 'https://auth.example.com/consent?state=s1',
    });
    return {granted: true};
  }
}

describe('mcp-inspector answers elicitation', () => {
  let app: RestApplication;
  let client: ReturnType<typeof supertest>;

  beforeEach(async () => {
    app = new RestApplication({});
    app.configure('servers.RestServer').to({port: 0, host: '127.0.0.1'});
    app.component(MCPComponent);
    app.configure('servers.MCPServer').to({transports: {stdio: false}});
    app.service(AskingTools);
    await app.get<MCPServer>('servers.MCPServer');
    await installInspector(app);
    await app.start();
    client = supertest((await app.restServer).url);
  });

  afterEach(async () => app.stop());

  it('returns each question, then the result once every answer is in', async () => {
    const first = await client
      .post('/mcp-inspector/api/tools/greet/call')
      .send({greeting: 'Hi'})
      .expect(200);
    const q1 = first.body.inputRequired;
    expect(q1.questions.who.message).toBe('Your name?');
    expect(q1.questions.who.requestedSchema).toMatchObject({
      type: 'object',
      properties: {name: {type: 'string'}},
    });

    const second = await client
      .post('/mcp-inspector/api/tools/greet/answer')
      .send({
        arguments: {greeting: 'Hi'},
        requestState: q1.requestState,
        inputResponses: {who: {action: 'accept', content: {name: 'Ada'}}},
      })
      .expect(200);
    const q2 = second.body.inputRequired;
    expect(Object.keys(q2.questions)).toEqual(['age']);

    const done = await client
      .post('/mcp-inspector/api/tools/greet/answer')
      .send({
        arguments: {greeting: 'Hi'},
        requestState: q2.requestState,
        inputResponses: {age: {action: 'accept', content: {age: 36}}},
      })
      .expect(200);
    expect(done.body).toEqual({text: 'Hi, Ada (36)'});
  });

  it('returns a URL question with its link, and continues on accept', async () => {
    const first = await client
      .post('/mcp-inspector/api/tools/consent/call')
      .send({})
      .expect(200);
    const q = first.body.inputRequired;
    // The page needs the mode and the link; a URL question has no form.
    expect(q.questions.grant).toEqual({
      message: 'Grant access',
      mode: 'url',
      url: 'https://auth.example.com/consent?state=s1',
    });
    const done = await client
      .post('/mcp-inspector/api/tools/consent/answer')
      .send({
        arguments: {},
        requestState: q.requestState,
        inputResponses: {grant: {action: 'accept'}},
      })
      .expect(200);
    expect(done.body).toEqual({granted: true});
  });

  it('reports a declined question as an error', async () => {
    const first = await client
      .post('/mcp-inspector/api/tools/greet/call')
      .send({greeting: 'Hi'})
      .expect(200);
    const r = await client
      .post('/mcp-inspector/api/tools/greet/answer')
      .send({
        arguments: {greeting: 'Hi'},
        requestState: first.body.inputRequired.requestState,
        inputResponses: {who: {action: 'decline'}},
      })
      .expect(409);
    expect(r.body.error.code).toBe('elicitation_declined');
    expect(r.body.error.message).toMatch(/declined the 'who' question/);
  });

  it('asks a confirm: tool natively instead of returning a token', async () => {
    const first = await client
      .post('/mcp-inspector/api/tools/wipe/call')
      .send({})
      .expect(200);
    const q = first.body.inputRequired;
    const [key] = Object.keys(q.questions);
    expect(q.questions[key].requestedSchema).toMatchObject({
      properties: {confirm: {type: 'boolean'}},
    });
    const done = await client
      .post('/mcp-inspector/api/tools/wipe/answer')
      .send({
        arguments: {},
        requestState: q.requestState,
        inputResponses: {[key]: {action: 'accept', content: {confirm: true}}},
      })
      .expect(200);
    expect(done.body).toEqual({wiped: true});
  });

  it('refuses ?as= for a tool that asks', async () => {
    const r = await client
      .post('/mcp-inspector/api/tools/greet/call?as=claude')
      .send({greeting: 'Hi'})
      .expect(400);
    expect(r.body.error.message).toMatch(
      /cannot be called as a client profile/,
    );
  });
});

describe('mcp-inspector on a legacy-protocol server', () => {
  it('explains that it cannot answer questions there', async () => {
    const app = new RestApplication({});
    app.configure('servers.RestServer').to({port: 0, host: '127.0.0.1'});
    app.component(MCPComponent);
    app.configure('servers.MCPServer').to({
      protocol: 'legacy',
      transports: {stdio: false},
    });
    app.service(AskingTools);
    await app.get<MCPServer>('servers.MCPServer');
    await installInspector(app);
    await app.start();
    try {
      const r = await supertest((await app.restServer).url)
        .post('/mcp-inspector/api/tools/greet/call')
        .send({greeting: 'Hi'})
        .expect(422);
      expect(r.body.error.code).toBe('elicitation_unavailable');
      expect(r.body.error.message).toMatch(/protocol: 'legacy'/);
    } finally {
      await app.stop();
    }
  });
});
