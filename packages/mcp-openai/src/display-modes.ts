// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  resourceFragment,
  type JsonValue,
  type ResourceFragment,
} from '@agentback/mcp';
import type {OpenAIDisplayMode} from './entrypoints.js';
import {OPENAI_UI_META_KEY} from './shared.js';

const MODES: readonly string[] = ['inline', 'fullscreen'];
const PERMISSIONS = ['localNetwork', 'loopbackNetwork'] as const;

/** The display modes a widget supports in ChatGPT. */
export interface OpenAIDisplayModes {
  /** The first render's mode. */
  preferred?: OpenAIDisplayMode;
  /**
   * Every mode the widget can take. Omitted means all modes, and ChatGPT
   * then opens it fullscreen first (OpenAI 0.3.0).
   */
  available?: OpenAIDisplayMode[];
}

/** Desktop sandbox permissions OpenAI adds to the MCP Apps ones. */
export interface OpenAIUiPermissions {
  /** Requests on the local network. */
  localNetwork?: boolean;
  /** Requests to loopback; pair it with a `csp.connectDomains` entry. */
  loopbackNetwork?: boolean;
}

function modesJson(options: OpenAIDisplayModes): Record<string, JsonValue> {
  const {preferred, available} = options;
  for (const m of [...(available ?? []), ...(preferred ? [preferred] : [])]) {
    if (!MODES.includes(m)) {
      throw new Error(
        `displayModes: '${m}' is not a ChatGPT display mode (inline, fullscreen)`,
      );
    }
  }
  if (available && available.length === 0) {
    throw new Error('displayModes: available needs at least one mode');
  }
  if (preferred && available && !available.includes(preferred)) {
    throw new Error(
      `displayModes: preferred '${preferred}' is not among available`,
    );
  }
  if (!preferred && !available) {
    throw new Error('displayModes: set preferred, available, or both');
  }
  const value: Record<string, JsonValue> = {};
  if (available) value.availableDisplayModes = [...new Set(available)];
  if (preferred) value.preferredDisplayMode = preferred;
  return value;
}

/**
 * ChatGPT's resource UI metadata, on the widget's `resources/read` content
 * item (`_meta["openai/ui"]`): its display modes and the two desktop sandbox
 * permissions OpenAI defines. Standard MCP Apps permissions (camera,
 * microphone, …) stay on `@appResource({permissions})`.
 *
 * One resource carries one `openai/ui` object, so pass both parts here
 * rather than two fragments. ChatGPT supports `inline` and `fullscreen`;
 * `pip` is refused. `preferred` must be among `available`.
 *
 * @example
 *   @appResource('ui://bits/library', {
 *     csp: {connectDomains: ['http://localhost:3000']},
 *     extend: [
 *       openaiResourceUi({
 *         displayModes: {preferred: 'inline'},
 *         permissions: {loopbackNetwork: true},
 *       }),
 *     ],
 *   })
 *
 * @experimental Tracks OpenAI's MCP extensions spec (0.3.0).
 */
export function openaiResourceUi(options: {
  displayModes?: OpenAIDisplayModes;
  permissions?: OpenAIUiPermissions;
}): ResourceFragment {
  const value: Record<string, JsonValue> = options.displayModes
    ? modesJson(options.displayModes)
    : {};
  if (options.permissions !== undefined) {
    const granted: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(options.permissions)) {
      if (!(PERMISSIONS as readonly string[]).includes(k)) {
        throw new Error(
          `openaiResourceUi: permissions.${k} is not an OpenAI permission ` +
            `(got ${JSON.stringify(k)}). Use localNetwork or loopbackNetwork; ` +
            `standard permissions go on @appResource({permissions}).`,
        );
      }
      if (typeof v !== 'boolean') {
        throw new Error(
          `openaiResourceUi: permissions.${k} must be a boolean ` +
            `(got ${JSON.stringify(v)}). Pass true to request it.`,
        );
      }
      if (v) granted[k] = {};
    }
    if (Object.keys(granted).length) value.permissions = granted;
  }
  if (Object.keys(value).length === 0) {
    throw new Error('openaiResourceUi: set displayModes, permissions, or both');
  }
  return resourceFragment({
    meta: {[OPENAI_UI_META_KEY]: value},
    conflictHint:
      'A resource takes one openai/ui fragment: use ' +
      'openaiResourceUi({displayModes, permissions}) for both.',
  });
}

/**
 * Shorthand for `openaiResourceUi({displayModes: options})`: `preferred` is
 * the first render's mode, `available` every mode the widget can take.
 * To add permissions as well, use {@link openaiResourceUi} — a resource
 * takes one `openai/ui` fragment.
 *
 * @example
 *   @appResource('ui://bits/library', {
 *     extend: [displayModes({preferred: 'fullscreen'})],
 *   })
 *
 * @experimental Tracks OpenAI's MCP extensions spec (0.3.0).
 */
export function displayModes(options: OpenAIDisplayModes): ResourceFragment {
  return openaiResourceUi({displayModes: options});
}
