/**
 * The share of the chapter spoken in dialogue: text between quote marks, plus paragraphs that
 * open with a dialogue dash (Spanish, Russian, …). The marks are configurable per project.
 */
import type { AuditIssue } from "../agents/schemas.ts";
import { t } from "../i18n/index.ts";
import type { CheckSettings } from "./settings.ts";
import { paragraphs, segmenter } from "./text.ts";

const VISIBLE = /[^\s\p{Cc}\p{Cf}]/u;

export function dialogueShare(
  text: string,
  language: string,
  marks: Pick<CheckSettings["dialogue"], "quotes" | "dashes">,
): number {
  const closers = new Map<string, string>();
  for (const pair of marks.quotes) {
    const [open, close] = [...pair];
    if (open !== undefined && close !== undefined && !closers.has(open)) closers.set(open, close);
  }
  let total = 0;
  let spoken = 0;
  for (const paragraph of paragraphs(text)) {
    const dashed = marks.dashes.some((dash) => paragraph.text.startsWith(dash));
    // Expected closing marks; „…“ and “…” share a mark, so the open quote decides.
    const stack: string[] = [];
    for (const { segment } of segmenter(language, "grapheme").segment(paragraph.text)) {
      if (stack.length > 0 && segment === stack.at(-1)) {
        stack.pop();
        continue;
      }
      const close = closers.get(segment);
      if (close !== undefined) {
        stack.push(close);
        continue;
      }
      if (!VISIBLE.test(segment)) continue;
      total++;
      if (dashed || stack.length > 0) spoken++;
    }
  }
  return total === 0 ? 0 : spoken / total;
}

export function checkDialogue(
  text: string,
  language: string,
  settings: CheckSettings["dialogue"],
): AuditIssue[] {
  if (!settings.enabled || (settings.min === null && settings.max === null)) return [];
  const share = dialogueShare(text, language, settings);
  const percent = (value: number) => Math.round(value * 100);
  const issue = (key: string, bound: number): AuditIssue => ({
    dimension: "dialogue",
    severity: settings.severity,
    evidence: `${percent(share)}%`,
    location: null,
    suggestion: t(key, { share: percent(share), bound: percent(bound) }),
  });
  if (settings.min !== null && share < settings.min)
    return [issue("audit.dialogue.low", settings.min)];
  if (settings.max !== null && share > settings.max)
    return [issue("audit.dialogue.high", settings.max)];
  return [];
}
