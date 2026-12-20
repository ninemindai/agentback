// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  createRequestStateCodec,
  inputResponse,
  type RequestStateCodec,
} from '@modelcontextprotocol/server';
import {
  AgentError,
  ErrorCodes,
  schemaToOpenApiSchema,
  standardParse,
  type InferSchema,
  type SchemaLike,
} from '@agentback/openapi';

/** The `inputRequests` key `confirm:` uses; reserved for every tool. */
export const CONFIRM_REQUEST_KEY = 'confirm';

/** The client extension id that unlocks an elicitation's `extended` form. */
export const OPENAI_ELICITATION_EXTENSION = 'openai/elicitation';

// ---- the caller ------------------------------------------------------------

/**
 * What the server knows about the client behind the current request. Bound
 * per request as `MCPBindings.REQUEST_CLIENT` by the SDK `tools/call` handler;
 * absent on an in-process `callTool`.
 */
export interface RequestClient {
  /** `modern` for the 2026-07-28 revision, `legacy` for the 2025 era. */
  era: 'modern' | 'legacy';
  /**
   * The client's declared capabilities: from the 2026 per-request envelope, or
   * from `initialize` on a 2025 connection. `undefined` means **unknown**, not
   * "none" — a stateless 2025 request never carried them.
   */
  capabilities?: Record<string, unknown>;
  /** The client's `clientInfo`, when the transport saw one. */
  info?: {name?: string; version?: string; [k: string]: unknown};
  /**
   * Whether a server→client round trip can happen on this request: true for
   * the 2026 era, 2025 sessions and stdio; false for a stateless 2025 request,
   * which has no connection to send a request on.
   */
  canRoundTrip: boolean;
}

/**
 * Whether the client declared extension `id`, in `extensions` (the 2026 shape)
 * or `experimental` (where 2025-era hosts put it). A hint for choosing a
 * presentation, never a permission. It is the loose test; when a spec names
 * the exact place and member, use {@link declaresExtensionCapability}.
 */
export function hasClientExtension(
  client: RequestClient | undefined,
  id: string,
): boolean {
  const caps = client?.capabilities;
  if (!caps) return false;
  const pick = (k: string) =>
    (caps[k] as Record<string, unknown> | undefined)?.[id] !== undefined;
  return pick('extensions') || pick('experimental');
}

/**
 * Which elicitation modes a client declared, read the way the SDK reads
 * them: `elicitation.url` is URL mode; `elicitation.form` is form mode; a
 * bare `elicitation: {}` (neither member) means form only. Use this instead
 * of testing that `capabilities.elicitation` is present — a client that
 * declares only `{url: {}}` passes that test and cannot show a form.
 */
export function clientElicitModes(
  client: Pick<RequestClient, 'capabilities'> | undefined,
): {form: boolean; url: boolean} {
  const declared = client?.capabilities?.elicitation;
  if (declared === undefined || declared === null || declared === false) {
    return {form: false, url: false};
  }
  if (typeof declared !== 'object') return {form: true, url: false};
  const e = declared as {form?: unknown; url?: unknown};
  const url = e.url !== undefined;
  return {form: e.form !== undefined || !url, url};
}

// ---- forms and the elicitor ------------------------------------------------

/**
 * One question for the user.
 *
 * - `standard` is a **flat** Zod object (string, number, integer, boolean or
 *   enum fields): the restricted form every client that can elicit renders.
 * - `extended` is an optional raw JSON Schema for 2026-era clients that
 *   declare `capabilities.extensions["openai/elicitation"].form`. It travels
 *   under `_meta["openai/elicitation"].requestedSchema`, beside an empty
 *   core schema (OpenAI spec 0.3.0); every other client gets `standard`. It
 *   must produce an answer `standard` accepts — the answer is validated
 *   against `standard` either way.
 */
export interface ElicitForm<S extends SchemaLike = SchemaLike> {
  /** What the host shows above the form. */
  message: string;
  standard?: S;
  extended?: Record<string, unknown>;
}

/**
 * A request for the user to open a URL: a consent screen, a payment page, a
 * sign-in. The host shows it to the user; it never reaches the model.
 */
export interface ElicitUrl {
  /** What the host shows next to the link. */
  message: string;
  /** `https:`, or `http:` on a loopback host for development. */
  url: string;
}

/** The validated answer to an {@link ElicitForm}. */
export type ElicitAnswer<F> =
  F extends ElicitForm<infer S>
    ? S extends SchemaLike
      ? InferSchema<S>
      : unknown
    : unknown;

/**
 * Ask the user something mid-call. Inject with
 * `@inject(MCPBindings.ELICIT) elicit: Elicitor` at slot 1+.
 *
 * The tool body **re-runs from the top** each round, on every era: an `ask`
 * whose answer is not here yet suspends the call, and the next round replays
 * earlier answers. So ask **before** any side effect, and wrap expensive
 * work that must precede an ask in {@link Elicitor.once}.
 *
 * @experimental Phase 2 of docs/proposals/host-extensions.md.
 */
export interface Elicitor {
  /**
   * The answer to `key`, or suspend the call to ask for it. A declined or
   * cancelled answer throws `AgentError` `elicitation_declined`.
   */
  ask<F extends ElicitForm>(key: string, form: F): Promise<ElicitAnswer<F>>;
  /**
   * Ask the user to open `url`, or suspend the call to ask. Resolves when
   * the user **agrees to open it**; a declined or cancelled answer throws
   * `AgentError` `elicitation_declined`.
   *
   * **Accept does not mean the flow at that URL finished.** The user may
   * still be on the payment page. So: check for the outcome first, ask only
   * when it is missing, and after `url` resolves check again and return a
   * retryable `AgentError` if it is still missing. The accept is remembered
   * across the rounds of this one call only; a new call asks again unless
   * your own check finds the outcome.
   *
   * The client must declare `capabilities.elicitation.url`; otherwise this
   * throws `elicitation_unavailable`. Do not fall back to returning the link
   * as tool output: that shows it to the model.
   *
   * Keep `url` the same in every round. The tool body runs again after the
   * accept, and the accept is stored by key, not by URL: a value made new on
   * each run (a random `state`) is not the one the user opened. Derive it
   * from the input or a stored record, not from {@link Elicitor.once}.
   *
   * @example
   *   if (!(await payments.find(orderId))) {
   *     await elicit.url('pay', {message: 'Pay for the order', url});
   *     if (!(await payments.find(orderId))) {
   *       throw new AgentError('Payment not finished yet. Call again.', {
   *         code: 'payment_pending', status: 409, retryable: true,
   *       });
   *     }
   *   }
   */
  url(key: string, request: ElicitUrl): Promise<void>;
  /** Several questions in one round; suspends once for every missing answer. */
  askAll<M extends Record<string, ElicitForm>>(
    forms: M,
  ): Promise<{[K in keyof M]: ElicitAnswer<M[K]>}>;
  /**
   * Run `fn` once per call, not once per round: the first round stores its
   * JSON result in the signed request-state envelope, and later rounds
   * replay it instead of running `fn` again — so a lookup, a search or a
   * paid model call that must happen before an `ask` is neither repeated nor
   * re-billed.
   *
   * - The result must be plain JSON (it travels to the client and back) and,
   *   with every other `once` result in the call, at most 32 KiB.
   * - The envelope is signed, **not encrypted**: the client can read what
   *   you store. Never pass a secret through `once`.
   * - Every round, the first included, gets the **JSON form** of the result
   *   (a `Date` is an ISO string, a `Map` is `{}`, `NaN` is `null`).
   * - A throw is not stored; the next round runs `fn` again.
   * - It is not single-use: a caller may replay a round's envelope on a new
   *   call with the same input within its hour, and so choose among results
   *   the server produced for that tool, input and caller. Do not use it for
   *   freshness- or authorization-sensitive data you do not re-check.
   * - Each key is used once per call, like an `ask` key.
   * - With nobody to ask (an in-process call), `fn` simply runs.
   */
  once<T>(key: string, fn: () => T | Promise<T>): Promise<T>;
}

/** The ceiling on one call's stored {@link Elicitor.once} results, in bytes. */
export const ONCE_MAX_BYTES = 32 * 1024;

const INPUT_REQUIRED = Symbol.for('agentback.mcp.inputRequired');

/**
 * Thrown by {@link Elicitor.ask} to suspend a call. Rethrow it: a tool that
 * catches errors must let this one through (`if (isInputRequired(e)) throw e`).
 */
export class InputRequiredSignal extends Error {
  readonly [INPUT_REQUIRED] = true;
  constructor(readonly keys: string[]) {
    super(
      `MCP elicitation pending for ${keys.map(k => `'${k}'`).join(', ')} — ` +
        `this signal suspends the call and must not be caught.`,
    );
    this.name = 'InputRequiredSignal';
  }
}

/**
 * A programming error in how a tool uses elicitation (asking after streaming,
 * a reserved or duplicate key, a non-flat form). Never swallowed into the
 * "tool swallowed the signal" diagnosis: it names the real mistake.
 */
export class ElicitMisuseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ElicitMisuseError';
  }
}

/** True for the signal {@link Elicitor.ask} throws to suspend a call. */
export function isInputRequired(err: unknown): err is InputRequiredSignal {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as {[INPUT_REQUIRED]?: unknown})[INPUT_REQUIRED] === true
  );
}

/** A question waiting for the user, recorded by an ask that suspended. */
export type PendingAsk =
  {kind: 'form'; form: ElicitForm} | {kind: 'url'; request: ElicitUrl};

/**
 * The pending questions as the tool wrote them, for an error message:
 * `elicit.ask('a', 'b')`, `elicit.url('pay')`, or both joined by "and".
 */
export function describePending(pending: Map<string, PendingAsk>): string {
  const keys = (kind: PendingAsk['kind']) =>
    [...pending]
      .filter(([, p]) => p.kind === kind)
      .map(([k]) => `'${k}'`)
      .join(', ');
  const forms = keys('form');
  const urls = keys('url');
  return [
    ...(forms ? [`elicit.ask(${forms})`] : []),
    ...(urls ? [`elicit.url(${urls})`] : []),
  ].join(' and ');
}

/** Throw unless `url` is absolute and `https:` (or `http:` on loopback). */
function assertElicitUrl(key: string, url: unknown): void {
  const bad = (why: string): never => {
    throw new ElicitMisuseError(
      `elicit.url('${key}'): url ${why} (got ${JSON.stringify(url)}). ` +
        `Pass an absolute https: URL; http: is allowed on localhost only.`,
    );
  };
  if (typeof url !== 'string' || !url) bad('must be a string');
  let parsed: URL | undefined;
  try {
    parsed = new URL(url as string);
  } catch {
    bad('must be an absolute URL');
  }
  const host = parsed!.hostname;
  const loopback =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    host === '[::1]';
  if (
    parsed!.protocol !== 'https:' &&
    !(parsed!.protocol === 'http:' && loopback)
  ) {
    bad('must use https:');
  }
}

/**
 * The per-request elicitor and its bookkeeping. The dispatcher reads
 * `pending` and `answers` after the tool body suspends.
 */
export interface ElicitSession extends Elicitor {
  readonly pending: Map<string, PendingAsk>;
  /** Every answer known this round: replayed ones plus newly accepted ones. */
  readonly answers: Record<string, unknown>;
  /** {@link Elicitor.once} results: replayed ones plus this round's. */
  readonly memo: Record<string, unknown>;
}

/** Throw unless `form.standard` lowers to a flat object of primitives. */
export function assertFlatForm(key: string, form: ElicitForm): void {
  if (!form.standard) {
    if (!form.extended) {
      throw new ElicitMisuseError(
        `elicit.ask('${key}'): a form needs a standard schema, an extended ` +
          `schema, or both`,
      );
    }
    return;
  }
  const json = schemaToOpenApiSchema(form.standard) as {
    type?: unknown;
    properties?: Record<string, {type?: unknown; items?: {enum?: unknown}}>;
  };
  if (json.type !== 'object' || !json.properties) {
    throw new ElicitMisuseError(
      `elicit.ask('${key}'): standard must be a z.object(...) — elicitation ` +
        `forms are a flat object of fields`,
    );
  }
  for (const [name, prop] of Object.entries(json.properties)) {
    const t = prop.type;
    const primitive =
      t === 'string' || t === 'number' || t === 'integer' || t === 'boolean';
    const enumArray = t === 'array' && Array.isArray(prop.items?.enum);
    if (!primitive && !enumArray) {
      throw new ElicitMisuseError(
        `elicit.ask('${key}'): field '${name}' is not a primitive — ` +
          `elicitation forms allow string, number, integer, boolean and enum ` +
          `fields only`,
      );
    }
  }
}

/**
 * Build the per-request elicitor. `replayed` holds answers sealed into an
 * earlier round's request state; `responses` is this round's `inputResponses`.
 */
export function createElicitSession(
  replayed: Record<string, unknown>,
  responses: Record<string, unknown> | undefined,
  replayedMemo: Record<string, unknown> = {},
): ElicitSession {
  const pending = new Map<string, PendingAsk>();
  const answers: Record<string, unknown> = {...replayed};
  const asked = new Set<string>();
  const memo: Record<string, unknown> = {...replayedMemo};
  const onceKeys = new Set<string>();

  /** The rules every question shares: no reserved key, one use per key. */
  function claim(api: 'ask' | 'url', key: string): void {
    if (key === CONFIRM_REQUEST_KEY) {
      throw new ElicitMisuseError(
        `elicit.${api}('${key}'): the '${CONFIRM_REQUEST_KEY}' key is reserved ` +
          `for confirm: tools — pick another key`,
      );
    }
    if (asked.has(key)) {
      throw new ElicitMisuseError(
        `elicit.${api}('${key}'): asked twice in one call — use a distinct key ` +
          `per question`,
      );
    }
    asked.add(key);
  }

  /** This round's accepted answer to `key`; `undefined` when not answered. */
  function accepted(key: string): {content?: unknown} | undefined {
    const answer = inputResponse(responses ?? {}, key);
    if (answer.kind !== 'elicit') return undefined;
    if (answer.action !== 'accept') {
      throw new AgentError(
        `The user ${answer.action === 'cancel' ? 'cancelled' : 'declined'} ` +
          `the '${key}' question, so the tool did not finish.`,
        {code: ErrorCodes.ELICITATION_DECLINED, status: 409, retryable: false},
      );
    }
    return answer;
  }

  /** True when the user agreed to open the URL; false records it pending. */
  function resolveUrl(key: string, request: ElicitUrl): boolean {
    claim('url', key);
    if (typeof request?.message !== 'string' || !request.message) {
      throw new ElicitMisuseError(
        `elicit.url('${key}'): message must be a non-empty string (got ` +
          `${JSON.stringify(request?.message)}). Say what the user will do ` +
          `at the URL.`,
      );
    }
    assertElicitUrl(key, request.url);
    // An accept sealed into an earlier round: do not ask again.
    if (answers[key] === true) return true;
    if (!accepted(key)) {
      pending.set(key, {kind: 'url', request});
      return false;
    }
    answers[key] = true;
    return true;
  }

  /** The answer for `key`, or `undefined` to record it as pending. */
  function resolve(key: string, form: ElicitForm): unknown {
    claim('ask', key);
    assertFlatForm(key, form);
    // A form answer is an object. `true` is a URL accept sealed under this
    // key by an earlier round: it is not an answer to a form, so ask.
    if (key in answers && answers[key] !== true) return answers[key];

    const answer = accepted(key);
    if (!answer) {
      pending.set(key, {kind: 'form', form});
      return undefined;
    }
    let content: unknown = answer.content ?? {};
    if (form.standard) {
      const parsed = standardParse(form.standard, content);
      if (!parsed.success) {
        throw new AgentError(
          `The answer to the '${key}' question failed validation.`,
          {code: ErrorCodes.INVALID_INPUT, issues: parsed.issues},
        );
      }
      content = parsed.data;
    }
    answers[key] = content;
    return content;
  }

  return {
    pending,
    answers,
    memo,
    async once<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
      if (typeof key !== 'string' || !key) {
        throw new ElicitMisuseError('elicit.once(key): key must be a string');
      }
      if (onceKeys.has(key)) {
        throw new ElicitMisuseError(
          `elicit.once('${key}'): used twice in one call — use a distinct key`,
        );
      }
      onceKeys.add(key);
      if (Object.hasOwn(memo, key)) return structuredClone(memo[key]) as T;
      const value = await fn();
      const json = onceJson(key, value);
      memo[key] = JSON.parse(json);
      const size = new TextEncoder().encode(JSON.stringify(memo)).length;
      if (size > ONCE_MAX_BYTES) {
        delete memo[key];
        // Not stored, so the key is free again — a retry is not a reuse.
        onceKeys.delete(key);
        throw new ElicitMisuseError(
          `elicit.once('${key}'): the stored results reach ${size} bytes, ` +
            `over the ${ONCE_MAX_BYTES}-byte limit — they travel to the ` +
            `client and back every round. Store an id and re-fetch instead.`,
        );
      }
      // The JSON form, not `value`: every round must see the same value, and
      // later rounds can only replay JSON (a Date would come back a string).
      return structuredClone(memo[key]) as T;
    },
    async ask<F extends ElicitForm>(key: string, form: F) {
      const value = resolve(key, form);
      if (pending.size) throw new InputRequiredSignal([...pending.keys()]);
      return value as ElicitAnswer<F>;
    },
    async url(key: string, request: ElicitUrl) {
      resolveUrl(key, request);
      if (pending.size) throw new InputRequiredSignal([...pending.keys()]);
    },
    async askAll<M extends Record<string, ElicitForm>>(forms: M) {
      const out: Record<string, unknown> = {};
      for (const [key, form] of Object.entries(forms)) {
        out[key] = resolve(key, form);
      }
      if (pending.size) throw new InputRequiredSignal([...pending.keys()]);
      return out as {[K in keyof M]: ElicitAnswer<M[K]>};
    },
  };
}

/** `value` as JSON, or an {@link ElicitMisuseError} naming the key. */
function onceJson(key: string, value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch (err) {
    throw new ElicitMisuseError(
      `elicit.once('${key}'): the result is not JSON (${(err as Error).message})`,
    );
  }
  if (json === undefined) {
    throw new ElicitMisuseError(
      `elicit.once('${key}'): the result is not JSON (got ${typeof value})`,
    );
  }
  return json;
}

/**
 * The app-level default for `MCPBindings.ELICIT`, so injection never fails
 * outside an MCP request (an in-process `callTool`, a unit test): any ask
 * throws `elicitation_unavailable`.
 */
export const unavailableElicitor: Elicitor = {
  // Nobody can be asked, so there is no later round to replay into.
  async once(_key, fn) {
    return fn();
  },
  async ask(key) {
    throw elicitationUnavailable(`elicit.ask('${key}')`);
  },
  async url(key) {
    throw elicitationUnavailable(`elicit.url('${key}')`);
  },
  async askAll(forms) {
    throw elicitationUnavailable(
      `elicit.askAll(${Object.keys(forms)
        .map(k => `'${k}'`)
        .join(', ')})`,
    );
  },
};

/** Why a caller cannot be asked. */
export type UnavailableCause =
  | 'in-process'
  | 'stateless'
  | 'no-capability'
  | 'no-form'
  | 'no-url'
  | 'no-request';

const UNAVAILABLE_REASONS: Record<UnavailableCause, string> = {
  'in-process':
    'it was called in-process (callTool, an agent turn or the CLI), which ' +
    'has no user to ask. Call it through an MCP client instead.',
  stateless:
    'this is a stateless 2025-era request, which cannot carry a ' +
    "server-to-client request. The default installMcpHttp mount ('both') " +
    "serves 2025 clients statelessly: use protocol: 'legacy', stdio, or a " +
    '2026-07-28 client.',
  'no-capability': 'the client did not declare the elicitation capability.',
  'no-form':
    'the client declared capabilities.elicitation.url only, not ' +
    'capabilities.elicitation.form, so it cannot show a form. Use a client ' +
    'that supports form elicitation.',
  'no-url':
    'the client did not declare capabilities.elicitation.url, so it cannot ' +
    'be asked to open a URL. Use a client that supports URL elicitation; do ' +
    'not return the link as tool output, which would show it to the model.',
  'no-request':
    'there is no MCP request here. Inject MCPBindings.ELICIT as a @tool ' +
    "method parameter, not into a constructor or a service: the tool's own " +
    'request binds the real elicitor.',
};

/** `AgentError` for a caller that cannot answer an elicitation. */
export function elicitationUnavailable(
  what: string,
  cause: UnavailableCause = 'no-request',
): AgentError {
  return new AgentError(
    `${what} needs the user, but this caller cannot be asked: ` +
      UNAVAILABLE_REASONS[cause],
    {code: ErrorCodes.ELICITATION_UNAVAILABLE, status: 422, retryable: false},
  );
}

// ---- request state ---------------------------------------------------------

/**
 * The one framework-owned `requestState` payload, shared by `confirm:` and
 * elicitation so a single verify covers both. Signed (HMAC), not encrypted:
 * nothing secret goes in it.
 *
 * - `tool`, `fp` (input fingerprint) and `sub` (the caller) bind it to one
 *   call, so state minted for one tool, input or caller is refused for
 *   another.
 * - `confirm` is a `ConfirmationStore` token awaiting a human answer.
 * - `confirmed` is a fresh store token issued after an accepted confirmation,
 *   carried while the tool's own questions are pending. The store stays the
 *   single-use authority: a replayed envelope fails `store.verify`.
 * - `answers` are earlier rounds' validated answers. A retry carries only the
 *   latest round's `inputResponses`, so without these a second `ask` would
 *   lose the first answer and loop.
 */
export interface RequestStatePayload {
  v: 1;
  tool: string;
  fp: string;
  /** The caller it was minted for (transport client or principal). */
  sub?: string;
  confirm?: string;
  confirmed?: string;
  answers?: Record<string, unknown>;
  /** {@link Elicitor.once} results, replayed on the next round. */
  once?: Record<string, unknown>;
}

const codecs = new Map<string, RequestStateCodec<RequestStatePayload>>();

/** The codec for `key` (at least 32 bytes), memoized per key and TTL. */
export function requestStateCodec(
  key: string | Uint8Array,
  ttlSeconds = 3600,
): RequestStateCodec<RequestStatePayload> {
  const id =
    (typeof key === 'string' ? `s:${key}` : `b:${[...key].join(',')}`) +
    `#${ttlSeconds}`;
  let codec = codecs.get(id);
  if (!codec) {
    codec = createRequestStateCodec<RequestStatePayload>({key, ttlSeconds});
    codecs.set(id, codec);
  }
  return codec;
}

/** A random per-process request-state key (hex, 32 bytes of entropy). */
export function randomRequestStateKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** The core schema an extended form is sent with: an empty object. */
const EMPTY_FORM_SCHEMA = {type: 'object', properties: {}} as const;

/**
 * Whether the client declared `member` of extension `id` under
 * `capabilities.extensions` — and only there. The strict test, for a spec
 * that names the exact place and member (OpenAI 0.3.0 requires
 * `extensions["openai/elicitation"].form`). {@link hasClientExtension} is
 * the loose one: it also reads `experimental` and asks for no member.
 */
export function declaresExtensionCapability(
  client: Pick<RequestClient, 'capabilities'> | undefined,
  id: string,
  member: string,
): boolean {
  const extensions = client?.capabilities?.extensions;
  if (extensions === null || typeof extensions !== 'object') return false;
  const declared = (extensions as Record<string, unknown>)[id];
  return (
    declared !== null &&
    typeof declared === 'object' &&
    (declared as Record<string, unknown>)[member] !== undefined
  );
}

/**
 * Lower a form to the `elicitation/create` params the client renders.
 *
 * An extended form (OpenAI spec 0.3.0) travels with an **empty** core
 * `requestedSchema` and the real schema under
 * `_meta["openai/elicitation"].requestedSchema`, so a client that does not
 * know the extension never tries to render a schema it cannot.
 */
export function elicitParamsFor(
  key: string,
  form: ElicitForm,
  client: RequestClient | undefined,
): {
  requestedSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
} {
  // 2026 only: on a 2025 connection OpenAI's extended forms travel on their
  // own method (`openai/elicitation/create`), which the SDK shim does not send.
  if (
    form.extended &&
    client?.era === 'modern' &&
    declaresExtensionCapability(client, OPENAI_ELICITATION_EXTENSION, 'form')
  ) {
    return {
      requestedSchema: {...EMPTY_FORM_SCHEMA, properties: {}},
      _meta: {
        [OPENAI_ELICITATION_EXTENSION]: {requestedSchema: form.extended},
      },
    };
  }
  if (form.standard) {
    return {
      requestedSchema: schemaToOpenApiSchema(form.standard) as Record<
        string,
        unknown
      >,
    };
  }
  throw new AgentError(
    `The '${key}' question has only an extended form, which needs a ` +
      `2026-era client declaring ` +
      `capabilities.extensions['${OPENAI_ELICITATION_EXTENSION}'].form. ` +
      `Add a standard form for every other client.`,
    {code: ErrorCodes.ELICITATION_UNSUPPORTED, status: 422, retryable: false},
  );
}
