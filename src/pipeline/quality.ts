import { t } from "../i18n/index.ts";
import type { StepContext } from "./types.ts";

/** Hard audit dimensions cannot be waived; other blocking issues may need explicit approval. */
export function qualityProblems(context: StepContext, approved: boolean): string[] {
  const { run, env } = context;
  const policy = env.config.pipeline;
  const issues = run.audit?.issues ?? [];
  const problems: string[] = [];
  if (policy.requiredAuditDimensions.length > 0 && !run.audit)
    problems.push(t("pipeline.commit.auditRequired"));
  const required = issues.filter(
    (issue) =>
      issue.severity !== "minor" && policy.requiredAuditDimensions.includes(issue.dimension),
  );
  if (required.length > 0)
    problems.push(
      t("pipeline.commit.requiredDimensions", {
        dimensions: [...new Set(required.map((issue) => issue.dimension))].join(", "),
      }),
    );
  if (
    issues.some((issue) => issue.severity === "blocking") &&
    (policy.blockingIssues === "reject" ||
      (policy.blockingIssues === "require-approval" && !approved))
  )
    problems.push(t("pipeline.commit.blocking"));
  return problems;
}
