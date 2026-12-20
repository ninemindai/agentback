// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {composeTeardown} from '@agentback/common';
import {unbindOwned, type Application, type Installed} from '@agentback/core';
import {
  contributeCapabilities,
  MCPBindings,
  toolFragment,
  type MCPServer,
  type ToolFragment,
} from '@agentback/mcp';
import {z} from 'zod';
import {
  accepts,
  nonBlank,
  OPENAI_EXTENSIONS_META_KEY,
  OPENAI_MENTIONS_CAPABILITY,
} from './shared.js';

const IconSchema = z.object({
  src: z.string(),
  mimeType: z.string().optional(),
  sizes: z.array(z.string()).optional(),
});

/** The arguments of an at-mention search: the typeahead text (may be empty). */
export const MentionSearchIn = z.object({query: z.string()});

/** A resource link (MCP `ResourceLink`) offered as a mention. */
export const MentionResourceLink = z.object({
  type: z.literal('resource_link'),
  uri: z.string(),
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  mimeType: z.string().optional(),
  icons: z.array(IconSchema).optional(),
});

/**
 * The result of an at-mention search: MCP resource links only. OpenAI 0.3.0
 * dropped the `{type: 'resource', resourceUri}` item; return
 * `{type: 'resource_link', uri, name}` instead.
 */
export const MentionSearchOut = z.object({
  items: z.array(MentionResourceLink),
});

/**
 * Marks a tool as ChatGPT's composer at-mention search
 * (`_meta["openai/extensions"]["mentions/search"]`) and checks at decoration
 * that it takes {@link MentionSearchIn} and declares an output accepting
 * {@link MentionSearchOut}. Adds `readOnlyHint`, and `ui.visibility:
 * ['app']` so the model, the agent projection and the CLI projection do not
 * list a typeahead helper as a tool (a choice made here, not a spec rule).
 *
 * The marker is the pre-0.3.0 way to announce the tool, still read by hosts
 * when the `openai/mentions` capability is absent. Also call
 * {@link installMentions}, which advertises the capability.
 *
 * @example
 *   @tool('search_parts', {
 *     input: MentionSearchIn,
 *     output: MentionSearchOut,
 *     extend: [mentionSearch()],
 *   })
 *
 * @experimental Tracks OpenAI's MCP extensions spec (0.3.0).
 */
export function mentionSearch(): ToolFragment {
  return toolFragment({
    meta: {[OPENAI_EXTENSIONS_META_KEY]: {'mentions/search': {}}},
    ui: {visibility: ['app']},
    annotations: {readOnlyHint: true},
    check: resolved => {
      if (!resolved.input || !accepts(resolved.input, {query: ''})) {
        throw new Error(
          'a mention-search tool takes {query: string} — use input: MentionSearchIn',
        );
      }
      if (!resolved.output || !accepts(resolved.output, {items: []})) {
        throw new Error(
          'a mention-search tool returns {items: [...]} — use output: MentionSearchOut',
        );
      }
    },
  });
}

export interface InstallMentionsOptions {
  /** The name of a tool on this server that carries `mentionSearch()`. */
  searchTool: string;
  /** The kind of results users can expect, e.g. `'parts'`. */
  searchHint?: string;
}

/**
 * Advertise ChatGPT's at-mention search: contributes the `openai/mentions`
 * server capability under `extensions` (2026) and `experimental` (2025-era
 * ChatGPT), as `installSettings` does for settings.
 *
 * `searchTool` is checked at `start()` — or at once when installed after
 * it: the tool must be registered and must carry the `mentionSearch()`
 * fragment, which is what checks its input and output shapes.
 * `uninstall()` retracts the capability.
 *
 * @example
 *   app.service(PartsTools); // has @tool('search_parts', {extend: [mentionSearch()]})
 *   await installMentions(app, {searchTool: 'search_parts', searchHint: 'parts'});
 *
 * @experimental Tracks OpenAI's MCP extensions spec (0.3.0).
 */
export async function installMentions(
  app: Application,
  options: InstallMentionsOptions,
): Promise<Installed> {
  const searchTool = nonBlank(
    options?.searchTool,
    'installMentions: searchTool',
  );
  if (options.searchHint !== undefined) {
    nonBlank(options.searchHint, 'installMentions: searchHint');
  }
  const capability = {
    searchTool,
    ...(options.searchHint !== undefined
      ? {searchHint: options.searchHint}
      : {}),
  };
  const checkSearchTool = async () => {
    const mcp = (await app.get(MCPBindings.SERVER)) as MCPServer;
    const tools = mcp.servedTools();
    const found = tools.find(t => t.meta.name === searchTool);
    if (!found) {
      const names = tools.map(t => `'${t.meta.name}'`).join(', ') || 'none';
      throw new Error(
        `installMentions(app): searchTool must name a registered tool ` +
          `(got '${searchTool}'). Registered tools: ${names}.`,
      );
    }
    const marker = (
      found.meta.meta?.[OPENAI_EXTENSIONS_META_KEY] as
        Record<string, unknown> | undefined
    )?.['mentions/search'];
    if (marker === undefined) {
      throw new Error(
        `installMentions(app): searchTool must carry the mentionSearch() ` +
          `fragment (got '${searchTool}', which does not). Add ` +
          `extend: [mentionSearch()] to @tool('${searchTool}').`,
      );
    }
  };

  const td = composeTeardown();
  try {
    const installed = contributeCapabilities(app, {
      extensions: {[OPENAI_MENTIONS_CAPABILITY]: capability},
      experimental: {[OPENAI_MENTIONS_CAPABILITY]: capability},
    });
    td.push(() => installed.uninstall());
    if (app.state === 'started') {
      // Installed after start: no start hook will run, so check now.
      await checkSearchTool();
    } else {
      const check = app.onStart(checkSearchTool);
      td.push(() => unbindOwned(app, check));
    }
  } catch (err) {
    await td.run();
    throw err;
  }
  return {uninstall: () => td.run()};
}
