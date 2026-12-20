// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import type {
  DeliveryOutcome,
  EventSubscription,
  SubscriptionStore,
} from './ports.js';
import type {DeliveryStatusRecord} from './wire.js';

/** A subscription's status plus what guards it against stale writes. */
interface StatusEntry extends DeliveryStatusRecord {
  /** The `createdAt` of the subscription this status belongs to. */
  createdAt: number;
  /** `at` of the last outcome applied. */
  at: number;
}

/**
 * Per-process {@link SubscriptionStore}. Correct for one instance because the
 * server grants short TTLs: a restart loses every subscription, and each
 * client re-subscribes on its next refresh (the sketch's soft-state
 * argument). Expired entries are dropped lazily on read.
 */
export class InMemorySubscriptionStore implements SubscriptionStore {
  private readonly subs = new Map<string, EventSubscription>();
  private readonly verified = new Map<string, number>();
  private readonly status = new Map<string, StatusEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  async put(sub: EventSubscription): Promise<void> {
    this.subs.set(sub.id, sub);
  }

  async get(id: string): Promise<EventSubscription | undefined> {
    const sub = this.subs.get(id);
    if (sub && !this.live(sub)) {
      this.drop(id);
      return undefined;
    }
    return sub;
  }

  async delete(id: string): Promise<boolean> {
    const sub = await this.get(id);
    return sub ? this.drop(id) : false;
  }

  async recordDelivery(id: string, outcome: DeliveryOutcome): Promise<void> {
    const sub = await this.get(id);
    // An attempt that outlived its subscription writes nothing — not to a
    // deleted one, and not to a later one that reuses the id.
    if (!sub || sub.createdAt !== outcome.createdAt) return;
    const prev = this.status.get(id);
    const mine = prev?.createdAt === sub.createdAt ? prev : undefined;
    // Workers finish out of order; only a later outcome may replace state.
    // In the same millisecond a success wins, so a recovery is not lost.
    if (mine && outcome.at < mine.at) return;
    if (mine && outcome.at === mine.at && !outcome.ok) return;
    if (outcome.ok) {
      this.status.set(id, {
        createdAt: sub.createdAt,
        at: outcome.at,
        lastDeliveryAt: outcome.at,
      });
      return;
    }
    this.status.set(id, {
      createdAt: sub.createdAt,
      at: outcome.at,
      ...(mine?.lastDeliveryAt !== undefined
        ? {lastDeliveryAt: mine.lastDeliveryAt}
        : {}),
      lastError: outcome.reason ?? 'error',
      failedSince: mine?.failedSince ?? outcome.at,
    });
  }

  async deliveryStatus(id: string): Promise<DeliveryStatusRecord | undefined> {
    const sub = await this.get(id);
    const entry = this.status.get(id);
    if (!sub || !entry || entry.createdAt !== sub.createdAt) return undefined;
    const {createdAt: _c, at: _a, ...record} = entry;
    return record;
  }

  async listByEvent(name: string): Promise<EventSubscription[]> {
    return this.sweep().filter(s => s.name === name);
  }

  async countByPrincipal(principal: string): Promise<number> {
    return this.sweep().filter(s => s.principal === principal).length;
  }

  async isVerified(principal: string, url: string): Promise<boolean> {
    const key = verificationKey(principal, url);
    const until = this.verified.get(key);
    if (until === undefined) return false;
    if (until <= this.now()) {
      this.verified.delete(key);
      return false;
    }
    return true;
  }

  async markVerified(
    principal: string,
    url: string,
    ttlMs: number,
  ): Promise<void> {
    const now = this.now();
    this.verified.set(verificationKey(principal, url), now + ttlMs);
    // Bounded: drop lapsed verifications once the map grows.
    if (this.verified.size > 10_000) {
      for (const [k, until] of this.verified) {
        if (until <= now) this.verified.delete(k);
      }
    }
  }

  private live(sub: EventSubscription): boolean {
    return sub.expiresAt === null || sub.expiresAt > this.now();
  }

  /** Every live subscription, dropping expired ones on the way. */
  private sweep(): EventSubscription[] {
    const out: EventSubscription[] = [];
    for (const [id, sub] of this.subs) {
      if (this.live(sub)) out.push(sub);
      else this.drop(id);
    }
    return out;
  }

  /** Remove a subscription and its delivery status together. */
  private drop(id: string): boolean {
    this.status.delete(id);
    return this.subs.delete(id);
  }
}

function verificationKey(principal: string, url: string): string {
  return JSON.stringify([principal, url]);
}
