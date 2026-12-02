/** Opening and creating projects in the desktop app, its recent list and its UI language. */
import path from "node:path";
import { z } from "zod";
import { listBooks } from "../book/find.ts";
import { initProject } from "../cli/init.ts";
import { findProjectRoot } from "../config/load.ts";
import { loadMessages, type Messages } from "../i18n/index.ts";
import { readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import { uiLocaleDirs, uiLocaleFor } from "./language.ts";

export { uiLocaleFor } from "./language.ts";

export interface ProjectInfo {
  root: string;
  name: string;
  books: string[];
}

const MAX_RECENT = 10;

/** The project at or above `dir`, or null when there is none. */
export async function openProject(dir: string): Promise<ProjectInfo | null> {
  const root = await findProjectRoot(path.resolve(dir));
  return root === undefined ? null : projectInfo(root);
}

/** Makes `dir` a project (like `storyloom init`; existing files are kept) and opens it. */
export async function createProject(dir: string): Promise<ProjectInfo> {
  const report = await initProject(dir);
  return projectInfo(report.dir);
}

export async function projectInfo(root: string): Promise<ProjectInfo> {
  return { root, name: path.basename(root), books: await listBooks(root) };
}

/**
 * The strings for the app's window, with the project's own `locales/` overrides. `choice` is
 * the language picked in the app ("auto" or none: the project's or the OS language).
 */
export async function uiMessages(
  root: string | null,
  choice?: string | null,
): Promise<{ locale: string; messages: Messages }> {
  return loadMessages(await uiLocaleFor(root, choice), uiLocaleDirs(root));
}

const recentSchema = z.object({ version: z.literal(1), projects: z.array(z.string()) });

/** Recently opened project folders, newest first. A broken file counts as empty. */
export async function loadRecent(file: string): Promise<string[]> {
  const text = await readTextFileIfExists(file);
  if (text === undefined) return [];
  try {
    const parsed = recentSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.projects : [];
  } catch {
    return [];
  }
}

export async function addRecent(file: string, root: string): Promise<string[]> {
  const projects = [root, ...(await loadRecent(file)).filter((p) => p !== root)].slice(
    0,
    MAX_RECENT,
  );
  await writeFileAtomic(file, `${JSON.stringify({ version: 1, projects }, null, 2)}\n`);
  return projects;
}
