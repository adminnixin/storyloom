import { spawn } from "node:child_process";

/** The user's editor: $VISUAL, then $EDITOR, then Notepad on Windows or vi elsewhere. */
export function editorCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env.VISUAL || env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
}

/**
 * Opens `file` in the user's editor and waits until it closes. The editor setting may carry
 * its own arguments (e.g. "code --wait"), so it runs through the shell.
 */
export function openInEditor(file: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(`${editorCommand(env)} "${file}"`, { stdio: "inherit", shell: true, env });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 0));
  });
}
