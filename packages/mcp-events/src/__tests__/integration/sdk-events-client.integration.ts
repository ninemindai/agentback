// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {afterEach, describe, expect, it, vi} from 'vitest';
import {z} from 'zod';
import {
  AuthenticationBindings,
  type AuthRequest,
} from '@agentback/authentication';
import {
  event,
  MCPBindings,
  MCPComponent,
  MCPServer,
  mcpServer,
} from '@agentback/mcp';
import {installMcpHttp} from '@agentback/mcp-http';
import {RestApplication, type RestServer} from '@agentback/rest';
import {securityId} from '@agentback/security';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {EventsClientExtension} from '@modelcontextprotocol/client/ext/events';
import {installMcpEvents} from '../../install.js';
import type {
  WebhookRequest,
  WebhookResponse,
  WebhookTransport,
} from '../../transport.js';

/**
 * Interop with the SDK's own Events client (SEP-3415). Nothing here is
 * hand-rolled on the client side: the SDK lists, subscribes, answers the
 * verification challenge, verifies signatures and parses every result. If
 * AgentBack's `sep` wire profile drifts from the SEP, this is the test that
 * says so.
 */

const Filter = z.object({document_id: z.string()});
const Created = z.object({document_id: z.string(), comment_id: z.string()});

@mcpServer()
class DocEvents {
  @event('comment.created', {
    description: 'A comment was added to the document.',
    input: Filter,
    payload: Created,
  })
  matches(args: z.infer<typeof Filter>, e: z.infer<typeof Created>) {
    return e.document_id === args.document_id;
  }
}

class HeaderStrategy {
  name = 'header';
  async authenticate(req: AuthRequest) {
    const id = req.headerValue('x-user');
    return id ? {[securityId]: id, scopes: []} : undefined;
  }
}

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const HOOK_URL = 'https://hooks.test/in';

async function boot(
  opts: {
    ttlMs?: number;
    /** Stands between the server and the receiver, as the network does. */
    intercept?: (
      req: WebhookRequest,
      forward: () => Promise<WebhookResponse>,
    ) => Promise<WebhookResponse>;
  } = {},
) {
  const events = new EventsClientExtension({
    webhook: {url: HOOK_URL},
    pollIntervalFloorMs: 20,
  });
  const handler = events.createWebhookHandler();
  const posts: WebhookRequest[] = [];
  // No socket: every webhook POST goes straight to the SDK's receiver.
  const transport: WebhookTransport = async req => {
    posts.push(req);
    const forward = async () => {
      const res = await handler(
        new Request(req.url, {
          method: 'POST',
          headers: req.headers,
          body: req.body,
        }),
      );
      return {status: res.status, body: await res.text()};
    };
    return opts.intercept ? opts.intercept(req, forward) : forward();
  };

  const app = new RestApplication({rest: {port: 0, host: '127.0.0.1'}});
  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({
    name: 'events-sdk-it',
    version: '1.0.0',
    transports: {stdio: false},
    // A short grant, so the SDK's own refresh loop runs inside the test. The
    // SDK refreshes at three quarters of it, which leaves two seconds for
    // the round trip on a loaded machine. A refresh that lands after the
    // grant ended makes a new subscription with no status, and the test
    // cannot recover from that.
    events: {defaultTtlMs: opts.ttlMs ?? 8_000, minTtlMs: 100},
  });
  app.service(DocEvents);
  app
    .bind('strategies.header')
    .toClass(HeaderStrategy)
    .tag(AuthenticationBindings.AUTH_STRATEGY);
  await app.get<MCPServer>('servers.MCPServer');
  await installMcpEvents(app, {transport, backoffMs: 5});
  await installMcpHttp(app, {
    strategyAuth: {strategy: 'header', required: false},
  });
  await app.start();
  cleanups.push(() => app.stop());
  const mcpUrl = new URL(
    (await app.get<RestServer>('servers.RestServer')).url + '/mcp',
  );

  const client = new Client(
    {name: 'sdk-it', version: '0.0.0'},
    {versionNegotiation: {mode: 'auto'}, extensions: [events]},
  );
  await client.connect(
    new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: {headers: {'x-user': 'alice'}},
    }),
  );
  cleanups.push(() => client.close());
  return {app, events, posts};
}

describe('SDK EventsClientExtension against AgentBack (SEP-3415)', () => {
  it('lists, subscribes by webhook, receives one event, and reads delivery status', async () => {
    const {app, events, posts} = await boot();

    expect(events.supported).toBe(true);
    const listed = await events.list();
    expect(listed.events.map(e => e.name)).toEqual(['comment.created']);

    const sub = await events.subscribe({
      name: 'comment.created',
      arguments: {document_id: 'd1'},
    });
    cleanups.push(() => sub.cancel());
    expect(sub.deliveryMode).toBe('webhook');
    // The SDK's receiver answered the signed challenge.
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]!.body).type).toBe('verification');

    const emitter = await app.get(MCPBindings.EVENTS);
    await emitter.emit(
      'comment.created',
      {document_id: 'd1', comment_id: 'c1'},
      {eventId: 'evt_sdk_1'},
    );
    const iterator = sub[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value).toMatchObject({
      eventId: 'evt_sdk_1',
      name: 'comment.created',
      data: {document_id: 'd1', comment_id: 'c1'},
    });

    // SEP-3415: `webhook-id` is a random message id, not the event id.
    const delivery = posts[1]!;
    expect(delivery.headers['webhook-id']).toMatch(/^msg_/);
    expect(delivery.headers['webhook-id']).not.toContain('evt_sdk_1');

    // The SDK refreshes before the grant ends. The refresh result carries
    // the delivery status, which the SDK parses with its own schema.
    await vi.waitFor(
      () =>
        expect(sub.deliveryStatus).toMatchObject({
          active: true,
          lastDeliveryAt: expect.any(String),
          lastError: null,
        }),
      {timeout: 12_000},
    );
  });

  it('ends the subscription at the SDK receiver when access is revoked', async () => {
    const {app, events} = await boot();
    const sub = await events.subscribe({
      name: 'comment.created',
      arguments: {document_id: 'd1'},
    });
    cleanups.push(() => sub.cancel());
    const iterator = sub[Symbol.asyncIterator]();

    app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await app.get(MCPBindings.EVENTS);
    const report = await emitter.emit('comment.created', {
      document_id: 'd1',
      comment_id: 'c2',
    });
    expect(report.revoked).toBe(1);
    // The signed `terminated` envelope, read by the SDK's own receiver.
    await expect(iterator.next()).rejects.toMatchObject({code: -32024});
  });

  it('a refresh while the terminated POST is in transit keeps the new subscription open', async () => {
    // The POST is held on the way, as a slow endpoint or network holds it.
    let release!: () => void;
    const held = new Promise<void>(r => (release = r));
    let inTransit = 0;
    let settled = 0;
    const {app, events} = await boot({
      // A short grant: the SDK refreshes at three quarters of it.
      ttlMs: 2_000,
      intercept: async (req, forward) => {
        if (JSON.parse(req.body).type !== 'terminated') return forward();
        inTransit++;
        try {
          await held;
          // A real transport drops a request its caller aborted.
          if (req.signal?.aborted) {
            throw new DOMException('aborted', 'AbortError');
          }
          return await forward();
        } finally {
          settled++;
        }
      },
    });
    const sub = await events.subscribe({
      name: 'comment.created',
      arguments: {document_id: 'd1'},
    });
    cleanups.push(() => sub.cancel());
    const iterator = sub[Symbol.asyncIterator]();

    let allowed = false;
    app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => allowed);
    const emitter = await app.get(MCPBindings.EVENTS);
    const report = await emitter.emit('comment.created', {
      document_id: 'd1',
      comment_id: 'c1',
    });
    expect(report.revoked).toBe(1);
    await vi.waitFor(() => expect(inTransit).toBe(1));

    // Access is back. The SDK's own refresh makes the subscription again,
    // under the same id, while the old `terminated` POST is still on its way.
    allowed = true;
    const store = await app.get(MCPBindings.SUBSCRIPTION_STORE);
    await vi.waitFor(
      async () =>
        expect(await store.listByEvent('comment.created')).toHaveLength(1),
      {timeout: 5_000},
    );
    release();
    await vi.waitFor(() => expect(settled).toBe(1));
    // Time for the SDK to act on a `terminated` message, had one arrived.
    await new Promise(r => setTimeout(r, 100));

    await emitter.emit(
      'comment.created',
      {document_id: 'd1', comment_id: 'c2'},
      {eventId: 'evt_after_refresh'},
    );
    const next = await iterator.next();
    expect(next.value).toMatchObject({eventId: 'evt_after_refresh'});
  });
});
