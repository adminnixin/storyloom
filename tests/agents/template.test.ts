import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadLLMPrompts, PromptFileError } from "../../src/agents/prompts.ts";
import { renderTemplate, TemplateError } from "../../src/agents/template.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";

beforeAll(useEnglish);

describe("renderTemplate", () => {
  it("inserts values by path, and objects as pretty JSON", () => {
    const vars = { book: { title: "灯台", language: "ja" }, schema: { type: "object" } };
    expect(renderTemplate('Write "{{book.title}}" in {{ book.language }}.', vars)).toBe(
      'Write "灯台" in ja.',
    );
    expect(renderTemplate("{{schema}}", vars)).toBe('{\n  "type": "object"\n}');
  });

  it("repeats {{#each}} blocks, also nested", () => {
    const vars = {
      characters: [
        { name: "Mira", traits: ["brave", "tired"] },
        { name: "Tomás", traits: ["quiet"] },
      ],
    };
    const template =
      "{{#each characters}}- {{this.name}}:{{#each this.traits}} {{this}}{{/each}}\n{{/each}}";
    expect(renderTemplate(template, vars)).toBe("- Mira: brave tired\n- Tomás: quiet\n");
  });

  it("still sees outer variables inside a block", () => {
    expect(
      renderTemplate("{{#each items}}{{prefix}}{{this}} {{/each}}", { items: [1, 2], prefix: "#" }),
    ).toBe("#1 #2 ");
  });

  it("treats a missing variable as an error, never as empty text", () => {
    const error = (() => {
      try {
        renderTemplate("Hello {{book.subtitle}}", { book: {} });
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(TemplateError);
    expect(error).toMatchObject({
      messageKey: "template.error.missingVariable",
      variable: "book.subtitle",
    });
  });

  it("rejects broken blocks", () => {
    expect(() => renderTemplate("{{#each items}}x", { items: [] })).toThrow(
      expect.objectContaining({ messageKey: "template.error.unclosed" }),
    );
    expect(() => renderTemplate("x{{/each}}", {})).toThrow(
      expect.objectContaining({ messageKey: "template.error.unexpectedClose" }),
    );
    expect(() => renderTemplate("{{#each name}}{{/each}}", { name: "Ada" })).toThrow(
      expect.objectContaining({ messageKey: "template.error.notList" }),
    );
  });
});

describe("loadLLMPrompts", () => {
  it("loads the shipped prompts", async () => {
    const prompts = await loadLLMPrompts(undefined);
    expect(prompts.jsonInstructions).toContain("{{schema}}");
    expect(prompts.jsonRepair).toContain("{{errors}}");
  });

  it("lets a project replace single prompts", async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, "prompts"));
    await writeFile(path.join(root, "prompts", "llm.yaml"), "continue: Sigue escribiendo.\n");
    const prompts = await loadLLMPrompts(root);
    expect(prompts.continue).toBe("Sigue escribiendo.");
    expect(prompts.probeText).toBe("Reply with the single word OK.");
  });

  it("explains a broken prompts file with its path and line", async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, "prompts"));
    const file = path.join(root, "prompts", "llm.yaml");
    await writeFile(file, "continue: ok\ncontinu: typo\n");
    const error = await loadLLMPrompts(root).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PromptFileError);
    expect((error as PromptFileError).lines).toEqual([
      `${file}:2:1  continu: Unknown setting "continu". Check the spelling.`,
    ]);
  });
});
