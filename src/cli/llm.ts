import path from "node:path";
import { loadLLMPrompts } from "../agents/prompts.ts";
import { runDir } from "../book/paths.ts";
import { loadProjectEnv } from "../config/env.ts";
import { t } from "../i18n/index.ts";
import { loadCapabilityStore } from "../io/capability-cache.ts";
import { readTextFile } from "../io/fs.ts";
import { createJsonlTracer } from "../io/trace.ts";
import { fakeFromScript } from "../llm/fake.ts";
import { createLLMService, type LLMService } from "../llm/service.ts";
import type { BookContext } from "./context.ts";
import { printErrorLines } from "./output.ts";

/** Env var with a FakeLLM script: scripted replies instead of real model calls. */
export const FAKE_LLM_ENV = "STORYLOOM_FAKE_LLM";

/**
 * LLM services for a book, one per chapter so each run traces into its own folder.
 * With STORYLOOM_FAKE_LLM set, every chapter shares one scripted FakeLLM instead.
 */
export async function createLLMFactory(
  context: Pick<BookContext, "root" | "config" | "paths">,
  json: boolean,
  warn: (key: string, vars: Readonly<Record<string, string | number>>) => void = (key, vars) => {
    if (!json) printErrorLines([t(key, vars)]);
  },
): Promise<(chapter: number) => LLMService> {
  const fakeFile = process.env[FAKE_LLM_ENV];
  if (fakeFile) {
    const file = path.resolve(fakeFile);
    const fake = fakeFromScript(JSON.parse(await readTextFile(file)));
    warn("cli.write.fake", { file });
    return () => fake;
  }
  const make = await serviceMaker(context, warn);
  return (chapter) => make(path.join(runDir(context.paths, chapter), "trace.jsonl"));
}

/**
 * The LLM service for `storyloom ask`: one per conversation, traced to
 * `.storyloom/ask/<time>.jsonl` (or the shared FakeLLM with STORYLOOM_FAKE_LLM).
 */
export async function createAskLLM(
  context: Pick<BookContext, "root" | "config">,
  json: boolean,
  now: Date = new Date(),
  warn: (key: string, vars: Readonly<Record<string, string | number>>) => void = (key, vars) => {
    if (!json) printErrorLines([t(key, vars)]);
  },
): Promise<LLMService> {
  const fakeFile = process.env[FAKE_LLM_ENV];
  if (fakeFile) {
    const file = path.resolve(fakeFile);
    warn("cli.write.fake", { file });
    return fakeFromScript(JSON.parse(await readTextFile(file)));
  }
  const stamp = now
    .toISOString()
    .replace(/\.\d+Z$/u, "Z")
    .replaceAll(":", "-");
  const make = await serviceMaker(context, warn);
  return make(path.join(context.root, ".storyloom", "ask", `${stamp}.jsonl`));
}

async function serviceMaker(
  context: Pick<BookContext, "root" | "config">,
  warn: (key: string, vars: Readonly<Record<string, string | number>>) => void,
): Promise<(traceFile: string) => LLMService> {
  const env = await loadProjectEnv(context.root);
  const prompts = await loadLLMPrompts(context.root);
  const store = await loadCapabilityStore(context.root);
  return (traceFile) =>
    createLLMService({
      config: context.config,
      env,
      prompts,
      store,
      tracer: createJsonlTracer(traceFile),
      warn,
    });
}
