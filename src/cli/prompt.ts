import { createInterface } from "node:readline/promises";
import { activeI18n, t } from "../i18n/index.ts";

export type Confirm = (question: string) => Promise<boolean>;

/**
 * Asks a yes/no question on the terminal. With --yes the answer is yes without asking;
 * without a terminal the answer is no, so scripts never hang.
 */
export function terminalConfirm(yes: boolean): Confirm {
  return async (question) => {
    if (yes) return true;
    if (!process.stdin.isTTY) return false;
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = (await rl.question(`${question} ${t("cli.confirm.hint")} `)).trim();
      return isYes(answer);
    } finally {
      rl.close();
    }
  };
}

/** True when the answer is one of the UI language's "yes" words. */
export function isYes(answer: string): boolean {
  const locale = activeI18n().locale;
  const given = answer.trim().toLocaleLowerCase(locale);
  return t("cli.confirm.yesWords")
    .split(",")
    .some((word) => word.trim().toLocaleLowerCase(locale) === given && given !== "");
}

/**
 * Reads a secret (an API key). From a pipe it reads all of stdin; on a terminal it asks
 * without echoing the key (each character shows as "*"). Resolves with "" when cancelled.
 */
export async function readSecret(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let text = "";
    for await (const chunk of stdin) text += String(chunk);
    return text.trim();
  }
  process.stderr.write(`${question} `);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let value = "";
    const done = (result: string) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
      resolve(result.trim());
    };
    const onData = (data: string) => {
      for (const char of data) {
        if (char === "\r" || char === "\n") return done(value);
        if (char === "\u0003" || char === "\u001b") return done("");
        if (char === "\u007f" || char === "\b") {
          if (value.length > 0) {
            value = [...value].slice(0, -1).join("");
            process.stderr.write("\b \b");
          }
          continue;
        }
        if (char >= " ") {
          value += char;
          process.stderr.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

/** True when a question can be asked at all (a terminal, or --yes). */
export function canConfirm(yes: boolean): boolean {
  return yes || process.stdin.isTTY === true;
}
