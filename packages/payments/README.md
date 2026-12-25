# @agentback/payments

> The `paid?` seam for REST/MCP calls — **x402** (per-call HTTP 402), **MPP**
> (pre-authorized sessions), and **Stripe** (usage-log metered billing).
> Orchestrates payment authorization; does not settle.

A policy enforcement point (PEP) asks three questions per call — `may-call?`
(policy), `paid?` (rail), `metered?` (billing). This package is the `paid?` seam.

Two kinds of rail, deliberately different shapes:

- **Gating rails** (`PaymentRail.authorize`) decide a call in real time — pay
  now or get a `402`: **x402** (Coinbase, per-call) and **MPP** (Stripe + Tempo,
  sessions).
- **Reporting rail**: **Stripe** metered billing doesn't gate; it forwards
  billable usage to Stripe, which invoices on its own cycle. It is a
  `UsageSink`, not a `PaymentRail` — "same units, different rail."

No funds are custodied and nothing settles on-chain in-process — every rail
delegates to an external facilitator/processor.

```bash
pnpm add @agentback/payments
```

## The rail interface

```ts
interface PaymentRail {
  name: string;
  authorize(
    ctx: PaymentContext,
  ): Promise<
    | {status: 'paid'; receipt: Receipt}
    | {status: 'payment_required'; challenge: PaymentChallenge}
  >;
}
```

## x402 (HTTP 402)

```ts
import {X402Rail, paymentMiddleware} from '@agentback/payments';

const rail = new X402Rail({
  facilitator, // external /verify + /settle (you provide)
  requirements: ctx => [
    {
      scheme: 'exact',
      network: 'base-sepolia',
      maxAmountRequired: '1000', // base units of the asset
      asset: '0xA0b8…', // USDC contract
      payTo: '0xYourMerchant',
      resource: ctx.resource,
    },
  ],
});

// Mount like the rate-limit / auth guards.
restServer.expressApp.post('/paid-route', paymentMiddleware(rail), handler);
```

Flow: a call with no `X-PAYMENT` header gets **`402`** + the `accepts`
requirements. A call that presents one is `verify`-ed and `settle`-d through the
injected `X402Facilitator`; on success the middleware sets
`X-PAYMENT-RESPONSE` (base64 settlement detail) and calls `next()`. Verify or
settle failure → `402` with an `error`.

The `X402Facilitator` is an interface (`verify` / `settle`) — inject a hosted or
self-hosted facilitator in production; inject a fake in tests (no chain, no
network). This package does not sign EIP-3009 authorizations or broadcast
transactions; that is the client's and the facilitator's job.

### Nano (XNO) beside USDC

`NanoFacilitator` adds Nano to an existing x402 rail without changing how the
other entries are handled: it wraps your current facilitator as `fallback`,
answers payments for network `nano:mainnet` itself, and hands every other
payment to the fallback untouched.

```ts
import {NanoFacilitator, X402Rail, nanoRequirement} from '@agentback/payments';

const rail = new X402Rail({
  facilitator: new NanoFacilitator({
    fallback: facilitator,
    replayStore: spentBlocks, // required: shared + durable, see below
  }),
  requirements: ctx => [
    usdcRequirement(ctx), // unchanged
    nanoRequirement({
      payTo:
        'nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3',
      amountRaw: '10000000000000000000000000000', // 0.01 XNO (1 XNO = 10^30 raw)
      resource: ctx.resource,
      maxTimeoutSeconds: 300, // the default
    }),
  ],
});
```

The client publishes a send block to `payTo` first, then presents its hash as
an ordinary x402 payload (base64 JSON in `X-PAYMENT`). `x402Version` must be
`1` and `scheme` must be `exact`; a `nano:mainnet` payload with anything else
is refused rather than passed to the fallback:

```json
{
  "x402Version": 1,
  "scheme": "exact",
  "network": "nano:mainnet",
  "payload": {"blockHash": "<64 hex>"}
}
```

`verify` reads the block with one `block_info` call and accepts it only if it
is a confirmed state `send` to `payTo` of at least `maxAmountRequired` raw (the
`amount` the node reports, so the previous block, legacy or not, is never
read) that the node first saw no more than `maxTimeoutSeconds` ago (its
`local_timestamp`; a block with no usable timestamp is refused). Nano sends are
final once confirmed, so `settle` holds no key and broadcasts nothing: it
re-verifies and claims the hash in the `NanoReplayStore` so one block pays for
one call. `settle` judges recency at the time `verify` accepted the block, so a
send at the edge of the window is not refused between the two calls. The node
defaults to `https://rpc.nano.to`; pass `rpc: new FetchNanoRpc({url})` for
your own node, or any `NanoRpc` in tests.

If the node cannot answer, `verify` and `settle` throw `NanoRpcUnavailableError`
(message `nano: node unavailable`, the node's error kept as `cause`) rather
than returning an invalid payment: the call fails closed with a server error,
no raw error text reaches the 402 body, and the payer can retry the same hash.

**The replay store is required, and it must be shared and durable.** It is
the only thing that stops one send block paying twice. A store that forgets on
restart, or is not shared by every instance behind the load balancer, lets a
block pay again for as long as it is inside `maxTimeoutSeconds`.
`InMemoryNanoReplayStore` is for tests and single-process development only.
Implement `has`/`claim` over a unique-keyed table or Redis (`SET key 1 NX`);
`claim` must be atomic. Keep claimed hashes forever if you can: the window is
measured by the node's `local_timestamp`, which the facilitator cannot check,
so only a store that never forgets is independent of what a node reports. A
store that expires entries must set `retentionSeconds`, and the facilitator
refuses any requirement whose `maxTimeoutSeconds + 120` exceeds it (60s of
node clock skew, 60s between our own instances). A `retentionSeconds` below
420 (the default window plus 120) is refused when the facilitator is
constructed, so a store too short for the default fails at boot rather than
after a payer has sent XNO.

For a single process, `FileNanoReplayStore` (the Node-only
`@agentback/payments/fs` subpath, so the package barrel does not pull
`node:fs`) keeps claims in an append-only file (one block hash per line,
flushed to disk before `claim` returns), so a block that paid before a restart
is still refused after it. The file's directory is flushed too, on every open
and after a repair rewrites it, so the file name survives a power loss. It keeps every claim forever and drops a last line cut short by a crash
when it reopens; any other bad line stops the boot.

One store owns a file, and the constructor enforces it with an exclusive lock
file, `<path>.lock` (created with `O_EXCL`, holding the owner's pid and host
name; written to a temp file and linked into place, so it is never empty). A
second store on the same path throws while the owner is alive: from another
process, from the same process under another spelling of the path, or from a
worker thread. So an overlapping restart (the old process still draining) or a
second cluster worker fails at boot instead of letting one block pay twice.
Stop the old process, or call `close()` on its store, before the new one
starts; a deployment that needs overlap needs a shared store. A lock left by
another process on this host that has exited is taken over, one boot at a time:
the takeover holds `<path>.lock.breaking`, and a boot that finds that file
refuses to start (delete it by hand if no other boot is running). Two kinds of
lock are never taken over and are deleted by hand once their owner is gone: one
that names this process's own pid (a container whose server restarts as the
same pid after a crash hits this), and one written from another host name,
because its owner cannot be checked (containers that get a new host name on
each restart hit this after a crash). The lock protects
processes on one host and local filesystem; it does not hold across hosts on
NFS or other network filesystems. Several instances still need a shared store.
The lock is linked into place with a hard link (`linkSync`), so the claims
file's directory must be on a filesystem that supports hard links: on one that
does not (exFAT, FAT32, some SMB shares) the constructor throws at boot.

```ts
import {FileNanoReplayStore} from '@agentback/payments/fs';

const spentBlocks = new FileNanoReplayStore('/var/lib/myapp/nano-claims.txt');
// On shutdown, after the server stops taking requests:
spentBlocks.close();
```

**Without a binding, a block hash is a bearer proof.** Nothing in the send
ties it to the caller who presents it, so whoever presents a qualifying recent
send first gets the call. The recency window keeps old sends and unrelated
donations to `payTo` from being redeemed, but it does not stop someone
watching `payTo` from presenting a payer's fresh hash before the payer does.

`nanoRequirement({..., requireBinding: true})` closes that with an order
commitment (xno-binding v1, option C). The entry carries
`extra: {binding: 'xno-binding/v1/rep'}`. The client draws a random order id
(22 to 128 URL-safe characters, at least 128 random bits) for the call, sends
exactly `maxAmountRequired` raw to `payTo` with the block's representative
set to `nanoOrderCommitment(orderId, payTo, maxAmountRequired)` (the
SHA-256 of `"xno-binding/v1/rep|" + orderId + "|" + payTo + "|" + amount`,
encoded as a `nano_` account; `payTo` is hashed in its `nano_` form, so a
legacy `xrb_` address is rewritten to `nano_` first), and presents both:

```json
{
  "x402Version": 1,
  "scheme": "exact",
  "network": "nano:mainnet",
  "payload": {"blockHash": "<64 hex>", "orderId": "<order id>"}
}
```

The payer signs the representative, so the block binds to that order, that
destination and that price; someone who sees the block on the ledger does not
know the order id and cannot redeem it. A bound requirement refuses a payload
without `orderId`, a representative that is not the commitment, and any amount
other than the exact price; the settled receipt carries the `orderId`. The
replay store still makes each block pay once. The order id is the payer's
secret until it presents the payment, so keep it out of logs and URLs.
Without `requireBinding` nothing changes; keep `maxTimeoutSeconds` short and
prices small for unbound requirements. A Nano requirement whose
`extra.binding` names any other value (a typo, a later version) is refused
with `nano: unknown binding`, never treated as unbound.

**A bound send changes the payer's representative.** In Nano the
representative of an account's latest block is the account's voting delegate,
so after a bound payment the payer's balance is delegated to the commitment
account, which has no private key and never votes. Payments are unaffected,
but the payer's voting weight is idle until its next block sets a
representative again. A wallet should restore the payer's own representative
in its next block (any later send, receive or change block can do it).

## MPP (sessions)

Instead of settling per call, MPP pre-authorizes a spending **session** and
streams micropayments against it — the natural fit for MCP, where a per-call
HTTP round-trip is awkward:

```ts
import {MppRail, InMemoryMppSessionStore} from '@agentback/payments';

const store = new InMemoryMppSessionStore();
store.open({id: 'sess_123', limit: 1000, spent: 0}); // processor opens this out of band

const rail = new MppRail({store, cost: () => 1}); // one unit per call
// callers present `X-MPP-SESSION: sess_123`; the rail decrements the budget.
restServer.expressApp.use(paymentMiddleware(rail));
```

Each call checks the session budget and (on success) consumes from it, returning
a receipt with `remaining`. A missing/expired/exhausted session yields a `402`
with an MPP challenge (`reason: 'no_session' | 'expired' | 'exhausted'`). An MPP
session is exactly the per-principal budget `@agentback/metering`'s
`QuotaService` models — so the rail is a thin layer over a session store. The
processor (Stripe + Tempo) opens and tops-up sessions; this package never
settles.

## MCP (payment-required as a tool error)

Over MCP (JSON-RPC) there is no HTTP `402`, so a paid tool called without
payment returns a **tool error** carrying the challenge in `_meta`; the agent
pays and retries with the proof. `PaidMCPServer` wires this — bind which tools
are paid (and how to read the proof) and install it as the MCP server:

```ts
import {
  PaidMCPServer,
  PaymentMcpBindings,
  MCP_PAYMENT_CHALLENGE_META,
} from '@agentback/payments';

app.server(PaidMCPServer, 'MCPServer');
app.bind(PaymentMcpBindings.OPTIONS).to({
  railFor: tool => (tool === 'premium_search' ? rail : undefined), // x402 or MPP
});
```

That's the whole wiring — **over MCP-over-HTTP it is end-to-end with no per-app
glue.** The proof travels in the request headers (`X-PAYMENT` / `X-MPP-SESSION`),
which the transport exposes via `MCPBindings.REQUEST_INFO`; `PaidMCPServer` reads
them automatically. (For stdio, or to override, bind an explicit proof at
`PaymentMcpBindings.REQUEST_PAYMENT`.)

A free tool passes straight through. A paid tool with no proof returns
`{isError: true, content: [...], _meta: {'payments/challenge': <challenge>}}` —
the agent reads `_meta[MCP_PAYMENT_CHALLENGE_META]`, pays, and retries. MPP's
pre-authorized session is the smoothest MCP rail (no per-call round-trip);
x402 works too via this retry loop.

The gate is also exposed directly — `gateMcpToolPayment(rail, ctx, run)` and
`paymentRequiredToolResult(challenge)` — if you wrap tool dispatch yourself.

## Stripe (usage-log metered billing)

The enterprise rail — fiat, no crypto, no per-call gating. It forwards billable
`UsageEvent`s (the ones `@agentback/metering` already produces) to
Stripe's metered billing, which invoices on its own cycle. It is a `UsageSink`,
not a `PaymentRail`:

```ts
import {StripeUsageReporter, StripeMeterSink} from '@agentback/payments';
import {CompositeUsageSink, JsonlUsageSink} from '@agentback/metering';

const reporter = new StripeUsageReporter({
  client, // wraps stripe.billing.meterEvents.create
  eventName: 'api_call', // your Stripe meter
  customerFor: p => lookupStripeCustomer(p.id), // principal → customer, or skip
});

// Stream: bill each call as it's recorded, alongside the durable audit log.
app
  .bind(MeteringBindings.SINK)
  .to(
    new CompositeUsageSink([
      new JsonlUsageSink('usage.jsonl'),
      new StripeMeterSink(reporter),
    ]),
  );

// …or batch: replay the durable log into Stripe on a schedule.
await reporter.report(await new JsonlUsageSink('usage.jsonl').read());
```

Only `status: 'ok'` events bill by default (denied/error/rate-limited are
skipped), a principal with no mapped customer is skipped, and each event's id is
the Stripe idempotency `identifier` — so re-reporting a log is safe.

## Composing with metering

`paid?` and `metered?` are complementary: `@agentback/metering`
records every call (the `metered?` answer and the audit log), and a rail gates
or bills the ones that must be paid for. A gated paid call still emits a
`UsageEvent`; a `402` emits one with `status: 'payment_required'`; and the
Stripe sink turns those same events into invoices.

## Status

Phase-2 in the go-to-market (payments stay dark until governance has earned the
in-path position) but built now: the seam is cheap to carry and lets a route or
tool node declare a rail without a code change later.
