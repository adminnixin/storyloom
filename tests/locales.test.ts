import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { packageLocalesDir, packageRoot } from "../src/io/paths.ts";

type Catalog = Record<string, string>;

const PLACEHOLDER = /\{(\w+)\}/gu;
// Every UI key literal in src/, e.g. "cli.init.done" or "config.error.required".
const KEY_LITERAL =
  /["']((?:ask|cli|config|llm|template|agent|audit|bible|book|gate|pipeline|run|state)\.[A-Za-z0-9_.]+)["']/gu;
const FILE_NAME = /\.(?:ya?ml|json|md|[cm]?[jt]s)$/u;

async function readCatalog(file: string): Promise<Catalog> {
  return JSON.parse(await readFile(path.join(packageLocalesDir, file), "utf8")) as Catalog;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? "").sort();
}

const files = (await readdir(packageLocalesDir)).filter((file) => file.endsWith(".json"));
const en = await readCatalog("en.json");

describe("locale files", () => {
  it("ship en, zh-CN, ja and es", () => {
    expect(files).toEqual(expect.arrayContaining(["en.json", "zh-CN.json", "ja.json", "es.json"]));
  });

  describe.each(files.filter((file) => file !== "en.json"))("%s", (file) => {
    it("has no keys that are missing from en.json", async () => {
      const extra = Object.keys(await readCatalog(file)).filter((key) => !Object.hasOwn(en, key));
      expect(extra).toEqual([]);
    });

    it("uses the same placeholders as en.json", async () => {
      const catalog = await readCatalog(file);
      for (const [key, text] of Object.entries(catalog)) {
        expect(placeholders(text), `${file}: ${key}`).toEqual(placeholders(en[key] ?? ""));
      }
    });

    it("warns about untranslated keys", async () => {
      const catalog = await readCatalog(file);
      const missing = Object.keys(en).filter((key) => !Object.hasOwn(catalog, key));
      if (missing.length > 0)
        console.warn(`${file} is missing ${missing.length} key(s): ${missing.join(", ")}`);
    });
  });

  it("defines every key that src/ uses", async () => {
    const srcDir = path.join(packageRoot, "src");
    const sources = (await readdir(srcDir, { recursive: true })).filter((file) =>
      file.endsWith(".ts"),
    );
    const unknown: string[] = [];
    for (const file of sources) {
      const text = await readFile(path.join(srcDir, file), "utf8");
      for (const match of text.matchAll(KEY_LITERAL)) {
        const key = match[1] ?? "";
        if (FILE_NAME.test(key)) continue; // e.g. "llm.yaml"
        if (key.endsWith(".")) continue; // a key prefix, e.g. "state.type."
        if (!Object.hasOwn(en, key)) unknown.push(`${file}: ${key}`);
      }
    }
    expect(unknown).toEqual([]);
  });
});
