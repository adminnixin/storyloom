import { mkdtemp, rm } from "node:fs/promises";
import type { ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { createI18n, loadCatalog, setActiveI18n } from "../src/i18n/index.ts";
import { packageLocalesDir } from "../src/io/paths.ts";

const tempDirs: string[] = [];
const children = new Set<ChildProcess>();

/** Close CLI children before deleting their working directories, including on test failure. */
export function trackChildProcess(child: ChildProcess): void {
  children.add(child);
  child.once("close", () => children.delete(child));
}

/** A fresh empty folder, deleted after the test. */
export async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "storyloom-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    [...children].map(
      (child) =>
        new Promise<void>((resolve) => {
          child.once("close", resolve);
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.kill("SIGKILL");
        }),
    ),
  );
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    ),
  );
});

/** Makes `t()` use the shipped English strings. */
export async function useEnglish(): Promise<void> {
  setActiveI18n(createI18n("en", [await loadCatalog("en", [packageLocalesDir])]));
}
