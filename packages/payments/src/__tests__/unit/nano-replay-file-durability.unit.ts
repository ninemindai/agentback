// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterEach, describe, it, expect, vi} from 'vitest';

// Record the path behind every fd the store flushes, so a test can tell a
// file flush from a flush of its directory.
const flushed: string[] = [];
const opened = new Map<number, string>();

vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    openSync: (...args: Parameters<typeof real.openSync>) => {
      const fd = real.openSync(...args);
      opened.set(fd, String(args[0]));
      return fd;
    },
    fsyncSync: (fd: number) => {
      real.fsyncSync(fd);
      flushed.push(opened.get(fd) ?? `fd ${fd}`);
    },
  };
});

const {FileNanoReplayStore} = await import('../../fs/nano-replay-file.js');

const A = 'A'.repeat(64);

/** Flushes of the claims file and its directory, not of the lock's temp. */
function claimFlushes(): string[] {
  return flushed.filter(p => !p.includes('.lock.'));
}

function claimsPath(): string {
  return join(fs.mkdtempSync(join(tmpdir(), 'nano-claims-')), 'claims.txt');
}

describe.skipIf(process.platform === 'win32')(
  'FileNanoReplayStore directory flush',
  () => {
    afterEach(() => {
      flushed.length = 0;
    });

    it('flushes the parent directory after creating the file', () => {
      const path = claimsPath();
      const store = new FileNanoReplayStore(path);
      expect(claimFlushes()).toEqual([path, dirname(path)]);
      store.close();
    });

    it('flushes the parent directory when it opens an existing file', () => {
      // An earlier boot may have died between creating the file and
      // flushing its directory.
      const path = claimsPath();
      fs.writeFileSync(path, `${A}\n`);
      const store = new FileNanoReplayStore(path);
      expect(claimFlushes()).toEqual([dirname(path)]);
      store.close();
    });

    it('flushes the lock before linking it into place', () => {
      const path = claimsPath();
      const store = new FileNanoReplayStore(path);
      expect(flushed[0]).toMatch(/claims\.txt\.lock\.\d+-\d+\.tmp$/);
      expect(fs.readFileSync(`${path}.lock`, 'utf8')).toMatch(/^\d+ .+\n$/);
      store.close();
    });

    it('flushes the parent directory after the rewrite rename', () => {
      const path = claimsPath();
      fs.writeFileSync(path, `${A}\n${A.slice(0, 9)}`);
      const store = new FileNanoReplayStore(path);
      expect(claimFlushes()).toEqual([
        dirname(path),
        `${path}.tmp`,
        dirname(path),
      ]);
      expect(fs.readFileSync(path, 'utf8')).toBe(`${A}\n`);
      store.close();
    });
  },
);
