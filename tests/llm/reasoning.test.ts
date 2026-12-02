import { describe, expect, it } from "vitest";
import { createThinkingFilter, stripThinking } from "../../src/llm/reasoning.ts";

describe("stripThinking", () => {
  it.each([
    ["<think>plan</think>\n\nThe door opened.", "The door opened."],
    ["<thinking>a</thinking>Hola. <think>b</think>Adiós.", "Hola. Adiós."],
    ["Start <think>never closed", "Start "],
    ["reasoning the template opened</think>\n答案。", "答案。"],
    ["No reasoning here.\n", "No reasoning here.\n"],
  ])("%j → %j", (input, output) => {
    expect(stripThinking(input)).toBe(output);
  });
});

describe("createThinkingFilter", () => {
  const run = (chunks: string[]): string => {
    const filter = createThinkingFilter();
    return chunks.map((chunk) => filter.push(chunk)).join("") + filter.flush();
  };

  it("hides reasoning split across chunks", () => {
    expect(run(["<th", "ink>sec", "ret</thi", "nk>\n\nVisible", " text."])).toBe("Visible text.");
  });

  it("passes text that only looks like a tag", () => {
    expect(run(["a < b and <", "b> c"])).toBe("a < b and <b> c");
    expect(run(["ends with <th"])).toBe("ends with <th");
  });

  it("keeps text before and after a block", () => {
    expect(run(["Before <think>x</think> after"])).toBe("Before after");
  });
});
