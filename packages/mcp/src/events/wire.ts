// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import type {RequestClient} from '../elicit.js';
import {McpEventErrorCodes} from './ports.js';

/**
 * The two wire profiles MCP Events is served in. The choice of profile, the
 * error codes and the status shape are decided in this module. Three other
 * places branch on the stored profile: the delivery's `webhook-id`, the
 * emitter's `terminated` message and the refresh result.
 *
 * - `sketch`: OpenAI's webhook-only profile, the one ChatGPT speaks. A
 *   top-level `capabilities.events`, codes `-32011…-32015`, and `webhook-id`
 *   equal to the `eventId`. The default, and unchanged.
 * - `sep`: SEP-3415, `io.modelcontextprotocol/events`. Codes
 *   `-32023…-32027`, a random `webhook-id` stable across retries, delivery
 *   status on refresh, and a `terminated` envelope on revocation.
 *
 * @experimental The SEP is a draft; the `sep` profile may change in a minor
 * release.
 */
export type EventsWire = 'sketch' | 'sep';

/** The extension id SEP-3415 registers. */
export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events';

/** SEP-3415's error codes, by the name {@link McpEventErrorCodes} uses. */
export const SepEventErrorCodes = {
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

const SEP_CODE = new Map<number, number>(
  (Object.keys(McpEventErrorCodes) as (keyof typeof McpEventErrorCodes)[]).map(
    k => [McpEventErrorCodes[k], SepEventErrorCodes[k]],
  ),
);

/**
 * The profile one request is answered in: `sep` only for a 2026-era request
 * whose client declared the Events extension under `capabilities.extensions`.
 * Everything else — every 2025 client, and a 2026 client that did not
 * declare it — gets `sketch`. Era alone is not the test: ChatGPT may speak
 * 2026-07-28 and still expect the sketch.
 */
export function eventsWireFor(
  client: Pick<RequestClient, 'era' | 'capabilities'>,
): EventsWire {
  if (client.era !== 'modern') return 'sketch';
  const extensions = client.capabilities?.extensions;
  if (extensions === null || typeof extensions !== 'object') return 'sketch';
  return (extensions as Record<string, unknown>)[EVENTS_EXTENSION_ID] !==
    undefined
    ? 'sep'
    : 'sketch';
}

/** One Events error as it goes on the wire. */
export interface WireEventError {
  code: number;
  message: string;
  data?: Record<string, unknown>;
}

/**
 * Re-express an internal Events error (always carrying a
 * {@link McpEventErrorCodes} code) for `wire`.
 *
 * `sep` maps the code and renames the two verification limits to the SEP's
 * single `verification`, which is the value a client retries on. Every other
 * `data` field passes through untouched (`feature`, `reason`, `max`,
 * `retryAfterMs`). `sketch` is the error as thrown, minus `retryAfterMs`,
 * which that profile never carried.
 */
export function toWireError(
  wire: EventsWire,
  err: WireEventError,
): WireEventError {
  if (wire === 'sketch') {
    if (err.data?.retryAfterMs === undefined) return err;
    const {retryAfterMs: _dropped, ...data} = err.data;
    return {code: err.code, message: err.message, data};
  }
  const data = err.data ? {...err.data} : undefined;
  if (
    data &&
    (data.limit === 'verifications' || data.limit === 'failed_verifications')
  ) {
    data.limit = 'verification';
  }
  return {
    code: SEP_CODE.get(err.code) ?? err.code,
    message: err.message,
    ...(data ? {data} : {}),
  };
}

/** A subscription's delivery health as a store keeps it (epoch ms). */
export interface DeliveryStatusRecord {
  /** When the endpoint last accepted a delivery. */
  lastDeliveryAt?: number;
  /** The category of the most recent failure since the last success. */
  lastError?: string;
  /** When the current run of failures began. */
  failedSince?: number;
}

/**
 * The `deliveryStatus` of a `sep` refresh result. `active` is always `true`:
 * AgentBack never suspends delivery, it retries each event on its own
 * schedule. The internal `'error'` reason (a failure with no category) sets
 * `failedSince` and no `lastError`, because the SEP allows only its six
 * categories.
 */
export function toWireDeliveryStatus(
  record: DeliveryStatusRecord | undefined,
): Record<string, unknown> {
  const iso = (ms: number) => new Date(ms).toISOString();
  const known = record?.lastError !== undefined && record.lastError !== 'error';
  return {
    active: true,
    lastDeliveryAt:
      record?.lastDeliveryAt !== undefined ? iso(record.lastDeliveryAt) : null,
    lastError: known ? record!.lastError : null,
    ...(record?.failedSince !== undefined
      ? {failedSince: iso(record.failedSince)}
      : {}),
  };
}

/**
 * How long one store read or write may take where a hung store must not
 * hold the caller: delivery status, and the read before a `terminated`
 * message.
 *
 * @internal Shared with `@agentback/mcp-events`; not part of the public API.
 */
export const STORE_IO_TIMEOUT_MS = 2_000;

/**
 * `work`, or a rejection after `ms`. A store or endpoint that never answers
 * must not hold a delivery worker, a subscribe or the `terminated` queue.
 *
 * @internal Shared with `@agentback/mcp-events`; not part of the public API.
 */
export async function settleWithin<T>(
  work: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${what} did not answer in ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
