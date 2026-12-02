# CLAUDE.md — Storyloom

> Build spec and working rules for Claude Code.
> `Storyloom` / `storyloom` is a placeholder name. If you want another name, replace it everywhere with one find-and-replace before the first commit.

## What we are building

Storyloom is an open-source, language-agnostic AI agent for writing long fiction (novels, web serials, novellas). It is **not** a chat wrapper. It treats a book as structured data plus a pipeline of specialized agents:

- a human-editable **story bible**: the canon, written and owned by the author;
- machine-tracked **story state**: who knows what, where things are, which plot threads are open;
- a configurable **chapter pipeline**: plan → compose context → draft → audit ⇄ revise → extract facts → settle state → (human gate) → commit.

The goal is long-range consistency while the author stays in control. That means no character amnesia, no forgotten foreshadowing, and no items appearing from nowhere.

## Non-negotiable principles

1. **Freedom over defaults.**
   - Every prompt, agent, pipeline step, audit rule, genre profile, lexicon and UI string is a plain file the user can edit or replace.
   - Shipped files are defaults that `init` copies into the project. Code never depends on their wording.
2. **Any OpenAI-compatible endpoint.**
   - Support both the OpenAI **Responses API** and the **Chat Completions API**, selectable per provider.
   - Support local servers (Ollama, LM Studio, llama.cpp, vLLM).
   - Never hardcode a provider, model name or vendor feature in `src/`.
3. **Language-agnostic.**
   - The book's language, the UI language and the prompt language are three independent settings.
   - Nothing in `src/` assumes English, Chinese, or any particular script.
4. **The author is in charge.** There are three modes:
   - `autonomous`: the pipeline runs and commits on its own.
   - `assisted` (default): the pipeline pauses for approval before each commit.
   - `copilot`: the human writes; agents only plan, audit and track state.
5. **Local-first and private.**
   - Everything lives in the user's folder as Markdown, JSON or YAML.
   - No telemetry.
   - Responses API calls send `store: false` unless the user opts in.
6. **Code owns the truth.**
   - LLMs propose; code validates and writes. LLMs never write state files directly.
   - A step is "done" only when its files are committed, never because the model says so.

## Talking to the human

- Reply in the language the human writes to you. Keep code, identifiers, comments, commit messages and file names in English.
- Ask before adding a dependency that is not listed under Tech stack.
- When an OpenAI API detail is uncertain, check the current docs instead of guessing: https://developers.openai.com/api/docs/guides/migrate-to-responses

## Tech stack

- **Language and runtime:** TypeScript (strict), ESM, Node.js ≥ 22, pnpm.
- **Runtime dependencies (keep this list small):**
  - `openai`: the official SDK, always constructed with a configurable `baseURL`.
  - `zod`, `yaml`, `commander`, `gray-matter`.
  - Add an EPUB library in M6 only.
- **No native modules in core.** It must install cleanly on Windows, macOS and Linux with no build tools.
- **Tooling:** `vitest` for tests; `eslint` + `prettier` for lint and formatting.
- **License:** MIT (the owner may change this before publishing).

## Repository layout

```
src/
  llm/        client.ts (the ONLY importer of `openai`), responses.ts, chat.ts,
              capabilities.ts, structured.ts, stream.ts, retry.ts, fake.ts
  agents/     load agents/*.md, render templates, run them through llm/
  pipeline/   step registry, runner, named predicates, human gate
  state/      zod schemas, delta apply, validation, snapshots, md projections
  memory/     chunking, BM25 index (pure TS), retrieval, summary hierarchy
  context/    composer, token budget, per-script token estimation
  audit/      deterministic checks (lexicon, repetition, length, language, POV)
  i18n/       t(), locale loading and fallback, Intl.Segmenter helpers
  io/         atomic writes, file locks, import/export
  cli/        one file per command
defaults/     copied into a project on `init`:
              agents/, pipeline.yaml, audits/, lexicons/<lang>/, genres/, templates/
locales/      UI strings: en.json, zh-CN.json, ja.json, es.json, ... (en is the fallback)
tests/        unit tests; fixtures/ (recorded payloads for BOTH APIs); e2e tests with FakeLLM
docs/         user docs; translations in docs/<locale>/
```

## User project layout (created by `storyloom init`)

```
my-writing/
  storyloom.config.yaml      providers, model routes, UI locale, privacy
  .env                       API keys (gitignored; init writes .gitignore)
  agents/ pipeline.yaml ...  optional overrides of defaults/
  plugins/                   optional, see "Chapter pipeline"
  books/<book-id>/
    book.yaml                title, language (BCP-47), genre, mode, target length, length unit
    bible/                   AUTHOR-OWNED canon, free-form Markdown:
      premise.md style.md rules.md outline.md focus.md
      characters/*.md  world/*.md
    state/                   MACHINE-OWNED, zod-validated JSON:
      characters.json threads.json timeline.json facts.json summaries.json
      *.md                   read-only projections for humans
    chapters/0001.md ...     committed prose
    runs/0001/               intent.md, context.json, draft-*.md, audit.json, trace.jsonl
    snapshots/0001/          state as it was before chapter 1 was committed
```

The bible is what the author decided. The state is what has actually happened in the text. The composer feeds both into prompts, and the auditor checks prose against both.

## LLM layer (the most important module)

There is one internal interface and two transports. Agents never know which API is being used.

```ts
type Role = "user" | "assistant";

interface LLMRequest {
  system?: string;
  messages: { role: Role; content: string }[];
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: string;          // e.g. "none" | "low" | "medium" | "high"; passed through
  json?: { name: string; schema: JSONSchema; strict?: boolean };
  stream?: boolean;
  signal?: AbortSignal;
}

interface LLMResult {
  text: string;                      // final visible text only, never reasoning
  finishReason: "stop" | "length" | "filtered" | "error";
  usage?: { input: number; output: number };
  api: "responses" | "chat";
  raw: unknown;                      // kept in the trace; never parsed outside llm/
}
```

### Mapping

| Internal | Responses API | Chat Completions API |
|---|---|---|
| endpoint | `POST /responses` (`client.responses.create`) | `POST /chat/completions` (`client.chat.completions.create`) |
| `system` | top-level `instructions` | first message `{ role: "system" }` (or `"developer"` if the provider requires it) |
| `messages` | `input` (array of message items) | `messages` |
| `maxOutputTokens` | `max_output_tokens` | `max_completion_tokens`, or `max_tokens` when `capabilities.maxTokensParam = "max_tokens"` |
| `reasoningEffort` | `reasoning: { effort }` | `reasoning_effort` |
| `json` | `text: { format: { type: "json_schema", name, strict, schema } }` | `response_format: { type: "json_schema", json_schema: { name, strict, schema } }` |
| read text | `response.output_text` (or walk `output[]`, items of type `message`) | `choices[0].message.content` |
| stream text | typed events: `response.output_text.delta`, end on `response.completed`, handle `error` | chunks with `choices[0].delta.content` |
| multiple candidates | no `n` parameter, so make N separate calls | also N separate calls, for uniform behavior |
| storage | send `store: false` by default | send `store` only if the provider supports it |

### Provider capabilities

Each provider in config has `api: responses | chat | auto` and optional `capabilities` overrides.

- **`auto` mode:** try Responses once. On 404, 405 or an "unsupported" error, fall back to Chat. Cache the result in `.storyloom/capabilities.json`.
- **`storyloom doctor`:** probes each provider for plain text, JSON schema, JSON object mode, streaming, temperature and reasoning effort, then writes the cache.

Rules:

- **Only send a parameter if its capability is true.** Many compatible servers reject unknown fields, such as `store`, `reasoning_effort`, or `temperature` on reasoning models.
- **`extraBody`:** a free-form object merged into every request to that provider, for vendor-specific options. Reserved keys in it are ignored with a warning: `model`, `input`, `messages`, `instructions`, `stream`.
- **Strip reasoning from prose.** Ignore `reasoning` output items and `reasoning_content` fields, and remove the `<think>…</think>` blocks some local models emit.

### Structured output ladder (`src/llm/structured.ts`)

For any `json` request, try these in order and stop at the first that validates against the zod schema:

1. Native JSON schema with `strict: true`, if supported.
2. JSON object mode, with the schema text in the prompt.
3. A plain prompt with the schema text; extract the first balanced JSON block.
4. One repair call that includes the zod error messages.
5. Fail loudly: save the raw output to the run folder, mark the step failed, and never write state.

Keep every schema strict-compatible:

- `additionalProperties: false`;
- every property listed in `required`;
- optional fields expressed as `nullable`.

### Reliability

- **Retries:** exponential backoff with jitter on 429, 5xx, timeouts and dropped streams. Never retry any other 4xx.
- **Timeouts:**
  - A first-token timeout and a stream-idle timeout, both configurable.
  - If a stream reports usage but yields no text, retry once without streaming.
- **Concurrency:** a limit per provider (`maxConcurrent`, default 2).
- **Truncation:** if a call ends with `finishReason: "length"`, make up to 2 "continue from here" calls. If it is still incomplete, flag it for the normalizer or human review.
- **Tracing:** every call is appended to `runs/<n>/trace.jsonl`. Each entry records the agent, provider, model, API used, params (keys redacted), token usage, latency and raw response.
- **Secrets:** API keys never appear in logs, errors or traces.

### Testing the LLM layer

- **`FakeLLM` (`src/llm/fake.ts`):** returns scripted outputs keyed by agent id. All pipeline tests use it.
- **Fixture tests for BOTH transports:**
  - request mapping (internal request → wire body);
  - response parsing and streaming event parsing;
  - JSON ladder fallbacks;
  - error mapping.
- **Network:** `pnpm test` makes no real network calls.
- **Live smoke test:** `pnpm test:live` is opt-in, needs env keys, and runs a smoke test against each configured provider.

## Configuration example (`storyloom.config.yaml`)

```yaml
ui:
  locale: auto                 # auto = OS locale; falls back to en
prompts:
  locale: en                   # language of the prompt pack (not the book)
privacy:
  store: false                 # Responses API storage
plugins:
  enabled: false
providers:
  openai:
    baseURL: https://api.openai.com/v1
    apiKeyEnv: OPENAI_API_KEY
    api: responses
  local:
    baseURL: http://localhost:11434/v1
    apiKeyEnv: null            # no key needed
    api: chat
    capabilities: { jsonSchema: false, jsonObject: true, reasoningEffort: false }
  any-compatible:
    baseURL: https://your-provider.example/v1
    apiKeyEnv: MY_PROVIDER_KEY
    api: auto
    maxConcurrent: 2
    extraBody: {}              # vendor-specific options
models:
  default: { provider: openai, model: "<model-name>" }
  routes:                      # per-agent overrides; anything unset uses default
    writer:   { provider: openai, model: "<creative-model>", temperature: 0.9 }
    auditor:  { provider: local,  model: "<cheap-model>",    temperature: 0 }
    observer: { provider: local,  model: "<cheap-model>",    temperature: 0 }
  contextWindow:
    "<model-name>": 128000     # used by the token budget
pipeline:
  file: pipeline.yaml
  maxRevisions: 1
```

Model names in docs and defaults are always placeholders. Never ship a hardcoded model id.

## Agents

Each agent is `agents/<id>.md`: YAML front matter followed by a prompt template.

```md
---
id: writer
route: writer            # key in models.routes (falls back to default)
output: text             # text | json:<SchemaName>
temperature: 0.9         # optional; the route's value wins if both are set
---
You are the Writer for "{{book.title}}".
Write ONLY in {{book.languageName}} ({{book.language}}).
...
{{context}}
```

- **Template syntax:** only `{{path.to.value}}` and `{{#each list}}…{{/each}}`. A missing variable is an error, not an empty string.
- **`book.languageName`:** derived with `Intl.DisplayNames` in the prompt locale.
- **Prompt resolution order** (first match wins):
  1. `books/<id>/agents/`
  2. project `agents/`
  3. `defaults/agents/<prompts.locale>/`
  4. `defaults/agents/`
- **Default prompts** are in English and always tell the model to write in the book's language. Users can add localized prompt packs.

Default agents:

| Agent | Job |
|---|---|
| `architect` | Builds the bible and initial state from a brief. |
| `planner` | Writes the chapter intent: goals, beats, must-include, must-avoid. |
| `writer` | Drafts the chapter prose. |
| `auditor` | Checks the draft against the bible and state. |
| `reviser` | Fixes the issues the auditor raised. |
| `observer` | Extracts facts from the final prose. |
| `normalizer` | Fixes length only. |
| `summarizer` | Summarizes chapter → arc → book. |
| `stylist` | Analyzes a sample text into a style guide. |

Users add an agent by dropping in a new file and referencing it in the pipeline.

## Chapter pipeline

The pipeline is defined in `pipeline.yaml`. `defaults/` ships this version, and projects may override it:

```yaml
steps:
  - { id: plan,    agent: planner }
  - { id: compose, run: compose }                 # code, no LLM
  - { id: draft,   agent: writer }
  - { id: length,  run: length-check, onFail: normalize }
  - { id: audit,   agent: auditor, with: [deterministic-audit] }
  - { id: revise,  agent: reviser, when: hasBlockingIssues, loop: { backTo: audit, max: 1 } }
  - { id: extract, agent: observer }
  - { id: settle,  run: settle }                  # validate + stage the state delta
  - { id: gate,    run: human-gate, when: modeIsAssisted }
  - { id: commit,  run: commit }                  # atomic
```

- **Step types:** `run:` steps are TypeScript functions registered in `src/pipeline/steps/`. `when:` refers to named predicates registered in code; there is no expression language.
- **Plugins:**
  - `plugins/*.mjs` in a project may export extra steps and predicates.
  - They load only when `plugins.enabled: true`.
  - Print a warning that plugins run arbitrary code.
- **One-off direction:** `--note "focus on the mentor conflict"` goes to the planner.
- **Longer-lived direction:** lives in `bible/focus.md`.
- **Copilot mode:** `draft` is skipped. The human's chapter file is the input to audit, extract and settle.

### Compose (context budget)

Build the writer's context under a token budget, by priority:

1. **Protected (never trimmed):**
   - book rules and the style guide;
   - the chapter intent;
   - cards for the characters in this chapter;
   - threads due now;
   - the last ~1–2k words of the previous chapter.
2. **Compressible (trimmed lowest relevance first):** retrieved facts, chapter summaries, arc summaries, other characters.

Save the selected context to `runs/<n>/context.json` so the user can see exactly what the model saw. Never put the whole book into a prompt.

### State and deltas

- **Fact types tracked by default:**
  - **Characters:** aliases, status, location, knowledge (what they know and since which chapter), inventory, relationships, emotional state.
  - **Objects, locations and timeline events.**
  - **Threads** (foreshadowing and promises to the reader):
    - status: `open`, `progressing`, `resolved` or `abandoned`;
    - also `introducedIn`, `lastAdvancedIn` and a payoff note.
  - **World rules.**
  - **Custom types:** projects may add their own fact types in config, stored as generic validated records.
- **Deltas, not rewrites:**
  - The observer outputs a delta: `add`, `update` and `remove` operations, each with ids and an evidence quote. It never outputs a full file.
  - Code validates the delta against the current state. For example, a dead character can't act, and an item can't be used after it was lost.
  - The delta is then applied immutably.
- **Snapshots and rollback:**
  - Snapshot the state before every commit.
  - `storyloom rollback <n>` restores that snapshot and removes chapters ≥ n, after asking for confirmation.
- **Projections:**
  - Markdown projections (`state/*.md`) are regenerated after each commit for humans to read.
  - Edits to projections are not read back. Humans change the bible, or use `storyloom state edit`.

### Audit

Each issue is a JSON object:

```
{ dimension, severity: "blocking" | "major" | "minor", evidence (quote), location, suggestion }
```

- **LLM-checked dimensions** (configurable in `audits/*.yaml`):
  - knowledge leaks (a character knows something they never witnessed or were told);
  - object, location and timeline continuity;
  - outline and intent adherence;
  - thread tracking;
  - character voice;
  - POV and tense consistency;
  - pacing;
  - emotional logic.
- **Deterministic checks** (code; these run first because they are cheap):
  - length vs. target;
  - wrong-language detection;
  - banned and cliché phrases from `lexicons/<lang>/`;
  - n-gram repetition against recent chapters;
  - overused sentence openers;
  - dialogue ratio.

  Prefer a code check whenever one is possible.
- **Revision rounds:** by default there is at most 1 automatic revise round (`pipeline.maxRevisions`). Unresolved issues go to the human gate or the report. They are never silently dropped.

### Human gate (assisted mode)

- **Shows:** the chapter diff, an audit summary, the state changes about to be applied, and token usage.
- **Options:** accept, reject (re-run from a chosen step with a note), or edit the chapter in the user's `$EDITOR` and then re-run audit/extract/settle on the edited text.

### Commit

- **Atomic:** write the chapter, state, projections and run files to a staging directory, then rename them into place. A crash must never leave state advanced without the chapter, or the reverse.
- **Lock:** use a per-book lock file to prevent concurrent writers.

## Internationalization

- **UI strings:**
  - Every user-facing string goes through `t("key", vars)`.
  - `locales/en.json` is the source of truth and the fallback. Adding a language means adding one JSON file.
  - A test warns about keys missing from a locale and errors on keys that don't exist in `en.json`.
- **Book language:** `book.yaml: language` is a BCP-47 tag (e.g. `en`, `zh-Hans`, `ja`, `es`, `ar`, `pt-BR`). It is passed into every prompt.
- **Length:**
  - Count with `Intl.Segmenter`.
  - `lengthUnit: auto` means words for space-delimited scripts and characters for CJK, Thai, Lao, Khmer and Myanmar.
  - Targets are ranges, not exact numbers.
- **Token estimate:** a per-script heuristic (configurable), used only for budgeting.
- **Text handling:**
  - Normalize to NFC.
  - Preserve full-width punctuation, RTL marks and each language's quotation style.
  - Never compare strings by `.toLowerCase()` without locale awareness.
  - Never split on spaces to count or chunk text.
- **Import:**
  - Chapter-split patterns are configurable per locale.
  - All patterns are Unicode regexes with the `u` flag.
  - Defaults include `^Chapter \d+`, `^第[\p{N}零一二三四五六七八九十百千]+章`, `^Глава \d+` and `^Capítulo \d+`.
- **Lexicons:**
  - Files: `lexicons/<lang>/cliches.txt` and `overused-openers.txt`.
  - Ship en, zh, ja and es to start.
  - If a language has no lexicon, skip the deterministic lexicon check; the LLM audit still runs.
- **Tests:** fixtures include English, Simplified Chinese, Japanese, Spanish and Arabic text.

## CLI

All commands support `--json` (machine-readable output) and `--yes` (non-interactive). All messages are localized.

```
storyloom init [dir]
storyloom doctor                              probe providers, write the capability cache
storyloom book new --title --lang --genre [--brief file] [--mode assisted]
storyloom write next [--count n] [--note "..."]
storyloom plan | draft | audit | revise | extract [chapter]    atomic steps
storyloom rewrite <n>                         redo chapter n from its snapshot
storyloom rollback <n>
storyloom state show [type] | state edit
storyloom threads [--open]
storyloom style analyze <file>                → draft bible/style.md for the author to edit
storyloom import <file> [--split <regex>]     rebuild state from existing chapters
storyloom export [--format md|txt|epub]
storyloom ask "<natural language>"            (M7) tool-calling agent over the commands above
```

## Coding rules

- **Module boundaries:**
  - Only `src/llm/client.ts` and its transports import `openai`.
  - Only `src/io/` writes to the filesystem.
- **No hardcoding:** no hardcoded language, script, model id, provider, genre or prompt text in `src/`. Tests and `defaults/` are the exceptions.
- **Pure state logic:** state functions take (state, delta) and return a new state. Side effects live in steps and commands.
- **Validation:**
  - Validate every external input with zod: config, front matter, LLM JSON and imported files.
  - Report errors with the file path, and the line where possible, in the user's UI language.
- **Style:** small modules, explicit types, no `any` in public interfaces.
- **Definition of done:**
  - `pnpm typecheck && pnpm lint && pnpm test` all pass;
  - docs and README are updated if behavior changed.

## Build order

Do one milestone at a time. Finish each with green tests, then stop and summarize what was built.

- **M0:** Scaffold, config loading and validation, i18n skeleton (en, zh-CN, ja, es), `init`, a `doctor` stub.
- **M1:** The LLM layer:
  - both transports;
  - capabilities and auto-detection;
  - the structured output ladder;
  - streaming and retries;
  - FakeLLM and fixture tests for both APIs;
  - real probes in `doctor`.
- **M2:** Book creation, bible templates, state schemas, delta apply and validation, snapshots, projections.
- **M3:** The pipeline runner and default pipeline:
  - `write next` working end-to-end with FakeLLM;
  - the assisted-mode gate.
- **M4:** Memory: chunking, BM25 retrieval, the summary hierarchy, and the composer with its token budget.
- **M5:** Deterministic audits, lexicons, style analysis, copilot mode.
- **M6:** Import and export (md, txt, epub).
- **M7:** `ask` agent mode with tool calling mapped for both APIs:
  - **Chat:** `tools: [{ type: "function", function: {...} }]`, with results sent as `tool` role messages carrying `tool_call_id`.
  - **Responses:** flat `{ type: "function", name, ... }`, with `function_call` and `function_call_output` items linked by `call_id`.
  - Destructive actions require confirmation.
- **M8 (optional):** A local web Studio built on the same core, with no separate logic.

## Gotchas

- **No `n` in Responses:** generate multiple candidates with separate calls.
- **Storage:** the Responses API stores responses by default, so we always send `store: false` unless the user opts in.
- **No `previous_response_id`:** we always send explicit context, so both APIs behave the same and every prompt is auditable in `runs/`.
- **Tool calling:** some newer OpenAI models support tool calling only through Responses. Treat that as a capability, not as a special case in agent code.
- **"OpenAI-compatible" is not identical.** Expect:
  - missing JSON-schema support;
  - different max-token parameter names;
  - reasoning text in unexpected fields;
  - usage-only streams.

  All of this is handled in `src/llm/` and nowhere else.
- **Language drift:** models drift into English (or the prompt language) during long outputs. The wrong-language check exists for this. Keep the book-language instruction at both the top and the bottom of the writer prompt.
