import path from "node:path";
import { parseEnv } from "node:util";
import { readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";

/**
 * Returns the environment for a project: the project's `.env` file plus the real environment.
 * Real environment variables win, so a CI secret can override a local `.env`; an empty
 * one does not.
 */
export async function loadProjectEnv(
  projectRoot: string,
  base: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const text = await readTextFileIfExists(path.join(projectRoot, ".env"));
  const fromFile = text === undefined ? {} : parseEnv(text);
  // An empty real variable must not hide a value from the file.
  const real = Object.fromEntries(
    Object.entries(base).filter(
      ([name, value]) => !(Object.hasOwn(fromFile, name) && (value ?? "").trim() === ""),
    ),
  );
  return { ...fromFile, ...real };
}

/**
 * Sets `name=value` in `.env` text: replaces the variable's line, or adds one at the end.
 * Other lines (comments too) stay as they are. An empty value removes the line.
 */
export function setEnvLine(text: string, name: string, value: string): string {
  if (/[\r\n]/u.test(value)) throw new Error("a .env value cannot contain line breaks");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = value === "" ? undefined : `${name}=${quoteEnv(value)}`;
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`, "u");
  const lines = text === "" ? [] : text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  const index = lines.findIndex((existing) => pattern.test(existing));
  if (index === -1) {
    if (line !== undefined) lines.push(line);
  } else if (line === undefined) {
    lines.splice(index, 1);
  } else {
    lines[index] = line;
  }
  return lines.length === 0 ? "" : `${lines.join(eol)}${eol}`;
}

function quoteEnv(value: string): string {
  if (/^[\w.\-~+/=:@]+$/u.test(value)) return value;
  return value.includes('"') ? `'${value}'` : `"${value}"`;
}

/** Writes `name=value` into the project's `.env` (created when missing). */
export async function saveProjectEnvValue(
  projectRoot: string,
  name: string,
  value: string,
): Promise<void> {
  const file = path.join(projectRoot, ".env");
  const text = (await readTextFileIfExists(file)) ?? "";
  await writeFileAtomic(file, setEnvLine(text, name, value));
}

export function isEnvSet(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  return value !== undefined && value.trim() !== "";
}
