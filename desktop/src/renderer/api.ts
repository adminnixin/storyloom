import type { StoryloomApi } from "../shared/api";

declare global {
  interface Window {
    storyloom?: StoryloomApi;
  }
}

/**
 * The real API inside the desktop app. In a plain browser (`pnpm dev:ui`) there is none, so
 * a fake one with sample data is loaded instead, to work on the UI without Electron.
 */
export async function getApi(): Promise<StoryloomApi> {
  if (window.storyloom) return window.storyloom;
  const { createFakeApi } = await import("./fake-api");
  return createFakeApi();
}
