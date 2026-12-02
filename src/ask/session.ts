/**
 * The Ask agent's loop: the model answers or calls tools; code checks each call, asks the
 * author before anything destructive, runs it and sends the result back, until the model
 * answers in words or `ask.maxSteps` rounds are used up.
 */
import { languageName, loadAgent, renderAgent } from "../agents/agent.ts";
import { listBookSummaries } from "../app/books.ts";
import { t } from "../i18n/index.ts";
import { resolveRoute, type LLMService } from "../llm/service.ts";
import { assertRequestBudget, requestBudget } from "../llm/budget.ts";
import { LLMError } from "../llm/errors.ts";
import { addUsage, type Turn, type Usage } from "../llm/types.ts";
import { strictProblems } from "../llm/structured.ts";
import { ToolError, type AskHost, type AskTool, type ToolKind } from "./tools.ts";

/** What the author sees while the agent works. */
export type AskEvent =
  | { type: "tool"; tool: string; kind: ToolKind; args: unknown }
  | { type: "result"; tool: string; ok: boolean; preview: string }
  | { type: "declined"; tool: string };

export interface AskUI {
  event(event: AskEvent): void;
  /** Asks the author before a destructive tool runs. */
  confirm(question: string): Promise<boolean>;
}

export interface AskAnswer {
  text: string;
  /** True when the step limit stopped the agent before it answered. */
  stopped: boolean;
  usage?: Usage;
}

export interface AskSessionOptions {
  host: AskHost;
  llm: LLMService;
  tools: AskTool[];
  ui: AskUI;
}

const PREVIEW = 200;

/** One conversation: each `ask` continues from the earlier questions and answers. */
export class AskSession {
  readonly #options: AskSessionOptions;
  #system: string | undefined;
  readonly #turns: Turn[] = [];

  constructor(options: AskSessionOptions) {
    this.#options = options;
  }

  async ask(question: string): Promise<AskAnswer> {
    const { host, llm, tools, ui } = this.#options;
    const specs = tools.map((tool) => ({
      ...tool.spec,
      strict: strictProblems(tool.spec.parameters).length === 0,
    }));
    const prompt = await this.#render(question);
    this.#system = prompt.system;
    this.#turns.push({ type: "user", content: prompt.user });
    const resolved = resolveRoute(host.config, "ask");
    const budget = requestBudget(host.config, resolved.providerName, resolved.model);
    const output =
      resolved.route.maxOutputTokens ?? resolved.fallback.maxOutputTokens ?? budget.defaultOutput;

    let usage: Usage | undefined;
    for (let step = 0; step < host.config.ask.maxSteps; step++) {
      // Drop complete older questions only: never orphan a call/result pair or lose
      // actions from the current question, which the model might otherwise repeat.
      for (;;) {
        try {
          assertRequestBudget(
            { system: this.#system, turns: this.#turns, tools: specs },
            output,
            budget,
          );
          break;
        } catch (error) {
          const next = this.#turns.findIndex((turn, index) => index > 0 && turn.type === "user");
          if (!(error instanceof LLMError) || error.kind !== "context_limit" || next < 0)
            throw error;
          this.#turns.splice(0, next);
        }
      }
      const result = await llm.complete({
        agent: "ask",
        ...(this.#system === undefined ? {} : { system: this.#system }),
        messages: [],
        turns: [...this.#turns],
        tools: specs,
      });
      usage = addUsage(usage, result.usage);
      if (result.finishReason !== "stop")
        throw new LLMError("incomplete_output", result.finishReason);
      const calls = result.toolCalls ?? [];
      this.#turns.push(
        result.turn ?? { type: "assistant", content: result.text, toolCalls: calls },
      );
      if (calls.length === 0)
        return { text: result.text, stopped: false, ...(usage ? { usage } : {}) };

      for (const call of calls) {
        const output = await this.#runTool(call.name, call.arguments, tools, ui);
        this.#turns.push({ type: "tool_result", callId: call.id, name: call.name, output });
      }
    }
    return {
      text: t("ask.stopped", { steps: host.config.ask.maxSteps }),
      stopped: true,
      ...(usage ? { usage } : {}),
    };
  }

  async #runTool(name: string, args: string, tools: AskTool[], ui: AskUI): Promise<string> {
    const { host } = this.#options;
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) return t("ask.error.unknownTool", { tool: name });
    const parsed = tool.parse(args);
    if (!parsed.ok) return parsed.error;
    ui.event({ type: "tool", tool: name, kind: tool.kind, args: parsed.args });
    try {
      const question = await tool.confirm(parsed.args, host);
      if (question !== null && !(await ui.confirm(question))) {
        ui.event({ type: "declined", tool: name });
        return t("ask.declined", { tool: name });
      }
      const output = await tool.run(parsed.args, host);
      ui.event({ type: "result", tool: name, ok: true, preview: output.slice(0, PREVIEW) });
      return this.#shorten(output);
    } catch (error) {
      const message =
        error instanceof ToolError || error instanceof Error ? error.message : String(error);
      ui.event({ type: "result", tool: name, ok: false, preview: message.slice(0, PREVIEW) });
      return t("ask.error.tool", { tool: name, message });
    }
  }

  /** Long tool replies are cut, with a note, so one chapter cannot fill the context. */
  #shorten(output: string): string {
    const max = this.#options.host.config.ask.maxToolOutput;
    return output.length <= max
      ? output
      : `${output.slice(0, max)}\n${t("ask.cut", { shown: max, total: output.length })}`;
  }

  async #render(question: string) {
    const { host } = this.#options;
    const agent = await loadAgent("ask", {
      projectRoot: host.root,
      promptsLocale: host.config.prompts.locale,
    });
    const summaries = await listBookSummaries(host.root);
    const books = (summaries.ok ? summaries.value : []).map((book) => ({
      id: book.id,
      title: book.title,
      language: book.language,
      languageName: languageName(book.language, host.config.prompts.locale),
      mode: book.mode,
      chapters: book.chapters,
    }));
    return renderAgent(agent, { books, question: question.normalize("NFC") });
  }
}
