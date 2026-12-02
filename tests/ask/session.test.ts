import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { askQuestion, startAskSession } from "../../src/app/ask.ts";
import { AskSession, type AskEvent } from "../../src/ask/session.ts";
import { loadAskTools, type AskHost } from "../../src/ask/tools.ts";
import { chapterFile } from "../../src/book/paths.ts";
import { FakeLLM, type FakeReply } from "../../src/llm/fake.ts";
import { strictProblems } from "../../src/llm/structured.ts";
import { commitDelta, loadState } from "../../src/state/store.ts";
import { useEnglish } from "../helpers.ts";
import { pipelineProject, type Project } from "../pipeline/helpers.ts";
import { delta } from "../state/fixtures.ts";

beforeAll(useEnglish);

it("drops complete old questions while keeping the current tool conversation paired", async () => {
  const project = await pipelineProject("assisted");
  project.config.models.contextWindow[project.config.models.default.model] = 6000;
  project.config.context.reserveTokens = 100;
  project.config.context.defaultOutputTokens = 200;
  const { ask, llm } = await session(project, [
    call("list_books", {}),
    "汉".repeat(8000),
    call("list_books", {}),
    "latest",
  ]);
  await ask.ask("Old question");
  await ask.ask("Latest question");
  const turns = llm.calls.at(-1)?.turns ?? [];
  expect(turns[0]).toMatchObject({ type: "user", content: "Latest question" });
  expect(turns.some((turn) => turn.type === "assistant" && turn.content.includes("汉"))).toBe(
    false,
  );
  const calls = turns.flatMap((turn) =>
    turn.type === "assistant" ? turn.toolCalls.map((tool) => tool.id) : [],
  );
  const results = turns.flatMap((turn) => (turn.type === "tool_result" ? [turn.callId] : []));
  expect(calls).toEqual(results);
});

it("rejects an oversized current question and does not execute truncated tool calls", async () => {
  const project = await pipelineProject("assisted");
  const { ask, llm, events } = await session(project, [
    { toolCalls: [{ name: "list_books", arguments: {} }], finishReason: "length" },
  ]);
  await expect(ask.ask("汉".repeat(40_000))).rejects.toMatchObject({ kind: "context_limit" });
  expect(llm.calls).toHaveLength(0);
  await expect(ask.ask("List books")).rejects.toMatchObject({ kind: "incomplete_output" });
  expect(events).toEqual([]);
});

const call = (name: string, args: unknown): FakeReply => ({
  toolCalls: [{ name, arguments: args }],
});

async function session(project: Project, replies: FakeReply[], answers: boolean[] = []) {
  const llm = new FakeLLM({ ask: replies });
  const events: AskEvent[] = [];
  const questions: string[] = [];
  const writes: (string | null)[] = [];
  const host: AskHost = {
    root: project.root,
    config: project.config,
    writeChapter: (_book, note) => {
      writes.push(note);
      return Promise.resolve({ status: "committed", message: "Chapter 1 is written" });
    },
  };
  const ask = new AskSession({
    host,
    llm,
    tools: await loadAskTools(project.root),
    ui: {
      event: (event) => void events.push(event),
      confirm: (question) => {
        questions.push(question);
        return Promise.resolve(answers.shift() ?? false);
      },
    },
  });
  return { ask, llm, events, questions, writes };
}

/** The tool results the model got back in the last call. */
const results = (llm: FakeLLM) =>
  (llm.calls.at(-1)?.turns ?? []).flatMap((turn) =>
    turn.type === "tool_result" ? [turn.output] : [],
  );

describe("ask tools", () => {
  it("describe every argument from ask-tools.yaml with strict schemas", async () => {
    const project = await pipelineProject("assisted");
    const tools = await loadAskTools(project.root);
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_books",
      "book_status",
      "read_chapter",
      "read_bible",
      "show_state",
      "search",
      "write_chapter",
      "save_bible",
      "export_book",
      "rollback",
    ]);
    for (const tool of tools) {
      expect(tool.spec.description).not.toBe("");
      const properties = (tool.spec.parameters.properties ?? {}) as Record<
        string,
        { description?: string }
      >;
      for (const property of Object.values(properties)) expect(property.description).toBeTruthy();
      expect(strictProblems(tool.spec.parameters), tool.name).toEqual([]);
    }
  });

  it("report a missing description with the file", async () => {
    const project = await pipelineProject("assisted");
    await writeFile(
      path.join(project.root, "ask-tools.yaml"),
      "list_books: { description: Lists. }\n",
    );
    await expect(loadAskTools(project.root)).rejects.toThrow(/no description for "book_status"/u);
  });
});

describe("ask in the desktop app", () => {
  it("starts a session and answers, with errors as lines", async () => {
    const project = await pipelineProject("assisted");
    const script = path.join(project.root, "fake.json");
    await writeFile(script, JSON.stringify({ ask: ["Hello from the agent."] }));
    process.env.STORYLOOM_FAKE_LLM = script;
    try {
      const ui = { event: () => undefined, confirm: () => Promise.resolve(false) };
      const write = () => Promise.resolve({ status: "committed", message: "" });
      const started = await startAskSession(project.root, ui, write);
      if (!started.ok) throw new Error(started.error.join("\n"));
      expect(await askQuestion(started.value, "   ", null)).toMatchObject({ ok: false });
      expect(await askQuestion(started.value, "Hi?", null)).toEqual({
        ok: true,
        value: { text: "Hello from the agent.", stopped: false },
      });
      const failed = await askQuestion(started.value, "Again?", null);
      expect(failed).toMatchObject({ ok: false });
    } finally {
      delete process.env.STORYLOOM_FAKE_LLM;
    }
  });
});

describe("the ask loop", () => {
  it("looks things up with tools, then answers", async () => {
    const project = await pipelineProject("assisted");
    const { ask, llm, events } = await session(project, [
      call("show_state", { book: null, part: "threads" }),
      "The letter thread is still open.",
    ]);
    const answer = await ask.ask("Which threads are open?");

    expect(answer).toMatchObject({ text: "The letter thread is still open.", stopped: false });
    expect(llm.calls[0]?.system).toContain('id "harbor-light": "Harbor Light"');
    expect(llm.calls[0]?.turns).toEqual([{ type: "user", content: "Which threads are open?" }]);
    expect(llm.calls[0]?.tools?.map((tool) => tool.name)).toContain("show_state");
    expect(results(llm)[0]).toContain("Who wrote the letter?");
    expect(events[0]).toMatchObject({ type: "tool", tool: "show_state", kind: "read" });
  });

  it("sends argument and tool errors back to the model instead of failing", async () => {
    const project = await pipelineProject("assisted");
    const { ask, llm } = await session(project, [
      call("read_chapter", { book: null, chapter: "five" }),
      call("read_chapter", { book: null, chapter: 5 }),
      call("dance", {}),
      "There is no chapter 5 yet.",
    ]);
    await ask.ask("Show me chapter 5.");
    const [badArgs, missing, unknown] = results(llm);
    expect(badArgs).toMatch(/^The arguments for read_chapter do not fit/u);
    expect(missing).toBe("read_chapter failed: Chapter 5 does not exist.");
    expect(unknown).toBe('There is no tool called "dance".');
  });

  it("asks before a rollback, and respects a no", async () => {
    const project = await pipelineProject("assisted");
    await writeFile(chapterFile(project.paths, 1), "# One\n\nText.");
    await commitDelta(project.paths, delta(1, []), { language: "en" });

    const declined = await session(
      project,
      [call("rollback", { book: null, chapter: 1 }), "OK."],
      [false],
    );
    await declined.ask.ask("Undo chapter 1.");
    expect(declined.questions[0]).toContain("Remove chapters 1–1 of harbor-light");
    expect(results(declined.llm)).toEqual([
      "The author declined rollback. Do not try to do it another way.",
    ]);
    expect((await loadState(project.paths.state)).lastChapter).toBe(1);

    const accepted = await session(
      project,
      [call("rollback", { book: null, chapter: 1 }), "Done."],
      [true],
    );
    await accepted.ask.ask("Undo chapter 1.");
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
  });

  it("asks before replacing the author's bible text, not before filling a template", async () => {
    const project = await pipelineProject("assisted");
    const { ask, questions } = await session(
      project,
      [
        call("save_bible", { book: null, file: "focus.md", text: "# Focus\n\nThe storm." }),
        call("save_bible", { book: null, file: "premise.md", text: "# Premise\n\nNew." }),
        "Saved focus.md.",
      ],
      [false],
    );
    await ask.ask("Update the bible.");
    expect(questions).toEqual(["Replace your text in premise.md (harbor-light)?"]);
    expect(await readFile(path.join(project.paths.bible, "focus.md"), "utf8")).toBe(
      "# Focus\n\nThe storm.\n",
    );
    expect(await readFile(path.join(project.paths.bible, "premise.md"), "utf8")).toContain(
      "Mira keeps the lighthouse.",
    );
  });

  it("writes a chapter through the host, so its review still happens", async () => {
    const project = await pipelineProject("assisted");
    const { ask, writes, llm } = await session(project, [
      call("write_chapter", { book: null, note: "more rain" }),
      "Chapter 1 is written.",
    ]);
    await ask.ask("Write the next chapter, with more rain.");
    expect(writes).toEqual(["more rain"]);
    expect(results(llm)[0]).toContain("Chapter 1 is written");
  });

  it("stops after ask.maxSteps rounds", async () => {
    const project = await pipelineProject("assisted");
    project.config.ask.maxSteps = 2;
    const { ask, llm } = await session(project, [
      call("list_books", {}),
      call("list_books", {}),
      "never reached",
    ]);
    const answer = await ask.ask("Loop forever.");
    expect(answer.stopped).toBe(true);
    expect(answer.text).toContain("stopped after 2 tool rounds");
    expect(llm.calls).toHaveLength(2);
  });

  it("keeps the conversation for the next question, and cuts long tool replies", async () => {
    const project = await pipelineProject("assisted");
    project.config.ask.maxToolOutput = 500;
    await writeFile(path.join(project.paths.bible, "outline.md"), "x".repeat(2000));
    const { ask, llm } = await session(project, [
      call("read_bible", { book: null, file: "outline.md" }),
      "It is long.",
      "Yes, as I said.",
    ]);
    await ask.ask("Read the outline.");
    expect(results(llm)[0]).toMatch(/\[cut: 500 of 2,000 characters shown\]$/u);
    await ask.ask("Is it really long?");
    const turns = llm.calls.at(-1)?.turns ?? [];
    expect(turns.at(-1)).toEqual({ type: "user", content: "Is it really long?" });
    expect(turns.filter((turn) => turn.type === "assistant")).toHaveLength(2);
  });
});
