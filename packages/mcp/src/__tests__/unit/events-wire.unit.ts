// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {afterEach, describe, expect, it, vi} from 'vitest';
import {z} from 'zod';
import {Application} from '@agentback/core';
import {securityId, type UserProfile} from '@agentback/security';
import {Client, InMemoryTransport} from '@modelcontextprotocol/client';
import type {AuthInfo} from '@modelcontextprotocol/server';
import {MCPComponent} from '../../mcp.component.js';
import {MCPServer} from '../../mcp.server.js';
import {event, mcpServer} from '../../decorators/index.js';
import {MCPBindings} from '../../keys.js';
import type {MCPServerConfig} from '../../types.js';
import {
  McpEventErrorCodes,
  type EventDelivery,
  type EventOccurrence,
  type EventSubscription,
} from '../../events/ports.js';
import {InMemorySubscriptionStore} from '../../events/in-memory-store.js';
import {
  EVENTS_EXTENSION_ID,
  eventsWireFor,
  SepEventErrorCodes,
  settleWithin,
  toWireDeliveryStatus,
  toWireError,
} from '../../events/wire.js';

const SECRET = `whsec_${btoa('k'.repeat(32))}`;
const URL1 = 'https://hooks.example.com/a';
const anyResult = z.any();

@mcpServer()
class DocEvents {
  @event('doc.touched', {payload: z.object({by: z.string()})})
  touched() {
    return true;
  }
}

class FakeDelivery implements EventDelivery {
  delivered: EventOccurrence[] = [];
  terminated: {sub: EventSubscription; error: unknown}[] = [];
  async verify(): Promise<void> {}
  async deliver(_sub: EventSubscription, occurrence: EventOccurrence) {
    this.delivered.push(occurrence);
  }
  async terminate(
    sub: EventSubscription,
    error: unknown,
    _opts?: {signal?: AbortSignal},
  ) {
    this.terminated.push({sub, error});
  }
}

let app: Application | undefined;
afterEach(async () => {
  await app?.stop();
  app = undefined;
});

async function givenServer(cfg: Partial<MCPServerConfig> = {}) {
  app = new Application();
  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({
    name: 'events-wire-test',
    version: '0.0.0',
    transports: {stdio: false},
    ...cfg,
  });
  app.service(DocEvents);
  const delivery = new FakeDelivery();
  app.bind(MCPBindings.EVENT_DELIVERY).to(delivery);
  const server = await app.get<MCPServer>('servers.MCPServer');
  const store = (await app.get(
    MCPBindings.SUBSCRIPTION_STORE,
  )) as InMemorySubscriptionStore;
  return {app, server, delivery, store};
}

const LOCAL = {localPrincipal: {[securityId]: 'local'} as UserProfile};
const SEP_CAPS = {extensions: {[EVENTS_EXTENSION_ID]: {}}};

/** A client on the 2026 era; `sep` when it declares the Events extension. */
async function modernClient(server: MCPServer, declare: boolean) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const serving = server.serveTransport(st);
  const client = new Client(
    {name: 'c', version: '0.0.0'},
    {
      versionNegotiation: {mode: 'auto'},
      capabilities: declare ? SEP_CAPS : {},
    },
  );
  await client.connect(ct);
  return {
    client,
    close: async () => {
      await client.close();
      await serving.close();
    },
  };
}

function subParams(over: Record<string, unknown> = {}) {
  return {
    name: 'doc.touched',
    delivery: {mode: 'webhook', url: URL1, secret: SECRET},
    ...over,
  };
}

function authInfo(id: string): AuthInfo {
  return {
    token: 't',
    clientId: id,
    scopes: [],
    extra: {user: {[securityId]: id, scopes: []} as UserProfile},
  };
}

/** Call the handler body as the `sep` or `sketch` handler closure does. */
function subscribe(
  server: MCPServer,
  wire?: 'sep' | 'sketch',
  url: string = URL1,
) {
  return (
    server as unknown as {
      subscribeEvent(
        p: unknown,
        e: unknown,
        s?: string[],
        w?: string,
      ): Promise<Record<string, unknown>>;
    }
  ).subscribeEvent(
    subParams({delivery: {mode: 'webhook', url, secret: SECRET}}),
    {
      mcpReq: {signal: new AbortController().signal},
      http: {authInfo: authInfo('u1')},
    },
    undefined,
    wire,
  );
}

describe('eventsWireFor', () => {
  it.each([
    ['2025, no capabilities', {era: 'legacy'}, 'sketch'],
    ['2025, declares the extension', {era: 'legacy', ...caps()}, 'sketch'],
    ['2026, no capabilities', {era: 'modern'}, 'sketch'],
    [
      '2026, other extensions',
      {era: 'modern', capabilities: {extensions: {'openai/x': {}}}},
      'sketch',
    ],
    [
      '2026, declared under experimental only',
      {era: 'modern', capabilities: {experimental: SEP_CAPS.extensions}},
      'sketch',
    ],
    ['2026, declares the extension', {era: 'modern', ...caps()}, 'sep'],
  ] as const)('%s → %s', (_name, client, wire) => {
    expect(eventsWireFor(client as never)).toBe(wire);
  });

  function caps() {
    return {capabilities: SEP_CAPS};
  }
});

describe('toWireError', () => {
  it('maps every internal code to its SEP-3415 code', () => {
    for (const name of Object.keys(
      McpEventErrorCodes,
    ) as (keyof typeof McpEventErrorCodes)[]) {
      expect(
        toWireError('sep', {code: McpEventErrorCodes[name], message: 'm'}),
      ).toEqual({code: SepEventErrorCodes[name], message: 'm'});
    }
    expect(Object.values(SepEventErrorCodes)).toEqual([
      -32023, -32024, -32025, -32026, -32027,
    ]);
  });

  it('renames both verification limits and keeps every other data field', () => {
    for (const limit of ['verifications', 'failed_verifications']) {
      expect(
        toWireError('sep', {
          code: McpEventErrorCodes.ResourceExhausted,
          message: 'm',
          data: {limit, max: 10, retryAfterMs: 500},
        }).data,
      ).toEqual({limit: 'verification', max: 10, retryAfterMs: 500});
    }
    // The SDK client's delivery-mode fallback reads `data.feature`.
    expect(
      toWireError('sep', {
        code: McpEventErrorCodes.Unsupported,
        message: 'm',
        data: {feature: 'deliveryMode', value: 'push'},
      }),
    ).toEqual({
      code: -32026,
      message: 'm',
      data: {feature: 'deliveryMode', value: 'push'},
    });
    expect(
      toWireError('sep', {
        code: McpEventErrorCodes.ResourceExhausted,
        message: 'm',
        data: {limit: 'subscriptions', max: 3},
      }).data,
    ).toEqual({limit: 'subscriptions', max: 3});
  });

  it('leaves the sketch error as thrown, without retryAfterMs', () => {
    const err = {
      code: McpEventErrorCodes.ResourceExhausted,
      message: 'm',
      data: {limit: 'verifications', max: 10},
    };
    expect(toWireError('sketch', err)).toBe(err);
    expect(
      toWireError('sketch', {...err, data: {...err.data, retryAfterMs: 5}}),
    ).toEqual(err);
  });
});

describe('toWireDeliveryStatus', () => {
  it('reports active with nulls before any delivery', () => {
    expect(toWireDeliveryStatus(undefined)).toEqual({
      active: true,
      lastDeliveryAt: null,
      lastError: null,
    });
  });

  it('carries a category and the start of the failure run', () => {
    expect(
      toWireDeliveryStatus({
        lastDeliveryAt: Date.UTC(2026, 1, 19, 15, 45),
        lastError: 'http_4xx',
        failedSince: Date.UTC(2026, 1, 19, 15, 50),
      }),
    ).toEqual({
      active: true,
      lastDeliveryAt: '2026-02-19T15:45:00.000Z',
      lastError: 'http_4xx',
      failedSince: '2026-02-19T15:50:00.000Z',
    });
  });

  it('never puts the uncategorized reason on the wire', () => {
    expect(toWireDeliveryStatus({lastError: 'error', failedSince: 0})).toEqual({
      active: true,
      lastDeliveryAt: null,
      lastError: null,
      failedSince: '1970-01-01T00:00:00.000Z',
    });
  });
});

describe('InMemorySubscriptionStore delivery status', () => {
  function sub(over: Partial<EventSubscription> = {}): EventSubscription {
    return {
      id: 's1',
      principal: 'u1',
      profile: {},
      name: 'doc.touched',
      arguments: {},
      url: URL1,
      secret: SECRET,
      expiresAt: null,
      createdAt: 100,
      refreshedAt: 100,
      ...over,
    };
  }

  it('a success clears the failure run it follows', async () => {
    const store = new InMemorySubscriptionStore();
    await store.put(sub());
    await store.recordDelivery('s1', {at: 200, createdAt: 100, ok: true});
    await store.recordDelivery('s1', {
      at: 300,
      createdAt: 100,
      ok: false,
      reason: 'http_5xx',
    });
    await store.recordDelivery('s1', {
      at: 400,
      createdAt: 100,
      ok: false,
      reason: 'timeout',
    });
    expect(await store.deliveryStatus('s1')).toEqual({
      lastDeliveryAt: 200,
      lastError: 'timeout',
      failedSince: 300,
    });
    await store.recordDelivery('s1', {at: 500, createdAt: 100, ok: true});
    expect(await store.deliveryStatus('s1')).toEqual({lastDeliveryAt: 500});
  });

  it('ignores a failure that finishes writing after a later success', async () => {
    const store = new InMemorySubscriptionStore();
    await store.put(sub());
    await store.recordDelivery('s1', {at: 500, createdAt: 100, ok: true});
    await store.recordDelivery('s1', {
      at: 300,
      createdAt: 100,
      ok: false,
      reason: 'http_5xx',
    });
    // Equal timestamps: a failure does not replace a success.
    await store.recordDelivery('s1', {
      at: 500,
      createdAt: 100,
      ok: false,
      reason: 'timeout',
    });
    expect(await store.deliveryStatus('s1')).toEqual({lastDeliveryAt: 500});
  });

  it('a success in the same millisecond as a failure is kept', async () => {
    const store = new InMemorySubscriptionStore();
    await store.put(sub());
    await store.recordDelivery('s1', {
      at: 500,
      createdAt: 100,
      ok: false,
      reason: 'http_5xx',
    });
    await store.recordDelivery('s1', {at: 500, createdAt: 100, ok: true});
    expect(await store.deliveryStatus('s1')).toEqual({lastDeliveryAt: 500});
  });

  it('writes nothing for a deleted or re-created subscription', async () => {
    const store = new InMemorySubscriptionStore();
    await store.put(sub());
    await store.recordDelivery('s1', {at: 200, createdAt: 100, ok: true});
    await store.delete('s1');
    // An attempt that began before the delete finishes after it.
    await store.recordDelivery('s1', {at: 900, createdAt: 100, ok: true});
    expect(await store.deliveryStatus('s1')).toBeUndefined();
    // The same id again (the id is derived from the subscription key).
    await store.put(sub({createdAt: 600}));
    expect(await store.deliveryStatus('s1')).toBeUndefined();
    await store.recordDelivery('s1', {
      at: 950,
      createdAt: 100,
      ok: false,
      reason: 'timeout',
    });
    expect(await store.deliveryStatus('s1')).toBeUndefined();
    await store.recordDelivery('s1', {at: 960, createdAt: 600, ok: true});
    expect(await store.deliveryStatus('s1')).toEqual({lastDeliveryAt: 960});
  });

  it('keeps status across a refresh, which keeps createdAt', async () => {
    const store = new InMemorySubscriptionStore();
    await store.put(sub());
    await store.recordDelivery('s1', {at: 200, createdAt: 100, ok: true});
    await store.put(sub({refreshedAt: 300}));
    expect(await store.deliveryStatus('s1')).toEqual({lastDeliveryAt: 200});
  });
});

describe('the Events capability, both profiles', () => {
  /** Server→client messages, as sent. */
  async function initializeCapabilities(server: MCPServer) {
    const sdk = server.buildServer();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const sent: unknown[] = [];
    const origSend = st.send.bind(st);
    st.send = async (msg, opts) => {
      sent.push(msg);
      return origSend(msg, opts);
    };
    await sdk.connect(st);
    const client = new Client({name: 'c', version: '0.0.0'});
    await client.connect(ct);
    await client.close();
    return (
      sent.find(
        m =>
          (m as {result?: {capabilities?: unknown}}).result?.capabilities !==
          undefined,
      ) as {result: {capabilities: Record<string, unknown>}}
    ).result.capabilities;
  }

  it('advertises the sketch key and the SEP-3415 extension together', async () => {
    const {server} = await givenServer();
    const caps = await initializeCapabilities(server);
    expect(caps.events).toEqual({});
    expect(caps.extensions).toEqual({[EVENTS_EXTENSION_ID]: {}});
  });

  it('lets the app’s own declaration of the extension win', async () => {
    const {server} = await givenServer({
      capabilities: {extensions: {[EVENTS_EXTENSION_ID]: {listChanged: true}}},
    });
    const caps = await initializeCapabilities(server);
    expect(caps.extensions).toEqual({
      [EVENTS_EXTENSION_ID]: {listChanged: true},
    });
  });

  it('the SDK client sees the extension on a 2026 connection', async () => {
    const {server} = await givenServer();
    const {client, close} = await modernClient(server, true);
    expect(
      (
        client.getServerCapabilities() as {
          extensions?: Record<string, unknown>;
        }
      ).extensions?.[EVENTS_EXTENSION_ID],
    ).toEqual({});
    await close();
  });
});

describe('events/* on the wire, by profile', () => {
  it('sep: errors raised before a subscription exists use SEP codes', async () => {
    const {server} = await givenServer();
    const {client, close} = await modernClient(server, true);
    // No principal: refused before the params are even parsed.
    await expect(
      client.request(
        {method: 'events/subscribe', params: subParams()},
        anyResult,
      ),
    ).rejects.toMatchObject({code: SepEventErrorCodes.Forbidden});
    await close();
  });

  it('sep: unsubscribe of an unknown subscription is -32023', async () => {
    const {server} = await givenServer(LOCAL);
    const {client, close} = await modernClient(server, true);
    await expect(
      client.request(
        {
          method: 'events/unsubscribe',
          params: {name: 'doc.touched', delivery: {url: URL1}},
        },
        anyResult,
      ),
    ).rejects.toMatchObject({code: SepEventErrorCodes.NotFound});
    await close();
  });

  it('a 2026 client that did not declare the extension stays on sketch', async () => {
    const {server, store} = await givenServer(LOCAL);
    const {client, close} = await modernClient(server, false);
    await expect(
      client.request(
        {
          method: 'events/unsubscribe',
          params: {name: 'doc.touched', delivery: {url: URL1}},
        },
        anyResult,
      ),
    ).rejects.toMatchObject({code: McpEventErrorCodes.NotFound});
    const res = await client.request(
      {method: 'events/subscribe', params: subParams()},
      anyResult,
    );
    expect((await store.get(res.id))!.wire).toBeUndefined();
    await close();
  });

  it('sep: stores the profile, and only a refresh carries deliveryStatus', async () => {
    const {server, store} = await givenServer(LOCAL);
    const {client, close} = await modernClient(server, true);
    const first = await client.request(
      {method: 'events/subscribe', params: subParams()},
      anyResult,
    );
    expect(first.deliveryStatus).toBeUndefined();
    const stored = (await store.get(first.id))!;
    expect(stored.wire).toBe('sep');
    await store.recordDelivery(first.id, {
      at: Date.now() + 1,
      createdAt: stored.createdAt,
      ok: false,
      reason: 'http_5xx',
    });
    const refresh = await client.request(
      {method: 'events/subscribe', params: subParams()},
      anyResult,
    );
    expect(refresh.deliveryStatus).toEqual({
      active: true,
      lastDeliveryAt: null,
      lastError: 'http_5xx',
      failedSince: expect.any(String),
    });
    await close();
  });

  it('sep: a refresh succeeds when the status read fails', async () => {
    const {server, store} = await givenServer(LOCAL);
    const {client, close} = await modernClient(server, true);
    const params = subParams();
    const first = await client.request(
      {method: 'events/subscribe', params},
      anyResult,
    );
    store.deliveryStatus = async () => {
      throw new Error('store down');
    };
    // The grant is stored before the read, so the client must get it.
    const refresh = await client.request(
      {method: 'events/subscribe', params},
      anyResult,
    );
    expect(refresh.id).toBe(first.id);
    expect(refresh.deliveryStatus).toBeUndefined();
    await close();
  });

  it('sep: a refresh succeeds when the status read never answers', async () => {
    const {server, store} = await givenServer(LOCAL);
    const {client, close} = await modernClient(server, true);
    const params = subParams();
    await client.request({method: 'events/subscribe', params}, anyResult);
    let reached!: () => void;
    const reading = new Promise<void>(r => (reached = r));
    store.deliveryStatus = () => {
      reached();
      return new Promise(() => {});
    };
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    let refresh: Record<string, unknown>;
    try {
      const pending = client.request(
        {method: 'events/subscribe', params},
        anyResult,
      );
      // The read is in flight, so the bound's timer is armed.
      await reading;
      await vi.advanceTimersByTimeAsync(2_100);
      refresh = await pending;
    } finally {
      vi.useRealTimers();
    }
    expect(refresh.deliveryStatus).toBeUndefined();
    // The lock is free again: the next subscribe is not stuck behind it.
    store.deliveryStatus = async () => undefined;
    const again = await client.request(
      {method: 'events/subscribe', params},
      anyResult,
    );
    expect(again.id).toBe(refresh.id);
    await close();
  });

  it('one emit sends its terminated messages one at a time', async () => {
    const ctx = await givenServer();
    await subscribe(ctx.server, 'sep');
    await subscribe(ctx.server, 'sep', 'https://hooks.example.com/second');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    let open = 0;
    let most = 0;
    let sent = 0;
    ctx.delivery.terminate = async () => {
      most = Math.max(most, ++open);
      await new Promise(r => setTimeout(r, 15));
      open--;
      sent++;
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(2);
    await vi.waitFor(() => expect(sent).toBe(2));
    expect(most).toBe(1);
  });

  it('drops a terminated message past the pending bound, then recovers', async () => {
    const ctx = await givenServer();
    await subscribe(ctx.server, 'sep');
    await subscribe(ctx.server, 'sep', 'https://hooks.example.com/second');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    (
      emitter as unknown as {maxPendingTerminations: number}
    ).maxPendingTerminations = 1;
    let sent = 0;
    let release!: () => void;
    const held = new Promise<void>(r => (release = r));
    ctx.delivery.terminate = async () => {
      sent++;
      await held;
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(2);
    await vi.waitFor(() => expect(sent).toBe(1));
    release();
    await new Promise(r => setTimeout(r, 30));
    // The second message was dropped, not queued behind the first.
    expect(sent).toBe(1);
    // The slot is free again once the first message is done.
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => true);
    await subscribe(ctx.server, 'sep');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await vi.waitFor(() => expect(sent).toBe(2));
  });

  it('a store read that never answers does not stop later terminated messages', async () => {
    const ctx = await givenServer();
    const first = await subscribe(ctx.server, 'sep');
    await subscribe(ctx.server, 'sep', 'https://hooks.example.com/second');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    const sentTo: string[] = [];
    ctx.delivery.terminate = async (sub: {id: string}) => {
      sentTo.push(sub.id);
    };
    // The store stops answering reads for the first id once it is deleted
    // (the in-memory store's own `delete` reads before that).
    const get = ctx.store.get.bind(ctx.store);
    const del = ctx.store.delete.bind(ctx.store);
    let gone = false;
    ctx.store.delete = async (id: string) => {
      const deleted = await del(id);
      if (id === first.id) gone = true;
      return deleted;
    };
    ctx.store.get = (id: string) =>
      gone && id === first.id ? new Promise<never>(() => {}) : get(id);
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    try {
      expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(2);
      await vi.advanceTimersByTimeAsync(4_100);
      expect(sentTo).toHaveLength(1);
      expect(sentTo[0]).not.toBe(first.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a terminate that never settles frees its place in the queue', async () => {
    const ctx = await givenServer();
    await subscribe(ctx.server, 'sep');
    await subscribe(ctx.server, 'sep', 'https://hooks.example.com/second');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    let calls = 0;
    const signals: AbortSignal[] = [];
    ctx.delivery.terminate = (_sub, _error, opts) => {
      calls++;
      signals.push(opts!.signal!);
      // The first endpoint never answers and its transport never times out.
      return calls === 1 ? new Promise<void>(() => {}) : Promise.resolve();
    };
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    try {
      expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(2);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(calls).toBe(1);
      expect(signals[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toBe(2);
      // The abandoned POST is cancelled, so only one is ever open.
      expect(signals[0]!.aborted).toBe(true);
      expect(signals[1]!.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('advertisedCapabilities() names the Events extension, as a build does', async () => {
    const {server} = await givenServer();
    expect(server.advertisedCapabilities().extensions).toEqual({
      [EVENTS_EXTENSION_ID]: {},
    });
    const own = await givenServer({
      capabilities: {extensions: {[EVENTS_EXTENSION_ID]: {listChanged: true}}},
    });
    expect(own.server.advertisedCapabilities().extensions).toEqual({
      [EVENTS_EXTENSION_ID]: {listChanged: true},
    });
  });

  it('the server built at start() names the Events extension too', async () => {
    const {app: started, server} = await givenServer();
    await started.start();
    const caps = server.sdkServer.server.getCapabilities() as {
      extensions?: Record<string, unknown>;
    };
    expect(caps.extensions).toEqual({[EVENTS_EXTENSION_ID]: {}});
  });

  it('settleWithin rejects a promise that never settles', async () => {
    await expect(
      settleWithin(new Promise(() => {}), 10, 'deliveryStatus'),
    ).rejects.toThrow('deliveryStatus did not answer in 10 ms');
    await expect(settleWithin(Promise.resolve(7), 10, 'x')).resolves.toBe(7);
  });

  it('sketch: the subscribe result and the stored record are exactly as before', async () => {
    const {server, store} = await givenServer();
    const first = await subscribe(server);
    expect(Object.keys(first)).toEqual([
      'id',
      'refreshBefore',
      'cursor',
      'truncated',
    ]);
    await store.recordDelivery(first.id as string, {
      at: Date.now() + 1,
      createdAt: (await store.get(first.id as string))!.createdAt,
      ok: true,
    });
    // A refresh on sketch never grows a deliveryStatus.
    const refresh = await subscribe(server, 'sketch');
    expect(Object.keys(refresh)).toEqual(Object.keys(first));
    expect(Object.keys((await store.get(first.id as string))!)).toEqual([
      'id',
      'principal',
      'profile',
      'name',
      'arguments',
      'url',
      'secret',
      'expiresAt',
      'createdAt',
      'refreshedAt',
    ]);
  });

  it('a refresh from the other profile rewrites the stored profile', async () => {
    const {server, store} = await givenServer();
    const {id} = (await subscribe(server, 'sep')) as {id: string};
    expect((await store.get(id))!.wire).toBe('sep');
    await subscribe(server, 'sketch');
    expect((await store.get(id))!.wire).toBeUndefined();
    await subscribe(server, 'sep');
    expect((await store.get(id))!.wire).toBe('sep');
  });
});

describe('revocation and the terminated envelope', () => {
  async function revoked(wire: 'sep' | 'sketch') {
    const ctx = await givenServer();
    await subscribe(ctx.server, wire);
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    return {...ctx, emitter};
  }

  it('sep: one envelope with the SEP Forbidden code, even under concurrent emits', async () => {
    const {emitter, delivery} = await revoked('sep');
    const reports = await Promise.all([
      emitter.emit('doc.touched', {by: 'a'}),
      emitter.emit('doc.touched', {by: 'b'}),
    ]);
    expect(reports.reduce((n, r) => n + r.revoked, 0)).toBe(1);
    // The envelope is sent after emit returns.
    await vi.waitFor(() => expect(delivery.terminated).toHaveLength(1));
    await new Promise(r => setTimeout(r, 20));
    expect(delivery.terminated).toHaveLength(1);
    expect(delivery.terminated[0]!.error).toEqual({
      code: -32024,
      message: 'Forbidden',
      data: {reason: 'Access revoked'},
    });
    expect(delivery.delivered).toHaveLength(0);
  });

  it('sketch: revokes without an envelope', async () => {
    const {emitter, delivery} = await revoked('sketch');
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await new Promise(r => setTimeout(r, 20));
    expect(delivery.terminated).toHaveLength(0);
  });

  it('emit does not wait for a slow endpoint to take the envelope', async () => {
    const {emitter, delivery} = await revoked('sep');
    let started = false;
    // An endpoint that never answers.
    delivery.terminate = () => {
      started = true;
      return new Promise<void>(() => {});
    };
    const report = await emitter.emit('doc.touched', {by: 'a'});
    expect(report.revoked).toBe(1);
    await vi.waitFor(() => expect(started).toBe(true));
  });

  it('sends no envelope when the subscription was made again', async () => {
    const {emitter, delivery, store} = await revoked('sep');
    // A refresh lands between the delete and the envelope. The id is derived
    // from the identity, so the new subscription has the same id, and the
    // envelope would end it at the receiver.
    const drop = store.delete.bind(store);
    store.delete = async (id: string) => {
      const sub = await store.get(id);
      const removed = await drop(id);
      if (sub) await store.put({...sub, createdAt: sub.createdAt + 1});
      return removed;
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await new Promise(r => setTimeout(r, 20));
    expect(delivery.terminated).toHaveLength(0);
  });

  it('app.stop() cancels the queue, and a restarted app sends again', async () => {
    const ctx = await givenServer();
    await ctx.app.start();
    await subscribe(ctx.server, 'sep');
    await subscribe(ctx.server, 'sep', 'https://hooks.example.com/second');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    const signals: AbortSignal[] = [];
    // An endpoint that never answers, on a transport that ignores its signal.
    ctx.delivery.terminate = (_sub, _error, opts) => {
      signals.push(opts!.signal!);
      return new Promise<void>(() => {});
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(2);
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    await ctx.app.stop();
    expect(signals[0]!.aborted).toBe(true);
    const pending = () =>
      (emitter as unknown as {pendingTerminations: number}).pendingTerminations;
    // The open POST gives up its place, and the queued one is never sent.
    await vi.waitFor(() => expect(pending()).toBe(0));
    expect(signals).toHaveLength(1);

    await ctx.app.start();
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => true);
    await subscribe(ctx.server, 'sep');
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => false);
    let sent = 0;
    ctx.delivery.terminate = async () => {
      sent++;
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await vi.waitFor(() => expect(sent).toBe(1));
  });

  it('an emit still running when the app stops queues no envelope', async () => {
    const ctx = await givenServer();
    await ctx.app.start();
    await subscribe(ctx.server, 'sep');
    // The emit is held in its access check while the app stops.
    let release!: () => void;
    const held = new Promise<void>(r => (release = r));
    let checking = false;
    ctx.app.bind(MCPBindings.EVENT_ACCESS_CHECK).to(async () => {
      checking = true;
      await held;
      return false;
    });
    const emitter = await ctx.app.get(MCPBindings.EVENTS);
    let started = 0;
    ctx.delivery.terminate = async () => {
      started++;
    };
    const emitting = emitter.emit('doc.touched', {by: 'a'});
    await vi.waitFor(() => expect(checking).toBe(true));
    await ctx.app.stop();
    release();
    // The revocation itself still happens.
    expect((await emitting).revoked).toBe(1);
    await new Promise(r => setTimeout(r, 20));
    expect(started).toBe(0);
    expect(
      (emitter as unknown as {pendingTerminations: number}).pendingTerminations,
    ).toBe(0);
  });

  it('a subscribe cancels the open envelope for its own id', async () => {
    const {server, emitter, delivery, app: a} = await revoked('sep');
    const signals: AbortSignal[] = [];
    delivery.terminate = (_sub, _error, opts) => {
      signals.push(opts!.signal!);
      return new Promise<void>(() => {});
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    // Access is back, and the same identity subscribes again: same id.
    a.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => true);
    await subscribe(server, 'sep');
    expect(signals[0]!.aborted).toBe(true);
  });

  it('a subscribe for another id leaves the open envelope alone', async () => {
    const {server, emitter, delivery, app: a} = await revoked('sep');
    const signals: AbortSignal[] = [];
    delivery.terminate = (_sub, _error, opts) => {
      signals.push(opts!.signal!);
      return new Promise<void>(() => {});
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    a.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => true);
    await subscribe(server, 'sep', 'https://hooks.example.com/second');
    expect(signals[0]!.aborted).toBe(false);
  });

  it('a subscribe during the liveness read stops that envelope', async () => {
    const {server, emitter, delivery, store, app: a} = await revoked('sep');
    // Hold the queue's read of the deleted id until a subscribe has landed.
    const get = store.get.bind(store);
    let release!: () => void;
    const held = new Promise<void>(r => (release = r));
    let deleted = false;
    let reads = 0;
    const del = store.delete.bind(store);
    store.delete = async (id: string) => {
      const removed = await del(id);
      deleted = true;
      return removed;
    };
    store.get = async (id: string) => {
      // The first read after the delete is the queue's.
      if (deleted && reads++ === 0) {
        await held;
        return undefined;
      }
      return get(id);
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
    await vi.waitFor(() => expect(reads).toBe(1));
    a.bind(MCPBindings.EVENT_ACCESS_CHECK).to(() => true);
    await subscribe(server, 'sep');
    release();
    await new Promise(r => setTimeout(r, 20));
    expect(delivery.terminated).toHaveLength(0);
  });

  it('a failing envelope does not fail the emit', async () => {
    const {emitter, delivery} = await revoked('sep');
    delivery.terminate = async () => {
      throw new Error('endpoint down');
    };
    expect((await emitter.emit('doc.touched', {by: 'a'})).revoked).toBe(1);
  });
});
