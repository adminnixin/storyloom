# Agents, prompts and the pipeline

Everything here is a plain file you can edit. `storyloom init` copies the defaults into your project; Storyloom never depends on their wording.

## Agent files

An agent is `agents/<id>.md`: YAML front matter, then a prompt template.

```md
---
id: writer
route: writer          # key in models.routes; defaults to the id
output: text           # text, or json:<Schema>
temperature: 0.9       # optional; a route's temperature wins
maxOutputTokens: 6000  # optional
reasoningEffort: low   # optional, passed through
stream: true           # optional
---
You are the Writer of "{{book.title}}". Write ONLY in {{book.languageName}}.

<!-- user -->
{{context.style}}
...
```

- **System and user parts:** everything before the line `<!-- user -->` is the system prompt; everything after it is the user message. Without the marker, the whole template is the user message.
- **Comments:** other `<!-- … -->` comments are notes for prompt authors and are never sent.
- **Where agents are found** (first match wins): `books/<id>/agents/`, the project's `agents/`, `defaults/agents/<prompts.locale>/`, `defaults/agents/`.
- **JSON outputs:**

  | `output:` | Used by | What happens with it |
  |---|---|---|
  | `json:ChapterIntent` | planner | the chapter plan (`runs/<n>/intent.json` and `intent.md`) |
  | `json:AuditReport` | auditor | an audit (`audit-<k>.json`) |
  | `json:ObserverOutput` | observer | the state delta (`delta.json`), checked by `settle` |
  | `json:ArchitectOutput` | architect | the bible and starting state (`book new --brief`) |
  | `json:ChapterSummary` | summarizer | the chapter's summary, added to `state/summaries.json` on commit |
  | `json:ArcSummary` | summarizer-arc | the arc's summary and a new book summary, added on commit |
  | `text` | writer, reviser, normalizer, your own | a new draft (`draft-<k>.md`) |
  | `text` | ask | the answer of `storyloom ask`; it gets `books[]` (`id`, `title`, `language`, `languageName`, `mode`, `chapters`) and `question`, and calls the tools described in `ask-tools.yaml` |
  | `text` | stylist | `bible/style.md` (`style analyze`; variables `sample` and `stats.*`: `length`, `unit`, `sentences`, `sentenceLength`, `paragraphs`, `paragraphLength`, `dialogue`) |

  So a custom agent with `output: text` (a "polisher", say) simply makes the next version of the chapter.

## Template syntax

Only two forms exist:

- `{{path.to.value}}` inserts a value. Lists and objects are inserted as JSON.
- `{{#each list}}…{{/each}}` repeats for each item. Inside, `{{this}}` is the item and `{{this.field}}` one of its fields. Outer variables stay visible.

A missing variable is an error that names the file, never silent empty text.

There is no `if`. Optional pieces are therefore lists of **0 or 1** items, and `{{#each}}` shows them only when they exist:

```md
{{#each previous}}
# How chapter {{this.number}} ended
{{this.tail}}
{{/each}}
```

Optional *lists* come as 0 or 1 **groups** with an `items` list, so a heading shows only when there is something under it:

```md
{{#each context.recalled}}
# Passages from earlier chapters
{{#each this.items}}[Chapter {{this.chapter}}] {{this.text}}
{{/each}}
{{/each}}
```

## Variables

Always available:

| Variable | Meaning |
|---|---|
| `book.title`, `book.language`, `book.languageName`, `book.genre`, `book.mode`, `book.lengthUnit` | the book (`languageName` is written in the prompt pack's language, e.g. "Japanese") |
| `chapter.number`, `chapter.lengthMin`, `chapter.lengthMax` | the chapter and its target length |
| `chapter.length` | the current draft's length (after the length check) |
| `bible.premise`, `bible.style`, `bible.rules`, `bible.outline`, `bible.focus` | the bible, without comments or the file's top heading |
| `state.lastChapter` | the last committed chapter |
| `state.characters[]` | `id`, `name`, `aliases`, `status`, `location`, `carries` |
| `state.objects[]` | `id`, `name`, `status`, `holder`, `location` |
| `state.locations[]` | `id`, `name`, `parent` |
| `state.threads[]`, `state.openThreads[]` | `id`, `title`, `status`, `lastAdvancedIn` |
| `state.rules[]` | `id`, `rule` |
| `previous[]` | 0 or 1 item: `number`, `tail` (the end of the previous chapter) |
| `notes[]` | the author's notes for this chapter (`--note`, or a note given when rejecting) |
| `feedback[]` | 0 or 1 item: problems the observer must fix on its retry |
| `dimensions[]` | `id`, `description`, from `audits/*.yaml` |
| `summaries.book[]` | 0 or 1 item: the summary of the whole book so far |
| `summaries.arcSoFar[]` | 0 or 1 group: `items[]` of `chapter`, `summary` for the earlier chapters of the current arc |
| `summaries.arc` | `from`, `to`, `chapters[]` (`chapter`, `summary`): the arc that would end with this chapter, this chapter included once summarized |
| `summaries.chapter[]` | 0 or 1 item: this chapter's summary, once the summarize step has run |

Available once the step that makes them has run:

| Variable | After | Meaning |
|---|---|---|
| `intent.summary`, `intent.goals[]`, `intent.beats[]`, `intent.mustInclude[]`, `intent.mustAvoid[]`, `intent.characters[]`, `intent.threads[]`, `intent.titles[]` (0 or 1) | plan | the chapter plan |
| `context.style`, `context.rules` | compose | style guide and rules |
| `context.characters[]` | compose | the cast: `id`, `name`, `card`, `status`, `location`, `mood`, `carries`, `knows[]` |
| `context.threads[]` | compose | `id`, `title`, `status`, `payoffs[]` (0 or 1), `notes[]` |
| `context.world[]` | compose | `id`, `name`, `text` |
| `context.previous[]` | compose | same as `previous[]` |
| `context.story.book[]` | compose | 0 or 1 item: the book summary |
| `context.story.arcs[]` | compose | 0 or 1 group: `items[]` of `titles[]` (0 or 1), `from`, `to`, `summary` |
| `context.story.chapters[]` | compose | 0 or 1 group: `items[]` of `chapter`, `summary` |
| `context.recalled[]` | compose | 0 or 1 group: `items[]` of `chapter`, `text`: passages of earlier chapters that match the plan |
| `context.facts[]` | compose | 0 or 1 group: `items[]` of `kind` (event, knowledge, note, rule), `chapter`, `subjects`, `when`, `text` |
| `context.others[]` | compose | 0 or 1 group: `items[]` of `id`, `name`, `status`, `location`: characters not in the chapter |
| `context.budget` | compose | the token budget report (see below) |
| `draft` | draft | the current chapter text |
| `audit.issues[]` | audit | `dimension`, `severity`, `evidence`, `location`, `suggestion` |

The architect gets `book.*` and `brief`.

## The pipeline (`pipeline.yaml`)

```yaml
steps:
  - { id: plan,    agent: planner }
  - { id: compose, run: compose }
  - { id: draft,   agent: writer }
  - { id: length,  run: length-check, onFail: normalize }
  - { id: audit,   agent: auditor, with: [deterministic-audit] }
  - { id: revise,  agent: reviser, when: hasBlockingIssues, loop: { backTo: audit, max: 1 } }
  - { id: extract, agent: observer }
  - { id: settle,  run: settle }
  - { id: summarize, agent: summarizer }
  - { id: rollup,  agent: summarizer-arc, when: arcComplete }
  - { id: gate,    run: human-gate, when: modeIsAssisted }
  - { id: commit,  run: commit }
```

- **`agent:`** runs an agent. **`run:`** runs a code step: `compose`, `length-check`, `normalize`, `settle`, `human-gate`, `commit`.
- **`when:`** is a named condition: `hasBlockingIssues`, `hasIssues`, `modeIsAssisted` (true in assisted and copilot mode: the author reviews each commit), `modeIsAutonomous`, `lengthOutsideTarget`, `arcComplete` (the chapter number is a multiple of `memory.arcLength`). The step is skipped when it is false.
- **`with:`** adds code checks: `deterministic-audit` (length, language, clichés, openers, repetition, dialogue share; set under `checks:` in `audits/*.yaml`).
- **`onFail:`** names a code step to run when this step fails, after which the pipeline goes on.
- **`loop:`** jumps back to `backTo` after the step ran, at most `max` times (or `pipeline.maxRevisions` from the config when `max` is not set).
- **`settle`:** if the observer's changes do not check out, it gets the problems back and one more try.
- **`compose`:** builds the writer's context under a token budget (see below).
- **`summarize` / `rollup`:** the summaries are written to the state only when the chapter is committed, so `rollback` restores them too. After you edit a chapter at the gate, it is summarized again.
- **Copilot mode:** the first step whose agent outputs `text` reads the author's `drafts/<n>.md` instead (and stops until it has text); later `text` steps and `onFail` fallbacks are skipped, so the author's prose is never rewritten.
- **Imports** (`storyloom import`) run the same pipeline the copilot way, and also skip the steps of kind plan, compose, length, audit and the gate: only extract, settle, the summaries, commit and your own extra steps run on each imported chapter.
- **Plugins:** with `plugins.enabled: true`, `plugins/*.mjs` may export more `steps`, `predicates` and `checks`. Plugins run arbitrary code, and Storyloom says so each time it loads them.

## The writer's context and its token budget

The `compose` step decides what the writer sees, and saves it in `runs/<n>/context.json` so you can check.

- **Never cut:** the style guide, the rules, the cast's cards and current state, the unresolved threads, and the end of the previous chapter.
- **Cut when space runs out, least relevant first:** the book, arc and chapter summaries (older chapters first), passages and facts recalled from earlier chapters (BM25 search on the chapter plan; `memory.passages` and `memory.facts` set how many), world cards (those that match the plan first) and one-line notes on the other characters.
- **The budget:** the writer model's window (`models.contextWindow`, else `context.defaultWindow`) minus the room for the chapter (the route's or agent's `maxOutputTokens`, else an estimate from the chapter length) minus `context.reserveTokens` (for the prompt's own text and the plan). Tokens are estimated per script; tune it with `context.charsPerToken`.
- **The report:** `budget` in `context.json` shows the limit, the estimate used and how many items of each part were kept or left out. A warning is shown when the model's window is unknown, or when the parts that are never cut do not fit on their own.

## Trying it without a model

Set `STORYLOOM_FAKE_LLM` to a JSON file of scripted replies, keyed by agent id:

```json
{
  "planner": [{ "json": { "title": null, "summary": "…", "goals": [], "beats": [], "mustInclude": [], "mustAvoid": [], "characters": [], "threads": [] } }],
  "writer": ["The chapter text…"],
  "auditor": [{ "json": { "issues": [], "summary": null } }],
  "observer": [{ "json": { "operations": [] } }],
  "summarizer": [{ "json": { "summary": "…" } }]
}
```

Every call takes the next reply for its agent; no model is called. This is how the tests run.
