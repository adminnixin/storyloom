# Storyloom

An open-source, language-agnostic AI agent for writing long fiction: novels, web serials, novellas.

Storyloom treats a book as structured data plus a pipeline of specialized agents. The **story bible** holds the canon you write and own. The **story state** is tracked by the machine (who knows what, where things are, which plot threads are open). A **chapter pipeline** runs plan → draft → audit ⇄ revise → extract facts → commit. The goal is long-range consistency while you stay in charge.

Everything lives in your own folder as Markdown, JSON or YAML. There is no telemetry.

## 中文使用手册

- **给小说作者**　从配置模型、写第一章到审阅和导出，按中文版界面的按钮操作。[查看图文版](docs/作者使用手册.md)
- **给 AI 工具**　用 CLI 接手续写、在协作模式执笔，或通过内置 Ask 工具查书与交稿。[阅读 AI 写作操作手册](docs/AI写作操作手册.md)

## Status

Early development. Done so far:

- **M0:** `storyloom init`, config loading with clear errors (file, line, column) in your UI language, and a UI in English, Simplified Chinese, Japanese and Spanish.
- **M1, the LLM layer:** one request shape for every agent, over the OpenAI **Responses API** or the **Chat Completions API**, against any compatible server (OpenAI, Ollama, LM Studio, llama.cpp, vLLM, …). It includes streaming, retries, timeouts, a JSON "ladder" for structured output, tracing, and live provider probes in `storyloom doctor`.
- **M2, books and story state:** `storyloom book new`, bible templates, the story state (characters, threads, timeline, objects, locations, rules, custom types), validated deltas, snapshots, `rollback`, `state show`, `state edit` and `threads`.
- **M3, the chapter pipeline:** `storyloom write next` (plan → compose → draft → length → audit ⇄ revise → extract → settle → review → commit), the default agents, the human gate in assisted mode, single steps, `rewrite`, and `book new --brief`.
- **M4, memory:** chapter, arc and book summaries; BM25 search over earlier chapters and state facts (works in every script); and a token budget that keeps the writer's prompt inside the model's context window.
- **M5, code checks and copilot:** checks that cost nothing (wrong language, clichés, overused sentence openers, repeated passages, dialogue share) with lexicons for en, zh, ja and es; `storyloom style analyze`; and copilot mode, where you write and the agents plan, check and keep track.
- **M6, import and export:** `storyloom import` rebuilds the story state from a manuscript you wrote elsewhere (and can stop and continue); `storyloom export` saves the book as Markdown, plain text or an EPUB 3 e-book.
- **M7, the ask agent:** `storyloom ask` (and the **Ask** panel in the app) answers questions about your books and does small tasks through Storyloom's own tools, over either API's tool calling. You confirm anything that would remove your work.

- **Storyloom Studio 0.2.0, the desktop app:** everything above in a window, including copilot mode, style analysis, import and export, the Ask panel and switching the app language. Model settings work like Cherry Studio (providers, keys, fetch models, one-click switching), and you can create books, edit the bible, write chapters with live progress and review each one before it is saved. See [The desktop app](#the-desktop-app).

All milestones M0–M7 are done; a web Studio (M8) is optional. The full spec is in [CLAUDE.md](CLAUDE.md).

## Requirements

- Node.js 22 or newer
- pnpm

## Quick start (from source)

```sh
pnpm install
pnpm build
node dist/cli/index.js init my-writing
cd my-writing
node ../dist/cli/index.js doctor
```

During development you can skip the build (Node 22.18 or newer runs TypeScript directly):

```sh
pnpm storyloom init my-writing
```

## The desktop app

Storyloom Studio is the same core in a window, for people who prefer not to use a terminal.

**Build a portable app:** Run `pnpm desktop:release` from the repository root. The build creates a folder and ZIP under `desktop/release/`. On Windows, unzip the package and open `Storyloom.exe`.

**First steps:**

1. **New project…** picks a folder and sets it up (the same as `storyloom init`). **Open project…** opens an existing one.
2. **Settings › Model providers:** turn on a provider or add one from the presets, paste the API key (it is saved in the project's `.env`, never shown again), press **Check**, then **Fetch models** and add the ones you want.
3. **Settings › Agents and models:** choose the default model and, if you like, another model per agent route (writer, auditor, …). The model button in the top bar switches models in one click.
4. **Books › New book:** a title, the book's language and a mode. Give a short brief and the architect drafts the bible for you.
5. Edit the bible on the left (Ctrl+S saves), then **Write chapter 1**. In assisted mode the chapter stops for your review: read it, check the audit notes and the state changes, then **Accept and save**, **Edit the text**, **Redo…** from a step with a note, or **Stop for now** and continue later.

**App language:** the globe button at the bottom of the side rail (or at the top right of the welcome screen) switches menus and messages at once, with no restart. "Follow system" uses the project's `ui.locale`, else your Windows language. Your pick is kept for the app, across projects. It does not change any book's language.

Everything the app does is written to the same files the CLI uses, so you can switch between the two at any time.

**From source:**

```sh
pnpm install
pnpm desktop                  # build and start the app
pnpm desktop:release          # build desktop/release/Storyloom-<version>-<platform>-<arch>/ and a .zip
pnpm --filter @storyloom/desktop dev:ui   # only the window, in a browser, with sample data
```

The first `pnpm install` downloads Electron (through the npmmirror mirror set in `.npmrc`). The release is a portable folder (Electron's own binary plus the app); there is no installer yet.

## A new project

```
my-writing/
  storyloom.config.yaml   providers, model routes, UI language, privacy
  .env                    API keys (in .gitignore; never commit it)
  .gitignore
  pipeline.yaml           the chapter pipeline; edit it freely
  agents/                 the agents' prompts (planner, writer, auditor, …)
  audits/                 what the auditor and the code checks look for
  lexicons/<lang>/        clichés and overused openers, per language
  chapters.yaml           chapter lines for import, chapter titles for export
  ask-tools.yaml          what the ask agent is told about each tool
  prompts/llm.yaml        prompts the LLM layer itself uses (continue, JSON, repair)
  templates/              book.yaml and bible templates for new books
  books/                  one folder per book
  plugins/                optional code plugins, off by default
  .storyloom/             caches, such as what each provider supports (written by doctor)
```

`init` never overwrites a file that already exists, so running it again is safe.

## Books

```sh
storyloom book new --title "The Lighthouse" --lang en [--genre literary] [--mode assisted] [--id lighthouse]
```

This creates:

```
books/<id>/
  book.yaml        title, language (BCP-47), genre, mode, chapter length range, length unit
  bible/           YOUR canon, free Markdown: premise, style, rules, outline, focus,
                   characters/*.md, world/*.md (files starting with "_" are ignored)
  state/           MACHINE-owned story state (JSON) plus read-only Markdown views
  chapters/ runs/ snapshots/
```

- **Ids:** the book id comes from the title and keeps letters of any script (`红楼梦`, `el-faro`).
- **Templates:** a bible template in the book's language is used when one exists (`templates/<tag>/bible/`); otherwise `templates/bible/`.
- **Several books:** when a project has more than one book, add `--book <id>` to the commands below.

### Story state

The bible is what you decided; the state is what has actually happened in the text. The state tracks:

- **Characters:** aliases, status (and since when), location, what they know and since which chapter, what they carry, relationships and mood.
- **Threads:** foreshadowing and promises to the reader (`open` → `progressing` → `resolved` or `abandoned`).
- **Timeline events, objects, locations, world rules and notes.**
- **Your own fact types,** defined in `storyloom.config.yaml`:

  ```yaml
  state:
    customTypes:
      spell: { fields: { cost: number, school: text, known: boolean, tags: list } }
  ```

Models never write state files. The observer agent (M3) proposes a **delta**: `add`, `update` and `remove` operations, each with an evidence quote. Code checks every operation against the state first, for example:

- a dead character cannot act;
- a lost object cannot be picked up again;
- an object is carried by one character at a time;
- a resolved thread must be reopened before it can advance;
- unknown ids are errors (ids, names and aliases are matched without regard to case, with a warning).

If any operation fails, nothing is applied.

Commands:

- `storyloom state show [characters|threads|timeline|facts|summaries]`: show the state (`--json` for the raw data).
- `storyloom threads [--open]`: list the plot threads.
- `storyloom state edit`: edit the whole state as one JSON file in your editor (`$VISUAL`, `$EDITOR`, or Notepad on Windows). It is saved only if it is still valid; the previous state is kept in the book's `.trash/` folder.
- `storyloom rollback <n>`: restore the state from before chapter `n`. It asks first (`--yes` to skip). Chapters, runs and snapshots from `n` on are **moved** to `.trash/`, not deleted.

Before every commit the state is saved as a snapshot (`snapshots/<n>/`). Saves replace the whole state folder at once, and a per-book lock file stops two writers at the same time.

Commits validate the complete state and its references before creating a snapshot or advancing the chapter. Reads never perform recovery or remove temporary files. See [data protection and recovery](docs/data-protection.md) for lock recovery, import conflicts, editor/task recovery, model-request limits and commit quality policies.

## Writing chapters

```sh
storyloom write next [--count 3] [--note "focus on the mentor conflict"] [--restart]
```

This runs the pipeline in `pipeline.yaml` for the next chapter:

1. **plan:** the planner writes the chapter intent (goals, beats, must-include, must-avoid).
2. **compose:** code gathers the context: rules, style, the cast and what each character knows and carries, open threads, the world, the end of the previous chapter, the story so far (summaries), and passages and facts from earlier chapters that match the plan. It all fits a token budget: when space runs out, the least relevant parts are left out first.
3. **draft:** the writer writes the chapter in the book's language.
4. **length:** code counts it; outside the target range, the normalizer fixes the length.
5. **audit:** code checks run first (see [Code checks](#code-checks)), then the auditor checks the chapter against the bible and the state.
6. **revise:** with blocking issues, the reviser fixes them; then it is audited again (1 round by default).
7. **extract:** the observer lists the state changes, each with an evidence quote.
8. **settle:** code checks those changes against the state. If they do not check out, the observer gets one more try with the problems.
   Then the **summarizer** writes a short summary of the chapter, and at the end of every arc (`memory.arcLength` chapters, 10 by default) a summary of the arc and of the whole book.
9. **review (assisted mode):** you see the length, the audit, the state changes about to be applied, the tokens used and the diff since the first draft. Then you can:
   - **accept;**
   - **reject**, and redo from a step you choose, with a note;
   - **edit** the chapter in your editor (then audit, extract and settle run again on your text);
   - **stop for now.**
10. **commit:** the chapter, the new state and a snapshot of the old state are saved together. A journal makes this safe even if the computer stops halfway.

Some details:

- **Run files:** everything a run makes is kept in `books/<id>/runs/<n>/`: the plan, the exact context, every draft, every audit, the delta and a trace of every LLM call. A run that stopped (waiting for review, an error, a closed terminal) continues with the next `write next`.
- **Modes:** in `autonomous` mode there is no review step. With `--yes`, the review accepts automatically. Without a terminal and without `--yes`, the run waits for review.
- **Single steps:** `storyloom plan | draft | audit | revise | extract` run one step of the next chapter. Then `write next` continues from there.
- **Rewriting:** `storyloom rewrite <n>` writes chapter `n` again from its snapshot. Chapters from `n` on move to `.trash/`.
- **Copilot mode** (`mode: copilot` in `book.yaml`): you write, the agents plan and check. The first `write next` plans the chapter and creates `books/<id>/drafts/<n>.md`, with the plan as a comment at the top. Write the chapter below it, then run `write next` again: your text is audited, its state changes are extracted and settled, and you review it before it is saved. The reviser and normalizer never rewrite your text; their notes stay in the audit. After commit the source draft stays in place, with an archive copy in `.trash/` when it still matches the consumed version. In the desktop app: **Your draft** in the side list, and **Check chapter n**.
- **Style from your own writing:** `storyloom style analyze sample.txt` (or **Analyze my writing…** on `style.md` in the app) lets the stylist draft `bible/style.md` from a sample, using sentence, paragraph and dialogue numbers that code measured. The old guide moves to `.trash/`. `--max-chars` limits how much of the sample is sent (20,000 by default).
- **Starting from a brief:** `storyloom book new --title … --lang … --brief brief.md` lets the architect draft the bible and the starting state from your brief. The bible stays yours to edit.

### Code checks

Before the LLM audit, code checks the chapter. They are cheap and exact, and they find:

- **wrong language:** paragraphs not in the book's script (for example English inside a Chinese book). If most of the chapter is, it is a blocking issue. Languages that share a script (Spanish and English) are left to the LLM audit;
- **clichés:** phrases from `lexicons/<lang>/cliches.txt`;
- **overused openers:** a word from `lexicons/<lang>/overused-openers.txt` that starts 3 or more sentences, or any first word that starts more than 25% of them;
- **repetition:** passages of 8+ words (16+ characters in Chinese or Japanese) copied from the last 3 chapters, or repeated within the draft;
- **dialogue share:** above 80% by default; quote marks and dialogue dashes are configurable.

Every threshold, severity and on/off switch is under `checks:` in `audits/checks.yaml`. A file only needs the fields it changes. Lexicons ship for `en`, `zh`, `ja` and `es`; a project's own `lexicons/<lang>/` folder wins, and a language without one just skips those checks.

Agents, prompt variables and the pipeline format are described in [docs/agents.md](docs/agents.md). To try everything without a model, set `STORYLOOM_FAKE_LLM` to a file of scripted replies (see the same page).

## Import and export

**Export** the committed chapters as one file:

```sh
storyloom export --format epub          # or md, txt
storyloom export --format md --from 3 --to 10 --out part-one.md
```

Files go to `books/<id>/exports/` unless you give `--out`. The EPUB has a title page, a table of contents and the book's language set, and Arabic or Hebrew books read right to left. Set `author:` in `book.yaml` to show your name. A chapter without its own `# heading` gets one from `chapters.yaml` ("Chapter 3", "第3章", …).

**Import** a manuscript you wrote elsewhere (`.txt` or `.md`), so Storyloom knows its characters, places and threads and can continue it:

```sh
storyloom book new --title "My Novel" --lang en   # an empty book to import into
storyloom import my-novel.txt
storyloom import my-novel.txt --split '^Part \d+'  # your own chapter lines
```

1. The file is split at chapter lines. The patterns are in `chapters.yaml`, per language: `Chapter 1`, `CHAPTER TWO`, `第一章`, `第12章`, `第一話`, `Capítulo 3`, `Глава 4`, `الفصل الأول` and Markdown `# headings`. Edit the file to add your own.
2. You see how many chapters were found and their first lines, and confirm. A title page before the first chapter and table-of-contents lines are reported, not imported.
3. For each chapter the observer extracts the facts and the summarizer writes a summary, then the chapter is committed with a snapshot, as if it had been written here. There is no planner, writer, audit or review.

An import can take a while and uses tokens. If it stops (an error, a closed laptop), run `storyloom import` again without a file: it continues with the chapters that are left. In the desktop app, use **Import…** and **Export…** on the book page; a stopped import shows **Continue import**.

## Asking in your own words: `storyloom ask`

```sh
storyloom ask "which threads have been open since before chapter 5?"
storyloom ask "where is Mira at the end of chapter 4, and what does she carry?"
storyloom ask "write the next chapter, with more rain"
storyloom ask                      # a conversation; type exit to stop
```

The agent works only through these tools, never a shell or raw files, and code checks every argument:

| Kind | Tools | What happens |
|---|---|---|
| read | `list_books`, `book_status`, `read_chapter`, `read_bible`, `show_state`, `search` | runs at once |
| change | `write_chapter`, `save_bible`, `export_book` | runs and is shown; a chapter still goes through its normal review |
| destructive | `rollback`, and `save_bible` over text you wrote | **you are asked first** |

- **Destructive actions:** `--yes` alone never says yes to them. Add `--allow-destructive` as well if you really mean it, for example in a script.
- **Limits:** each question may take at most `ask.maxSteps` tool rounds (8), and a long tool reply is cut to `ask.maxToolOutput` characters.
- **Prompt and model:** the prompt is `agents/ask.md`, and the tool descriptions are in `ask-tools.yaml`; both are yours to edit. The agent uses the `ask` route in `models.routes` (or `models.default`). That model must support tool calling: `storyloom doctor` tells you.
- **Tracing:** every conversation is traced to `.storyloom/ask/<time>.jsonl`.
- **Desktop app:** press **Ask** on the book page. Tool calls show as small cards, a destructive one waits for your **Yes, do it**, and a chapter the agent writes shows its progress and review in the usual panel.

## Configuration

`storyloom.config.yaml` is created with comments for every setting. The main parts:

- `ui.locale`: UI language. `auto` uses your OS language and falls back to English.
- `prompts.locale`: language of the prompt pack. The book's language is set per book.
- `privacy.store`: Responses API storage. `false` by default, and Storyloom always sends it.
- `providers`: any OpenAI-compatible endpoint. Each provider has:
  - `baseURL` and `apiKeyEnv` (the **name** of a variable in `.env`, or `null` for local servers);
  - `api`: `responses`, `chat`, or `auto` (try Responses, fall back to Chat, remember the result);
  - `capabilities` (optional): turn features on or off, e.g. `{ jsonSchema: false, maxTokensParam: max_tokens }`;
  - `maxConcurrent` (default 2), `maxRetries` (default 3);
  - `timeouts`: `requestMs`, `firstTokenMs` (streaming: wait for the first text), `idleMs` (streaming: longest silence);
  - `extraBody`: vendor options merged into every request (`model`, `input`, `messages`, `instructions`, `stream` and `store` are reserved). Storage follows `privacy.store` when supported.
  - `label`, `enabled` and `models` (optional): a display name, an on/off switch and your saved models (see [Switching models](#switching-models)).
- `models.default`: the provider and model every agent uses unless a route says otherwise.
- `models.routes`: per-agent overrides. Anything a route leaves out comes from `models.default`. A route's `temperature` beats the agent's own; the agent's beats `models.default`.
- `models.contextWindow`: the context window of each model, by name. The writer's prompt is kept inside it.
- `memory`: passage size for search, how many passages and facts to recall, and the arc length.
- `context`: tokens to keep free (`reserveTokens`), the window to assume for unlisted models (`defaultWindow`), the fallback output cap (`defaultOutputTokens`, 4096), and the token estimate per script (`charsPerToken`). Every final request is checked; Ask drops complete older question groups when needed while preserving tool call/result pairs.
- `pipeline.requireEvidence` defaults to `true`: state-change quotes must occur in the chapter. `pipeline.blockingIssues` defaults to `require-approval`: remaining blocking issues stop autonomous commits; an author may accept them in assisted/copilot mode. Set `reject` to forbid exceptions or `allow` to permit them automatically. `requiredAuditDimensions` lists dimensions whose major/blocking findings cannot be waived. Commits record the policy and draft approval in `run.json`.
- `ask`: tool rounds per question (`maxSteps`) and the longest tool reply the model sees (`maxToolOutput`).

Model names in the shipped config are placeholders such as `"<model-name>"`. Replace them with models your provider offers.

## Switching models

You can set up providers and switch models with commands instead of editing the config. Every change keeps your comments and layout in `storyloom.config.yaml`, and nothing is written if the result would be invalid.

```sh
storyloom provider list --presets              # ready-made providers (providers.yaml)
storyloom provider add deepseek                # add one; use --name, --base-url, --key-env to change it
storyloom provider key deepseek                # type the API key; it is saved in .env, never in the config
storyloom models fetch deepseek                # see which models the provider offers
storyloom models fetch deepseek --add deepseek-chat   # save some to the provider's list (--all for every one)
storyloom models use deepseek/deepseek-chat    # every agent uses it…
storyloom models use local/qwen3:8b --agent auditor   # …or only one route
storyloom models list                          # what is in use, and your saved models
storyloom models reset auditor                 # the route uses the default model again
storyloom provider disable local               # turn a provider off, keeping its settings
```

- **Presets:** `providers.yaml` in your project lists them (OpenAI, DeepSeek, OpenRouter, SiliconFlow, Moonshot, Qwen, Zhipu, Volcengine, Groq, Gemini, Mistral, xAI, Ollama, LM Studio, llama.cpp, vLLM, and any other compatible server). Add your own there. Presets hold no model names: models come from the provider.
- **Saved models:** each provider can keep a `models` list, e.g. `models: [deepseek-chat, { id: deepseek-reasoner, label: R1, contextWindow: 128000 }]`. A `contextWindow` there is used by the token budget.
- **Turned-off providers** (`enabled: false`) keep their settings, but no agent may use them.

## Checking providers: `storyloom doctor`

`doctor` validates the config, checks that each API key is set (it never prints keys), and then **probes** each provider with a few tiny real calls. The probes cover plain text, the max-tokens parameter, `store`, temperature, reasoning effort, JSON schema, JSON mode, tool calling and streaming. The results are saved in `.storyloom/capabilities.json`, scoped to the endpoint, model, API and provider settings, with a seven-day lifetime. Legacy provider-only entries are ignored. Settings in `capabilities` always win over the cache.

Use `storyloom doctor --no-probe` to skip the API calls.

## How a call works

- **Structured output:** for JSON, Storyloom tries native JSON schema, then JSON mode, then a plain prompt, then one repair call that shows the validation errors. If all of these fail, it fails loudly with every reply attached, and nothing is written.
- **Reliability:**
  - rate limits (429), server errors (5xx), timeouts and dropped streams are retried with backoff and jitter; other errors are not;
  - a reply that was cut off gets up to two "continue from here" calls;
  - a stream that reports usage but no text is asked once more without streaming.
- **Tool calling:** one request shape for both APIs. Chat Completions gets nested `function` tools and answers with `tool_calls`, and results go back as `tool` messages with `tool_call_id`. Responses gets flat function tools and answers with `function_call` items, and results go back as `function_call_output` with the same `call_id`. Because Storyloom sends `store: false`, the model's output items (including encrypted reasoning) are sent back with the results. Tool turns are not streamed.
- **Reasoning is never part of the text:** reasoning items, `reasoning_content` fields and `<think>…</think>` blocks are removed.
- **Tracing:** each call can be recorded as one JSON line (agent, provider, model, API, parameters, usage, latency, raw reply). API keys are removed from traces and errors.

## Languages

There are three separate languages: the **app** (menus and messages), the **book** (`book.yaml: language`) and the **prompts** (`prompts.locale`). Changing one never changes the others.

Switching the app language:

- **Desktop app:** the globe button in the side rail. It takes effect at once.
- **For a project:** `storyloom lang` lists the languages; `storyloom lang ja` saves `ui.locale: ja` in the config; `storyloom lang auto` follows the system again.
- **For one run:** `storyloom --ui-lang es …` or `STORYLOOM_UI_LANG=es`. These win over the config.

UI strings live in `locales/<tag>.json`; `en.json` is the source of truth and the fallback. To add a language, add one JSON file (its `locale.name` key is the name shown in the menu); it appears in the app's menu and in `storyloom lang` with no code change. A project can also have its own `locales/` folder to add a language or override single strings.

## Development

```sh
pnpm typecheck
pnpm lint
pnpm test        # no network calls: both APIs are tested with fixtures and a fake fetch
pnpm format
```

The desktop app (`desktop/`) has its own checks: `pnpm --filter @storyloom/desktop typecheck`. To check a build without clicking, start it with `STORYLOOM_SMOKE=<file>` (and optionally `STORYLOOM_PROJECT=<folder>`): it writes the text the window shows into that file and quits.

Live smoke test against your own providers (opt-in, makes real calls and costs a little):

```sh
STORYLOOM_LIVE_DIR=path/to/my-writing pnpm test:live
```

## License

MIT
