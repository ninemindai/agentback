// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {Client, InMemoryTransport} from '@modelcontextprotocol/client';
import {onLog} from '@agentback/common';
import {Application} from '@agentback/core';
import {
  authInfoToPrincipals,
  MCPComponent,
  mcpServer,
  type MCPServer,
  tool,
} from '@agentback/mcp';
import {securityId, type UserProfile} from '@agentback/security';
import {afterEach, describe, expect, it} from 'vitest';
import {z} from 'zod';
import {InMemorySettingsStore, installSettings} from '../../index.js';

const Settings = z.object({
  units: z.enum(['mm', 'in']).default('mm').meta({title: 'Measurement units'}),
  showGrid: z.boolean().default(false).meta({title: 'Show grid'}),
  zoom: z.number().int().min(1).max(10).default(3).meta({title: 'Zoom'}),
});

@mcpServer()
class Library {
  @tool('cad_library', {title: 'Parts library'})
  library() {
    return 'library';
  }
  @tool('untitled')
  untitled() {
    return 'x';
  }
  @tool('needs_id', {input: z.object({id: z.string()})})
  needsId(_input: {id: string}) {
    return 'x';
  }
}

const alice = {[securityId]: 'alice'} as UserProfile;
const bob = {[securityId]: 'bob'} as UserProfile;

async function boot(localPrincipal?: UserProfile) {
  const app = new Application();
  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({
    name: 'bits',
    version: '1.0.0',
    transports: {stdio: false},
    ...(localPrincipal ? {localPrincipal} : {}),
  });
  app.service(Library);
  const server = await app.get<MCPServer>('servers.MCPServer');
  return {app, server};
}

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});

async function connect(server: MCPServer, modern: boolean) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  server.serveTransport(st);
  const client = new Client(
    {name: 'c', version: '0'},
    modern ? {versionNegotiation: {mode: 'auto' as const}} : {},
  );
  await client.connect(ct);
  clients.push(client);
  return client;
}

describe('installSettings', () => {
  it.each([
    ['2025 initialize', false],
    ['2026 server/discover', true],
  ])(
    'advertises openai/settings to a %s client and lists both tools',
    async (_l, modern) => {
      const {app, server} = await boot();
      await installSettings(app, {
        schema: Settings,
        store: new InMemorySettingsStore(),
      });
      const client = await connect(server, modern);
      const cap = {readTool: 'settings_read', updateTool: 'settings_update'};
      expect(client.getServerCapabilities()?.extensions).toEqual({
        'openai/settings': cap,
      });
      if (!modern) {
        expect(client.getServerCapabilities()?.experimental).toEqual({
          'openai/settings': cap,
        });
      }
      const {tools} = await client.listTools();
      const read = tools.find(t => t.name === 'settings_read')!;
      const update = tools.find(t => t.name === 'settings_update')!;
      expect(read.annotations?.readOnlyHint).toBe(true);
      expect(read.outputSchema).toBeDefined();
      expect(
        (update.inputSchema.properties?.set as {minProperties?: number})
          .minProperties,
      ).toBe(1);
    },
  );

  it('returns the schema without defaults, and default values', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
      layout: [
        {
          kind: 'group',
          title: 'Display',
          items: [
            {kind: 'property', property: 'units'},
            {kind: 'tool', tool: 'cad_library', description: 'Browse'},
          ],
        },
      ],
    });
    const res = (await server.callTool(
      'settings_read',
      {},
      {principal: alice},
    )) as {
      schema: {properties: Record<string, object>};
      values: unknown;
      layout: unknown;
    };
    expect(res.schema.properties.units).toEqual({
      type: 'string',
      title: 'Measurement units',
      enum: ['mm', 'in'],
    });
    expect(res.schema.properties.zoom).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 10,
    });
    expect(JSON.stringify(res.schema)).not.toContain('default');
    expect(res.values).toEqual({units: 'mm', showGrid: false, zoom: 3});
    // OpenAI 0.3.0: a tool item has no title; the tool's own title shows.
    expect(res.layout).toEqual([
      {
        kind: 'group',
        title: 'Display',
        items: [
          {kind: 'property', property: 'units'},
          {kind: 'tool', tool: 'cad_library', description: 'Browse'},
        ],
      },
    ]);
  });

  /** Warnings logged while `fn` runs. */
  async function warnings(fn: () => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    const off = onLog((_ns, _level, args) => {
      seen.push(args.map(String).join(' | '));
    });
    try {
      await fn();
    } finally {
      off();
    }
    return seen;
  }
  const toolLayout = (item: object) => [
    {kind: 'group' as const, title: 'G', items: [item as never]},
  ];

  it('ignores a layout tool title, and says so once', async () => {
    const {app, server} = await boot();
    const seen = await warnings(() =>
      installSettings(app, {
        schema: Settings,
        store: new InMemorySettingsStore(),
        layout: toolLayout({kind: 'tool', tool: 'cad_library', title: 'Go'}),
      }),
    );
    expect(
      seen.filter(m => m.includes('passes title, which OpenAI 0.3.0 removed')),
    ).toHaveLength(1);
    const res = (await server.callTool(
      'settings_read',
      {},
      {principal: alice},
    )) as {layout: {items: object[]}[]};
    expect(res.layout[0].items).toEqual([{kind: 'tool', tool: 'cad_library'}]);
  });

  it('warns at start() only when the layout tool has no title of its own', async () => {
    const titled = await boot();
    const quiet = await warnings(async () => {
      await installSettings(titled.app, {
        schema: Settings,
        store: new InMemorySettingsStore(),
        layout: toolLayout({kind: 'tool', tool: 'cad_library'}),
      });
      await titled.app.start();
    });
    await titled.app.stop();
    expect(quiet.filter(m => m.includes('has no title'))).toEqual([]);
    expect(quiet.filter(m => m.includes('passes title'))).toEqual([]);

    const bare = await boot();
    const loud = await warnings(async () => {
      await installSettings(bare.app, {
        schema: Settings,
        store: new InMemorySettingsStore(),
        layout: toolLayout({kind: 'tool', tool: 'untitled'}),
      });
      await bare.app.start();
    });
    await bare.app.stop();
    const hit = loud.filter(m => m.includes('has no title'));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toContain('untitled');
  });

  it('keeps each verified user in their own bucket', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    const updated = await server.callTool(
      'settings_update',
      {set: {units: 'in'}},
      {principal: alice},
    );
    expect(updated).toEqual({values: {units: 'in', showGrid: false, zoom: 3}});
    await server.callTool(
      'settings_update',
      {set: {showGrid: true}},
      {principal: alice},
    );
    expect(
      (
        (await server.callTool('settings_read', {}, {principal: alice})) as {
          values: unknown;
        }
      ).values,
    ).toEqual({units: 'in', showGrid: true, zoom: 3});
    expect(
      (
        (await server.callTool('settings_read', {}, {principal: bob})) as {
          values: unknown;
        }
      ).values,
    ).toEqual({units: 'mm', showGrid: false, zoom: 3});
  });

  it('refuses an update from a principal synthesized from a clientId', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    const host = authInfoToPrincipals({
      token: 't',
      clientId: 'chatgpt-app',
      scopes: [],
    }).user!;
    await expect(
      server.callTool(
        'settings_update',
        {set: {units: 'in'}},
        {principal: host},
      ),
    ).rejects.toMatchObject({code: 'settings_identity_required'});
    expect(
      (
        (await server.callTool('settings_read', {}, {principal: host})) as {
          values: unknown;
        }
      ).values,
    ).toEqual({units: 'mm', showGrid: false, zoom: 3});
  });

  it('refuses the anonymous strategy sentinel and the localPrincipal fallback', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    await expect(
      server.callTool(
        'settings_update',
        {set: {units: 'in'}},
        {principal: {[securityId]: '$anonymous', name: 'anonymous'}},
      ),
    ).rejects.toMatchObject({code: 'settings_identity_required'});

    // The config's localPrincipal is the same for every caller the
    // transport admits; it is not a proven individual.
    const local = await boot(alice);
    await installSettings(local.app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    await expect(
      local.server.callTool('settings_update', {set: {units: 'in'}}),
    ).rejects.toMatchObject({code: 'settings_identity_required'});
    // ...while the same principal passed explicitly is a verified caller.
    await expect(
      local.server.callTool(
        'settings_update',
        {set: {units: 'in'}},
        {principal: alice},
      ),
    ).resolves.toBeDefined();
  });

  it('reads past stored values a schema change made invalid', async () => {
    const {app, server} = await boot();
    const store = new InMemorySettingsStore<Record<string, unknown>>();
    await store.update('alice', {units: 'cm', removed: true, zoom: 7});
    await installSettings(app, {schema: Settings, store: store as never});
    expect(
      (
        (await server.callTool('settings_read', {}, {principal: alice})) as {
          values: unknown;
        }
      ).values,
    ).toEqual({units: 'mm', showGrid: false, zoom: 7});
    expect(
      await server.callTool(
        'settings_update',
        {set: {showGrid: true}},
        {principal: alice},
      ),
    ).toEqual({values: {units: 'mm', showGrid: true, zoom: 7}});
  });

  it('applies an authorize policy to both tools', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
      authorize: {scopes: ['settings']},
    });
    await expect(
      server.callTool('settings_read', {}, {principal: alice}),
    ).rejects.toThrow();
    await expect(
      server.callTool(
        'settings_read',
        {},
        {principal: {...alice, scopes: ['settings']} as UserProfile},
      ),
    ).resolves.toBeDefined();
  });

  it('emits only known layout keys', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
      layout: [
        {
          kind: 'group',
          title: 'G',
          extra: 1,
          items: [{kind: 'property', property: 'units', junk: true}],
        } as never,
      ],
    });
    const res = (await server.callTool(
      'settings_read',
      {},
      {principal: alice},
    )) as {
      layout: unknown;
    };
    expect(res.layout).toEqual([
      {
        kind: 'group',
        title: 'G',
        items: [{kind: 'property', property: 'units'}],
      },
    ]);
  });

  it('checks layout tools at once when installed after start()', async () => {
    const {app} = await boot();
    await app.start();
    await expect(
      installSettings(app, {
        schema: Settings,
        store: new InMemorySettingsStore(),
        layout: [
          {
            kind: 'group',
            title: 'G',
            items: [{kind: 'tool', tool: 'nope', title: 'Go'}],
          },
        ],
      }),
    ).rejects.toThrow(/'nope' is not a registered tool/);
    // The failed install left nothing behind.
    const server = await app.get<MCPServer>('servers.MCPServer');
    expect(server.listTools().map(t => t.meta.name)).not.toContain(
      'settings_read',
    );
    await app.stop();
  });

  it('refuses an anonymous update over MCP and returns defaults on read', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    const client = await connect(server, true);
    const upd = await client.callTool({
      name: 'settings_update',
      arguments: {set: {units: 'in'}},
    });
    expect(upd.isError).toBe(true);
    expect(JSON.stringify(upd.content)).toContain('settings_identity_required');
    const read = await client.callTool({name: 'settings_read', arguments: {}});
    expect(read.structuredContent).toMatchObject({
      values: {units: 'mm', showGrid: false, zoom: 3},
    });
  });

  it('supports shared: true and a custom principalKey', async () => {
    const shared = await boot();
    await installSettings(shared.app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
      shared: true,
    });
    await shared.server.callTool('settings_update', {set: {zoom: 5}});
    expect(
      (
        (await shared.server.callTool('settings_read', {})) as {
          values: {zoom: number};
        }
      ).values.zoom,
    ).toBe(5);

    const custom = await boot();
    await installSettings(custom.app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
      principalKey: user =>
        user ? `tenant:${String(user[securityId])}` : undefined,
    });
    const host = authInfoToPrincipals({
      token: 't',
      clientId: 'h',
      scopes: [],
    }).user!;
    await expect(
      custom.server.callTool(
        'settings_update',
        {set: {zoom: 2}},
        {principal: host},
      ),
    ).resolves.toBeDefined();
  });

  it('validates updates against the schema', async () => {
    const {app, server} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    for (const set of [{}, {units: 'cm'}, {zoom: 11}, {other: 1}]) {
      await expect(
        server.callTool('settings_update', {set}, {principal: alice}),
      ).rejects.toThrow();
    }
  });

  it('refuses schemas a settings page cannot render', async () => {
    const {app} = await boot();
    const store = new InMemorySettingsStore();
    await expect(
      installSettings(app, {
        schema: z.object({a: z.string().meta({title: 'A'})}),
        store,
      }),
    ).rejects.toThrow(/needs a \.default\(\)/);
    await expect(
      installSettings(app, {
        schema: z.object({a: z.string().default('x')}),
        store,
      }),
    ).rejects.toThrow(/needs a title/);
    await expect(
      installSettings(app, {
        schema: z.object({
          a: z.array(z.string()).default([]).meta({title: 'A'}),
        }),
        store,
      }),
    ).rejects.toThrow(/boolean, string/);
    await expect(
      installSettings(app, {
        schema: Settings,
        store,
        layout: [
          {
            kind: 'group',
            title: 'G',
            items: [
              {kind: 'property', property: 'units'},
              {kind: 'property', property: 'units'},
            ],
          },
        ],
      }),
    ).rejects.toThrow(/duplicate settings field 'units'/);
  });

  it('checks layout tools at start()', async () => {
    const {app} = await boot();
    await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
      layout: [
        {
          kind: 'group',
          title: 'G',
          items: [{kind: 'tool', tool: 'needs_id', title: 'Go'}],
        },
      ],
    });
    await expect(app.start()).rejects.toThrow(/'needs_id' must accept \{\}/);
  });

  it('retracts both tools and the capability on uninstall', async () => {
    const {app, server} = await boot();
    const installed = await installSettings(app, {
      schema: Settings,
      store: new InMemorySettingsStore(),
    });
    await installed.uninstall();
    expect(server.listTools().map(t => t.meta.name)).toEqual([
      'cad_library',
      'untitled',
      'needs_id',
    ]);
    expect(server.advertisedCapabilities()).toEqual({});
    await installed.uninstall(); // idempotent
  });
});
