# @agentback/mcp-openai

Typed adapters for [OpenAI's MCP extensions](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md)
(ChatGPT), built on the generic, checked seams of `@agentback/mcp`
(`toolFragment`, `resourceFragment`, `contributeCapabilities`,
`MCPBindings.REQUEST_META`). Every host rule is checked when the decorator is
applied, so a broken one fails at the decorator line instead of in ChatGPT.

**Experimental:** it tracks OpenAI's spec (0.3.0, checked against commit
`8ffe0f6`), so shapes may change in a minor release.

## Exports

| Export                                                                                                       | Emits / does                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openaiUi({entrypoints?})`                                                                                   | tool `_meta["openai/ui"]`. Checks: linked widget; the input accepts `{}` (global, thread), `FileEntrypointIn` (file) or `DeepLinkEntrypointIn` (deepLink); one per type; warns without `icons`                |
| `globalEntrypoint()`, `threadEntrypoint()`, `fileEntrypoint({extensions})`, `deepLinkEntrypoint({patterns})` | one-entrypoint shorthands for `openaiUi` (combine several in one `openaiUi`)                                                                                                                                  |
| `FileEntrypointIn`, `DeepLinkEntrypointIn`                                                                   | Zod schemas of the arguments a file / deep-link entrypoint opens with                                                                                                                                         |
| `mentionSearch()`, `MentionSearchIn`, `MentionSearchOut`                                                     | composer @-mention tool: `openai/extensions` marker, `readOnlyHint`, `ui.visibility: ['app']` (so `toHostTools` and `buildCli` leave it out); checks the input/output shapes. Results are resource links only |
| `installMentions(app, {searchTool, searchHint?})`                                                            | the `openai/mentions` capability (`extensions` + `experimental`); at `start()` the tool must exist and carry `mentionSearch()`; returns an `Installed`                                                        |
| `openaiResourceUi({displayModes?, permissions?})`                                                            | widget content-item `_meta["openai/ui"]`: display modes (`pip` refused) and the `localNetwork` / `loopbackNetwork` permissions                                                                                |
| `displayModes({preferred?, available?})`                                                                     | shorthand for `openaiResourceUi({displayModes})`                                                                                                                                                              |
| `openaiForm(fields, {required?, groups?, acceptOptions?})`, `textField`, `choiceField`, `resourceField`      | the `extended` form for `elicit.ask` (suggestions, option descriptions, thumbnails, resource picker, steps, accept buttons). Sent only to 2026-era clients declaring `extensions["openai/elicitation"].form`  |
| `resourcePath(ctxOrSource, {roots, allowHttp?})`                                                             | `_meta["openai/resource"].path` from a file-entrypoint call, `realpath`ed and confined to `roots`; refused over HTTP by default                                                                               |
| `installSettings(app, {schema, store, layout?, names?, advertise?, principalKey?, shared?, authorize?})`     | `settings_read` / `settings_update` tools over a Zod schema + `openai/settings` capability; returns an `Installed`                                                                                            |
| `InMemorySettingsStore`, `SettingsStore`                                                                     | the settings storage port (bring Redis/DB for production)                                                                                                                                                     |

## Usage

```ts
import {z} from 'zod';
import {appResource, mcpServer, tool} from '@agentback/mcp';
import {
  displayModes,
  installSettings,
  InMemorySettingsStore,
  openaiUi,
} from '@agentback/mcp-openai';

@mcpServer()
class Parts {
  @tool('parts_library', {
    title: 'Parts Library',
    output: Library,
    icons: [{src: 'https://bits.example.com/library.svg'}],
    ui: {resourceUri: 'ui://bits/library'},
    extend: [openaiUi({entrypoints: [{type: 'global'}, {type: 'thread'}]})],
  })
  async library() {
    /* … */
  }

  @appResource('ui://bits/library', {
    extend: [
      displayModes({
        preferred: 'fullscreen',
        available: ['inline', 'fullscreen'],
      }),
    ],
  })
  widget() {
    return WIDGET_HTML;
  }
}

const Settings = z.object({
  units: z.enum(['mm', 'in']).default('mm').meta({title: 'Measurement units'}),
});
await installSettings(app, {
  schema: Settings,
  store: new InMemorySettingsStore(),
});
```

## Mentions

Two parts, and each checks something different:

```ts
@mcpServer()
class Parts {
  @tool('search_parts', {
    input: MentionSearchIn,
    output: MentionSearchOut,
    extend: [mentionSearch()], // checks the input and output shapes, at decoration
  })
  async search({query}: z.infer<typeof MentionSearchIn>) {
    return {
      items: [
        {type: 'resource_link' as const, uri: 'bits://part/1', name: 'M6 bolt'},
      ],
    };
  }
}

app.service(Parts);
// Advertises `openai/mentions`. At start() it checks that the tool exists and
// carries mentionSearch(); an unknown name lists the registered tools.
await installMentions(app, {searchTool: 'search_parts', searchHint: 'parts'});
```

`mentionSearch()` alone still works on hosts that read the older tool marker.
`installMentions` is what OpenAI 0.3.0 asks for.

## One `openai/ui` per tool and per resource

A tool takes one `openaiUi` fragment and a resource one `openai/ui` fragment,
because each sets the whole `openai/ui` object. Pass everything in one call:

```ts
@appResource('ui://bits/library', {
  csp: {connectDomains: ['http://localhost:3000']},
  extend: [
    openaiResourceUi({
      displayModes: {preferred: 'inline'},
      permissions: {loopbackNetwork: true},
    }),
  ],
})
```

Two fragments throw at decoration, and the message names the combined call.

## Forms with steps and accept buttons

```ts
extended: openaiForm(
  {
    first: textField({title: 'First name'}),
    last: textField({title: 'Last name'}),
    note: textField({title: 'Delivery note'}),
    mode: choiceField({
      options: [
        {const: 'once', title: 'Allow once'},
        {const: 'always', title: 'Always allow'},
      ],
    }),
  },
  {
    required: ['first', 'mode'],
    groups: [{properties: ['first', 'last']}, {properties: ['note']}],
    acceptOptions: 'mode', // its options become the accept buttons
  },
);
```

ChatGPT rejects the whole form when a group or the accept-options field is
invalid, so `openaiForm` checks them when the form is built: a group is
non-empty and names existing fields, a field is in one group at most, and the
accept-options field is a single choice that is in no group.

## Moving from the 0.1.x shapes

OpenAI removed these in 0.2.0 and 0.3.0.

```ts
// settings entrypoint → structured settings
- extend: [settingsEntrypoint({searchTerms: ['units']})]
+ await installSettings(app, {schema: Settings, store, layout});

// mention result: an app resource → a resource link
- {type: 'resource', resourceUri: 'ui://bits/part', title: 'M6 bolt'}
+ {type: 'resource_link', uri: 'bits://part/1', name: 'm6-bolt', title: 'M6 bolt'}

// preferred display mode: from the tool → to the widget resource
- @tool('library', {extend: [openaiUi({preferredModelDisplayMode: 'fullscreen'})]})
+ @appResource('ui://bits/library', {
+   extend: [openaiResourceUi({displayModes: {preferred: 'fullscreen'}})],
+ })

// quick action → gone, no replacement
- globalEntrypoint({quickAction: {title: 'New part', icons, target}})
+ globalEntrypoint()

// settings layout: the button label is the tool's own title
- {kind: 'tool', tool: 'parts_library', title: 'Browse parts…'}
+ {kind: 'tool', tool: 'parts_library'} // and @tool('parts_library', {title: 'Browse parts…'})
```

A JavaScript caller that still passes a removed option gets an error that
names the replacement.

## What is verified

| Claim                                                                                                                                           | Rests on                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Emitted metadata matches the spec text (entrypoints, deep-link patterns, mentions capability, resource `openai/ui`, form keys, settings layout) | unit tests written from spec 0.3.0 at `8ffe0f6`          |
| An extended form reaches a 2026 client as an empty core schema plus `_meta["openai/elicitation"].requestedSchema`                               | a test with the MCP TypeScript SDK client                |
| A 2025 client, or one without `.form`, gets the standard form                                                                                   | the same                                                 |
| ChatGPT renders any of it                                                                                                                       | **not verified** — nobody has run an acceptance pass     |
| A client that declares `.form` but ignores `_meta`                                                                                              | **not verified**; it would show an empty form            |
| ChatGPT accepts `openai/mentions` under `experimental` on a 2025 connection                                                                     | **not verified**; it follows what `openai/settings` does |

## Settings identity

Settings are stored **per verified user** (`isVerifiedPrincipal` from
`@agentback/mcp`): a user an authentication strategy supplied. The default key
never uses:

- a principal synthesized from a token's `clientId` (`isSynthesizedPrincipal`).
  Under OAuth that id names the host application, ChatGPT, which every one of
  its users shares;
- the `anonymous` strategy's `$anonymous` sentinel;
- the `localPrincipal` config fallback, which applies to every caller the
  transport admits.

**A raw OAuth verifier** (`installMcpHttp({auth: {verifier}})`) yields no
user, so every caller is synthesized. Use `strategyAuth`, or read the subject
yourself with `principalKey: (_user, auth) => auth?.extra?.sub as string |
undefined`.

Without a verified user:

- `settings_update` refuses with `settings_identity_required`;
- `settings_read` returns the defaults.

Pass `principalKey(user, auth)` to choose the key yourself, or `shared: true`
for one bucket (a single-user local server).

## Where it sits

`@agentback/mcp` owns the host-neutral seams. This package holds OpenAI's
vocabulary, so a spec change never touches the core. Claude needs no package:
its one convention, the widget `domain`, is a recipe on
`@appResource({domain: fn})`. See
[docs/guides/mcp-apps-widgets.md](../../docs/guides/mcp-apps-widgets.md) and
`examples/hello-mcp-apps`.

## Not covered

- Widget-side helpers (`openai/deepLink` host context, `ui/message`, model
  context, file opening). These are browser code against the host bridge.
- The `/.well-known/openai-deep-link-association.json` file that lets a site
  open links without a prompt. It lives on the linked site, which may not be
  the MCP server.
- Plugin packaging and onboarding skills.
- The legacy `openai/elicitation/create` method on 2025 connections.
