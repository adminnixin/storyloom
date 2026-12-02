import { activeI18n, t, type MessageVars } from "../i18n/index.ts";

export type IssueSeverity = "error" | "warning";

/** A problem found in a delta or in a whole state, as a UI message key. */
export interface StateIssue {
  severity: IssueSeverity;
  messageKey: string;
  vars: MessageVars;
  /** Index of the delta operation, when the issue comes from a delta. */
  op?: number;
  evidence?: string;
}

export function hasErrors(issues: readonly StateIssue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}

/** Vars that name an entity type or a status are translated too. */
const TRANSLATED_VARS: Readonly<Record<string, string>> = {
  type: "state.type.",
  refType: "state.type.",
  status: "state.status.",
};

/** Renders an issue in the UI language, e.g. "error (operation 3): There is no character …". */
export function formatStateIssue(issue: StateIssue): string {
  const vars: Record<string, string | number> = { ...issue.vars };
  for (const [name, prefix] of Object.entries(TRANSLATED_VARS)) {
    const value = vars[name];
    if (typeof value === "string" && activeI18n().has(`${prefix}${value}`))
      vars[name] = t(`${prefix}${value}`);
  }
  const message = t(issue.messageKey, vars);
  const severity = t(`state.severity.${issue.severity}`);
  return issue.op === undefined
    ? t("state.issue.line", { severity, message })
    : t("state.issue.lineWithOp", { severity, op: issue.op + 1, message });
}
