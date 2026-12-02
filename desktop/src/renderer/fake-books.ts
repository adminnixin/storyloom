/* eslint-disable @typescript-eslint/require-await -- a stand-in that answers like the async IPC API */
/**
 * Sample books and a pretend chapter run for `pnpm dev:ui`, so the writing screens can be
 * clicked through in a normal browser. Only used by fake-api.ts.
 */
import { EventHistory } from "../shared/event-history";
import type {
  AppResult,
  BookDetail,
  GateDecision,
  ImportPick,
  ProgressLine,
  RunEvent,
  StoryloomApi,
} from "../shared/api";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = <T>(value: T): AppResult<T> => ({ ok: true, value });
const fail = <T>(message: string): AppResult<T> => ({ ok: false, error: [message] });

const CHAPTER_ONE = `# The Letter

Mira found the letter under the lamp, where her father kept the matches. The paper was soft from damp and folded twice, and the ink had run at the edges as if someone had written it in the rain.

She read it once standing up and once sitting on the cold step of the lantern room. By the second time the wind had turned, and the first heavy drops of the storm were striking the glass.`;

const CHAPTER_TWO = `# Low Tide

The boat came in at low tide, which nobody did. Mira watched it from the gallery with the letter still in her pocket, and she did not go down to meet it.`;

export function fakeBooks(
  messages: Readonly<Record<string, string>>,
): Pick<StoryloomApi, "books" | "run"> {
  const text = (key: string, vars: Record<string, string | number> = {}) =>
    (messages[key] ?? key).replace(/\{(\w+)\}/gu, (m, name: string) => String(vars[name] ?? m));
  const chapters = [CHAPTER_ONE, CHAPTER_TWO];
  const bible: Record<string, string> = {
    "premise.md": "A lighthouse keeper's daughter finds a letter that should not exist.",
    "style.md": "Quiet, close third person. Short paragraphs.",
    "rules.md": "- No magic.\n- The sea always wins.",
    "outline.md": "## Act 1\n- The letter\n- The boat at low tide",
    "focus.md": "",
    "characters/mira.md": "# Mira\nSeventeen. Stubborn. Afraid of boats.",
  };
  let unfinished: number | null = null;
  // Open the page with ?copilot to try copilot mode, where the author writes the chapters.
  const mode = new URLSearchParams(window.location.search).has("copilot") ? "copilot" : "assisted";
  let authorDraft = "";
  const listeners = new Set<(event: RunEvent) => void>();
  let answer: ((decision: GateDecision) => void) | null = null;
  let editAnswer: ((text: string | null) => void) | null = null;

  const detail = (): BookDetail => ({
    id: "harbor-light",
    title: "Harbor Light",
    language: "en",
    genre: "mystery",
    mode,
    lengthUnit: "words",
    target: { chapters: 24, chapterLength: { min: 2000, max: 3500 } },
    chapters: chapters.length,
    unfinished,
    importing: null,
    chapterList: chapters.map((chapter, index) => ({
      number: index + 1,
      title: (chapter.split("\n")[0] ?? "").replace(/^#+\s*/u, ""),
      length: chapter.split(/\s+/u).length,
    })),
    bible: Object.keys(bible).sort(),
  });

  /** A pretend manuscript: three chapters, or one when the pattern matches nothing. */
  const fakePick = (split: string | null): ImportPick => ({
    source: "C:\\Users\\me\\Documents\\old-draft.txt",
    firstChapter: chapters.length + 1,
    chapters:
      split === null || split === ""
        ? [
            { heading: "Chapter 3: The Keeper's Book", length: 2410 },
            { heading: "Chapter 4: Fog", length: 2875 },
            { heading: "Chapter 5: The Answer", length: 3120 },
          ]
        : [{ heading: null, length: 8405 }],
    skipped: 2,
    empty: 0,
  });

  const history = new EventHistory<RunEvent>();
  const emit = (event: RunEvent) => {
    if (event.type === "started") history.clear();
    const numbered = history.push(event);
    listeners.forEach((listener) => listener(numbered));
  };
  const progress = (event: ProgressLine["event"], line: string | null) =>
    emit({ type: "progress", line: { event, text: line } });

  const api: Pick<StoryloomApi, "books" | "run"> = {
    books: {
      list: async () => {
        const { chapterList: _c, bible: _b, ...summary } = detail();
        return ok([summary]);
      },
      read: async (id) => (id === "harbor-light" ? ok(detail()) : fail("unknown book")),
      chapter: async (_id, n) => {
        const chapter = chapters[n - 1];
        return chapter === undefined ? fail("no chapter") : ok(chapter);
      },
      bible: async (_id, file) => {
        const value = bible[file];
        return value === undefined ? fail("no file") : ok({ text: value, version: value });
      },
      saveBible: async (_root, _id, file, input) => {
        if (bible[file] !== input.expectedVersion) return fail(text("app.edit.conflict"));
        bible[file] = input.text;
        return ok({ version: input.text });
      },
      create: async () => fail("The sample project has one book; use the desktop app to add more."),
      draft: async () =>
        ok({
          chapter: chapters.length + 1,
          file: `drafts/000${chapters.length + 1}.md`,
          text: authorDraft,
          version: authorDraft,
        }),
      saveDraft: async (_root, _id, input) => {
        if (input.chapter !== chapters.length + 1 || input.expectedVersion !== authorDraft)
          return fail(text("app.edit.conflict"));
        authorDraft = input.text;
        return ok({ version: input.text });
      },
      exportBook: async (id, format) => {
        await sleep(300);
        return ok({ file: `C:\\Users\\me\\Documents\\${id}.${format}`, chapters: chapters.length });
      },
      importPick: async () => ok(fakePick(null)),
      importResplit: async (_id, split) => ok(fakePick(split)),
      analyzeStyle: async () => {
        await sleep(800);
        bible["style.md"] =
          "# Style\n\n## Point of view and tense\nClose third person, past tense, always with Mira.";
        return ok({ previous: ".trash/style-2026-10-19T08-00-00Z.md", cut: false });
      },
    },
    run: {
      snapshot: async () => history.snapshot(),
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      importRun: async () => {
        const pick = fakePick(null);
        for (const [i, chapter] of pick.chapters.entries()) {
          const number = pick.firstChapter + i;
          progress(
            { type: "chapter", chapter: number, resumed: false },
            text("cli.import.chapter", { chapter: number, done: i, total: pick.chapters.length }),
          );
          for (const step of ["extract", "settle", "summarize", "commit"]) {
            progress({ type: "start", step, agent: undefined }, text("cli.write.start", { step }));
            await sleep(200);
            progress({ type: "done", step }, null);
          }
          chapters.push(`# ${chapter.heading ?? number}\n\nImported text.`);
        }
        const last = chapters.length;
        return ok({
          chapter: last,
          status: "committed",
          message: text("cli.import.done", { count: pick.chapters.length, last }),
        });
      },
      decide: async (decision) => {
        emit({ type: "waiting-cleared" });
        const resolve = answer;
        answer = null;
        resolve?.(decision);
      },
      edited: async (value) => {
        emit({ type: "waiting-cleared" });
        const resolve = editAnswer;
        editAnswer = null;
        resolve?.(value);
      },
      start: async () => {
        const chapter = chapters.length + 1;
        unfinished = chapter;
        progress(
          { type: "chapter", chapter, resumed: false },
          text("cli.write.chapter", { chapter }),
        );
        let draft = `# The Keeper's Book\n\nThe storm kept them inside for three days. On the second, Mira opened her father's logbook and found the same handwriting as the letter.`;
        if (mode === "copilot") {
          const own = authorDraft.replace(/<!--[\s\S]*?-->/gu, "").trim();
          if (own === "") {
            if (authorDraft === "")
              authorDraft = `<!--\n${text("pipeline.copilot.intro", { chapter })}\n\nThe storm keeps Mira inside; she finds her father's logbook.\n-->\n\n`;
            return ok({
              chapter,
              status: "awaiting-author",
              message: text("app.write.awaitingAuthor", { chapter }),
            });
          }
          draft = own;
        }
        for (;;) {
          for (const [step, agent] of [
            ["plan", "planner"],
            ["compose", undefined],
            ["draft", "writer"],
            ["audit", "auditor"],
            ["extract", "observer"],
            ["settle", undefined],
          ] as const) {
            progress(
              { type: "start", step, agent },
              agent === undefined
                ? text("cli.write.start", { step })
                : text("cli.write.startAgent", { step, agent }),
            );
            await sleep(350);
            progress({ type: "done", step }, null);
          }
          const decision = await new Promise<GateDecision>((resolve) => {
            answer = resolve;
            emit({
              type: "gate",
              draft,
              view: {
                chapter,
                length: { value: draft.split(/\s+/u).length, unit: "words", min: 20, max: 3500 },
                issues: [
                  {
                    dimension: "character voice",
                    severity: "minor",
                    evidence: "found the same handwriting",
                    location: null,
                    suggestion: "Let Mira react before she names it.",
                  },
                ],
                counts: { blocking: 0, major: 0, minor: 1 },
                changes: ["Mira learns: the letter is in her father's hand", "Mira feels uneasy"],
                problems: [],
                warnings: [],
                usage: { input: 5210, output: 830 },
                diff: null,
                draftFile: "books/harbor-light/runs/0003/draft-1.md",
                draftHash: "sample-draft",
                canAccept: true,
                steps: ["plan", "compose", "draft", "audit", "extract", "settle"],
              },
            });
          });
          if (decision.action === "accept") {
            chapters.push(draft);
            unfinished = null;
            authorDraft = "";
            return ok({
              chapter,
              status: "committed",
              message: text("app.write.committed", { chapter }),
            });
          }
          if (decision.action === "pause")
            return ok({
              chapter,
              status: "awaiting-approval",
              message: text("app.write.paused", { chapter }),
            });
          if (decision.action === "edit") {
            const edited = await new Promise<string | null>((resolve) => {
              editAnswer = resolve;
              emit({ type: "edit", file: "draft-1.md", text: draft });
            });
            if (edited !== null) draft = edited;
          }
        }
      },
    },
  };
  const start = api.run.start.bind(api.run);
  api.run.start = async (id, options) => {
    emit({ type: "started" });
    const result = await start(id, options);
    emit({ type: "finished", result });
    return result;
  };
  const importRun = api.run.importRun.bind(api.run);
  api.run.importRun = async (id, split) => {
    emit({ type: "started" });
    const result = await importRun(id, split);
    emit({ type: "finished", result });
    return result;
  };
  return api;
}
