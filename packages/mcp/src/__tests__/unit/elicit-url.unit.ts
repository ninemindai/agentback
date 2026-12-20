// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {Client, InMemoryTransport} from '@modelcontextprotocol/client';
import {afterEach, describe, expect, it} from 'vitest';
import {z} from 'zod';
import {inject} from '@agentback/context';
import {Application} from '@agentback/core';
import {AgentError} from '@agentback/openapi';
import {mcpServer, tool} from '../../decorators/index.js';
import {
  clientElicitModes,
  createElicitSession,
  type Elicitor,
} from '../../elicit.js';
import {MCPBindings} from '../../keys.js';
import {MCPComponent} from '../../mcp.component.js';
import {MCPServer} from '../../mcp.server.js';

// URL-mode elicitation: `elicit.url` (plans/008, Step 4).

const PAY_URL = 'https://pay.example.com/checkout/o1';
const Part = z.object({part: z.enum(['bolt', 'nut'])});

/** Orders the "payment provider" has seen paid. */
const paid = new Set<string>();
const runs: Record<string, number> = {};
const bump = (k: string) => (runs[k] = (runs[k] ?? 0) + 1);

@mcpServer()
class Checkout {
  /** The documented shape: check, ask, check again. */
  @tool('pay', {input: z.object({order: z.string()})})
  async pay(
    input: {order: string},
    @inject(MCPBindings.ELICIT) elicit: Elicitor,
  ) {
    bump('pay');
    if (!paid.has(input.order)) {
      await elicit.url('pay', {message: 'Pay for the order', url: PAY_URL});
      if (!paid.has(input.order)) {
        throw new AgentError('Payment not finished yet. Call again.', {
          code: 'payment_pending',
          status: 409,
          retryable: true,
        });
      }
    }
    return `order ${input.order} paid`;
  }

  @tool('consent')
  async consent(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    await elicit.url('consent', {message: 'Grant access', url: PAY_URL});
    return 'granted';
  }

  /** A URL question, then a form question in a later round. */
  @tool('url_then_form')
  async urlThenForm(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    bump('url_then_form');
    await elicit.url('consent', {message: 'Grant access', url: PAY_URL});
    const {part} = await elicit.ask('part', {
      message: 'Which part?',
      standard: Part,
    });
    return `granted ${part}`;
  }

  /** A form question, then a URL question in a later round. */
  @tool('form_then_url')
  async formThenUrl(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    const {part} = await elicit.ask('part', {
      message: 'Which part?',
      standard: Part,
    });
    await elicit.url('consent', {message: 'Grant access', url: PAY_URL});
    return `${part} granted`;
  }

  @tool('form_only')
  async formOnly(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    const {part} = await elicit.ask('part', {
      message: 'Which part?',
      standard: Part,
    });
    return part;
  }

  @tool('wipe', {confirm: true})
  wipe() {
    return 'wiped';
  }

  @tool('bad_url', {input: z.object({url: z.string()})})
  async badUrl(
    input: {url: string},
    @inject(MCPBindings.ELICIT) elicit: Elicitor,
  ) {
    await elicit.url('k', {message: 'm', url: input.url});
  }

  @tool('reserved_url')
  async reservedUrl(@inject(MCPBindings.ELICIT) elicit: Elicitor) {
    await elicit.url('confirm', {message: 'm', url: PAY_URL});
  }
}

const apps: Application[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();
  for (const k of Object.keys(runs)) delete runs[k];
  paid.clear();
});

async function boot() {
  const app = new Application();
  apps.push(app);
  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({
    name: 'elicit-url',
    version: '0.0.0',
    transports: {stdio: false},
  });
  app.service(Checkout);
  const server = await app.get<MCPServer>('servers.MCPServer');
  await server.start();
  return server;
}

type Action = 'accept' | 'decline' | 'cancel';
interface Seen {
  mode?: string;
  message: string;
  url?: string;
  elicitationId?: string;
}

/**
 * A real SDK client declaring exactly `elicitation`. One handler serves both
 * modes, dispatching on `params.mode`, as a real client does.
 */
async function connect(
  server: MCPServer,
  era: 'modern' | 'legacy',
  elicitation: {form?: object; url?: object} | undefined,
  onUrl: (seen: Seen) => Action = () => 'accept',
) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  server.serveTransport(st);
  const client = new Client(
    {name: 'c', version: '0.0.0'},
    {
      ...(era === 'modern'
        ? {versionNegotiation: {mode: 'auto' as const}}
        : {}),
      capabilities: elicitation ? {elicitation: elicitation as never} : {},
    },
  );
  const seen: Seen[] = [];
  if (elicitation) {
    client.setRequestHandler('elicitation/create', async req => {
      const p = req.params as Seen;
      seen.push({
        mode: p.mode,
        message: p.message,
        url: p.url,
        elicitationId: p.elicitationId,
      });
      if (p.mode === 'url') return {action: onUrl(p)} as never;
      return {action: 'accept', content: {part: 'bolt'}} as never;
    });
  }
  await client.connect(ct);
  expect(client.getProtocolEra()).toBe(era);
  return {client, seen};
}

const BOTH = {form: {}, url: {}};
const text = (r: {content?: unknown}) =>
  (r.content as {text: string}[])[0]?.text;
const error = (r: {content?: unknown; isError?: boolean}) => {
  expect(r.isError).toBe(true);
  return (
    JSON.parse(text(r)) as {
      error: {code: string; message: string; retryable?: boolean};
    }
  ).error;
};

describe('clientElicitModes', () => {
  it.each([
    [undefined, {form: false, url: false}],
    [{}, {form: true, url: false}],
    [{form: {}}, {form: true, url: false}],
    [{url: {}}, {form: false, url: true}],
    [
      {form: {}, url: {}},
      {form: true, url: true},
    ],
  ])('elicitation: %j → %j', (elicitation, modes) => {
    expect(
      clientElicitModes({
        capabilities: elicitation === undefined ? {} : {elicitation},
      }),
    ).toEqual(modes);
  });

  it('is false for no client at all', () => {
    expect(clientElicitModes(undefined)).toEqual({form: false, url: false});
  });
});

describe.each(['modern', 'legacy'] as const)(
  'elicit.url on the %s era',
  era => {
    it('sends a URL-mode request and resolves on accept', async () => {
      const server = await boot();
      const {client, seen} = await connect(server, era, BOTH);
      const r = await client.callTool({name: 'consent', arguments: {}});
      expect(text(r)).toBe('granted');
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        mode: 'url',
        message: 'Grant access',
        url: PAY_URL,
      });
      // The 2025 revision requires an id on a URL request; the SDK adds it.
      if (era === 'legacy')
        expect(seen[0]!.elicitationId).toEqual(expect.any(String));
    });

    it.each(['decline', 'cancel'] as const)(
      'a %s fails the call with elicitation_declined',
      async action => {
        const server = await boot();
        const {client} = await connect(server, era, BOTH, () => action);
        const r = await client.callTool({name: 'consent', arguments: {}});
        expect(error(r).code).toBe('elicitation_declined');
      },
    );

    it('a url-only client can be asked by URL', async () => {
      const server = await boot();
      const {client} = await connect(server, era, {url: {}});
      const r = await client.callTool({name: 'consent', arguments: {}});
      expect(text(r)).toBe('granted');
    });

    it.each([
      ['bare {}', {}],
      ['form only', {form: {}}],
    ])(
      'a client declaring %s gets elicitation_unavailable, naming the path',
      async (_name, elicitation) => {
        const server = await boot();
        const {client, seen} = await connect(server, era, elicitation);
        const e = error(
          await client.callTool({name: 'consent', arguments: {}}),
        );
        expect(e.code).toBe('elicitation_unavailable');
        expect(e.message).toContain("@tool('consent') elicit.url('consent')");
        expect(e.message).toContain('capabilities.elicitation.url');
        // The link is never offered to the model as a fallback.
        expect(e.message).not.toContain(PAY_URL);
        expect(seen).toHaveLength(0);
      },
    );

    it('a url-only client cannot be shown a form', async () => {
      const server = await boot();
      const {client, seen} = await connect(server, era, {url: {}});
      const e = error(
        await client.callTool({name: 'form_only', arguments: {}}),
      );
      expect(e.code).toBe('elicitation_unavailable');
      expect(e.message).toContain("@tool('form_only') elicit.ask('part')");
      expect(e.message).toContain('capabilities.elicitation.form');
      expect(seen).toHaveLength(0);
    });

    it('a url-only client gets the token dance from a confirm: tool', async () => {
      const server = await boot();
      const {client, seen} = await connect(server, era, {url: {}});
      const e = error(await client.callTool({name: 'wipe', arguments: {}}));
      expect(e.code).toBe('confirmation_required');
      expect(seen).toHaveLength(0);
    });

    it('remembers the accept across rounds: a later form does not re-ask it', async () => {
      const server = await boot();
      const {client, seen} = await connect(server, era, BOTH);
      const r = await client.callTool({name: 'url_then_form', arguments: {}});
      expect(text(r)).toBe('granted bolt');
      expect(seen.map(s => s.mode ?? 'form')).toEqual(['url', 'form']);
      expect(runs.url_then_form).toBe(3);
    });

    it('a form round, then a URL round', async () => {
      const server = await boot();
      const {client, seen} = await connect(server, era, BOTH);
      const r = await client.callTool({name: 'form_then_url', arguments: {}});
      expect(text(r)).toBe('bolt granted');
      expect(seen.map(s => s.mode ?? 'form')).toEqual(['form', 'url']);
    });

    it('accept is not completion: the tool re-checks, and a later call succeeds unasked', async () => {
      const server = await boot();
      const {client, seen} = await connect(server, era, BOTH);
      // The user accepts, but the payment page is still open.
      const first = error(
        await client.callTool({name: 'pay', arguments: {order: 'o1'}}),
      );
      expect(first).toMatchObject({code: 'payment_pending', retryable: true});
      expect(seen).toHaveLength(1);
      // The payment lands; the next call finds it and asks nobody.
      paid.add('o1');
      const second = await client.callTool({
        name: 'pay',
        arguments: {order: 'o1'},
      });
      expect(text(second)).toBe('order o1 paid');
      expect(seen).toHaveLength(1);
    });
  },
);

describe('elicit.url — guards', () => {
  it.each([
    ['javascript:alert(1)', 'must use https:'],
    ['http://pay.example.com/x', 'must use https:'],
    ['/checkout', 'must be an absolute URL'],
    ['', 'must be a string'],
  ])('refuses the URL %j', async (url, why) => {
    const server = await boot();
    await expect(server.callTool('bad_url', {url})).rejects.toThrow(
      `elicit.url('k'): url ${why} (got ${JSON.stringify(url)}). Pass an absolute https: URL`,
    );
  });

  it('refuses an empty message', async () => {
    await expect(
      createElicitSession({}, undefined).url('k', {message: '', url: PAY_URL}),
    ).rejects.toThrow(
      'elicit.url(\'k\'): message must be a non-empty string (got "")',
    );
  });

  it.each([
    'http://localhost:3000/pay',
    'http://127.0.0.1/pay',
    'http://[::1]:3000/pay',
    'http://app.localhost/pay',
  ])('allows http on loopback: %s', async url => {
    const server = await boot();
    // Past the URL check: the in-process caller simply cannot be asked.
    await expect(server.callTool('bad_url', {url})).rejects.toMatchObject({
      code: 'elicitation_unavailable',
    });
  });

  it('reserves the confirm key and refuses a key used twice', async () => {
    const server = await boot();
    await expect(server.callTool('reserved_url', {})).rejects.toThrow(
      "elicit.url('confirm'): the 'confirm' key is reserved",
    );
    const session = createElicitSession({k: true}, undefined);
    const request = {message: 'm', url: PAY_URL};
    await expect(session.url('k', request)).resolves.toBeUndefined();
    await expect(session.url('k', request)).rejects.toThrow(
      "elicit.url('k'): asked twice in one call",
    );
  });

  it('an in-process call cannot be asked', async () => {
    const server = await boot();
    await expect(server.callTool('consent', {})).rejects.toMatchObject({
      code: 'elicitation_unavailable',
    });
  });

  it('a URL accept under the key is not a form answer', async () => {
    // A tool that asks by URL in one round and a form under the same key in
    // the next must get a validated form answer, never the stored `true`.
    const session = createElicitSession({k: true}, undefined);
    await expect(
      session.ask('k', {
        message: 'm',
        standard: z.object({part: z.string()}),
      }),
    ).rejects.toMatchObject({keys: ['k']});
  });

  it('a form answer under the key is not an accept', async () => {
    // Only `true`, which this session stored itself, replays as an accept.
    const session = createElicitSession({k: {part: 'bolt'}}, undefined);
    await expect(
      session.url('k', {message: 'm', url: PAY_URL}),
    ).rejects.toMatchObject({keys: ['k']});
  });
});
