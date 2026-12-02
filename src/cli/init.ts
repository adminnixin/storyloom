import path from "node:path";
import type { Command } from "commander";
import { t } from "../i18n/index.ts";
import { copyFileIfMissing, ensureDir, listFilesRecursive } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import { getGlobalOptions, printJson, printLines } from "./output.ts";

/** npm leaves dot-files out of published packages, so these ship under plain names. */
const RENAMED_ON_COPY: Readonly<Record<string, string>> = {
  gitignore: ".gitignore",
  dotenv: ".env",
};

/** Empty folders every project starts with. */
const PROJECT_DIRS = ["books", "plugins"];

export interface InitReport {
  dir: string;
  created: string[];
  skipped: string[];
}

/**
 * Copies `defaults/` into `targetDir`. Existing files are never overwritten,
 * so running init twice is safe and keeps the author's edits.
 */
export async function initProject(
  targetDir: string,
  defaultsDir: string = packageDefaultsDir,
): Promise<InitReport> {
  const dir = path.resolve(targetDir);
  await ensureDir(dir);
  const report: InitReport = { dir, created: [], skipped: [] };

  for (const relative of await listFilesRecursive(defaultsDir)) {
    const target = RENAMED_ON_COPY[relative] ?? relative;
    const copied = await copyFileIfMissing(
      path.join(defaultsDir, relative),
      path.join(dir, target),
    );
    (copied ? report.created : report.skipped).push(target);
  }
  for (const name of PROJECT_DIRS) {
    if (await ensureDir(path.join(dir, name))) report.created.push(`${name}${path.sep}`);
  }
  return report;
}

export function registerInit(program: Command): void {
  program
    .command("init")
    .description(t("cli.init.description"))
    .argument("[dir]", t("cli.init.argument.dir"))
    .action(async (dir: string | undefined, _options: unknown, command: Command) => {
      const report = await initProject(dir ?? process.cwd());
      if (getGlobalOptions(command).json) {
        printJson({ ok: true, command: "init", ...report });
        return;
      }
      printLines([
        t("cli.init.done", { dir: report.dir }),
        ...report.created.map((file) => `  ${t("cli.init.created", { path: file })}`),
        ...report.skipped.map((file) => `  ${t("cli.init.skipped", { path: file })}`),
        "",
        t("cli.init.next"),
      ]);
    });
}
