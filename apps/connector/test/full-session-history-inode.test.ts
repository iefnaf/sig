import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFullSessionHistory } from "../src/full-session-history.ts";
import { tmpDir } from "./helpers.ts";

// Exercise the real reader on any filesystem. Only the inode is simulated, with
// the same loss of precision as stat() when bigint is not requested.
let inode: bigint;
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async stat(path: string, options?: { bigint?: boolean }) {
      if (options?.bigint) return Object.assign(await fs.stat(path, { bigint: true }), { ino: inode });
      return Object.assign(await fs.stat(path), { ino: Number(inode) });
    },
  };
});

describe("full history file identity", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = tmpDir("sig-history-inode");
    file = join(dir, "session.jsonl");
    writeFileSync(file, '{"id":"one"}\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));

  it("resumes a large file ID and rejects a replacement that rounds to the same number", async () => {
    inode = 2n ** 53n;
    const first = await readFullSessionHistory(file, undefined, 4096);
    appendFileSync(file, '{"id":"two"}\n');
    const next = await readFullSessionHistory(file, first.cursor!, 4096);
    expect(next.entries.map((entry) => entry.fragment?.data)).toEqual(['{"id":"two"}']);

    inode += 1n;
    expect(Number(inode)).toBe(Number(inode - 1n));
    await expect(readFullSessionHistory(file, first.cursor!, 4096)).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("preserves all 64 bits when Node returns a signed bigint for a high-bit file ID", async () => {
    inode = -1n;
    const first = await readFullSessionHistory(file, undefined, 4096);
    const cursor = JSON.parse(Buffer.from(first.cursor!.slice(5), "base64url").toString());
    expect(cursor.ino).toBe("18446744073709551615");
    await expect(readFullSessionHistory(file, first.cursor!, 4096)).resolves.toMatchObject({ entries: [] });
  });

  it("keeps the numeric cursor format for safe IDs and reads existing cursors", async () => {
    inode = BigInt(Number.MAX_SAFE_INTEGER);
    const first = await readFullSessionHistory(file, undefined, 4096);
    const cursor = JSON.parse(Buffer.from(first.cursor!.slice(5), "base64url").toString());
    expect(cursor.ino).toBe(Number.MAX_SAFE_INTEGER);
    await expect(readFullSessionHistory(file, first.cursor!, 4096)).resolves.toMatchObject({ entries: [] });
  });

  it("rejects rounded numbers and noncanonical IDs even when coercion would match", async () => {
    inode = 2n ** 53n;
    for (const ino of [Number(inode), "0" + inode, " " + inode, "+" + inode, "0x20000000000000", [String(inode)]]) {
      const cursor = "full." + Buffer.from(JSON.stringify({ byte: 0, offset: 0, ino })).toString("base64url");
      await expect(readFullSessionHistory(file, cursor, 4096)).rejects.toMatchObject({ code: "cursor_invalid" });
    }
  });
});
