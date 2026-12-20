// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  CallbackEndpointError,
  InMemorySubscriptionStore,
  McpEventError,
  McpEventErrorCodes,
  type EventOccurrence,
  type EventSubscription,
} from '@agentback/mcp';
import {InMemoryJobQueue, type Subscription} from '@agentback/messaging';
import {
  deliveryJobId,
  MAX_DELIVERY_BYTES,
  WEBHOOK_DELIVERY_QUEUE,
  WebhookEventDelivery,
  type DeliveryResult,
} from '../../delivery.js';
import {generateWebhookSecret, verifyWebhook} from '../../signing.js';
import {
  TransportError,
  type WebhookRequest,
  type WebhookResponse,
} from '../../transport.js';

const SECRET = generateWebhookSecret();
const URL1 = 'https://hooks.example.com/in';

/** A transport scripted with responses, recording every request. */
function scripted(...answers: Array<WebhookResponse | Error>) {
  const requests: WebhookRequest[] = [];
  const transport = async (req: WebhookRequest): Promise<WebhookResponse> => {
    requests.push(req);
    const next = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (next instanceof Error) throw next;
    return next;
  };
  return {transport, requests};
}

/** Echo the verification challenge, as a willing endpoint does. */
const echo = async (req: WebhookRequest): Promise<WebhookResponse> => ({
  status: 200,
  body: JSON.stringify({challenge: JSON.parse(req.body).challenge}),
});

const workers: Subscription[] = [];
afterEach(async () => {
  for (const w of workers.splice(0)) await w.close();
});

function subscription(
  over: Partial<EventSubscription> = {},
): EventSubscription {
  return {
    id: 'sub_1',
    principal: 'u1',
    profile: {},
    name: 'comment.created',
    arguments: {},
    url: URL1,
    secret: SECRET,
    expiresAt: Date.now() + 60_000,
    createdAt: Date.now(),
    refreshedAt: Date.now(),
    ...over,
  };
}

function occurrence(over: Partial<EventOccurrence> = {}): EventOccurrence {
  return {
    eventId: 'evt_1',
    name: 'comment.created',
    timestamp: '2026-10-01T00:00:00.000Z',
    data: {comment_id: 'c1'},
    cursor: null,
    ...over,
  };
}

async function given(
  transport: (req: WebhookRequest) => Promise<WebhookResponse>,
  opts: {now?: () => number; attempts?: number} = {},
) {
  const store = new InMemorySubscriptionStore();
  const delivery = new WebhookEventDelivery(
    transport,
    new InMemoryJobQueue(),
    async () => store,
    {backoffMs: 5, attempts: opts.attempts ?? 4, now: opts.now},
  );
  workers.push(delivery.start());
  return {store, delivery};
}

function headersOf(req: WebhookRequest) {
  return {
    'webhook-id': req.headers['webhook-id'],
    'webhook-timestamp': req.headers['webhook-timestamp'],
    'webhook-signature': req.headers['webhook-signature'],
  };
}

const target = {
  subscriptionId: 'sub_1',
  principal: 'u1',
  url: URL1,
  secret: SECRET,
};

describe('WebhookEventDelivery.verify', () => {
  it('sends a signed verification envelope and accepts an exact echo', async () => {
    const requests: WebhookRequest[] = [];
    const {delivery} = await given(async req => {
      requests.push(req);
      return echo(req);
    });
    await delivery.verify(target);
    const req = requests[0]!;
    const body = JSON.parse(req.body);
    expect(body).toEqual({type: 'verification', challenge: expect.any(String)});
    expect(body.challenge).toMatch(/^[0-9a-f]{64}$/);
    expect(req.headers['webhook-id']).toMatch(/^msg_verification_[0-9a-f]+$/);
    expect(req.headers['x-mcp-subscription-id']).toBe('sub_1');
    expect(req.headers['content-type']).toBe('application/json');
    expect(await verifyWebhook(SECRET, headersOf(req), req.body)).toBe(true);
  });

  it.each([
    [
      'a wrong echo',
      {status: 200, body: '{"challenge":"nope"}'},
      'challenge_failed',
    ],
    ['a non-JSON body', {status: 200, body: 'ok'}, 'challenge_failed'],
    ['a 404', {status: 404, body: ''}, 'http_4xx'],
    ['a redirect', {status: 302, body: ''}, 'http_4xx'],
    ['a 503', {status: 503, body: ''}, 'http_5xx'],
    ['a timeout', new TransportError('timeout', 't'), 'timeout'],
    [
      'a refused connection',
      new TransportError('connection_refused', 'r'),
      'connection_refused',
    ],
    ['a TLS failure', new TransportError('tls_error', 't'), 'tls_error'],
  ] as const)('refuses %s with %s', async (_l, answer, reason) => {
    const {delivery} = await given(scripted(answer as never).transport);
    const err = await delivery.verify(target).catch(e => e);
    expect(err).toBeInstanceOf(CallbackEndpointError);
    expect(err).toMatchObject({
      code: McpEventErrorCodes.CallbackEndpointError,
      data: {reason},
    });
  });

  it('budgets verifications per principal, and failures per host', async () => {
    let now = 1_000_000;
    let echoOk = true;
    const {delivery} = await given(
      async req => (echoOk ? echo(req) : {status: 500, body: ''}),
      {now: () => now},
    );
    // One principal: 10 attempts per host per minute, successful or not.
    for (let i = 0; i < 10; i++) await delivery.verify(target);
    const err = await delivery.verify(target).catch(e => e);
    expect(err).toBeInstanceOf(McpEventError);
    expect(err).toMatchObject({
      code: McpEventErrorCodes.ResourceExhausted,
      data: {limit: 'verifications', max: 10},
    });
    // Successes are consent: 50 other principals still verify on the host.
    for (let i = 0; i < 50; i++) {
      await delivery.verify({...target, principal: `p${i}`});
    }
    // Ten FAILED verifications lock the host for everyone, for a minute.
    echoOk = false;
    for (let i = 0; i < 10; i++) {
      await delivery.verify({...target, principal: `f${i}`}).catch(() => {});
    }
    echoOk = true;
    expect(
      await delivery.verify({...target, principal: 'late'}).catch(e => e),
    ).toMatchObject({data: {limit: 'failed_verifications', max: 10}});
    // Another host is unaffected; the window slides.
    await delivery.verify({
      ...target,
      principal: 'late',
      url: 'https://other.example.com/in',
    });
    now += 61_000;
    await delivery.verify(target);
  });
});

describe('WebhookEventDelivery.deliver', () => {
  it('POSTs the occurrence once, signed, with the routing headers', async () => {
    const {transport, requests} = scripted({status: 204, body: ''});
    const {store, delivery} = await given(transport);
    const sub = subscription();
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const req = requests[0]!;
    expect(JSON.parse(req.body)).toEqual(occurrence());
    expect(req.url).toBe(URL1);
    expect(req.headers['webhook-id']).toBe('evt_1');
    expect(req.headers['x-mcp-subscription-id']).toBe('sub_1');
    expect(
      Math.abs(Number(req.headers['webhook-timestamp']) - Date.now() / 1000),
    ).toBeLessThan(5);
    expect(await verifyWebhook(SECRET, headersOf(req), req.body)).toBe(true);
  });

  it('retries a 5xx with the same webhook-id and a fresh timestamp and signature', async () => {
    let now = 1_700_000_000_000;
    const {transport, requests} = scripted(
      {status: 500, body: ''},
      new TransportError('timeout', 't'),
      {status: 200, body: ''},
    );
    const {store, delivery} = await given(
      async req => {
        now += 10_000; // each attempt happens later
        return transport(req);
      },
      {now: () => now},
    );
    const sub = subscription({expiresAt: null});
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    const ids = new Set(requests.map(r => r.headers['webhook-id']));
    const stamps = new Set(requests.map(r => r.headers['webhook-timestamp']));
    const sigs = new Set(requests.map(r => r.headers['webhook-signature']));
    expect(ids).toEqual(new Set(['evt_1']));
    expect(stamps.size).toBe(3);
    expect(sigs.size).toBe(3);
    // The body is the same bytes on every attempt.
    expect(new Set(requests.map(r => r.body)).size).toBe(1);
  });

  it.each([410, 413])('never retries a %d', async status => {
    const {transport, requests} = scripted({status, body: ''});
    const {store, delivery} = await given(transport);
    const sub = subscription();
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await new Promise(r => setTimeout(r, 100));
    expect(requests).toHaveLength(1);
  });

  it('gives up after the configured attempts', async () => {
    const {transport, requests} = scripted({status: 502, body: ''});
    const {store, delivery} = await given(transport, {attempts: 3});
    const sub = subscription();
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await new Promise(r => setTimeout(r, 150));
    expect(requests).toHaveLength(3);
  });

  it('stops retrying once the subscription is gone', async () => {
    const {transport, requests} = scripted({status: 500, body: ''});
    const store = new InMemorySubscriptionStore();
    const sub = subscription();
    // Unsubscribed while the first attempt is in flight; it then fails.
    const delivery = new WebhookEventDelivery(
      async req => {
        await store.delete(sub.id);
        return transport(req);
      },
      new InMemoryJobQueue(),
      async () => store,
      {backoffMs: 5},
    );
    workers.push(delivery.start());
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await new Promise(r => setTimeout(r, 150));
    expect(requests).toHaveLength(1);
  });

  it('dual-signs with the previous secret during the rotation grace window', async () => {
    const {transport, requests} = scripted({status: 200, body: ''});
    const {store, delivery} = await given(transport);
    const old = generateWebhookSecret();
    const sub = subscription({
      previousSecret: {secret: old, until: Date.now() + 60_000},
    });
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const req = requests[0]!;
    expect(req.headers['webhook-signature']!.split(' ')).toHaveLength(2);
    expect(await verifyWebhook(old, headersOf(req), req.body)).toBe(true);
    expect(await verifyWebhook(SECRET, headersOf(req), req.body)).toBe(true);
  });

  it('drops an expired previous secret', async () => {
    const {transport, requests} = scripted({status: 200, body: ''});
    const {store, delivery} = await given(transport);
    const sub = subscription({
      previousSecret: {secret: generateWebhookSecret(), until: Date.now() - 1},
    });
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]!.headers['webhook-signature']!.split(' ')).toHaveLength(
      1,
    );
  });

  it('queues a duplicate eventId once while it is pending', async () => {
    const {transport, requests} = scripted({status: 200, body: ''});
    const {store, delivery} = await given(transport);
    const sub = subscription();
    await store.put(sub);
    await Promise.all([
      delivery.deliver(sub, occurrence()),
      delivery.deliver(sub, occurrence()),
    ]);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await new Promise(r => setTimeout(r, 100));
    expect(requests).toHaveLength(1);
  });

  it('uses a colon-free, stable job id (BullMQ rejects most ids with a colon)', async () => {
    const a = await deliveryJobId('sub_1', 'evt:with:colons');
    expect(a).toMatch(/^whk_[0-9a-f]{40}$/);
    expect(await deliveryJobId('sub_1', 'evt:with:colons')).toBe(a);
    expect(await deliveryJobId('sub_1', 'evt_other')).not.toBe(a);
    expect(await deliveryJobId('sub_2', 'evt:with:colons')).not.toBe(a);
  });

  it('releases finished jobs, delivered or abandoned', async () => {
    const store = new InMemorySubscriptionStore();
    const queue = new InMemoryJobQueue();
    let n = 0;
    const delivery = new WebhookEventDelivery(
      async () => ({status: n++ % 2 ? 200 : 410, body: ''}),
      queue,
      async () => store,
      {backoffMs: 5, attempts: 1},
    );
    workers.push(delivery.start());
    const sub = subscription();
    await store.put(sub);
    for (let i = 0; i < 20; i++) {
      await delivery.deliver(sub, occurrence({eventId: `evt_${i}`}));
    }
    await vi.waitFor(() => expect(n).toBe(20));
    await vi.waitFor(() =>
      expect(queue.backingStore.list(WEBHOOK_DELIVERY_QUEUE.name)).toHaveLength(
        0,
      ),
    );
  });

  it.each([301, 302, 307, 308])(
    'treats a %d as final (redirects are never followed)',
    async status => {
      const {transport, requests} = scripted({status, body: ''});
      const {store, delivery} = await given(transport);
      const sub = subscription();
      await store.put(sub);
      await delivery.deliver(sub, occurrence());
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      await new Promise(r => setTimeout(r, 100));
      expect(requests).toHaveLength(1);
    },
  );

  it('reports every attempt’s outcome', async () => {
    const results: DeliveryResult[] = [];
    const store = new InMemorySubscriptionStore();
    const answers = [500, 200];
    const delivery = new WebhookEventDelivery(
      async () => ({status: answers.shift() ?? 200, body: ''}),
      new InMemoryJobQueue(),
      async () => store,
      {backoffMs: 5, attempts: 2, onDeliveryResult: r => void results.push(r)},
    );
    workers.push(delivery.start());
    const sub = subscription();
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(results).toHaveLength(2));
    expect(results).toEqual([
      expect.objectContaining({
        attempt: 1,
        outcome: 'retry',
        reason: 'http_5xx',
      }),
      expect.objectContaining({attempt: 2, outcome: 'delivered', status: 200}),
    ]);
    // Exhausted attempts are final; a vanished subscription is `gone`.
    const failing = new WebhookEventDelivery(
      async () => ({status: 503, body: ''}),
      new InMemoryJobQueue(),
      async () => store,
      {backoffMs: 5, attempts: 1, onDeliveryResult: r => void results.push(r)},
    );
    workers.push(failing.start());
    await failing.deliver(sub, occurrence({eventId: 'evt_fail'}));
    await failing.deliver(
      subscription({id: 'sub_missing'}),
      occurrence({eventId: 'evt_gone'}),
    );
    await vi.waitFor(() =>
      expect(results.map(r => r.outcome)).toEqual(
        expect.arrayContaining(['final_failure', 'gone']),
      ),
    );
  });

  it('refuses a body over 256 KiB', async () => {
    const {transport, requests} = scripted({status: 200, body: ''});
    const {store, delivery} = await given(transport);
    const sub = subscription();
    await store.put(sub);
    await expect(
      delivery.deliver(
        sub,
        occurrence({data: {blob: 'x'.repeat(MAX_DELIVERY_BYTES)}}),
      ),
    ).rejects.toThrow(/over the 262144-byte delivery limit/);
    await new Promise(r => setTimeout(r, 50));
    expect(requests).toHaveLength(0);
  });
});

describe('SEP-3415 profile, delivery status and verification budgets', () => {
  it('uses one random msg_ webhook-id for every attempt of a delivery', async () => {
    const {transport, requests} = scripted(
      {status: 500, body: ''},
      {status: 200, body: ''},
    );
    const {store, delivery} = await given(transport);
    const sub = subscription({wire: 'sep'});
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await delivery.deliver(sub, occurrence({eventId: 'evt_2'}));
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    const byEvent = new Map<string, Set<string>>();
    for (const r of requests) {
      const eventId = JSON.parse(r.body).eventId as string;
      const ids = byEvent.get(eventId) ?? new Set();
      ids.add(r.headers['webhook-id']!);
      byEvent.set(eventId, ids);
      expect(r.headers['webhook-id']).toMatch(/^msg_event_[0-9a-f]{32}$/);
      expect(await verifyWebhook(SECRET, headersOf(r), r.body)).toBe(true);
    }
    // Stable across the retry; different between deliveries.
    expect([...byEvent.values()].map(s => s.size)).toEqual([1, 1]);
    expect(byEvent.get('evt_1')).not.toEqual(byEvent.get('evt_2'));
  });

  it('records each attempt: a failure run, then the success that clears it', async () => {
    let now = 1_700_000_000_000;
    const {transport, requests} = scripted(
      {status: 503, body: ''},
      new TransportError('timeout', 't'),
      {status: 200, body: ''},
    );
    const seen: unknown[] = [];
    const {store, delivery} = await given(
      async req => {
        now += 1_000;
        const res = await transport(req).finally(async () => {
          // What the store held when this attempt began.
          seen.push(await store.deliveryStatus('sub_1'));
        });
        return res;
      },
      {now: () => now},
    );
    const sub = subscription({expiresAt: null, createdAt: now});
    await store.put(sub);
    await delivery.deliver(sub, occurrence());
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await vi.waitFor(async () =>
      expect(await store.deliveryStatus('sub_1')).toEqual({
        lastDeliveryAt: 1_700_000_003_000,
      }),
    );
    expect(seen).toEqual([
      undefined,
      {lastError: 'http_5xx', failedSince: 1_700_000_001_000},
      {lastError: 'timeout', failedSince: 1_700_000_001_000},
    ]);
  });

  it('delivers when the store keeps no status, or fails to record it', async () => {
    for (const recordDelivery of [
      undefined,
      async () => {
        throw new Error('store down');
      },
    ]) {
      const {transport, requests} = scripted({status: 204, body: ''});
      const {store, delivery} = await given(transport);
      (store as {recordDelivery?: unknown}).recordDelivery = recordDelivery;
      const results: DeliveryResult[] = [];
      (
        delivery as unknown as {opts: {onDeliveryResult: unknown}}
      ).opts.onDeliveryResult = (r: DeliveryResult) => results.push(r);
      const sub = subscription();
      await store.put(sub);
      await delivery.deliver(sub, occurrence());
      await vi.waitFor(() => expect(results).toHaveLength(1));
      expect(results[0]!.outcome).toBe('delivered');
      expect(requests).toHaveLength(1);
    }
  });

  it('terminate sends one signed control envelope and reports a refusal', async () => {
    const {transport, requests} = scripted(
      {status: 200, body: ''},
      {status: 500, body: ''},
    );
    const {delivery} = await given(transport);
    const error = {
      code: -32024,
      message: 'Forbidden',
      data: {reason: 'Access revoked'},
    };
    await delivery.terminate(subscription({wire: 'sep'}), error);
    const req = requests[0]!;
    expect(JSON.parse(req.body)).toEqual({type: 'terminated', error});
    expect(req.headers['webhook-id']).toMatch(/^msg_terminated_[0-9a-f]{32}$/);
    expect(req.headers['x-mcp-subscription-id']).toBe('sub_1');
    expect(await verifyWebhook(SECRET, headersOf(req), req.body)).toBe(true);
    await expect(
      delivery.terminate(subscription({wire: 'sep'}), error),
    ).rejects.toThrow(/500/);
    // Not retried.
    expect(requests).toHaveLength(2);
    const {signal} = new AbortController();
    await delivery
      .terminate(subscription({wire: 'sep'}), error, {signal})
      .catch(() => {});
    expect(requests[2]!.signal).toBe(signal);
  });

  it('terminate signs with the previous secret while it is still valid', async () => {
    const {transport, requests} = scripted(
      {status: 200, body: ''},
      {status: 200, body: ''},
    );
    const {delivery} = await given(transport);
    const error = {code: -32024, message: 'Forbidden'};
    const old = generateWebhookSecret();
    await delivery.terminate(
      subscription({
        wire: 'sep',
        previousSecret: {secret: old, until: Date.now() + 60_000},
      }),
      error,
    );
    const live = requests[0]!;
    expect(await verifyWebhook(old, headersOf(live), live.body)).toBe(true);
    expect(await verifyWebhook(SECRET, headersOf(live), live.body)).toBe(true);
    // Expired: the new secret only.
    await delivery.terminate(
      subscription({
        wire: 'sep',
        previousSecret: {secret: old, until: Date.now() - 1},
      }),
      error,
    );
    const late = requests[1]!;
    expect(await verifyWebhook(old, headersOf(late), late.body)).toBe(false);
    expect(await verifyWebhook(SECRET, headersOf(late), late.body)).toBe(true);
  });

  it('an aborted attempt is not recorded as an endpoint failure', async () => {
    const abort = new AbortController();
    const {store, delivery} = await given(async () => {
      // The attempt is aborted while the POST is in flight.
      abort.abort();
      throw new TransportError('timeout', 'webhook request aborted');
    });
    const sub = subscription();
    await store.put(sub);
    await expect(
      delivery.attempt({
        data: {subscriptionId: sub.id, eventId: 'e1', body: '{}'},
        attempt: 0,
        signal: abort.signal,
      } as never),
    ).rejects.toThrow();
    expect(await store.deliveryStatus(sub.id)).toBeUndefined();
    // The same failure without an abort is recorded.
    await expect(
      delivery.attempt({
        data: {subscriptionId: sub.id, eventId: 'e2', body: '{}'},
        attempt: 0,
        signal: new AbortController().signal,
      } as never),
    ).rejects.toThrow();
    expect(await store.deliveryStatus(sub.id)).toMatchObject({
      lastError: 'timeout',
    });
  });

  it('a hung status write does not hold the delivery worker', async () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    try {
      const {transport} = scripted({status: 204, body: ''});
      const {store, delivery} = await given(transport);
      // A store that never answers.
      let called!: () => void;
      const reached = new Promise<void>(r => (called = r));
      store.recordDelivery = () => {
        called();
        return new Promise<void>(() => {});
      };
      const sub = subscription();
      await store.put(sub);
      let done = false;
      void delivery
        .attempt({
          data: {subscriptionId: sub.id, eventId: 'e1', body: '{}'},
          attempt: 0,
        } as never)
        .then(() => (done = true));
      // Signing runs on real time. Wait until the write is in flight, so
      // the bound's timer is armed before the clock moves.
      await reached;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done).toBe(false);
      // Well past the 2 s bound.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a budget of zero reports the whole window, not NaN', async () => {
    const store = new InMemorySubscriptionStore();
    const delivery = new WebhookEventDelivery(
      echo,
      new InMemoryJobQueue(),
      async () => store,
      {verificationsPerPrincipalPerMinute: 0},
    );
    expect(await delivery.verify(target).catch(e => e)).toMatchObject({
      data: {limit: 'verifications', max: 0, retryAfterMs: 60_000},
    });
  });

  it('says when a verification budget frees up', async () => {
    let now = 1_000_000;
    const {delivery} = await given(echo, {now: () => now});
    for (let i = 0; i < 10; i++) {
      await delivery.verify(target);
      now += 1_000;
    }
    // The oldest attempt was 10 s ago, so a slot opens in 50 s.
    expect(await delivery.verify(target).catch(e => e)).toMatchObject({
      data: {limit: 'verifications', max: 10, retryAfterMs: 50_000},
    });
  });
});
