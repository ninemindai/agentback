// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {hostname, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {Worker} from 'node:worker_threads';
import {describe, it, expect, vi} from 'vitest';
import {
  NANO_MAINNET,
  NanoFacilitator,
  nanoRequirement,
  type NanoBlockInfo,
} from '../../nano.js';
import {FileNanoReplayStore} from '../../fs/nano-replay-file.js';

const MERCHANT =
  'nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3';
const XNO = 10n ** 30n;
const PRICE = (XNO / 100n).toString();
const NOW_S = 1_800_000_000;
const A = 'A'.repeat(64);
const B = 'B'.repeat(64);

function claimsPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'nano-claims-')), 'claims.txt');
}

describe('FileNanoReplayStore', () => {
  it('claims a block hash once', () => {
    const store = new FileNanoReplayStore(claimsPath());
    expect(store.has(A)).toBe(false);
    expect(store.claim(A)).toBe(true);
    expect(store.claim(A)).toBe(false);
    expect(store.has(A)).toBe(true);
  });

  it('still refuses a claimed hash after a restart', () => {
    const path = claimsPath();
    const first = new FileNanoReplayStore(path);
    first.claim(A);
    first.close();
    const reopened = new FileNanoReplayStore(path);
    expect(reopened.has(A)).toBe(true);
    expect(reopened.claim(A)).toBe(false);
    expect(reopened.claim(B)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(`${A}\n${B}\n`);
  });

  it('drops a last line cut short by a crash', () => {
    const path = claimsPath();
    const first = new FileNanoReplayStore(path);
    first.claim(A);
    first.close();
    appendFileSync(path, B.slice(0, 20));
    const reopened = new FileNanoReplayStore(path);
    expect(reopened.has(A)).toBe(true);
    expect(reopened.has(B)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(`${A}\n`);
    expect(reopened.claim(B)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(`${A}\n${B}\n`);
  });

  it('refuses to open a damaged file', () => {
    const path = claimsPath();
    writeFileSync(path, `${A}\nnot-a-hash\n`);
    expect(() => new FileNanoReplayStore(path)).toThrow(/line 2/);
    // The failed boot does not leave its lock behind.
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it('refuses a lower-case or malformed hash', () => {
    const store = new FileNanoReplayStore(claimsPath());
    expect(() => store.claim('a'.repeat(64))).toThrow();
    expect(() => store.claim('XYZ')).toThrow();
  });

  it('keeps a NanoFacilitator from paying twice across a restart', async () => {
    const path = claimsPath();
    const send: NanoBlockInfo = {
      confirmed: 'true',
      subtype: 'send',
      amount: PRICE,
      local_timestamp: String(NOW_S - 10),
      contents: {
        type: 'state',
        account: MERCHANT,
        previous: B,
        balance: XNO.toString(),
        link: '0'.repeat(64),
        link_as_account: MERCHANT,
      },
    };
    const accepts = [
      nanoRequirement({payTo: MERCHANT, amountRaw: PRICE, resource: '/w'}),
    ];
    const pay = Buffer.from(
      JSON.stringify({
        x402Version: 1,
        scheme: 'exact',
        network: NANO_MAINNET,
        payload: {blockHash: A},
      }),
    ).toString('base64');
    let store: FileNanoReplayStore | undefined;
    const boot = () => {
      store?.close();
      store = new FileNanoReplayStore(path);
      return new NanoFacilitator({
        rpc: {blockInfo: async h => (h === A ? send : undefined)},
        replayStore: store,
        now: () => NOW_S * 1000,
      });
    };

    expect((await boot().settle(pay, accepts)).success).toBe(true);
    const restarted = boot();
    expect(await restarted.verify(pay, accepts)).toEqual({
      valid: false,
      reason: 'nano: block already used',
    });
    expect((await restarted.settle(pay, accepts)).success).toBe(false);
  });
});

describe('FileNanoReplayStore lock', () => {
  it('refuses a second owner of one file while the first is open', () => {
    const path = claimsPath();
    const old = new FileNanoReplayStore(path);
    expect(old.claim(A)).toBe(true);
    // Before the lock, the second store loaded the file, did not see A, and
    // claimed it again.
    expect(() => new FileNanoReplayStore(path)).toThrow(/is held/);
    expect(old.claim(A)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(`${A}\n`);
  });

  it('opens again once the owner closes, and refuses claims after close', () => {
    const path = claimsPath();
    const old = new FileNanoReplayStore(path);
    old.claim(A);
    old.close();
    old.close();
    expect(existsSync(`${path}.lock`)).toBe(false);
    expect(() => old.claim(B)).toThrow(/closed/);
    const next = new FileNanoReplayStore(path);
    expect(next.claim(A)).toBe(false);
    next.close();
  });

  it('refuses a lock held by another live process on this host', () => {
    const path = claimsPath();
    writeFileSync(`${path}.lock`, `${process.ppid} ${hostname()}\n`);
    expect(() => new FileNanoReplayStore(path)).toThrow(/is held/);
    expect(readFileSync(`${path}.lock`, 'utf8')).toBe(
      `${process.ppid} ${hostname()}\n`,
    );
  });

  it('refuses a lock written from another host', () => {
    const path = claimsPath();
    writeFileSync(`${path}.lock`, `${process.pid} not-${hostname()}\n`);
    expect(() => new FileNanoReplayStore(path)).toThrow(/on host/);
  });

  it('refuses a lock it cannot read', () => {
    const path = claimsPath();
    writeFileSync(`${path}.lock`, 'garbage');
    expect(() => new FileNanoReplayStore(path)).toThrow(/unreadable owner/);
  });

  it('takes over a lock whose process on this host is gone', () => {
    const path = claimsPath();
    // Above Linux's PID_MAX_LIMIT (2^22), so no process has it.
    writeFileSync(`${path}.lock`, `4194305 ${hostname()}\n`);
    const store = new FileNanoReplayStore(path);
    expect(readFileSync(`${path}.lock`, 'utf8')).toBe(
      `${process.pid} ${hostname()}\n`,
    );
    expect(store.claim(A)).toBe(true);
    store.close();
  });

  it('never takes over a lock that names this pid', () => {
    // It may be held by a store in this process or a worker thread of it.
    // A container that restarts as the same pid deletes it by hand.
    const path = claimsPath();
    writeFileSync(`${path}.lock`, `${process.pid} ${hostname()}\n`);
    expect(() => new FileNanoReplayStore(path)).toThrow(/this process/);
    expect(readFileSync(`${path}.lock`, 'utf8')).toBe(
      `${process.pid} ${hostname()}\n`,
    );
  });

  it('refuses a second store that spells the path another way', () => {
    const path = claimsPath();
    const alias = `${dirname(path)}/./claims.txt`;
    expect(alias).not.toBe(path);
    const old = new FileNanoReplayStore(path);
    expect(old.claim(A)).toBe(true);
    expect(() => new FileNanoReplayStore(alias)).toThrow(/this process/);
    expect(old.claim(A)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(`${A}\n`);
    old.close();
  });

  it('refuses a second store in a worker thread of this process', async () => {
    const path = claimsPath();
    const old = new FileNanoReplayStore(path);
    expect(old.claim(A)).toBe(true);
    const moduleUrl = new URL('../../fs/nano-replay-file.js', import.meta.url)
      .href;
    const worker = new Worker(
      `const {parentPort, workerData} = require('node:worker_threads');
      import(workerData.moduleUrl).then(({FileNanoReplayStore}) => {
        try {
          const store = new FileNanoReplayStore(workerData.path);
          parentPort.postMessage({opened: true, claimed: store.claim(workerData.hash)});
        } catch (err) {
          parentPort.postMessage({opened: false, error: String(err)});
        }
      });`,
      {eval: true, workerData: {moduleUrl, path, hash: A}},
    );
    const result = await new Promise<{opened: boolean; error?: string}>(
      (resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      },
    );
    await worker.terminate();
    expect(result.opened).toBe(false);
    expect(result.error).toMatch(/this process/);
    expect(readFileSync(path, 'utf8')).toBe(`${A}\n`);
    old.close();
  });

  it('refuses to take over while another boot is breaking the lock', () => {
    const path = claimsPath();
    writeFileSync(`${path}.lock`, `4194305 ${hostname()}\n`);
    writeFileSync(`${path}.lock.breaking`, '');
    expect(() => new FileNanoReplayStore(path)).toThrow(/\.breaking exists/);
    // Neither file was touched.
    expect(readFileSync(`${path}.lock`, 'utf8')).toBe(
      `4194305 ${hostname()}\n`,
    );
    expect(existsSync(`${path}.lock.breaking`)).toBe(true);
  });

  it('keeps a stale-looking lock whose owner is alive when it is re-checked', () => {
    const path = claimsPath();
    const owner = `4194305 ${hostname()}\n`;
    writeFileSync(`${path}.lock`, owner);
    // The owner looks gone on the first check and answers when the lock is
    // read again under the guard (its pid now belongs to a live process).
    // Whether or not that process is the owner, the lock is not removed.
    const realKill = process.kill.bind(process);
    let checks = 0;
    const kill = vi
      .spyOn(process, 'kill')
      .mockImplementation((pid: number, signal?: string | number) => {
        if (pid !== 4194305) return realKill(pid, signal);
        checks++;
        if (checks === 1) {
          throw Object.assign(new Error('kill ESRCH'), {code: 'ESRCH'});
        }
        return true;
      });
    try {
      expect(() => new FileNanoReplayStore(path)).toThrow(
        /is held \(pid 4194305\)/,
      );
    } finally {
      kill.mockRestore();
    }
    expect(checks).toBeGreaterThanOrEqual(2);
    expect(readFileSync(`${path}.lock`, 'utf8')).toBe(owner);
    expect(existsSync(`${path}.lock.breaking`)).toBe(false);
  });

  it('leaves no temp or breaking file behind after a takeover', () => {
    const path = claimsPath();
    writeFileSync(`${path}.lock`, `4194305 ${hostname()}\n`);
    const store = new FileNanoReplayStore(path);
    expect(readdirSync(dirname(path)).sort()).toEqual([
      'claims.txt',
      'claims.txt.lock',
    ]);
    store.close();
    expect(readdirSync(dirname(path))).toEqual(['claims.txt']);
  });
});
