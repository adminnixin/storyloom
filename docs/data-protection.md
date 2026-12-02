# Data protection and recovery

## State and book locks

State candidates are checked against the full schema and reference-integrity rules, including summaries, before commit artifacts are created. A rejected candidate leaves the chapter number and committed files unchanged. Ordinary reads have no recovery side effects. A read overlapping a folder swap can return a retryable error; resume the book to perform recovery while holding its lock.

Lock acquisition, stale-owner takeover and release share a short `.lock.guard` transition guard. Each book-lock owner has a unique token; release only removes that owner's lock. Only a provably dead process on the local host can be reclaimed automatically. Empty, corrupt and remote lock files are not assumed abandoned.

A process killed during a lock transition can leave `.lock.guard` behind. Close **all** Storyloom writers for that book on every machine sharing the folder, preserve a copy of its lock files, and remove the abandoned guard only after confirming that none can still be executing. Resume the book afterward. An empty or damaged main lock needs the same verification before manual recovery. Never delete locks merely because they are old.

## Imports and resumed chapters

Each import has an identity in `import.json`, recorded by every imported chapter run. Staging checks the current chapter and unfinished runs under the book lock. Resolve an existing generation run before staging a manuscript; imports cannot reuse a generated draft. Normal generation cannot run while an import is pending.

A missing source chapter stops import and retains the manifest. Restore that draft and resume. Completion requires the whole expected chapter range, matching import identities, and committed content matching the run hashes. A damaged manifest is an error, not an indication that no import is pending. Legacy imports whose runs lack identities are refused rather than inferred to be safe; retain their drafts and metadata for recovery.

Runs persist their mode, whether manual edits require a check-only pass, source/draft hashes and the accepted version. Edits detected on resume or between asynchronous steps invalidate audits, extracted facts, settlement, summaries and acceptance. Assisted and copilot commits require acceptance of the current draft version. Manual rechecks do not invoke the writer, reviser or normalizer. Explicitly restarting a generation run is still an author-directed rewrite.

Copilot and import source files stay in `drafts/` after commit. A matching consumed source is also copied to `.trash/`. This avoids moving a newer file saved by an external editor during commit. Committed source drafts do not prevent a later import. External editors do not participate in the book lock: edits made after the final content check cannot be made part of that already-started commit, but the live source remains available.

## Desktop editing

Ask and chapter tasks capture their project root and book identity. Opening or creating another project is blocked while a task is active. Save requests also carry the originating project, explicit chapter and expected file version.

Bible and draft saves compare versions while holding the book lock, then replace the file atomically. A chapter that advanced, or a file changed by another writer, produces a conflict and preserves the editor buffer. Copy or reconcile your changes, then use **Reload file** to load the saved version. A buffer for a chapter already committed cannot silently become the next chapter's draft.

Each document has a separate buffer. Switching books or settings preserves unsaved edits; a save completion updates the saved baseline without replacing newer typing. Project changes and window close warn about unsaved edits. The Books and Ask components remain mounted during navigation, preserving their current review/confirmation controls. These buffers are in memory: they do not provide recovery after an application or operating-system crash.

## Task recovery after renderer reload

The main process keeps the latest 200 events for the current chapter task and Ask conversation. The renderer subscribes before requesting a snapshot, then reconciles events by sequence number. Pending reviews, edit requests and destructive-tool confirmations can therefore be restored after the renderer is rebuilt. Run completion and Ask answers are also events, so a restored window does not depend on the original IPC call still being alive.

Each pending request has its own identity. Responses to old requests are ignored, including an edit response from a previous review. Use **Pause** at the chapter gate or **Cancel** at an Ask confirmation to release those waits. If there is no window, new waits pause or decline immediately. These snapshots live in the main process; an application restart still uses the chapter run's existing disk-based resume mechanism. They do not recover unsaved renderer buffers after a crash.

## Model requests and quality policy

Capability cache version 2 separates provider, endpoint, model, configured API, actual API and request-affecting provider settings. Entries expire after seven days. Legacy unscoped entries are ignored; running `doctor` rebuilds them. Provider options are hashed in cache keys, rather than saved there verbatim. Explicit capability settings continue to override detected values.

`extraBody.store` is a reserved key: it is ignored with a warning. When the selected API supports the storage parameter, the project `privacy.store` setting determines the value sent. When that capability is disabled, the parameter stays absent; this cannot establish what a compatible server does with omitted parameters.

Every model request is checked after transport mapping and `extraBody` merging, including structured-output retries and prose continuations. The estimate includes instructions, messages, native tool history, tool/JSON schemas, vendor fields, output allowance and `context.reserveTokens`. If neither the route nor agent sets an output cap, `context.defaultOutputTokens` defaults to 4096. Over-budget requests fail locally before transport. Counts remain estimates based on the configured script ratios, not a model-specific tokenizer or a guarantee about the server's context limit.

Ask removes complete older question/answer groups when necessary. A tool call and its results remain together; the current question and its already-executed actions are retained. If the current question alone cannot fit, it fails explicitly instead of silently losing those actions. Starting a new conversation remains available.

Text pipeline steps reject every final result whose finish reason is not `stop`, keeping the partial text in `runs/<n>/incomplete-output.md`. Structured output must both validate and finish normally; syntactically valid but truncated JSON is not accepted. Ask likewise refuses to execute tool calls from an incomplete result.

The following `pipeline` settings apply to chapter commits:

- `requireEvidence: true` (default): every state-change quote must occur in the current chapter, after NFC and whitespace normalization. Settlement retries the observer once with the errors; commit checks the quotes again. This verifies quotation presence, not whether the quote logically proves the claimed fact. Set `false` only for a workflow that intentionally permits unquoted facts.
- `blockingIssues: require-approval` (default): automatic commits stop when blocking issues remain. Assisted/copilot authors can explicitly accept the current draft with those issues visible. `reject` disallows that exception; `allow` explicitly permits automatic commits despite blocking issues.
- `requiredAuditDimensions: []` (default): listed dimension IDs require an audit, and major or blocking findings in them cannot be waived by acceptance or by `blockingIssues: allow`.

Commits record their policy, draft hash, blocking count and whether that exact draft was approved in `run.json` under `qualityDecision`, before the state commit begins. Settings omitted from an existing project receive the defaults above. Existing custom pipelines that intentionally omit audits should leave `requiredAuditDimensions` empty.

## Validation scope

Regression tests use temporary projects, mocked model replies and a mocked Electron IPC boundary. They cover invalid state rejection, concurrent lock takeover, reads during staging, import conflicts/missing drafts, changed drafts during review and after interruption, project-bound Ask writes, version conflicts and typing during an asynchronous save. Renderer navigation is also checked against the local browser preview. These checks do not establish live-provider or packaged Electron behavior.

Previous P1 verification:

- Default Vitest suite: **39 files, 388 tests passed**. The CLI state-command suite now gives its real child processes enough time and closes tracked children before temporary-directory cleanup.
- Core and desktop TypeScript checks, core build, Electron main-process compilation, Vite production build, ESLint, Prettier and `git diff --check`: passed.
- Browser preview: unsaved edits survived settings/document navigation; canceling the project-change confirmation preserved edits; save completed successfully; a hidden Ask confirmation was still available on reopen. Browser warning/error log was empty.
- Commands used the installed tool entry points directly (`node node_modules/vitest/vitest.mjs run`, `node node_modules/typescript/bin/tsc ...`, and the corresponding ESLint/Prettier/Vite entry points). The available pnpm launcher attempted a dependency reinstall; no dependency or lockfile changes were retained.

P2 follow-up verification (2026-11-17):

- Final default Vitest run: **42 files, 411 tests passed**, including 23 added tests for request budgets, cache isolation/expiry, privacy, complete output, evidence, quality policy and event replay. The mocked Electron boundary also verifies pending gate/edit/Ask snapshots and rejection of stale request IDs.
- One preceding run overlapped type/lint/build checks and timed out after 5.27 seconds in the Copilot resume test (default limit: 5 seconds). The final independent default run passed in 23.26 seconds without increasing timeouts; that failure did not recur.
- Core and desktop TypeScript checks, core build, Electron main-process compilation, Vite production build, ESLint, Prettier and `git diff --check`: passed.
- Browser preview: review survived settings navigation; editing returned to review; Ask confirmation survived closing/reopening its panel and canceling released the wait. The final 1240×820 desktop preview had no captured warning/error logs. Main-process snapshot restoration is covered by mocked IPC and replay-race tests, not a packaged Electron reload trial.
- No real-provider calls or packaged Electron acceptance run was performed. The optional long-book incremental retrieval index/performance benchmark from the original review remains a separate follow-up; no measured speedup is claimed.
