// `pnpm test` must never reach the network. Live checks belong in `pnpm test:live`.
globalThis.fetch = () => Promise.reject(new Error("Network access is disabled in unit tests."));
