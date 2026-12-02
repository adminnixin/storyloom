import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * The built window may load only its own files: no remote scripts, no eval. (The dev server
 * needs an inline script for hot reload, so the policy is added to the build only.)
 */
const contentSecurityPolicy: Plugin = {
  name: "storyloom-csp",
  apply: "build",
  transformIndexHtml: (html) =>
    html.replace(
      "<head>",
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" />`,
    ),
};

// The window's UI. Built files are loaded from disk by Electron, so paths stay relative.
export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [react(), contentSecurityPolicy],
  server: { port: 5173, strictPort: true },
  build: { outDir: "../../dist/renderer", emptyOutDir: true, target: "chrome130" },
});
