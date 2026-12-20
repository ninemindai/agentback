// Copyright Zhaohui Feng 2026. All Rights Reserved.
// This file is licensed under the MIT License.
// License text available at https://opensource.org/license/mit/

import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import {hostname} from 'node:os';
import {dirname} from 'node:path';
import type {NanoReplayStore} from '../nano.js';

const BLOCK_HASH_RE = /^[0-9A-F]{64}$/;

/**
 * A {@link NanoReplayStore} kept in an append-only file, so a block that paid
 * before a restart is still refused after it. Each claim is one line (the
 * upper-case block hash), written and flushed to disk before `claim` returns
 * `true`. Claims are kept forever, so `retentionSeconds` is unset and any
 * `maxTimeoutSeconds` is allowed. Only `node:fs` is used.
 *
 * One owner per file, enforced: the claimed set is held in memory and `claim`
 * is atomic within the process (it runs synchronously), so the constructor
 * takes an exclusive lock, `<path>.lock`, created with `wx` and holding the
 * owner's pid and host name. A second store on the same path (in this or
 * another process) throws at construction while the owner is alive: a
 * zero-downtime restart or a second worker fails loudly at boot instead of
 * letting one block pay twice. {@link FileNanoReplayStore.close} releases the
 * lock. A lock left by a process on this host that is no longer running is
 * taken over; a lock written from another host name is never taken over,
 * since its owner's liveness cannot be checked: delete it by hand once that
 * owner is gone. The lock relies on `O_EXCL` file creation, so it holds for
 * processes sharing one local filesystem, not across hosts on NFS. Several
 * instances behind a load balancer need a shared store instead (a
 * unique-keyed table, or Redis `SET key 1 NX`).
 *
 * The file's creation and the rewrite's rename are followed by an fsync of
 * the parent directory, so the file name survives a power loss along with
 * the claims in it.
 *
 * A last line cut short by a crash during a write is dropped when the file is
 * opened again: its claim never completed, so `settle` never granted that
 * call. Any other line that is not a block hash throws, so a damaged file
 * stops the server at boot instead of silently forgetting claims.
 */
export class FileNanoReplayStore implements NanoReplayStore {
  private readonly used = new Set<string>();
  /** Set when a failed write could not be cut back; no further writes. */
  private damaged = false;
  private readonly lockPath: string;
  private closed = false;

  constructor(private readonly path: string) {
    this.lockPath = `${path}.lock`;
    acquireLock(this.lockPath);
    try {
      this.load();
    } catch (err) {
      releaseLock(this.lockPath);
      throw err;
    }
  }

  private load(): void {
    const path = this.path;
    if (!existsSync(path)) {
      appendDurably(path, '');
      fsyncDir(dirname(path));
      return;
    }
    const lines = readFileSync(path, 'utf8').split('\n');
    const unterminated = lines.pop() ?? '';
    lines.forEach((line, i) => {
      if (!BLOCK_HASH_RE.test(line)) {
        throw new Error(
          `FileNanoReplayStore: ${path} line ${i + 1} is not a block hash`,
        );
      }
      this.used.add(line);
    });
    if (unterminated !== '' || lines.length !== this.used.size) {
      rewrite(path, this.used);
    }
  }

  /**
   * Release the lock so another store may open the file. Idempotent; `claim`
   * throws afterwards.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    releaseLock(this.lockPath);
  }

  has(blockHash: string): boolean {
    return this.used.has(blockHash);
  }

  claim(blockHash: string): boolean {
    if (!BLOCK_HASH_RE.test(blockHash)) {
      throw new Error('FileNanoReplayStore: not an upper-case block hash');
    }
    if (this.used.has(blockHash)) return false;
    if (this.closed) {
      throw new Error(`FileNanoReplayStore: ${this.path} is closed`);
    }
    if (this.damaged) {
      throw new Error(
        `FileNanoReplayStore: an earlier write to ${this.path} failed; ` +
          'restart to recover',
      );
    }
    try {
      appendDurably(this.path, `${blockHash}\n`);
    } catch (err) {
      if ((err as {nanoClaimsTorn?: boolean}).nanoClaimsTorn) {
        this.damaged = true;
      }
      throw err;
    }
    this.used.add(blockHash);
    return true;
  }
}

/** Write all of `bytes` to `fd`, looping over short writes. */
function writeAll(fd: number, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) {
    const n = writeSync(fd, bytes, offset, bytes.length - offset);
    if (n <= 0) throw new Error('FileNanoReplayStore: write made no progress');
    offset += n;
  }
}

/**
 * Append `text` and flush it. If the write or the flush fails, the file is
 * cut back to its previous length so no partial line precedes the next
 * append; when that also fails the error carries `nanoClaimsTorn: true`.
 */
function appendDurably(path: string, text: string): void {
  const fd = openSync(path, 'a', 0o600);
  try {
    const before = fstatSync(fd).size;
    try {
      writeAll(fd, Buffer.from(text, 'utf8'));
      fsyncSync(fd);
    } catch (err) {
      let torn = false;
      try {
        ftruncateSync(fd, before);
        fsyncSync(fd);
      } catch {
        torn = true;
      }
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
        nanoClaimsTorn: torn,
      });
    }
  } finally {
    closeSync(fd);
  }
}

/** Replace the file with one line per claim, atomically. */
function rewrite(path: string, hashes: Iterable<string>): void {
  let text = '';
  for (const hash of hashes) text += `${hash}\n`;
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeAll(fd, Buffer.from(text, 'utf8'));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  fsyncDir(dirname(path));
}

/**
 * Flush a directory's entries (a file created or renamed in it). Windows
 * cannot open a directory for this, and NTFS journals the metadata, so it is
 * skipped there.
 */
function fsyncDir(dir: string): void {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Lock files held by stores in this process. */
const heldLocks = new Set<string>();

function lockOwner(): string {
  return `${process.pid} ${hostname()}\n`;
}

/**
 * Create `lockPath` exclusively, or throw if a live owner holds it. A lock
 * whose owner is gone is moved aside and the create retried once.
 */
function acquireLock(lockPath: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeAll(fd, Buffer.from(lockOwner(), 'utf8'));
      } finally {
        closeSync(fd);
      }
      heldLocks.add(lockPath);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    let content: string;
    try {
      content = readFileSync(lockPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' && attempt < 2) {
        continue;
      }
      throw err;
    }
    const why = liveOwner(lockPath, content);
    if (why !== undefined || attempt >= 2) {
      throw new Error(
        `FileNanoReplayStore: ${lockPath} is held (${why ?? 'contended'}); ` +
          'one store owns a claims file. If its owner is gone, delete the lock',
      );
    }
    breakStaleLock(lockPath, content);
  }
}

/** Why the lock's owner may still be alive, or `undefined` if it is gone. */
function liveOwner(lockPath: string, content: string): string | undefined {
  const m = /^(\d+) (.*)\n$/.exec(content);
  if (!m) return 'unreadable owner';
  const pid = Number(m[1]);
  const host = m[2];
  if (host !== hostname()) return `pid ${pid} on host ${host}`;
  if (pid === process.pid) {
    // Our pid: either a store in this process holds it, or a previous
    // process that had the same pid (a container's pid 1) left it.
    return heldLocks.has(lockPath) ? `pid ${pid}, this process` : undefined;
  }
  try {
    process.kill(pid, 0);
    return `pid ${pid}`;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
      ? undefined
      : `pid ${pid}`;
  }
}

/**
 * Move a dead owner's lock aside. If the file moved is not the one judged
 * stale (another process took it over in between), put it back.
 */
function breakStaleLock(lockPath: string, stale: string): void {
  const aside = `${lockPath}.stale-${process.pid}`;
  try {
    renameSync(lockPath, aside);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  if (readFileSync(aside, 'utf8') !== stale) {
    try {
      linkSync(aside, lockPath);
    } catch {
      // Someone else holds the path now; the retry will see them.
    }
  }
  unlinkSync(aside);
}

function releaseLock(lockPath: string): void {
  if (!heldLocks.delete(lockPath)) return;
  try {
    if (readFileSync(lockPath, 'utf8') === lockOwner()) unlinkSync(lockPath);
  } catch {
    // Already gone.
  }
}
