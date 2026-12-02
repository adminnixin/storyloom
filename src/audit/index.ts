/**
 * The code checks that run before the LLM audit. They are cheap and certain, so whatever
 * code can check is checked here. Each check is a pure function of the text.
 */
import type { AuditIssue } from "../agents/schemas.ts";
import type { LengthUnit } from "../i18n/segment.ts";
import { checkDialogue } from "./dialogue.ts";
import { checkLanguage } from "./language.ts";
import { checkCliches, checkOpeners, type Lexicon } from "./lexicon.ts";
import { checkRepetition } from "./repetition.ts";
import type { CheckSettings } from "./settings.ts";

export interface CheckInput {
  text: string;
  language: string;
  unit: LengthUnit;
  lexicon: Lexicon;
  /** Earlier chapters, oldest first. */
  recent: readonly { number: number; text: string }[];
  settings: CheckSettings;
}

export function runTextChecks(input: CheckInput): AuditIssue[] {
  const { language, lexicon, settings } = input;
  const text = input.text.normalize("NFC");
  const wrongLanguage = checkLanguage(text, language, settings.language);
  // A chapter in the wrong language makes the style checks meaningless.
  if (wrongLanguage.some((issue) => issue.location === null)) return wrongLanguage;
  return [
    ...wrongLanguage,
    ...checkCliches(text, language, lexicon.cliches, settings.lexicon),
    ...checkOpeners(text, language, lexicon.openers, settings.openers),
    ...checkRepetition(text, language, input.unit, input.recent, settings.repetition),
    ...checkDialogue(text, language, settings.dialogue),
  ];
}

export { DEFAULT_CHECK_SETTINGS, checkSettingsSchema, type CheckSettings } from "./settings.ts";
export { loadLexicon, type Lexicon } from "./lexicon.ts";
