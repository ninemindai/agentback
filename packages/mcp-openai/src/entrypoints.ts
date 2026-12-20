// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {toolFragment, type JsonValue, type ToolFragment} from '@agentback/mcp';
import {z} from 'zod';
import {accepts, warn, OPENAI_UI_META_KEY} from './shared.js';

/**
 * The arguments ChatGPT passes a tool opened through a file entrypoint. Use it
 * (or a schema that accepts it) as the tool's `input:`.
 */
export const FileEntrypointIn = z.object({
  file: z.object({
    /** The opened file's name, extension included, no path. */
    name: z.string().min(1),
    /** Opaque host URI; `resources/read` on it is answered by ChatGPT. */
    resourceUri: z.string().regex(/\S/),
  }),
});

/**
 * The arguments ChatGPT passes a tool opened through a deep-link entrypoint:
 * the full URL the user clicked, query and fragment included. Use it (or a
 * schema that accepts it) as the tool's `input:`.
 */
export const DeepLinkEntrypointIn = z.object({url: z.string().min(1)});

/** One way ChatGPT can open an MCP App without the model. */
export type OpenAIEntrypoint =
  | {type: 'global'}
  | {type: 'thread'}
  | {type: 'file'; extensions: string[]}
  | {type: 'deepLink'; patterns: string[]};

export type OpenAIDisplayMode = 'inline' | 'fullscreen';

export interface OpenAIUiOptions {
  /** At most one entrypoint of each type. */
  entrypoints?: OpenAIEntrypoint[];
}

const FILE_SAMPLE = {
  file: {name: 'sample.ext', resourceUri: 'host-resource://sample'},
};
/** A URL that matches `pattern`: `*.` becomes a label, `*` a path part. */
function sampleUrl(pattern: string): string {
  return pattern.replace('://*.', '://www.').replaceAll('*', '1');
}

/**
 * Check one deep-link URL pattern against the spec's rule: http or https,
 * a fully qualified hostname, `*.` allowed only as the leading label.
 * Desktop ignores an IP address, `localhost` and any other hostname
 * wildcard, so those are refused here instead of failing silently there.
 */
function assertDeepLinkPattern(pattern: unknown, at: string): string {
  const fail = (constraint: string): never => {
    throw new Error(
      `openaiUi: ${at} ${constraint} (got ${JSON.stringify(pattern)}). ` +
        `Use a pattern like 'https://docs.example.com/doc/*' or ` +
        `'https://*.example.com/*'.`,
    );
  };
  if (typeof pattern !== 'string') return fail('must be a string');
  const m = /^(https?):\/\/([^/?#]*)/i.exec(pattern);
  if (!m) return fail('must start with http:// or https://');
  let host = m[2].replace(/:\d+$/, '');
  if (host.startsWith('*.')) host = host.slice(2);
  if (host.includes('*')) {
    return fail("may use a wildcard only as a leading '*.' label");
  }
  if (host.includes('@') || host.includes(':') || host.includes('[')) {
    return fail('must name a hostname, not an IP address or credentials');
  }
  const labels = host.split('.');
  if (labels.length < 2 || labels.some(l => !/^[a-z0-9-]+$/i.test(l))) {
    return fail('must use a fully qualified hostname');
  }
  if (labels.every(l => /^\d+$/.test(l))) {
    return fail('must name a hostname, not an IP address or credentials');
  }
  return pattern;
}

/**
 * Options OpenAI's SDKs removed. A TypeScript caller cannot pass them; a
 * JavaScript caller, or one behind a cast, gets the reason and the
 * replacement instead of metadata ChatGPT ignores.
 */
function refuseRemoved(options: OpenAIUiOptions): void {
  if ('preferredModelDisplayMode' in (options as object)) {
    throw new Error(
      'openaiUi: preferredModelDisplayMode was removed in OpenAI 0.3.0; set ' +
        'display modes on the resource with openaiResourceUi({displayModes})',
    );
  }
  (options.entrypoints ?? []).forEach((e, i) => {
    const type = (e as {type?: unknown})?.type;
    if (type === 'settings') {
      throw new Error(
        `openaiUi: entrypoints[${i}] type 'settings' was removed in OpenAI ` +
          `0.2.0; declare settings with installSettings()`,
      );
    }
    if (e && typeof e === 'object' && 'quickAction' in e) {
      throw new Error(
        `openaiUi: entrypoints[${i}].quickAction was removed in OpenAI ` +
          `0.3.0; there is no replacement — delete it`,
      );
    }
  });
}

function entrypointJson(e: OpenAIEntrypoint, i: number): JsonValue {
  const at = `entrypoints[${i}]`;
  switch (e?.type) {
    case 'global':
      return {type: 'global'};
    case 'thread':
      return {type: 'thread'};
    case 'file':
      if (!Array.isArray(e.extensions) || e.extensions.length === 0) {
        throw new Error(`${at}.extensions needs at least one extension`);
      }
      for (const x of e.extensions) {
        if (typeof x !== 'string' || !/^\.\S+$/.test(x.trim())) {
          throw new Error(
            `${at}.extensions entries must be file extensions like '.stl', got ${JSON.stringify(x)}`,
          );
        }
      }
      return {type: 'file', extensions: [...e.extensions]};
    case 'deepLink':
      if (!Array.isArray(e.patterns) || e.patterns.length === 0) {
        throw new Error(
          `openaiUi: ${at}.patterns must be a non-empty array (got ` +
            `${JSON.stringify(e.patterns)}). Pass at least one URL pattern ` +
            `like 'https://docs.example.com/doc/*'.`,
        );
      }
      return {
        type: 'deepLink',
        patterns: e.patterns.map((p, j) =>
          assertDeepLinkPattern(p, `${at}.patterns[${j}]`),
        ),
      };
    default:
      throw new Error(
        `${at}.type must be 'global', 'thread', 'file' or 'deepLink'`,
      );
  }
}

/**
 * ChatGPT's tool UI metadata (`_meta["openai/ui"]`): entrypoints that open the
 * tool's MCP App from the sidebar, a thread tab, a file or a clicked link.
 *
 * Checked when `@tool` is applied:
 * - an entrypoint needs a linked widget (`ui: {resourceUri}`);
 * - `global` and `thread` entrypoints are opened with `{}`, so the tool's
 *   `input:` must accept `{}`;
 * - a `file` entrypoint is opened with {@link FileEntrypointIn}, and a
 *   `deepLink` entrypoint with {@link DeepLinkEntrypointIn}, so `input:` must
 *   accept it;
 * - a deep-link pattern is http or https with a fully qualified hostname,
 *   `*.` only as the leading label;
 * - at most one entrypoint of each type.
 *
 * A tool without `icons` gets a warning: ChatGPT shows the icon in navigation.
 * One tool takes one `openaiUi` fragment — combine entrypoints in it rather
 * than passing two (the `openai/ui` key would be set twice).
 *
 * Removed with OpenAI 0.2.0 and 0.3.0, and refused here with the
 * replacement named: the `settings` entrypoint (use `installSettings`),
 * `quickAction` (no replacement) and `preferredModelDisplayMode` (use
 * `openaiResourceUi({displayModes})` on the resource).
 *
 * Presentation only: an entrypoint is not authorization.
 *
 * @experimental Tracks OpenAI's MCP extensions spec (0.3.0).
 */
export function openaiUi(options: OpenAIUiOptions): ToolFragment {
  refuseRemoved(options);
  const entrypoints = (options.entrypoints ?? []).map(entrypointJson);
  const types = (options.entrypoints ?? []).map(e => e.type);
  const deepLinkPatterns = (options.entrypoints ?? []).flatMap(e =>
    e.type === 'deepLink' ? e.patterns : [],
  );
  const dup = types.find((t, i) => types.indexOf(t) !== i);
  if (dup) throw new Error(`openaiUi: more than one '${dup}' entrypoint`);
  const value: Record<string, JsonValue> = {};
  if (entrypoints.length) value.entrypoints = entrypoints;
  return toolFragment({
    meta: {[OPENAI_UI_META_KEY]: value},
    conflictHint:
      'A tool takes one openaiUi fragment: pass every entrypoint in one ' +
      'openaiUi({entrypoints: [...]}).',
    check: resolved => {
      if (!entrypoints.length) return;
      if (!resolved.ui?.resourceUri) {
        throw new Error(
          'an OpenAI entrypoint opens an MCP App — link one with ui: {resourceUri}',
        );
      }
      for (const t of types) {
        if (t === 'file') {
          if (!accepts(resolved.input, FILE_SAMPLE)) {
            throw new Error(
              'a file entrypoint is opened with {file: {name, resourceUri}} — ' +
                'the input schema must accept FileEntrypointIn',
            );
          }
        } else if (t === 'deepLink') {
          // Every declared pattern: a schema that accepts one origin of
          // two would fail at call time for the other.
          const input = resolved.input;
          if (
            !deepLinkPatterns.every(p => accepts(input, {url: sampleUrl(p)}))
          ) {
            throw new Error(
              'a deepLink entrypoint is opened with {url} — the input ' +
                'schema must accept DeepLinkEntrypointIn',
            );
          }
        } else if (!accepts(resolved.input, {})) {
          throw new Error(
            `a ${t} entrypoint is opened with {} as its arguments — the ` +
              `input schema must accept an empty object`,
          );
        }
      }
      if (!resolved.icons?.length) {
        warn(
          "@tool('%s'): an OpenAI entrypoint tool has no icons — ChatGPT " +
            'falls back to a generic icon in navigation',
          resolved.name,
        );
      }
    },
  });
}

/** A sidebar ("global") entrypoint. See {@link openaiUi}. */
export function globalEntrypoint(): ToolFragment {
  return openaiUi({entrypoints: [{type: 'global'}]});
}

/** A thread content-tab entrypoint. See {@link openaiUi}. */
export function threadEntrypoint(): ToolFragment {
  return openaiUi({entrypoints: [{type: 'thread'}]});
}

/** A file-extension handler entrypoint (desktop). See {@link openaiUi}. */
export function fileEntrypoint(options: {extensions: string[]}): ToolFragment {
  return openaiUi({entrypoints: [{type: 'file', ...options}]});
}

/**
 * A link handler entrypoint (desktop): matching http(s) links clicked in a
 * local thread open the tool with {@link DeepLinkEntrypointIn}. See
 * {@link openaiUi}.
 */
export function deepLinkEntrypoint(options: {
  patterns: string[];
}): ToolFragment {
  return openaiUi({entrypoints: [{type: 'deepLink', ...options}]});
}
