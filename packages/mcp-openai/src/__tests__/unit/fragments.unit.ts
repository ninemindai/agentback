// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {mkdtemp, mkdir, symlink, writeFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Application, Context} from '@agentback/core';
import {onLog} from '@agentback/common';
import {
  appResource,
  MCPBindings,
  MCPComponent,
  mcpServer,
  type MCPServer,
  tool,
} from '@agentback/mcp';
import {describe, expect, it} from 'vitest';
import {z} from 'zod';
import {
  choiceField,
  deepLinkEntrypoint,
  DeepLinkEntrypointIn,
  displayModes,
  fileEntrypoint,
  FileEntrypointIn,
  globalEntrypoint,
  installMentions,
  mentionSearch,
  MentionSearchIn,
  MentionSearchOut,
  openaiForm,
  openaiResourceUi,
  openaiUi,
  resourceField,
  resourcePath,
  textField,
  threadEntrypoint,
} from '../../index.js';

const ICON = {src: 'https://example.test/i.svg', mimeType: 'image/svg+xml'};
const UI = {resourceUri: 'ui://bits/library'};

/** Decorate a fresh class; return its error message, if any. */
function decorate(apply: (target: object) => void): string | undefined {
  try {
    @mcpServer()
    class T {
      m() {}
    }
    apply(T.prototype);
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

function applyTool(name: string, opts: object) {
  return (proto: object) =>
    tool(name, opts as never)(
      proto,
      'm',
      Object.getOwnPropertyDescriptor(proto, 'm')!,
    );
}

async function listEntry(cls: Function) {
  const app = new Application();
  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({transports: {stdio: false}});
  app.service(cls as never);
  const server = await app.get<MCPServer>('servers.MCPServer');
  return server;
}

describe('entrypoint fragments', () => {
  it('emits openai/ui entrypoints on the tools/list entry', async () => {
    @mcpServer()
    class Library {
      @tool('cad_library', {
        title: 'Parts Library',
        icons: [ICON],
        ui: UI,
        extend: [
          openaiUi({
            entrypoints: [{type: 'global'}, {type: 'thread'}],
          }),
        ],
      })
      library() {
        return 'ok';
      }
    }
    const server = await listEntry(Library);
    const [t] = server.listTools();
    expect(t.meta.meta?.['openai/ui']).toEqual({
      entrypoints: [{type: 'global'}, {type: 'thread'}],
    });
  });

  it('requires a linked widget', () => {
    expect(
      decorate(applyTool('t', {icons: [ICON], extend: [globalEntrypoint()]})),
    ).toMatch(/link one with ui: \{resourceUri\}/);
  });

  it('requires the input to accept {} for global and thread', () => {
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: z.object({id: z.string()}),
          extend: [threadEntrypoint()],
        }),
      ),
    ).toMatch(/thread entrypoint is opened with \{\}/);
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: z.object({id: z.string().optional()}),
          extend: [globalEntrypoint()],
        }),
      ),
    ).toBeUndefined();
  });

  it('requires a file entrypoint input to accept FileEntrypointIn', () => {
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          extend: [fileEntrypoint({extensions: ['.stl']})],
          input: z.object({path: z.string()}),
        }),
      ),
    ).toMatch(/FileEntrypointIn/);
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: FileEntrypointIn,
          extend: [fileEntrypoint({extensions: ['.stl', '.step']})],
        }),
      ),
    ).toBeUndefined();
    expect(() => fileEntrypoint({extensions: ['stl']})).toThrow(
      /file extensions like '\.stl'/,
    );
  });

  it('refuses duplicate entrypoint types', () => {
    expect(() =>
      openaiUi({entrypoints: [{type: 'global'}, {type: 'global'}]}),
    ).toThrow(/more than one 'global'/);
  });

  it('tells you to combine entrypoints in one openaiUi', () => {
    const message = decorate(
      applyTool('t', {
        ui: UI,
        icons: [ICON],
        extend: [globalEntrypoint(), threadEntrypoint()],
      }),
    );
    expect(message).toMatch(/openai\/ui' is set twice/);
    expect(message).toContain('openaiUi({entrypoints: [...]})');
  });

  // Removed by OpenAI's SDKs (0.2.0, 0.3.0). A caller that still passes one
  // gets the replacement, not metadata ChatGPT ignores.
  it.each([
    [
      'the settings entrypoint',
      {entrypoints: [{type: 'settings'}]},
      "openaiUi: entrypoints[0] type 'settings' was removed in OpenAI 0.2.0; declare settings with installSettings()",
    ],
    [
      'quickAction',
      {entrypoints: [{type: 'global', quickAction: {title: 'New'}}]},
      'openaiUi: entrypoints[0].quickAction was removed in OpenAI 0.3.0; there is no replacement',
    ],
    [
      'preferredModelDisplayMode',
      {preferredModelDisplayMode: 'fullscreen'},
      'openaiUi: preferredModelDisplayMode was removed in OpenAI 0.3.0; set display modes on the resource with openaiResourceUi({displayModes})',
    ],
  ])('refuses %s with its replacement', (_name, options, message) => {
    expect(() => openaiUi(options as never)).toThrow(message);
  });
});

describe('deep-link entrypoint', () => {
  it('emits the entrypoint and accepts DeepLinkEntrypointIn', async () => {
    @mcpServer()
    class Docs {
      @tool('open_doc', {
        icons: [ICON],
        ui: UI,
        input: DeepLinkEntrypointIn,
        extend: [
          deepLinkEntrypoint({
            patterns: [
              'https://docs.example.com/doc/*',
              'https://*.example.com/*',
              'http://example.com:8080/x',
            ],
          }),
        ],
      })
      open(_input: z.infer<typeof DeepLinkEntrypointIn>) {
        return 'ok';
      }
    }
    const server = await listEntry(Docs);
    expect(server.listTools()[0].meta.meta?.['openai/ui']).toEqual({
      entrypoints: [
        {
          type: 'deepLink',
          patterns: [
            'https://docs.example.com/doc/*',
            'https://*.example.com/*',
            'http://example.com:8080/x',
          ],
        },
      ],
    });
  });

  it.each([
    ['ftp://example.com/x', 'must start with http:// or https://'],
    ['example.com/x', 'must start with http:// or https://'],
    ['https://localhost/x', 'must use a fully qualified hostname'],
    [
      'https://docs.*.example.com/x',
      "may use a wildcard only as a leading '*.' label",
    ],
    ['https://*/x', "may use a wildcard only as a leading '*.' label"],
    ['https://192.168.1.4/x', 'must name a hostname, not an IP address'],
    ['https://[::1]/x', 'must name a hostname, not an IP address'],
    ['https://user@example.com/x', 'must name a hostname, not an IP address'],
    [42, 'must be a string'],
  ])('refuses the pattern %j', (pattern, constraint) => {
    expect(() => deepLinkEntrypoint({patterns: [pattern as never]})).toThrow(
      `openaiUi: entrypoints[0].patterns[0] ${constraint}`,
    );
    // The fixed shape: the value, then the correction.
    expect(() => deepLinkEntrypoint({patterns: [pattern as never]})).toThrow(
      `(got ${JSON.stringify(pattern)}). Use a pattern like 'https://docs.example.com/doc/*'`,
    );
  });

  it('needs at least one pattern', () => {
    expect(() => deepLinkEntrypoint({patterns: []})).toThrow(
      'openaiUi: entrypoints[0].patterns must be a non-empty array (got []). Pass at least one URL pattern',
    );
  });

  it('accepts an input that allows only the declared origin', () => {
    const DocsOnly = z.object({
      url: z.string().startsWith('https://docs.example.com/'),
    });
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: DocsOnly,
          extend: [
            deepLinkEntrypoint({patterns: ['https://docs.example.com/doc/*']}),
          ],
        }),
      ),
    ).toBeUndefined();
  });

  it('refuses an input that allows one declared origin of two', () => {
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: z.object({
            url: z.string().startsWith('https://docs.example.com/'),
          }),
          extend: [
            deepLinkEntrypoint({
              patterns: [
                'https://docs.example.com/doc/*',
                'https://wiki.example.com/*',
              ],
            }),
          ],
        }),
      ),
    ).toMatch(/deepLink entrypoint is opened with \{url\}/);
  });

  it('checks every pattern, also when one origin is example.com', () => {
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: z.object({
            url: z.string().startsWith('https://example.com/'),
          }),
          extend: [
            deepLinkEntrypoint({
              patterns: [
                'https://example.com/doc/*',
                'https://wiki.example.com/*',
              ],
            }),
          ],
        }),
      ),
    ).toMatch(/deepLink entrypoint is opened with \{url\}/);
  });

  it('requires the input to accept {url}, not {}', () => {
    const extend = [deepLinkEntrypoint({patterns: ['https://example.com/*']})];
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: z.object({id: z.string()}),
          extend,
        }),
      ),
    ).toMatch(
      /deepLink entrypoint is opened with \{url\}.*DeepLinkEntrypointIn/,
    );
    // {} is not required: a deep link is never opened without its URL.
    expect(
      decorate(
        applyTool('t', {
          ui: UI,
          icons: [ICON],
          input: DeepLinkEntrypointIn,
          extend,
        }),
      ),
    ).toBeUndefined();
  });
});

describe('mentionSearch', () => {
  it('marks the tool and adds app visibility and readOnlyHint', async () => {
    @mcpServer()
    class Mentions {
      @tool('search_parts', {
        input: MentionSearchIn,
        output: MentionSearchOut,
        extend: [mentionSearch()],
      })
      search(_input: z.infer<typeof MentionSearchIn>) {
        return {items: []};
      }
    }
    const server = await listEntry(Mentions);
    const [t] = server.listTools();
    expect(t.meta.meta?.['openai/extensions']).toEqual({
      'mentions/search': {},
    });
    expect(t.meta.ui?.visibility).toEqual(['app']);
    expect(t.meta.annotations?.readOnlyHint).toBe(true);
  });

  it('accepts resource links only', () => {
    const link = {type: 'resource_link', uri: 'bits://p/1', name: 'p1'};
    expect(MentionSearchOut.safeParse({items: [link]}).success).toBe(true);
    // OpenAI 0.3.0 dropped the app-resource item.
    expect(
      MentionSearchOut.safeParse({
        items: [{type: 'resource', resourceUri: 'ui://bits/p', title: 'P'}],
      }).success,
    ).toBe(false);
  });

  it('checks the input and output shapes', () => {
    expect(
      decorate(
        applyTool('t', {output: MentionSearchOut, extend: [mentionSearch()]}),
      ),
    ).toMatch(/MentionSearchIn/);
    expect(
      decorate(
        applyTool('t', {input: MentionSearchIn, extend: [mentionSearch()]}),
      ),
    ).toMatch(/MentionSearchOut/);
  });
});

describe('installMentions', () => {
  @mcpServer()
  class Parts {
    @tool('search_parts', {
      input: MentionSearchIn,
      output: MentionSearchOut,
      extend: [mentionSearch()],
    })
    search(_input: z.infer<typeof MentionSearchIn>) {
      return {items: []};
    }

    @tool('plain')
    plain() {
      return 'x';
    }
  }

  async function boot() {
    const app = new Application();
    app.component(MCPComponent);
    app.configure('servers.MCPServer').to({transports: {stdio: false}});
    app.service(Parts);
    const server = await app.get<MCPServer>('servers.MCPServer');
    return {app, server};
  }

  it('contributes openai/mentions under extensions and experimental', async () => {
    const {app, server} = await boot();
    await installMentions(app, {
      searchTool: 'search_parts',
      searchHint: 'parts',
    });
    const cap = {searchTool: 'search_parts', searchHint: 'parts'};
    expect(server.advertisedCapabilities()).toEqual({
      extensions: {'openai/mentions': cap},
      experimental: {'openai/mentions': cap},
    });
    await app.start();
    await app.stop();
  });

  it('uninstall() takes the capability and the start check away', async () => {
    const {app, server} = await boot();
    // A tool name that would fail start(): the check must be gone too.
    const installed = await installMentions(app, {searchTool: 'search_part'});
    expect(server.advertisedCapabilities().extensions).toEqual({
      'openai/mentions': {searchTool: 'search_part'},
    });
    await installed.uninstall();
    await installed.uninstall();
    expect(server.advertisedCapabilities().extensions).toBeUndefined();
    await app.start();
    await app.stop();
  });

  it('leaves searchHint out when it is not given', async () => {
    const {app, server} = await boot();
    await installMentions(app, {searchTool: 'search_parts'});
    expect(server.advertisedCapabilities().extensions).toEqual({
      'openai/mentions': {searchTool: 'search_parts'},
    });
  });

  it('fails start() for an unknown tool, listing the registered ones', async () => {
    const {app} = await boot();
    await installMentions(app, {searchTool: 'search_part'});
    await expect(app.start()).rejects.toThrow(
      "installMentions(app): searchTool must name a registered tool (got 'search_part'). Registered tools: 'search_parts', 'plain'.",
    );
  });

  it('fails start() for a tool without the mentionSearch() fragment', async () => {
    const {app} = await boot();
    await installMentions(app, {searchTool: 'plain'});
    await expect(app.start()).rejects.toThrow(
      "installMentions(app): searchTool must carry the mentionSearch() fragment (got 'plain', which does not). Add extend: [mentionSearch()] to @tool('plain').",
    );
  });

  it('checks at once when installed after start(), leaving nothing behind', async () => {
    const {app, server} = await boot();
    await app.start();
    await expect(installMentions(app, {searchTool: 'nope'})).rejects.toThrow(
      /must name a registered tool \(got 'nope'\)/,
    );
    expect(server.advertisedCapabilities()).toEqual({});
    await app.stop();
  });

  it('refuses a blank tool name or hint', async () => {
    const {app} = await boot();
    await expect(installMentions(app, {searchTool: ' '})).rejects.toThrow(
      /searchTool must be a non-blank string/,
    );
    await expect(
      installMentions(app, {searchTool: 'search_parts', searchHint: ''}),
    ).rejects.toThrow(/searchHint must be a non-blank string/);
  });
});

describe('openaiResourceUi and displayModes', () => {
  async function readMeta(fragment: ReturnType<typeof openaiResourceUi>) {
    @mcpServer()
    class W {
      @appResource('ui://bits/library', {extend: [fragment]})
      w() {
        return '<html></html>';
      }
    }
    const server = await listEntry(W);
    const {contents} = await server.readResource('w');
    return contents[0]._meta?.['openai/ui'];
  }

  it('displayModes emits openai/ui on the content item', async () => {
    expect(await readMeta(displayModes({preferred: 'fullscreen'}))).toEqual({
      preferredDisplayMode: 'fullscreen',
    });
  });

  it('emits permissions alone, as empty objects', async () => {
    expect(
      await readMeta(
        openaiResourceUi({
          permissions: {loopbackNetwork: true, localNetwork: false},
        }),
      ),
    ).toEqual({permissions: {loopbackNetwork: {}}});
  });

  it('emits display modes and permissions in one object', async () => {
    expect(
      await readMeta(
        openaiResourceUi({
          displayModes: {preferred: 'inline', available: ['inline']},
          permissions: {localNetwork: true, loopbackNetwork: true},
        }),
      ),
    ).toEqual({
      availableDisplayModes: ['inline'],
      preferredDisplayMode: 'inline',
      permissions: {localNetwork: {}, loopbackNetwork: {}},
    });
  });

  it('refuses pip and an unavailable preference', () => {
    expect(() => displayModes({available: ['pip' as never]})).toThrow(/pip/);
    expect(() =>
      displayModes({preferred: 'fullscreen', available: ['inline']}),
    ).toThrow(/not among available/);
    expect(() => displayModes({})).toThrow();
  });

  it('refuses an unknown permission, a non-boolean, and nothing at all', () => {
    expect(() =>
      openaiResourceUi({permissions: {camera: true} as never}),
    ).toThrow(
      'openaiResourceUi: permissions.camera is not an OpenAI permission (got "camera"). Use localNetwork or loopbackNetwork',
    );
    expect(() =>
      openaiResourceUi({permissions: {localNetwork: {} as never}}),
    ).toThrow(
      'openaiResourceUi: permissions.localNetwork must be a boolean (got {}). Pass true to request it.',
    );
    expect(() => openaiResourceUi({})).toThrow(
      'set displayModes, permissions, or both',
    );
    expect(() =>
      openaiResourceUi({permissions: {localNetwork: false}}),
    ).toThrow('set displayModes, permissions, or both');
  });

  it('names openaiResourceUi when a resource gets two openai/ui fragments', () => {
    let message: string | undefined;
    try {
      class W {
        w() {
          return '';
        }
      }
      appResource('ui://bits/library', {
        extend: [
          displayModes({preferred: 'inline'}),
          openaiResourceUi({permissions: {localNetwork: true}}),
        ],
      })(W.prototype, 'w', Object.getOwnPropertyDescriptor(W.prototype, 'w')!);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/openai\/ui' is set twice/);
    expect(message).toContain('openaiResourceUi({displayModes, permissions})');
  });
});

describe('entrypoint icon advice', () => {
  it('warns, without failing, when an entrypoint tool has no icons', () => {
    const seen: string[] = [];
    const off = onLog((_ns, _level, args) => {
      seen.push(String(args[0]));
    });
    try {
      expect(
        decorate(applyTool('t', {ui: UI, extend: [globalEntrypoint()]})),
      ).toBeUndefined();
    } finally {
      off();
    }
    expect(seen.some(m => m.includes('has no icons'))).toBe(true);
  });
});

describe('forms', () => {
  it('builds an extended form with OpenAI keys', () => {
    const form = openaiForm(
      {
        part: choiceField({
          title: 'Part',
          options: [
            {
              const: 'hex-bolt',
              title: 'M6 hex bolt',
              description: 'A fastener',
              thumbnail: {src: 'https://example.test/bolt.png'},
            },
          ],
        }),
        note: textField({
          pattern: '^[a-z]+$',
          suggestions: [{const: 'urgent', title: 'Urgent'}],
        }),
        files: resourceField({
          options: [{uri: 'cad://a', name: 'a'}],
          multiple: true,
          selection: 'explicit',
          default: ['cad://a'],
          userOptions: {kind: 'file', accept: ['.stl']},
        }),
      },
      {required: ['part']},
    );
    expect(form).toEqual({
      type: 'object',
      required: ['part'],
      properties: {
        part: {
          type: 'string',
          title: 'Part',
          oneOf: [
            {
              const: 'hex-bolt',
              title: 'M6 hex bolt',
              description: 'A fastener',
              'x-openai-thumbnail': {src: 'https://example.test/bolt.png'},
            },
          ],
        },
        note: {
          type: 'string',
          pattern: '^[a-z]+$',
          'x-openai-suggestions': [{const: 'urgent', title: 'Urgent'}],
        },
        files: {
          type: 'array',
          items: {type: 'string', format: 'uri'},
          default: ['cad://a'],
          'x-openai-input': {
            type: 'resource',
            options: [{uri: 'cad://a', name: 'a'}],
            userOptions: {kind: 'file', accept: ['.stl']},
            selection: 'explicit',
          },
        },
      },
    });
  });

  it('enforces the spec rules for resource fields and options', () => {
    const options = [{uri: 'cad://a', name: 'a'}];
    expect(() => resourceField({options, selection: 'implicit'})).toThrow(
      /only to multiple/,
    );
    expect(() =>
      resourceField({
        options,
        multiple: true,
        selection: 'implicit',
        default: ['cad://a'],
      }),
    ).toThrow(/implicit selection cannot set a default/);
    expect(() => resourceField({options, default: 'cad://zzz'})).toThrow(
      /must name one of the supplied options/,
    );
    expect(() =>
      choiceField({
        options: [
          {const: 'a', title: 'A', thumbnail: {src: 'http://insecure/a.png'}},
        ],
      }),
    ).toThrow(/https URL/);
    expect(() => openaiForm({}, {required: ['x']})).toThrow(/not a field/);
  });
});

describe('form groups and accept options', () => {
  const fields = {
    first: textField({title: 'First name'}),
    last: textField({title: 'Last name'}),
    note: textField({title: 'Note'}),
    mode: choiceField({
      options: [
        {const: 'once', title: 'Allow once'},
        {const: 'always', title: 'Always allow'},
      ],
    }),
    tags: choiceField({
      multiple: true,
      options: [{const: 'a', title: 'A'}],
    }),
  };

  it('emits both keys on a valid form', () => {
    const form = openaiForm(fields, {
      required: ['first', 'mode'],
      groups: [{properties: ['first', 'last']}, {properties: ['note']}],
      acceptOptions: 'mode',
    });
    expect(form['x-openai-groups']).toEqual([
      {properties: ['first', 'last']},
      {properties: ['note']},
    ]);
    expect(form['x-openai-accept-options-property']).toBe('mode');
    expect(form.required).toEqual(['first', 'mode']);
  });

  it('emits neither key when neither option is given', () => {
    const form = openaiForm(fields);
    expect(form).not.toHaveProperty('x-openai-groups');
    expect(form).not.toHaveProperty('x-openai-accept-options-property');
  });

  it('accepts a plain enum field as the accept options', () => {
    expect(
      openaiForm(
        {mode: {type: 'string', enum: ['once', 'always']}},
        {acceptOptions: 'mode'},
      )['x-openai-accept-options-property'],
    ).toBe('mode');
  });

  const FIELDS = 'Fields: first, last, note, mode, tags.';
  it.each([
    [
      'an empty groups array',
      {groups: []},
      'openaiForm: groups must be a non-empty array (got []). Pass at least one {properties: [...]} or leave groups out.',
    ],
    [
      'an empty group',
      {groups: [{properties: []}]},
      `openaiForm: groups[0].properties must be a non-empty array of field names (got []). ${FIELDS}`,
    ],
    [
      'an unknown field in a group',
      {groups: [{properties: ['first']}, {properties: ['nope']}]},
      `openaiForm: groups[1].properties must name fields of the form (got "nope"). ${FIELDS}`,
    ],
    [
      'a field in two groups',
      {groups: [{properties: ['first']}, {properties: ['last', 'first']}]},
      'openaiForm: groups[1].properties must not repeat a field that is already in a group (got "first"). Put each field in one group.',
    ],
    [
      'a field twice in one group',
      {groups: [{properties: ['first', 'first']}]},
      'openaiForm: groups[0].properties must not repeat a field that is already in a group (got "first"). Put each field in one group.',
    ],
    [
      'the accept-options field in a group',
      {groups: [{properties: ['first', 'mode']}], acceptOptions: 'mode'},
      'openaiForm: groups[0].properties must not include the acceptOptions field (got "mode"). Its options are the accept actions, not an input in a step.',
    ],
    [
      'an unknown accept-options field',
      {acceptOptions: 'nope'},
      `openaiForm: acceptOptions must name a field of the form (got "nope"). ${FIELDS}`,
    ],
    [
      'a text field as accept options',
      {acceptOptions: 'first'},
      'openaiForm: acceptOptions must name a single-choice field with at least one option (got "first"). Build it with choiceField({options: [...]}) and no multiple.',
    ],
    [
      'a multi-select as accept options',
      {acceptOptions: 'tags'},
      'openaiForm: acceptOptions must name a single-choice field with at least one option (got "tags").',
    ],
  ])('refuses %s', (_name, options, message) => {
    expect(() => openaiForm(fields, options as never)).toThrow(message);
  });

  it.each([
    ['an enum with no options', {type: 'string', enum: []}],
    ['a non-string enum', {type: 'integer', enum: [1, 2]}],
  ])('refuses %s as accept options', (_name, schema) => {
    expect(() =>
      openaiForm({mode: schema as never}, {acceptOptions: 'mode'}),
    ).toThrow(/single-choice field with at least one option/);
  });
});

describe('resourcePath', () => {
  async function tree() {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'rp-')));
    const root = join(base, 'root');
    await mkdir(root);
    await writeFile(join(root, 'part.stl'), 'x');
    await writeFile(join(root, '..odd.stl'), 'x');
    await mkdir(join(base, 'root-sibling'));
    await writeFile(join(base, 'root-sibling', 'secret'), 'x');
    await symlink(join(base, 'root-sibling', 'secret'), join(root, 'link'));
    return {base, root};
  }
  const meta = (path: unknown) => ({'openai/resource': {path}});

  it('returns the resolved path inside a root', async () => {
    const {root} = await tree();
    const p = join(root, 'part.stl');
    expect(await resourcePath({meta: meta(p)}, {roots: [root]})).toBe(p);
    const odd = join(root, '..odd.stl');
    expect(await resourcePath({meta: meta(odd)}, {roots: [root]})).toBe(odd);
    expect(await resourcePath({meta: {}}, {roots: [root]})).toBeUndefined();
  });

  it('refuses a path outside every root, by prefix or symlink', async () => {
    const {base, root} = await tree();
    await expect(
      resourcePath(
        {meta: meta(join(base, 'root-sibling', 'secret'))},
        {roots: [root]},
      ),
    ).rejects.toMatchObject({code: 'forbidden'});
    await expect(
      resourcePath({meta: meta(join(root, 'link'))}, {roots: [root]}),
    ).rejects.toMatchObject({code: 'forbidden'});
    await expect(
      resourcePath(
        {meta: meta(join(root, '..', 'root-sibling', 'secret'))},
        {
          roots: [root],
        },
      ),
    ).rejects.toMatchObject({code: 'forbidden'});
  });

  it('is off on HTTP requests unless allowed, and validates the path', async () => {
    const {root} = await tree();
    const p = join(root, 'part.stl');
    const request = new Request('http://localhost/mcp');
    await expect(
      resourcePath({meta: meta(p), request}, {roots: [root]}),
    ).rejects.toMatchObject({code: 'forbidden'});
    expect(
      await resourcePath(
        {meta: meta(p), request},
        {roots: [root], allowHttp: true},
      ),
    ).toBe(p);
    await expect(
      resourcePath({meta: meta('relative/x')}, {roots: [root]}),
    ).rejects.toMatchObject({code: 'invalid_input'});
    await expect(
      resourcePath({meta: meta(42)}, {roots: [root]}),
    ).rejects.toMatchObject({code: 'invalid_input'});
    await expect(
      resourcePath({meta: meta(join(root, 'nope'))}, {roots: [root]}),
    ).rejects.toMatchObject({code: 'not_found'});
    // Outside the roots, a missing file answers like an existing one.
    await expect(
      resourcePath({meta: meta('/definitely/not/here')}, {roots: [root]}),
    ).rejects.toMatchObject({code: 'forbidden'});
  });

  it('reads only a real transport request from a context', async () => {
    const {root} = await tree();
    const p = join(root, 'part.stl');
    const ctx = new Context('req');
    ctx.bind(MCPBindings.REQUEST_META).to(meta(p));
    // In-process (simulated) — no transport extras, no path.
    expect(await resourcePath(ctx, {roots: [root]})).toBeUndefined();
    ctx.bind(MCPBindings.REQUEST_EXTRA).to({mcpReq: {}} as never);
    expect(await resourcePath(ctx, {roots: [root]})).toBe(p);
    ctx
      .bind(MCPBindings.REQUEST_EXTRA)
      .to({mcpReq: {}, http: {req: new Request('http://x/mcp')}} as never);
    await expect(resourcePath(ctx, {roots: [root]})).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
});
