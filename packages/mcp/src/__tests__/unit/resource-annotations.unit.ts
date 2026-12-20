// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {Client, InMemoryTransport} from '@modelcontextprotocol/client';
import {describe, expect, it} from 'vitest';
import {Application} from '@agentback/core';
import {
  appResource,
  mcpServer,
  resource,
  type ResourceAnnotations,
} from '../../decorators/index.js';
import {MCPComponent} from '../../mcp.component.js';
import {MCPServer} from '../../mcp.server.js';

@mcpServer()
class Docs {
  @resource('docs://readme', {
    annotations: {
      audience: ['user', 'assistant', 'user'],
      priority: 0.8,
      lastModified: new Date('2026-12-19T10:00:00Z'),
    },
  })
  readme() {
    return 'hello';
  }

  @appResource('ui://docs/widget', {annotations: {audience: ['user']}})
  widget() {
    return '<!doctype html>';
  }

  @resource('docs://plain')
  plain() {
    return 'plain';
  }
}

async function listed() {
  const app = new Application();
  app.component(MCPComponent);
  app.configure('servers.MCPServer').to({
    name: 'annotations-test',
    version: '1.0.0',
    transports: {stdio: false},
  });
  app.service(Docs);
  const server = await app.get<MCPServer>('servers.MCPServer');
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.buildServer().connect(st);
  const client = new Client({name: 'c', version: '0.0.0'});
  await client.connect(ct);
  const {resources} = await client.listResources();
  await client.close();
  return new Map(resources.map(r => [r.uri, r]));
}

function declare(annotations: unknown) {
  return () => {
    class C {
      @resource('data://x', {annotations: annotations as ResourceAnnotations})
      x() {}
    }
    void C;
  };
}

describe('resource annotations', () => {
  it('emits them on the resources/list entry, normalized', async () => {
    const byUri = await listed();
    expect(byUri.get('docs://readme')!.annotations).toEqual({
      audience: ['user', 'assistant'],
      priority: 0.8,
      lastModified: '2026-12-19T10:00:00.000Z',
    });
    expect(byUri.get('ui://docs/widget')!.annotations).toEqual({
      audience: ['user'],
    });
  });

  it('emits no annotations key for a resource that declares none', async () => {
    const plain = (await listed()).get('docs://plain')!;
    expect('annotations' in plain).toBe(false);
  });

  it('accepts an ISO string for lastModified', () => {
    expect(declare({lastModified: '2026-12-19T10:00:00+02:00'})).not.toThrow();
  });

  it.each([
    [
      {audience: []},
      /annotations\.audience must be a non-empty array.*got \[\]/,
    ],
    [
      {audience: ['user', 'model']},
      /annotations\.audience .*got \["user","model"\].*Use \['user'\]/,
    ],
    [{audience: 'user'}, /annotations\.audience .*got "user"/],
    [
      {priority: 2},
      /annotations\.priority must be a finite number from 0 to 1 \(got 2\)\. Use 1/,
    ],
    [{priority: -0.1}, /annotations\.priority .*got -0\.1/],
    [{priority: Number.NaN}, /annotations\.priority /],
    [{priority: '1'}, /annotations\.priority .*got "1"/],
    [
      {lastModified: 'yesterday'},
      /annotations\.lastModified must be a Date or an ISO 8601 string \(got "yesterday"\)\. Use a fixed Date or '2026-12-19T00:00:00Z'/,
    ],
    // `Date` parses these, in local time: the instant would move with the
    // server's timezone.
    [{lastModified: '12/19/2026'}, /annotations\.lastModified /],
    [{lastModified: 'December 19, 2026'}, /annotations\.lastModified /],
    [{lastModified: new Date('nope')}, /annotations\.lastModified /],
    [{lastModified: 1766138400000}, /annotations\.lastModified /],
    [
      {readOnlyHint: true},
      /annotations\.readOnlyHint is not a standard annotation \(got true\)\. Use audience, priority or lastModified/,
    ],
    [null, /annotations must be an object \(got null\)/],
    [['user'], /annotations must be an object/],
  ])(
    'rejects %j at decoration, naming the decorator and method',
    (bad, msg) => {
      expect(declare(bad)).toThrow(msg);
      expect(declare(bad)).toThrow(/^@resource\('data:\/\/x'\) on C\.x: /);
    },
  );
});
