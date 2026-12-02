import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { LockError, withLock } from "../src/io/lock.ts";
import { describe, expect, it } from "vitest";
import {
  copyFileIfMissing,
  findUp,
  listFilesRecursive,
  readTextFile,
  readTextFileIfExists,
  writeFileAtomic,
} from "../src/io/fs.ts";
import { makeTempDir } from "./helpers.ts";

describe("lock ownership", () => {
  it("does not take over an empty or partial lock", async () => {
    const file = path.join(await makeTempDir(), ".lock");
    for (const text of ["", '{"pid":']) {
      await writeFile(file, text);
      await expect(withLock(file, () => Promise.resolve())).rejects.toBeInstanceOf(LockError);
      expect(await readFile(file, "utf8")).toBe(text);
    }
  });

  it("serializes simultaneous stale-owner takeovers", async () => {
    const file = path.join(await makeTempDir(), ".lock");
    await writeFile(file, JSON.stringify({ pid: 999_999_999, host: os.hostname(), since: "old" }));
    let active = 0;
    let maximum = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        withLock(file, async () => {
          maximum = Math.max(maximum, ++active);
          await new Promise((resolve) => setTimeout(resolve, 100));
          active--;
        }),
      ),
    );
    expect(maximum).toBe(1);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    for (const result of results)
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(LockError);
  });

  it("does not release a lock belonging to a different owner", async () => {
    const file = path.join(await makeTempDir(), ".lock");
    const replacement = JSON.stringify({
      pid: process.pid,
      host: os.hostname(),
      since: "now",
      token: "replacement",
    });
    await withLock(file, async () => {
      await writeFile(file, replacement);
    });
    expect(await readFile(file, "utf8")).toBe(replacement);
  });
});

describe("writeFileAtomic", () => {
  it("creates folders, replaces content and leaves no temp files", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "a", "b", "state.json");
    await writeFileAtomic(file, "first");
    await writeFileAtomic(file, "第二");
    expect(await readFile(file, "utf8")).toBe("第二");
    expect(await readdir(path.dirname(file))).toEqual(["state.json"]);
  });
});

describe("copyFileIfMissing", () => {
  it("never overwrites an existing file", async () => {
    const dir = await makeTempDir();
    const from = path.join(dir, "from.txt");
    const to = path.join(dir, "sub", "to.txt");
    await writeFile(from, "default");
    expect(await copyFileIfMissing(from, to)).toBe(true);
    await writeFile(to, "author edit");
    expect(await copyFileIfMissing(from, to)).toBe(false);
    expect(await readFile(to, "utf8")).toBe("author edit");
  });
});

describe("reading", () => {
  it("drops a byte-order mark and returns undefined for missing files", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "bom.yaml");
    await writeFile(file, `${String.fromCharCode(0xfeff)}ui: {}\n`);
    expect(await readTextFile(file)).toBe("ui: {}\n");
    expect(await readTextFileIfExists(path.join(dir, "missing.yaml"))).toBeUndefined();
  });

  it("lists files recursively and finds a file in a parent folder", async () => {
    const dir = await makeTempDir();
    const deep = path.join(dir, "books", "b1", "chapters");
    await mkdir(deep, { recursive: true });
    await writeFile(path.join(dir, "marker.yaml"), "");
    await writeFile(path.join(deep, "0001.md"), "");
    expect(await listFilesRecursive(dir)).toEqual([
      path.join("books", "b1", "chapters", "0001.md"),
      "marker.yaml",
    ]);
    expect(await findUp(deep, "marker.yaml")).toBe(dir);
    expect(await findUp(deep, "no-such-file.yaml")).toBeUndefined();
  });
});
