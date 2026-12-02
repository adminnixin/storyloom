import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Root of the installed Storyloom package, which holds `defaults/` and `locales/`.
 * This file sits two levels deep in both `src/` and `dist/`, so the same URL works for both.
 */
export const packageRoot: string = fileURLToPath(new URL("../../", import.meta.url));

export const packageDefaultsDir: string = path.join(packageRoot, "defaults");
export const packageLocalesDir: string = path.join(packageRoot, "locales");

/** The file that marks a folder as a Storyloom project. */
export const CONFIG_FILE_NAME = "storyloom.config.yaml";
