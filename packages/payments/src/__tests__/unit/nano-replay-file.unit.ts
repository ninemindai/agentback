// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {hostname, tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it, expect} from 'vitest';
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

  it('takes over a lock left by an earlier process with this pid', () => {
    // A container restarts its server as pid 1 again.
    const path = claimsPath();
    writeFileSync(`${path}.lock`, `${process.pid} ${hostname()}\n`);
    const store = new FileNanoReplayStore(path);
    expect(() => new FileNanoReplayStore(path)).toThrow(/this process/);
    store.close();
  });
});
