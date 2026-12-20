// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

/**
 * Typed adapters for OpenAI's MCP extensions (ChatGPT), on top of the
 * generic, checked seams in `@agentback/mcp`. See
 * docs/proposals/host-extensions.md §8.
 *
 * @packageDocumentation
 */

export {
  deepLinkEntrypoint,
  DeepLinkEntrypointIn,
  fileEntrypoint,
  FileEntrypointIn,
  globalEntrypoint,
  openaiUi,
  threadEntrypoint,
  type OpenAIDisplayMode,
  type OpenAIEntrypoint,
  type OpenAIUiOptions,
} from './entrypoints.js';
export {
  installMentions,
  MentionResourceLink,
  mentionSearch,
  MentionSearchIn,
  MentionSearchOut,
  type InstallMentionsOptions,
} from './mentions.js';
export {
  displayModes,
  openaiResourceUi,
  type OpenAIDisplayModes,
  type OpenAIUiPermissions,
} from './display-modes.js';
export {
  choiceField,
  openaiForm,
  resourceField,
  textField,
  type OpenAIFormField,
  type OpenAIFormOptions,
  type OpenAIOption,
  type OpenAIResourceOption,
} from './forms.js';
export {resourcePath, type ResourcePathOptions} from './resource-path.js';
export {
  InMemorySettingsStore,
  installSettings,
  SETTINGS_IDENTITY_REQUIRED,
  type InstallSettingsOptions,
  type SettingsGroup,
  type SettingsStore,
} from './settings.js';
export {
  OPENAI_EXTENSIONS_META_KEY,
  OPENAI_MENTIONS_CAPABILITY,
  OPENAI_RESOURCE_META_KEY,
  OPENAI_SETTINGS_CAPABILITY,
  OPENAI_UI_META_KEY,
} from './shared.js';
