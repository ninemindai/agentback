# MCP spec and extensions survey, December 2026

Retrieved 2026-12-19. This document records verified facts and a delta. It makes
no recommendations.

Each claim carries a link to the source that was read. Links are pinned to the
commit that was read. A claim marked **not verified** has no primary source
behind it.

## Sources read

| Source                                                   | Commit or version                                                                                                                    | Date of that commit |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| `modelcontextprotocol/modelcontextprotocol` (`main`)     | [`4f01812`](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/4f01812225e7f3862d9ebf19de6b8e173e253102)              | 2026-12-19          |
| `modelcontextprotocol/ext-events`                        | [`537c03d`](https://github.com/modelcontextprotocol/ext-events/tree/537c03d0815f422ce2b347651185164d53abbd32)                        | 2026-12-11          |
| `modelcontextprotocol/ext-tasks`                         | [`09781e8`](https://github.com/modelcontextprotocol/ext-tasks/tree/09781e83a0ff0367b7df591ceb21ad9562d0e229)                         | 2026-12-07          |
| `modelcontextprotocol/ext-skills`                        | [`1556add`](https://github.com/modelcontextprotocol/ext-skills/tree/1556add740cef9fb4322ee084f6ecaa4574fdece)                        | 2026-12-19          |
| `modelcontextprotocol/ext-server-card`                   | [`28db12c`](https://github.com/modelcontextprotocol/ext-server-card/tree/28db12c9b4a379489d46e49bf1bd4a991f05c9b7)                   | 2026-11-19          |
| `modelcontextprotocol/ext-auth`                          | [`7b5b697`](https://github.com/modelcontextprotocol/ext-auth/tree/7b5b697afaf985f029c25b70147c9689d75e0ab6)                          | 2026-12-07          |
| `modelcontextprotocol/ext-apps`                          | [`26ea01c`](https://github.com/modelcontextprotocol/ext-apps/tree/26ea01ca58813901c7af92a801b7752ca4ef8537)                          | 2026-12-17          |
| `modelcontextprotocol/experimental-ext-tool-annotations` | [`559fe77`](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/tree/559fe7734aa91bd9a34f7772029acb6408b83a64) | 2026-12-18          |
| `modelcontextprotocol/typescript-sdk`                    | release `v2.6.0`                                                                                                                     | 2026-12-17          |
| `openai/mcp-extensions` (`main`)                         | [`8ffe0f6`](https://github.com/openai/mcp-extensions/tree/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9)                                  | 2026-12-15          |
| OpenAI "MCP Events" page                                 | `https://developers.openai.com/plugins/build/mcp-events.md`, `Last-Modified` 2026-12-19                                              | n/a                 |
| npm registry                                             | `npm view` on 2026-12-19                                                                                                             | n/a                 |

Short names used in links below:

- `SPEC` = `https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102`
- `SEP-3415` = [`SPEC/seps/3415-events-extension.md`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md)
- `OVERVIEW` = [`SPEC/docs/extensions/overview.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx)
- `MATRIX` = [`SPEC/docs/extensions/client-matrix.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/client-matrix.mdx)
- `OAI-SPEC` = [`openai/mcp-extensions docs/spec.md @8ffe0f6`](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/docs/spec.md)
- `OAI-EVENTS` = [`developers.openai.com/plugins/build/mcp-events`](https://developers.openai.com/plugins/build/mcp-events)

## 1. Latest released revision and current draft

**Released.** The latest released revision is `2026-07-28`.
The spec repo has revision directories `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`, `2026-07-28` and `draft`, and nothing later. ([directory listing](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/specification))
The newest GitHub release tag is `2026-07-28`, published 2026-07-28. The tag before it is `2026-07-28-RC` (2026-05-29). No release candidate exists for a later revision. ([releases](https://github.com/modelcontextprotocol/modelcontextprotocol/releases))

**Next release date.** SEP-3398 (Process, status Accepted 2026-10-14) moves the December 2026 release target to late March 2027. It then sets a release every six months, in March and September. ([SEP-3398](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3398-release-cycle-updates.md))

**Draft changelog.** The draft changelog holds two entries. ([draft changelog](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/specification/draft/changelog.mdx))

1. Minor change: the referenced OAuth Client ID Metadata Document version moves from `draft-ietf-oauth-client-id-metadata-document-00` to `-03`. Implementations that support CIMD MUST follow `-03`. The changelog gives no SEP number for it.
2. Schema change: the optional `_meta` field returns to `CreateMessageRequestParams`, `ElicitRequestFormParams`, `ElicitRequestURLParams`, `ElicitResult` and `ListRootsResult`. The 2026-07-28 revision dropped it by mistake. The changelog cites issue #3468 and gives no SEP number.

**Draft schema diff.** A diff of `schema/2026-07-28/schema.ts` against `schema/draft/schema.ts` at `4f01812` shows only three kinds of change: link targets (`/2026-07-28/` to `/draft/`), new `@example` doc tags, and the five restored `_meta` fields. ([2026-07-28 schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/2026-07-28/schema.ts), [draft schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/draft/schema.ts))
The commits to the draft schema since the release are doc fixes plus `fix(schema): restore optional _meta` (#3469) and `fix(schema): close oneOf type-check bypass` (#3185). ([commit history](https://github.com/modelcontextprotocol/modelcontextprotocol/commits/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/draft/schema.ts))

**SEPs that changed status after 2026-07-28.** These are files under `seps/` at `4f01812`. None of them changes the core schema.

| SEP                            | Type             | Status                    | Source                                                                                                                                                                                                                               |
| ------------------------------ | ---------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SEP-2640 Skills Extension      | Extensions Track | Final                     | [file](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/2640-skills-extension.md)                                                                                     |
| SEP-2127 MCP Server Cards      | Extensions Track | Final                     | [file](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/2127-mcp-server-cards.md)                                                                                     |
| SEP-3392 Extension Lifecycle   | Process          | Final                     | [file](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3392-extension-lifecycle.md)                                                                                  |
| SEP-3398 Release Cycle Updates | Process          | Accepted                  | [file](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3398-release-cycle-updates.md)                                                                                |
| SEP-3415 Events Extension      | Extensions Track | Final (merged 2026-11-19) | [file](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md), [PR #3415](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3415) |

**Open SEP pull requests with a decision label** (GitHub search on 2026-12-19, labels `accepted`, `in-review`):

- [#2792](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2792) "Per-Request User Language Preference" carries the label `accepted`. The pull request is still open, so the draft does not contain it.
- [#2598](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2598) "Pluggable Transports" carries `in-review`.
- [#2293](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2293) "Add Support for Completions Metadata" carries `in-review`.

**Already in 2026-07-28, relevant to later sections.** SEP-2577 (Final) deprecates Roots, Sampling and Logging as of 2026-07-28. The draft schema marks those types `@deprecated`. ([SEP-2577](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/2577-deprecate-roots-sampling-and-logging.md))

**Not verified.** `docs/specification/versioning.mdx` returned 404 at `4f01812`, so the "current revision" statement on the site was not read from that file.

## 2. Events

### 2.1 Status and location

- Events is SEP-3415, type Extensions Track, status **Final**. ([SEP-3415 L1-L9](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L1-L9))
- The extension identifier is `io.modelcontextprotocol/events`. (same lines)
- The extensions overview lists Events at stage **Beta**, destination "not yet stated". ([OVERVIEW L115-L127](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L115-L127))
- The normative text is in `ext-events` at `specification/beta/events/events.mdx`. It is not in the core spec. ([events.mdx](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/specification/beta/events/events.mdx))
- The `ext-events` README still says "Experimental" and "exploratory". This conflicts with the overview and with the Beta spec header in the same repo. Both statements are reported as found. ([README](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/README.md))
- Under SEP-3392 a Beta extension may make breaking changes, which "should be rare and batched". ([OVERVIEW L22-L26](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L22-L26))
- The owner is the Tasks and Events Working Group (formerly Triggers & Events). ([SEP-3415 L48-L52](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L48-L52))

**Drift between the SEP and the Beta spec.** A word-level diff of the SEP's Specification section against `events.mdx` at `537c03d` shows one wire change: event types gain an optional `title` (added 2026-12-04). Every other difference is a link rewrite, a tense change, or the SEP's security section copied in. ([commit 529e142](https://github.com/modelcontextprotocol/ext-events/commit/529e142))
A TypeScript schema for every wire shape is in `ext-events` at `schema/beta/schema.ts`. ([schema.ts](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/schema/beta/schema.ts))

### 2.2 Wire shape

All line references in this subsection are to `SEP-3415` at `4f01812`.

**Protocol era.** The extension is defined for `2026-07-28` and later only. It is not defined under `2025-11-25` or earlier. ([L37](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L37), [L908-L914](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L908-L914))

**Capability placement.** The server advertises `capabilities.extensions["io.modelcontextprotocol/events"]` in `server/discover`. The settings object has one optional member, `listChanged` (boolean). A client MAY declare the same key in its per-request capabilities. ([L54-L92](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L54-L92))
The SEP states that the top-level `events` capability from the earlier design sketch "is not part of this extension", and that implementations written against the sketch migrate to the `extensions` entry. ([L914](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L914))

**Methods and notifications.**

| Name                                | Kind                      | Purpose                                                                  | Source                                                                                                                                                          |
| ----------------------------------- | ------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events/list`                       | request                   | Lists event types. Paginated.                                            | [L106-L181](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L106-L181) |
| `events/poll`                       | request                   | Poll delivery. One subscription per request.                             | [L238-L303](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L238-L303) |
| `events/stream`                     | long-lived request        | Push delivery. One subscription per request.                             | [L305-L389](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L305-L389) |
| `events/subscribe`                  | request                   | Webhook delivery. Creates or refreshes.                                  | [L425-L467](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L425-L467) |
| `events/unsubscribe`                | request                   | Webhook delivery. Eager cleanup.                                         | [L665-L684](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L665-L684) |
| `notifications/events/active`       | push stream               | Confirms the stream. Carries `cursor`, `truncated`, `heartbeatMs`.       | [L352-L374](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L352-L374) |
| `notifications/events/event`        | push stream               | One `EventOccurrence`.                                                   | same                                                                                                                                                            |
| `notifications/events/error`        | push stream               | Recoverable failure. The stream stays open.                              | same                                                                                                                                                            |
| `notifications/events/heartbeat`    | push stream               | Keepalive. Carries `cursor`.                                             | [L381-L382](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L381-L382) |
| `notifications/events/terminated`   | push stream               | The subscription has ended.                                              | [L715-L733](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L715-L733) |
| `notifications/events/list_changed` | on `subscriptions/listen` | Sent only when the client sets the new filter field `eventsListChanged`. | [L192-L208](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L192-L208) |

**Event type descriptor.** Each entry of `events/list` has `name`, `description`, `delivery` (a non-empty subset of `"poll"`, `"push"`, `"webhook"`), `inputSchema`, `payloadSchema` and optional `_meta`. No delivery mode is mandatory. ([L115-L181](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L115-L181))
The Beta spec adds optional `title`. (see 2.1)
In the Beta schema `name`, `description`, `delivery`, `inputSchema` and `payloadSchema` are required, and `title` and `_meta` are optional. `inputSchema` must have `type: "object"`. ([schema.ts L63-L90](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/schema/beta/schema.ts#L63-L90))

**Event occurrence.** The shape is `{eventId, name, timestamp, data, cursor?, _meta?}`. `eventId` deduplicates within one subscription. ([L223-L236](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L223-L236))

**Results.** Every result carries `resultType: "complete"`. ([L41](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L41))

**Poll.** The request is `{name, arguments, cursor, maxAgeMs?, maxEvents?}`. The response is `{events[], cursor, truncated, hasMore, nextPollMs}`. The server holds no protocol-required state. ([L255-L303](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L255-L303))
In the Beta schema all five response fields are required. ([schema.ts L188-L206](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/schema/beta/schema.ts#L188-L206))

**Push.** The request is `{name, arguments, cursor, maxAgeMs?, heartbeatMs?}`. Every stream notification carries the request id in `_meta["io.modelcontextprotocol/subscriptionId"]`. The server MUST send heartbeats. Server SDKs MUST exempt `events/stream` from any general cap on concurrent requests. ([L333-L385](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L333-L385))

**Webhook subscribe.** The request is `{name, arguments, delivery: {mode: "webhook", url, secret}, cursor, maxAgeMs?, ttlMs?}`. The response is `{id, refreshBefore, cursor, truncated, deliveryStatus?}`. ([L429-L467](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L429-L467))
In the Beta schema `id`, `refreshBefore` (string or null), `cursor` and `truncated` are required, and `deliveryStatus` is optional. ([schema.ts L405-L423](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/schema/beta/schema.ts#L405-L423))

- `delivery.secret` is REQUIRED and is supplied by the **client**. It MUST be `whsec_` plus base64 of 24 to 64 random bytes. The server never generates the secret. ([L461](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L461), [L647](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L647))
- A refresh with a new `delivery.secret` rotates it. The server SHOULD dual-sign for a grace window. ([L499-L506](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L499-L506))
- `ttlMs` omitted means server default. `ttlMs: null` requests no expiry. `refreshBefore: null` grants no expiry, and the server MUST then persist the subscription across restarts. ([L469-L485](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L469-L485))

**Subscription identity.** The key is `(principal, delivery.url, name, arguments)`, with `arguments` compared by canonical JSON. `events/subscribe` and `events/unsubscribe` MUST have an authenticated principal, else `Forbidden`. The derived `id` is a routing handle and is not accepted as input. ([L487-L508](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L487-L508))
There is no method that lists subscriptions. The client owns subscription state. ([L746-L750](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L746-L750))

**Webhook delivery.** Deliveries are a profile of Standard Webhooks: headers `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,` HMAC-SHA256 over `id.timestamp.body`), plus `X-MCP-Subscription-Id`. ([L638-L645](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L638-L645))

- `webhook-id` MUST NOT be derived from `eventId`. It is unique per message and reused across retries. Control envelopes use `msg_<type>_<random>`. ([L640](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L640))
- Each retry MUST regenerate the timestamp and signature. ([L644](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L644))
- The server MUST treat `410` and `413` as non-retryable for that delivery. Bodies SHOULD stay at or under 256 KiB. ([L538](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L538), [L660](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L660))
- The body `cursor` is a safe-to-persist watermark, not the event's own position. ([L537](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L537))
- Control envelopes have a top-level `type`: `gap` (`{type, cursor}`), `terminated` (`{type, error}`) and `verification` (`{type, challenge}`). ([L543-L551](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L543-L551))
- An optional asymmetric signature (`v1a,`, ed25519) may be added. Its public key is published on the Server Card. ([L634](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L634))

**`deliveryStatus`.** It is optional on a refresh response. Fields: `active`, `lastDeliveryAt`, `lastError` (one of `connection_refused`, `timeout`, `tls_error`, `http_4xx`, `http_5xx`, `challenge_failed`), `failedSince`, `throttled`, `retryAfterMs`. ([L553-L615](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L553-L615))
In the Beta schema `active` and `lastError` (nullable) are required when the object is present, and the other fields are optional. ([schema.ts L373-L403](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/schema/beta/schema.ts#L373-L403))

**Cursors and gaps.** Cursors are opaque and server-defined. Replay is optional per event type, and `cursor: null` means no replay. An absent `cursor` equals `null`. `maxAgeMs` bounds replay in all three modes. `truncated: true` is the single gap signal. Webhook mode also sends the `gap` envelope between refreshes. ([L686-L713](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L686-L713))

**Termination.** Push uses `notifications/events/terminated`. Poll uses a JSON-RPC error on the next poll. Webhook uses a signed `terminated` envelope. ([L715-L733](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L715-L733))

**Security requirements (webhook).**

- Callback URLs MUST be `https`. ([L636](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L636))
- SSRF validation MUST run at delivery time. The server connects to the validated IP and keeps the hostname in `Host` and SNI. Deliveries MUST NOT follow redirects. ([L619](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L619))
- The server MUST NOT deliver until the endpoint's intent is confirmed by one of four paths: a verification handshake, an allowlist, out-of-band verification, or a receiver-published `/.well-known/mcp-webhook-receiver.json`. ([L621-L626](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L621-L626))
- Verification is cached per `(principal, url)`. ([L632](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L632))
- Event payloads are untrusted data. ([L939-L947](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L939-L947))
- Receipt of an event does not authorize an action. ([L953-L959](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L953-L959))

**HTTP headers.** On Streamable HTTP the client MUST set `Mcp-Name` to `params.name` on `events/poll`, `events/stream`, `events/subscribe` and `events/unsubscribe`. A mismatch is `400` with `-32020`. Subscription arguments may carry `x-mcp-header`. ([L752-L792](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L752-L792))

**Error codes.** `InvalidParams` `-32602`, `NotFound` `-32023`, `Forbidden` `-32024`, `ResourceExhausted` `-32025`, `Unsupported` `-32026`, `CallbackEndpointError` `-32027`. ([L794-L807](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L794-L807))
The SEP says the codes "are recorded in the core schema". The core draft schema at `4f01812` defines only `-32020`, `-32021` and `-32022`. The five new codes exist in the `ext-events` schema. ([core draft schema L417-L450](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/draft/schema.ts#L417-L450), [ext-events schema L473-L481](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/schema/beta/schema.ts#L473-L481))

**Out of scope in this revision.** Replay from before the subscription, message-queue bindings, a query language for arguments, event-bound prompts, and event schema versioning. ([L898-L906](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/3415-events-extension.md#L898-L906))

### 2.3 OpenAI's subset compared with SEP-3415

OpenAI's page says ChatGPT supports webhook delivery and callback verification "from the draft MCP Events specification". Its link goes to the design sketch, not to SEP-3415. It says polling, streaming, and the `gap` and `terminated` control notifications are not supported. ([OAI-EVENTS, "Before you start"](https://developers.openai.com/plugins/build/mcp-events))

| Point                        | OpenAI page (read 2026-12-19)                                                                                                                | SEP-3415 / Beta spec                                                                                                                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability placement         | Top-level `capabilities.events: {}` in `initialize` or `server/discover`.                                                                    | `capabilities.extensions["io.modelcontextprotocol/events"]`. The top-level key "is not part of this extension".                                                                               |
| Protocol era                 | `initialize`-era versions and `2026-07-28`. The example shows `2025-03-26`.                                                                  | `2026-07-28` and later only.                                                                                                                                                                  |
| Methods                      | `events/list`, `events/subscribe`, `events/unsubscribe`.                                                                                     | Those three plus `events/poll` and `events/stream`.                                                                                                                                           |
| `webhook-id` header          | "The same value as the body's `eventId`."                                                                                                    | MUST NOT be derived from `eventId`.                                                                                                                                                           |
| `CallbackEndpointError` code | `-32015`                                                                                                                                     | `-32027`                                                                                                                                                                                      |
| Result envelope              | The `events/list`, `events/subscribe` and `events/unsubscribe` result examples show no `resultType`. The `server/discover` example shows it. | Every result the extension defines carries `resultType: "complete"`.                                                                                                                          |
| `Mcp-Name` header            | The page does not mention `Mcp-Name` or `Mcp-Method` (text search, 0 hits).                                                                  | The client MUST send `Mcp-Name` on `events/subscribe` and `events/unsubscribe` over Streamable HTTP. SDK 2.6.0 `createMcpHandler` rejects a request without it on `2026-07-28` (section 5.2). |
| Control envelopes            | `verification` only.                                                                                                                         | `verification`, `gap`, `terminated`.                                                                                                                                                          |
| Verification paths           | Handshake.                                                                                                                                   | Handshake, allowlist, out-of-band, or well-known receiver document.                                                                                                                           |

Source for the OpenAI column: [OAI-EVENTS](https://developers.openai.com/plugins/build/mcp-events), sections "Advertise event support", "Create a subscription", "Verify the callback" and "Sign the request". Source for the SEP column: section 2.2.

Points on which both agree: the client-supplied `whsec_` secret, the identity tuple, the deterministic `id`, `refreshBefore`, `ttlMs` and `ttlMs: null`, `cursor` and `truncated`, secret rotation with dual signing, the 256 KiB limit, and SSRF validation at connection time. ([OAI-EVENTS](https://developers.openai.com/plugins/build/mcp-events), "Create a subscription" and "Manage subscriptions")

The client matrix lists ChatGPT, Hermes Agent and OpenClaw as "Webhook", and OpenCode and Docker Agent as "Push". ([MATRIX](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/client-matrix.mdx))

**Not verified.** Whether ChatGPT also reads the `extensions` entry. The OpenAI page documents only the top-level key.

## 3. Annotations

"Annotations" has three separate meanings in the sources. All three are reported.

### 3.1 Core schema: no change

`ToolAnnotations` in the draft schema has exactly five fields: `title`, `readOnlyHint` (default false), `destructiveHint` (default true), `idempotentHint` (default false), `openWorldHint` (default true). ([draft schema L1928-L1970](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/draft/schema.ts#L1928-L1970))
`Annotations` (content and resource annotations) has exactly three fields: `audience` (`Role[]`), `priority` (0 to 1), `lastModified` (ISO 8601 string). ([draft schema L2299-L2329](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/draft/schema.ts#L2299-L2329))
The diff against 2026-07-28 shows no field change in either interface. The only change is two new doc examples for `ToolAnnotations`. (section 1)

### 3.2 Tool Annotations Interest Group: experimental

- SEP-1913 "Trust and Sensitivity Annotations" is an open pull request with labels `SEP`, `draft`, `security`. It is not accepted. ([PR #1913](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/1913))
- SEP-2061 "Action Security Metadata" was closed on 2026-06-13 in favour of the experimental extension. ([sep-disposition.md](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/docs/sep-disposition.md))
- The repository `experimental-ext-tool-annotations` holds two extensions. Both are at stage Experimental. ([README](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/README.md), [OVERVIEW L137-L143](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L137-L143))

| Identifier                                | README status  | Shape                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Source                                                                                                                                                                                 |
| ----------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `io.modelcontextprotocol/data-labels`     | Draft          | Capability `extensions[id] = {schemes: string[]}`. Labels ride in `_meta[id].schemes`, keyed by scheme id. They MAY sit on the `_meta` of any result, of a content block, or of a resource content item. They MUST NOT sit in `structuredContent` or content text. Labels describe a response, so they take no part in `tools/list_changed`. Example schemes: `basic.v1`, `ifc.fides.v1`, `data-class.v1`. It superseded `trust-annotations` on 2026-12-18. | [data-labels.mdx](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/specification/draft/data-labels.mdx)         |
| `io.modelcontextprotocol/action-metadata` | Draft skeleton | A namespaced key on `ToolAnnotations` with `inputMetadata.{destination,sensitivity}`, `returnMetadata.{source,sensitivity}`, `outcome` (`benign`, `consequential`, `irreversible`) and `requiresReview`. Enum sets are not settled.                                                                                                                                                                                                                         | [action-metadata.mdx](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/specification/draft/action-metadata.mdx) |

- `maliciousActivityHint` and propagation rules are out of scope for both extensions. ([README](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/README.md))
- The draft says the group must still decide whether action metadata supersedes or coexists with `destructiveHint` and `readOnlyHint`. ([action-metadata.mdx, "Relationship to existing annotations"](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/specification/draft/action-metadata.mdx))
- The disposition document names four more SEPs. All four pull requests are **closed** as of 2026-12-19: [#1862](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/1862) Tool Resolution, [#1984](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/1984) Comprehensive Tool Annotations, [#2417](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2417) Model Preferences for Tools, and [#2787](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2787) Tool Call Attestation. None of them has a file under `seps/` at `4f01812`. ([sep-disposition.md](https://github.com/modelcontextprotocol/experimental-ext-tool-annotations/blob/559fe7734aa91bd9a34f7772029acb6408b83a64/docs/sep-disposition.md))
- The search for further annotation SEPs was a title search only (`annotation`, `Hint`) over pull requests in the spec repo. A proposal with another title would not appear.
- One other open SEP touches result metadata: [#2419](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2419) "`cache_hint` well-known key in `CallToolResult._meta`", labels `proposal`, `wg-support-needed`.

### 3.3 OpenAI "Annotations": a host UI feature

OpenAI's spec 0.3.0 (2026-12-15) adds a section named "Annotations". It lets users comment on HTML elements and selected text in an MCP App through the Browser Annotation API. It is supported on Desktop only. It defines no tool or content annotation field. ([OAI-SPEC "Annotations"](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/docs/spec.md#annotations), [CHANGELOG 0.3.0](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/CHANGELOG.md))

## 4. Official extensions

### 4.1 Lifecycle and negotiation

- SEP-3392 (Final) defines three stages: Experimental, Beta, Stable. Promotion to core needs a Standards Track SEP. ([OVERVIEW L18-L30](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L18-L30))
- The stage shows in the directory: `specification/experimental/`, `specification/beta/`, `specification/stable/`. ([OVERVIEW L34](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L34))
- An Experimental or Beta extension that makes a breaking change should add or increment a `revision` string in its settings object. A peer that receives an unknown `revision` should not enable the extension. ([OVERVIEW L187](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L187))
- Extensions are disabled by default and need explicit opt-in at every stage. ([OVERVIEW L171-L175](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L171-L175))
- On `2025-11-25` and earlier, `capabilities.extensions` may be carried through `initialize`, but it is not in those published schemas. ([OVERVIEW L269-L277](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L269-L277))

### 4.2 Extensions listed by the overview

Stage is as the overview states it. Identifiers come from the client matrix or the SEP header.

| Extension                        | Identifier                                                 | Stage (overview)             | Repo              | Summary                                                                  |
| -------------------------------- | ---------------------------------------------------------- | ---------------------------- | ----------------- | ------------------------------------------------------------------------ |
| MCP Apps                         | `io.modelcontextprotocol/ui`                               | Stable                       | `ext-apps`        | Interactive UI inline in conversations. SEP-1865.                        |
| OAuth Client Credentials         | `io.modelcontextprotocol/oauth-client-credentials`         | Stable                       | `ext-auth`        | Machine-to-machine auth.                                                 |
| Enterprise-Managed Authorization | `io.modelcontextprotocol/enterprise-managed-authorization` | Stable                       | `ext-auth`        | Centralized access control through an enterprise IdP.                    |
| MCP Tasks                        | `io.modelcontextprotocol/tasks`                            | Beta, to Core                | `ext-tasks`       | Task handle in place of a result, with polling. SEP-2663 (Final).        |
| Skills over MCP                  | `io.modelcontextprotocol/skills`                           | Beta, destination not stated | `ext-skills`      | Agent Skills served as resources. SEP-2640 (Final).                      |
| Server Cards                     | `io.modelcontextprotocol/server-card`                      | Beta, destination not stated | `ext-server-card` | Pre-connection discovery document. SEP-2127 (Final).                     |
| Events                           | `io.modelcontextprotocol/events`                           | Beta, destination not stated | `ext-events`      | Subscribe to upstream events by poll, push or webhook. SEP-3415 (Final). |

Sources: [OVERVIEW L38-L127](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L38-L127), [MATRIX "Extension overview"](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/client-matrix.mdx), SEP headers under [`SPEC/seps`](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/4f01812225e7f3862d9ebf19de6b8e173e253102/seps).

SEP-1046 ("Support OAuth client credentials flow", Final) and SEP-990 ("Enable enterprise IdP policy controls", Final) have titles that match the two auth extensions. That the extensions derive from those SEPs is inferred from the titles and was **not verified** in the ext-auth spec files.

**Stage statements that conflict.** Each side is reported as found.

| Extension    | Overview says | Other source says                                                                                                                                                                                                                           |
| ------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server Cards | Beta          | The `ext-server-card` README says "Experimental ... not an accepted or official MCP extension". ([README](https://github.com/modelcontextprotocol/ext-server-card/blob/28db12c9b4a379489d46e49bf1bd4a991f05c9b7/README.md))                 |
| Events       | Beta          | The `ext-events` README says "Experimental". ([README](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/README.md))                                                                         |
| Tasks        | Beta, to Core | The `ext-tasks` README labels its `2026-07-28` schema "Stable". ([README](https://github.com/modelcontextprotocol/ext-tasks/blob/09781e83a0ff0367b7df591ceb21ad9562d0e229/README.md))                                                       |
| MCP Apps     | Stable        | The `ext-apps` draft spec header says "Status: Draft". The only dated spec is `2026-01-26`. ([draft apps.mdx](https://github.com/modelcontextprotocol/ext-apps/blob/26ea01ca58813901c7af92a801b7752ca4ef8537/specification/draft/apps.mdx)) |

The overview says repositories that predate the lifecycle are still moving to the new layout, and that its tables are the reference for the current stage. ([OVERVIEW L36](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L36))

### 4.3 Per-extension facts

**Tasks.**

- SEP-2663 removes the `2025-11-25` core tasks feature and moves it to this extension. ([SEP-2663](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/2663-tasks-extension.md))
- Methods are `tasks/get`, `tasks/update`, `tasks/cancel`. The result discriminator is `resultType: "task"`. ([tasks.md](https://github.com/modelcontextprotocol/ext-tasks/blob/09781e83a0ff0367b7df591ceb21ad9562d0e229/specification/2026-07-28/tasks.md))
- Task creation is server-directed. The server MUST NOT return a task to a client that did not declare the extension on that request. If it cannot serve without one, it returns `-32021`. (same file, "Capability Negotiation")
- Only `tools/call` supports task-augmented execution. (same file, "Supported Methods")
- A task in `input_required` carries MRTR `inputRequests`, answered through `tasks/update`. (same file)
- The draft differs from the `2026-07-28` text only in link targets. (diff of the two files at `09781e8`)

**Skills.**

- Each file of a skill is an MCP resource, by convention under `skill://`. Methods are `skills/list`, `skills/get`, and the optional `resources/directory/read`. ([SEP-2640](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/2640-skills-extension.md))
- The spec is at `specification/beta/skills.mdx` in `ext-skills`. ([file](https://github.com/modelcontextprotocol/ext-skills/blob/1556add740cef9fb4322ee084f6ecaa4574fdece/specification/beta/skills.mdx))
- The capability settings object was **not verified**: the file was listed but its body was not read.

**Server Cards.**

- A Server Card is a JSON document that describes a remote server's identity and transport endpoints. It omits tool, resource and prompt listings. ([README](https://github.com/modelcontextprotocol/ext-server-card/blob/28db12c9b4a379489d46e49bf1bd4a991f05c9b7/README.md))
- The recommended location is `GET <streamable-http-url>/server-card`. Domain-level discovery uses an AI Catalog at `/.well-known/ai-catalog.json`, with entries of type `application/mcp-server-card+json`. ([discovery.md](https://github.com/modelcontextprotocol/ext-server-card/blob/28db12c9b4a379489d46e49bf1bd4a991f05c9b7/docs/discovery.md))
- `Remote.extensionsInfo` was added on 2026-11-19 (#55). SEP-3415 uses it to publish webhook signing keys and egress IP ranges. ([commit 28db12c](https://github.com/modelcontextprotocol/ext-server-card/commit/28db12c9b4a379489d46e49bf1bd4a991f05c9b7))
- Local-install metadata stays in the MCP Registry `server.json`, not in the card. ([README](https://github.com/modelcontextprotocol/ext-server-card/blob/28db12c9b4a379489d46e49bf1bd4a991f05c9b7/README.md))

**Auth.**

- Stable: Enterprise-Managed Authorization and OAuth Client Credentials, each with a `2026-07-28` revision and a `draft`. ([README](https://github.com/modelcontextprotocol/ext-auth/blob/7b5b697afaf985f029c25b70147c9689d75e0ab6/README.md))
- Experimental: "DPoP Profile for MCP" and "Workload Identity Federation". (same file)
- The identifiers of the two experimental auth extensions were **not verified**.

**MCP Apps.**

- `@modelcontextprotocol/ext-apps` 2.2.0 (2026-12-16) adds three things, all in the draft spec only. ([release v2.2.0](https://github.com/modelcontextprotocol/ext-apps/releases/tag/v2.2.0))
  - `_meta.ui.entrypoints` on a tool, with values `global` and `thread`.
  - `availableDisplayModes` and `preferredDisplayMode` in a UI resource's `_meta.ui`. `appCapabilities.availableDisplayModes` is deprecated.
  - `ui/set-view-state` for view state persistence.
- A text count on the two spec files at `26ea01c` gives: `entrypoints` 7 in draft and 0 in `2026-01-26`; `set-view-state` 9 and 0; `preferredDisplayMode` 11 and 0.
- 2.1.0 (2026-10-27) adds WebMCP interoperability. The draft spec no longer requires double sandboxed iframes. ([release v2.1.0](https://github.com/modelcontextprotocol/ext-apps/releases/tag/v2.1.0))

### 4.4 Experimental repositories

The overview lists five. ([OVERVIEW L135-L143](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/docs/extensions/overview.mdx#L135-L143))

| Repository                          | Summary (overview or repo description)                                                                 | Identifier                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `experimental-ext-interceptors`     | Intercepting, validating and transforming tool calls and resource reads. SEP-2624 is an open draft PR. | not verified                                                                     |
| `experimental-ext-variants`         | A server exposes several variants of itself. SEP-2053. Last commit 2026-05-29.                         | not verified                                                                     |
| `experimental-ext-tool-annotations` | Action metadata and data labels. See 3.2.                                                              | `io.modelcontextprotocol/data-labels`, `io.modelcontextprotocol/action-metadata` |
| `experimental-ext-file-uploads`     | Moving files between a client and a tool out of band.                                                  | not verified                                                                     |
| `experimental-ext-filesystems`      | Listing, search and writes on Resources.                                                               | not verified                                                                     |

### 4.5 Other topics the question named

| Topic                           | Finding                                                                                                                                                                                                            | Source                                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URL-mode elicitation            | `ElicitRequestURLParams` (`mode: "url"`, `message`, `url`) is in the core schema. SEP-1036 is Final. It is core, not an extension.                                                                                 | [draft schema L2846-L2873](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/schema/draft/schema.ts#L2846-L2873) |
| Sampling with tools             | SEP-1577 is Final. Sampling as a whole is deprecated as of 2026-07-28 by SEP-2577.                                                                                                                                 | [SEP-2577](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/4f01812225e7f3862d9ebf19de6b8e173e253102/seps/2577-deprecate-roots-sampling-and-logging.md)  |
| Agents                          | The repo `agents-ig` exists as "Staging grounds for the Agents Working Group". No agents extension is in the overview.                                                                                             | [org repo list](https://github.com/orgs/modelcontextprotocol/repositories)                                                                                                |
| Tool search                     | **Not verified.** A title search of open SEP PRs for "tool search" returned nothing. No broader search was run.                                                                                                    | GitHub search, 2026-12-19                                                                                                                                                 |
| Structured or streaming results | **Not verified** beyond one hit: open PR [#2532](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2532) "Resource Streaming for Binary Content Delivery", labels `proposal`, `wg-support-needed`. | GitHub search, 2026-12-19                                                                                                                                                 |
| Registry                        | The repo `modelcontextprotocol/registry` exists and was pushed on 2026-12-19. Its API and status were **not verified**.                                                                                            | [org repo list](https://github.com/orgs/modelcontextprotocol/repositories)                                                                                                |

## 5. TypeScript SDK

### 5.1 Latest versions on npm (2026-12-19)

| Package                           | Latest | Published  |
| --------------------------------- | ------ | ---------- |
| `@modelcontextprotocol/server`    | 2.6.0  | 2026-12-17 |
| `@modelcontextprotocol/client`    | 2.6.0  | 2026-12-17 |
| `@modelcontextprotocol/core`      | 2.6.0  | 2026-12-17 |
| `@modelcontextprotocol/node`      | 2.1.3  | 2026-12-17 |
| `@modelcontextprotocol/express`   | 2.0.3  | 2026-12-17 |
| `@modelcontextprotocol/ext-apps`  | 2.2.0  | 2026-12-16 |
| `@modelcontextprotocol/ext-tasks` | 0.2.3  | 2026-11-04 |

Source: `npm view <pkg> version time`. Server and client versions after 2.1.0 are 2.2.0 (09-28), 2.3.0 (10-02), 2.3.1 (10-05), 2.4.0 (10-23), 2.5.0 (12-08) and 2.6.0 (12-17).

`@modelcontextprotocol/server@2.6.0` exports the subpaths `./ext/tasks`, `./ext/events`, `./ext/events/node`, `./ext/skills` and `./ext/skills/node`. The client exports `./ext/tasks`, `./ext/events` and `./ext/skills`. (`npm view <pkg> exports`)

### 5.2 Release notes after 2.1.0

Source for each row: the GitHub release `@modelcontextprotocol/server@<version>` at [typescript-sdk releases](https://github.com/modelcontextprotocol/typescript-sdk/releases), with the pull request linked.

**New extension APIs.**

| Version      | Change                                                                                                                                                                                                                                                                                                                                                                                            | PR                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.5.0        | Generic server and client extensions: `{id, setup(ctx)}` passed in `McpServerOptions.extensions` or `ClientOptions.extensions`. `Protocol.use(method, middleware)` wraps a registered handler. Marked experimental.                                                                                                                                                                               | [#2820](https://github.com/modelcontextprotocol/typescript-sdk/pull/2820)                                                                            |
| 2.6.0        | Events (SEP-3415) under `ext/events`. `EventsExtension.registerEvent(name, definition)` serves all five `events/*` methods. `InMemoryWebhookSubscriptionStore` and a `WebhookSubscriptionStore` interface. `nodeWebhookSender()` requires `https`, resolves the host at every send, refuses IANA special-purpose addresses and follows no redirects. The whole Events API is marked experimental. | [#3209](https://github.com/modelcontextprotocol/typescript-sdk/pull/3209)                                                                            |
| 2.6.0        | Events limits stated in the note: served on `2026-07-28` only. Not included: `notifications/events/list_changed` and no-expiry webhook grants. With several replicas, `emit()` reaches push streams and the poll buffer only on the emitting process.                                                                                                                                             | [#3209](https://github.com/modelcontextprotocol/typescript-sdk/pull/3209)                                                                            |
| 2.6.0        | `createMcpHandler` now requires the `Mcp-Name` header on `events/poll`, `events/stream`, `events/subscribe` and `events/unsubscribe` on `2026-07-28`, "whether or not the server serves Events". A missing or mismatched header gets `400` / `-32020`. SDK clients up to 2.5.0 do not send it.                                                                                                    | [#3209](https://github.com/modelcontextprotocol/typescript-sdk/pull/3209)                                                                            |
| 2.6.0        | Tasks (`io.modelcontextprotocol/tasks`) under `ext/tasks`. `new TasksExtension(store)` serves `tasks/get`, `tasks/update`, `tasks/cancel` and binds each task to the creating principal. Marked experimental.                                                                                                                                                                                     | [#2782](https://github.com/modelcontextprotocol/typescript-sdk/pull/2782)                                                                            |
| 2.4.0, 2.6.0 | Skills (SEP-2640) under `ext/skills`. In 2.6.0 `SkillsExtension` is passed in `extensions`, and `attach()` is deprecated.                                                                                                                                                                                                                                                                         | [#3047](https://github.com/modelcontextprotocol/typescript-sdk/pull/3047), [#3066](https://github.com/modelcontextprotocol/typescript-sdk/pull/3066) |
| 2.3.0        | `tasks/get` and `tasks/cancel` may be served on a `2026-07-28` connection when a handler is registered.                                                                                                                                                                                                                                                                                           | [#2599](https://github.com/modelcontextprotocol/typescript-sdk/pull/2599)                                                                            |

**Behaviour changes.**

| Version       | Change                                                                                                                                                                                                                                                       | PR                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.3.0         | A `Server` or `McpServer` serves one connection at a time. A stateless Streamable HTTP transport serves one request. A second `connect()` rejects with `ALREADY_CONNECTED`. `createMcpHandler(buildServer)` with a fresh server per call is unchanged.       | [#2918](https://github.com/modelcontextprotocol/typescript-sdk/pull/2918)                                                                            |
| 2.6.0         | `EventStore` stream IDs are unique per session. A session's GET stream is stored under a UUID in place of `_GET_stream`. `replayEventsAfter` must replay only the stream of the given event. Resuming a stream stored before this release can fail with 400. | [#3365](https://github.com/modelcontextprotocol/typescript-sdk/pull/3365)                                                                            |
| 2.6.0         | Spec-method requests with invalid params are answered `-32602` in place of `-32603`.                                                                                                                                                                         | [#2492](https://github.com/modelcontextprotocol/typescript-sdk/pull/2492)                                                                            |
| 2.5.0         | A tool result with `structuredContent` and no `content` gets a text block with the serialized JSON, in place of `content: []`.                                                                                                                               | [#3153](https://github.com/modelcontextprotocol/typescript-sdk/pull/3153)                                                                            |
| 2.5.0         | `@opentelemetry/api` (`~1.9.0`) is a new dependency of client and server. The `openTelemetry: true` option emits spans and metrics.                                                                                                                          | [#3115](https://github.com/modelcontextprotocol/typescript-sdk/pull/3115)                                                                            |
| 2.6.0         | On pre-2026 connections a non-string `requestState` is ignored in place of answered `-32602`.                                                                                                                                                                | [#3351](https://github.com/modelcontextprotocol/typescript-sdk/pull/3351)                                                                            |
| express 2.0.3 | The Express helper sets `inflate: false`. A request with a `Content-Encoding` other than `identity` gets 415.                                                                                                                                                | [#3355](https://github.com/modelcontextprotocol/typescript-sdk/pull/3355)                                                                            |
| node 2.1.3    | `toNodeHandler` hands an `events/stream` request on with its body as a stream. It cancels a session's response stream as soon as the client disconnects.                                                                                                     | [#3209](https://github.com/modelcontextprotocol/typescript-sdk/pull/3209), [#3336](https://github.com/modelcontextprotocol/typescript-sdk/pull/3336) |

**Other additions.**

| Version | Change                                                                                               | PR                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 2.3.0   | `requireBearerAuth` and `verifyBearerToken` take optional `expectedResource` (token audience check). | [#2929](https://github.com/modelcontextprotocol/typescript-sdk/pull/2929) |
| 2.3.0   | `McpServer` option `maxToolInputElements`. Off by default.                                           | [#2926](https://github.com/modelcontextprotocol/typescript-sdk/pull/2926) |
| 2.3.0   | `allowedOrigins` accepts `<scheme>://*` entries.                                                     | [#2907](https://github.com/modelcontextprotocol/typescript-sdk/pull/2907) |
| 2.4.0   | `ServerEvent` takes optional `params`, which the `subscriptions/listen` router delivers.             | [#3057](https://github.com/modelcontextprotocol/typescript-sdk/pull/3057) |
| 2.5.0   | `logger` option on `Client`, `McpServer` and `createMcpHandler`.                                     | [#2370](https://github.com/modelcontextprotocol/typescript-sdk/pull/2370) |
| 2.5.0   | `ToolCallback` takes an output-schema type parameter.                                                | [#2449](https://github.com/modelcontextprotocol/typescript-sdk/pull/2449) |

**Annotations.** No release note from 2.2.0 to 2.6.0 mentions a new tool or content annotation field. (text search of the six server release notes)

**Not verified.** The `@modelcontextprotocol/client` release notes were not read separately. The 2.3.1 notes and the patch sections of 2.2.0 to 2.5.0 were read only in part.

## 6. OpenAI MCP extensions spec

- The source repository is `openai/mcp-extensions`. Commit `900032d` is dated 2026-09-30. ([commit](https://github.com/openai/mcp-extensions/commit/900032d8bd7c1566202d0cb1666986584f932043))
- `main` is at `8ffe0f6`, dated 2026-12-15. It is 26 commits ahead of `900032d`. ([compare](https://github.com/openai/mcp-extensions/compare/900032d...8ffe0f651cf6118f666f6c3e76904b1d98a86ae9))
- `docs/spec.md` changed by +783 / -413 lines in that range. (same compare)
- Releases in the range: 0.2.0 (2026-10-10), 0.2.1 (2026-10-21), 0.2.2 (2026-12-10), 0.3.0 (2026-12-15). ([CHANGELOG](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/CHANGELOG.md))
- MCP Events is not part of this repository. A text search of `docs/spec.md` for "webhook" returns nothing. OpenAI documents Events on a separate page. (section 2.3)

Changes by area, all from the [CHANGELOG](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/CHANGELOG.md) and [OAI-SPEC](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/docs/spec.md):

| Area                 | Kind | Change                                                                                                                                                                                                                                                                                                       | Release      |
| -------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| Capability placement | Spec | Named capabilities go in `capabilities["extensions"]` on `2026-07-28`, and in `extensions` or legacy `experimental` on `2025-11-25` and earlier. ([OAI-SPEC "Server Capabilities"](https://github.com/openai/mcp-extensions/blob/8ffe0f651cf6118f666f6c3e76904b1d98a86ae9/docs/spec.md#server-capabilities)) | current text |
| Elicitation          | Spec | Multi-round-trip forms. The server MUST require both `elicitation.form` and `extensions["openai/elicitation"].form`. The real schema goes in `_meta["openai/elicitation"].requestedSchema`. The core `requestedSchema` is `{type: "object", properties: {}}`. (`inputRequests`: 0 hits old, 2 new)           | 0.2.0        |
| Elicitation          | Spec | OpenAI-registered servers require `2026-07-28` with MRTR for form elicitation. Earlier versions MUST use `openai/elicitation/create`.                                                                                                                                                                        | current text |
| Elicitation          | Spec | Form steps through `x-openai-groups` (0 hits old, 2 new). Custom submit buttons through `x-openai-accept-options-property` (0 old, 7 new).                                                                                                                                                                   | 0.2.2        |
| Elicitation          | SDK  | Resource pickers replace file pickers. Form options use `x-openai-thumbnail` in place of `x-openai-preview`. Neither version of `spec.md` contains `x-openai-preview`.                                                                                                                                       | 0.2.1, 0.3.0 |
| Elicitation          | SDK  | `createElicitInput` is renamed `createElicitInputLegacy`. For `2026-07-28`, use `requestFormInput`.                                                                                                                                                                                                          | 0.3.0        |
| Mentions             | Spec | Server capability `openai/mentions: {searchTool, searchHint?}` (0 hits old, 3 new). The search tool must set `readOnlyHint: true`. `_meta["openai/extensions"]["mentions/search"]` is deprecated.                                                                                                            | 0.2.0, 0.2.2 |
| Mentions             | SDK  | Mention search accepts only MCP resource links. `ResourceLink[]` is the result type in both spec versions.                                                                                                                                                                                                   | 0.3.0        |
| Settings             | Spec | `title` on an `openai/settings` layout item with `kind: "tool"` is optional, deprecated and ignored.                                                                                                                                                                                                         | 0.2.0        |
| Settings             | SDK  | The `settings` entrypoint type is removed from both SDKs. Layouts use `OpenAISettingsGroup`. Neither term appears in either version of `spec.md`.                                                                                                                                                            | 0.2.0, 0.3.0 |
| Entrypoints          | Spec | New `deepLink` entrypoint (`{type: "deepLink", patterns: string[]}`), Desktop only (0 hits old, 2 new). Site verification uses `/.well-known/openai-deep-link-association.json`.                                                                                                                             | 0.3.0        |
| Entrypoints          | Spec | App-relative deep links through `openai/deepLink`. Navigation through `openai/notifications/navigate` (0 hits old, 2 new).                                                                                                                                                                                   | 0.3.0        |
| Display modes        | SDK  | Picture-in-picture (`pip`), quick actions and `preferredModelDisplayMode` are removed from the SDK. Both spec versions already say ChatGPT does not support `pip`.                                                                                                                                           | 0.3.0        |
| Model context        | Spec | `_meta["openai/group"]` (0 hits old, 4 new), `openai/description`, `openai/title` on context content.                                                                                                                                                                                                        | 0.2.1, 0.2.2 |
| Messages             | Spec | `_meta["openai/message"].send: false` on `ui/message` for editable drafts.                                                                                                                                                                                                                                   | 0.2.0        |
| Sandbox              | Spec | `localNetwork` and `loopbackNetwork` permissions. `openai/occludingRects`. (0 hits old for each)                                                                                                                                                                                                             | 0.2.2        |
| Annotations          | Spec | Browser Annotation API in MCP Apps. Desktop only.                                                                                                                                                                                                                                                            | 0.3.0        |
| Removed section      | Spec | "Plugin Onboarding" is in the `900032d` text (3 hits) and not in the current text (0 hits).                                                                                                                                                                                                                  | n/a          |

"Kind" follows the changelog heading ("Spec changes" or "SDK changes"). Hit counts are text searches of `docs/spec.md` at `900032d` ("old") and at `8ffe0f6` ("new").

The upstream MCP Apps draft now defines `_meta.ui.entrypoints` (`global`, `thread`) and resource-level display modes itself. (section 4.3)

## Delta vs. what the framework already supports

The last column uses only the support list given in the survey brief. "Partial"
means the list names a part of the feature. A cell that says "not in the list"
makes no claim about the code.

| Feature                                                                                              | Source                                             | Status                                                      | Already supported?                                                            |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Spec revision after 2026-07-28                                                                       | Section 1                                          | None exists. Next release targeted late March 2027.         | n/a                                                                           |
| Draft: CIMD reference moves to `-03`                                                                 | Draft changelog                                    | Draft                                                       | No (not in the list)                                                          |
| Draft: `_meta` restored on five request and result types                                             | Draft changelog, #3469                             | Draft                                                       | Partial (`_meta` is listed; these types are not)                              |
| Events capability at `capabilities.extensions["io.modelcontextprotocol/events"]`                     | SEP-3415                                           | Final SEP, Beta extension                                   | No (the list names top-level `capabilities.events`)                           |
| Events settings `listChanged`, `notifications/events/list_changed`, `eventsListChanged` filter       | SEP-3415                                           | Final SEP, Beta extension                                   | No                                                                            |
| `events/list`, `events/subscribe`, `events/unsubscribe` (webhook)                                    | SEP-3415                                           | Final SEP, Beta extension                                   | Partial (listed as OpenAI's subset)                                           |
| Webhook verification challenge                                                                       | SEP-3415                                           | Final SEP, Beta extension                                   | Yes (signed challenge is listed)                                              |
| Webhook verification by allowlist, out-of-band, or `/.well-known/mcp-webhook-receiver.json`          | SEP-3415                                           | Final SEP, Beta extension                                   | No (not in the list)                                                          |
| `events/poll` (poll delivery)                                                                        | SEP-3415                                           | Final SEP, Beta extension                                   | No                                                                            |
| `events/stream` and `notifications/events/{active,event,error,heartbeat,terminated}` (push delivery) | SEP-3415                                           | Final SEP, Beta extension                                   | No                                                                            |
| `gap` and `terminated` webhook envelopes                                                             | SEP-3415                                           | Final SEP, Beta extension                                   | No                                                                            |
| `deliveryStatus` on refresh                                                                          | SEP-3415                                           | Final SEP, Beta extension (optional)                        | No                                                                            |
| Cursor replay, `maxAgeMs`, `truncated`                                                               | SEP-3415                                           | Final SEP, Beta extension (replay optional per event type)  | No                                                                            |
| Events error codes `-32023` to `-32027`                                                              | SEP-3415, ext-events schema                        | Final SEP, Beta extension                                   | No (not in the list)                                                          |
| `webhook-id` not derived from `eventId`                                                              | SEP-3415                                           | Final SEP, Beta extension. OpenAI's page says the opposite. | Not in the list                                                               |
| `Mcp-Name` header on `events/*` over Streamable HTTP                                                 | SEP-3415; enforced by SDK 2.6.0 `createMcpHandler` | Final SEP; SDK released                                     | No (not in the list)                                                          |
| Optional `title` on event types                                                                      | ext-events `529e142`                               | Beta                                                        | No (not in the list)                                                          |
| Optional `v1a,` asymmetric webhook signature, keys on the Server Card                                | SEP-3415                                           | Final SEP, Beta extension (optional)                        | No                                                                            |
| Core `ToolAnnotations` fields                                                                        | Draft schema                                       | Unchanged since 2026-07-28                                  | Yes (tool `annotations` are listed)                                           |
| Core content and resource `Annotations` (`audience`, `priority`, `lastModified`)                     | Draft schema                                       | Unchanged since 2026-07-28                                  | Not in the list                                                               |
| `io.modelcontextprotocol/data-labels`                                                                | experimental-ext-tool-annotations                  | Experimental draft                                          | No                                                                            |
| `io.modelcontextprotocol/action-metadata`                                                            | experimental-ext-tool-annotations                  | Experimental draft skeleton                                 | No                                                                            |
| SEP-1913 Trust and Sensitivity Annotations                                                           | PR #1913                                           | Open draft                                                  | No                                                                            |
| Tasks extension `io.modelcontextprotocol/tasks`                                                      | SEP-2663, ext-tasks                                | Final SEP; Beta, to Core                                    | No                                                                            |
| Skills extension `io.modelcontextprotocol/skills`                                                    | SEP-2640, ext-skills                               | Final SEP; Beta                                             | No                                                                            |
| Server Cards `io.modelcontextprotocol/server-card`                                                   | SEP-2127, ext-server-card                          | Final SEP; Beta per overview, Experimental per repo README  | No                                                                            |
| OAuth Client Credentials extension                                                                   | ext-auth                                           | Stable                                                      | No (the list names resource-server bearer auth only)                          |
| Enterprise-Managed Authorization extension                                                           | ext-auth                                           | Stable                                                      | No                                                                            |
| DPoP profile, Workload Identity Federation                                                           | ext-auth                                           | Experimental                                                | No                                                                            |
| MCP Apps `_meta.ui.entrypoints`                                                                      | ext-apps draft, ext-apps 2.2.0                     | Draft spec; SDK released                                    | Partial (MCP Apps and `_meta.ui` are listed; this field is not)               |
| MCP Apps resource `availableDisplayModes`, `preferredDisplayMode`                                    | ext-apps draft, ext-apps 2.2.0                     | Draft spec; SDK released                                    | Partial (same reason)                                                         |
| MCP Apps `ui/set-view-state`                                                                         | ext-apps draft, ext-apps 2.2.0                     | Draft spec; SDK released                                    | Not in the list (widget-side API)                                             |
| URL-mode elicitation                                                                                 | Core schema, SEP-1036                              | Final, in core                                              | No (the list names form mode only)                                            |
| Roots, Sampling, Logging deprecated                                                                  | SEP-2577                                           | Final, in 2026-07-28                                        | Not in the list                                                               |
| SEP-2792 Per-Request User Language Preference                                                        | PR #2792                                           | Accepted, not merged                                        | No                                                                            |
| SDK `server`/`client` 2.6.0, `node` 2.1.3, `express` 2.0.3, `ext-apps` 2.2.0                         | npm                                                | Released                                                    | Partial (the list names `^2.1.0` and ext-apps v2)                             |
| SDK generic `extensions` option and `Protocol.use` middleware                                        | SDK 2.5.0 #2820                                    | Released, experimental                                      | No (not in the list)                                                          |
| SDK `ext/events`, `ext/tasks`, `ext/skills`                                                          | SDK 2.4.0 to 2.6.0                                 | Released, experimental (Skills API stable except wiring)    | No                                                                            |
| SDK `EventStore` stream IDs unique per session                                                       | SDK 2.6.0 #3365                                    | Released                                                    | Partial (a resumable SSE event store is listed; this contract change is not)  |
| SDK one connection per `McpServer`                                                                   | SDK 2.3.0 #2918                                    | Released                                                    | Not in the list (`createMcpHandler` is listed and is unaffected per the note) |
| OpenAI spec 0.2.0 to 0.3.0 (26 commits after `900032d`)                                              | openai/mcp-extensions `8ffe0f6`                    | Released by OpenAI                                          | Partial (tracked at `900032d`)                                                |
| OpenAI `deepLink` entrypoint, `openai/deepLink`, `openai/notifications/navigate`                     | OAI-SPEC 0.3.0                                     | Released by OpenAI                                          | No                                                                            |
| OpenAI form groups and accept options                                                                | OAI-SPEC 0.2.2                                     | Released by OpenAI                                          | No (after `900032d`)                                                          |
| OpenAI `openai/mentions` capability with `searchHint`                                                | OAI-SPEC 0.2.0, 0.2.2                              | Released by OpenAI                                          | No (after `900032d`)                                                          |
| OpenAI multi-round-trip elicitation rules                                                            | OAI-SPEC 0.2.0                                     | Released by OpenAI                                          | No (after `900032d`)                                                          |
| OpenAI "Annotations" (Browser Annotation API)                                                        | OAI-SPEC 0.3.0                                     | Released by OpenAI, Desktop only                            | No                                                                            |
| OpenAI Events page vs SEP-3415 (capability key, `webhook-id`, `-32015`, era)                         | Section 2.3                                        | The two sources conflict                                    | Partial (the list names OpenAI's subset)                                      |

## Items not verified

- The "current revision" statement on the spec site (`versioning.mdx` returned 404).
- Whether ChatGPT reads `capabilities.extensions["io.modelcontextprotocol/events"]`.
- The Skills capability settings object.
- Identifiers of the interceptors, variants, file-uploads and filesystems experimental extensions, and of the two experimental auth extensions.
- Any proposal for tool search or for structured or streaming tool results, beyond title searches of open SEP pull requests.
- The MCP Registry's API and status.
- The `@modelcontextprotocol/client` release notes, and the patch sections of SDK 2.2.0 to 2.5.0 in full.
