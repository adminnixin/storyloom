import path from "node:path";
import { z } from "zod";
import { capabilitiesSchema } from "../config/schema.ts";
import type { CachedProvider, CapabilityStore } from "../llm/capabilities.ts";
import { readTextFileIfExists, writeFileAtomic } from "./fs.ts";

export const CAPABILITY_CACHE_FILE = path.join(".storyloom", "capabilities.json");

const cachedProviderSchema = z.object({
  api: z.enum(["responses", "chat"]).optional(),
  model: z.string().optional(),
  probedAt: z.string().optional(),
  // Not strict: a newer Storyloom may know more flags; older ones just drop them.
  capabilities: z.object(capabilitiesSchema.shape).optional(),
});

const cacheSchema = z.object({
  version: z.literal(2),
  providers: z.record(z.string(), cachedProviderSchema),
});

export interface FileCapabilityStore extends CapabilityStore {
  readonly file: string;
}

/**
 * The capability cache of a project. A missing or broken file counts as empty:
 * it is only a cache, and `storyloom doctor` rebuilds it.
 */
export async function loadCapabilityStore(projectRoot: string): Promise<FileCapabilityStore> {
  const file = path.join(projectRoot, CAPABILITY_CACHE_FILE);
  const entries = new Map<string, CachedProvider>(Object.entries(await readCache(file)));
  let chain: Promise<void> = Promise.resolve();

  return {
    file,
    get: (provider) => entries.get(provider),
    set(provider, entry) {
      entries.set(provider, entry);
      const data = { version: 2, providers: Object.fromEntries(entries) };
      chain = chain
        .catch(() => undefined)
        .then(() => writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`));
      return chain;
    },
  };
}

async function readCache(file: string): Promise<Record<string, CachedProvider>> {
  const text = await readTextFileIfExists(file);
  if (text === undefined) return {};
  try {
    const parsed = cacheSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.providers : {};
  } catch {
    return {};
  }
}
