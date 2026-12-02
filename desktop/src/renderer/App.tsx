import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppResult,
  ProjectInfo,
  SettingsChange,
  SettingsView,
  StoryloomApi,
} from "../shared/api";
import { BooksPage } from "./BooksPage";
import { useT } from "./i18n";
import { LanguageMenu } from "./LanguageMenu";
import { ModelMenu } from "./ModelMenu";
import { ModelsPage } from "./ModelsPage";
import { ProvidersPage, type Actions } from "./ProvidersPage";
import { Icon, Toasts, type Toast } from "./ui";

type Page = "books" | "providers" | "models";

export function App({ api, initial }: { api: StoryloomApi; initial: ProjectInfo | null }) {
  const t = useT();
  const [project, setProject] = useState<ProjectInfo | null>(initial);
  const [view, setView] = useState<SettingsView | null>(null);
  const [page, setPage] = useState<Page>("books");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dirty, setDirty] = useState(false);
  const nextId = useRef(1);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  const push = useCallback((kind: Toast["kind"], lines: string[]) => {
    const id = nextId.current++;
    setToasts((all) => [...all.slice(-3), { id, kind, lines }]);
    window.setTimeout(
      () => setToasts((all) => all.filter((x) => x.id !== id)),
      kind === "ok" ? 3000 : 9000,
    );
  }, []);

  const load = useCallback(async () => {
    const result = await api.settings.read();
    if (result.ok) setView(result.value);
    else {
      setView(null);
      push("error", result.error);
    }
  }, [api, push]);

  useEffect(() => {
    if (project) void load();
  }, [project, load]);

  const apply = useCallback(
    async (call: Promise<AppResult<SettingsView>>): Promise<boolean> => {
      const result = await call;
      if (result.ok) {
        setView(result.value);
        return true;
      }
      push("error", result.error);
      return false;
    },
    [push],
  );

  const actions: Actions = {
    api,
    change: (change: SettingsChange) => apply(api.settings.change(change)),
    setKey: (provider, key) => apply(api.settings.setKey(provider, key)),
    error: (lines) => push("error", lines),
    notice: (line) => push("ok", [line]),
  };

  if (!project)
    return (
      <>
        <Welcome api={api} onOpen={setProject} onError={(lines) => push("error", lines)} />
        <Toasts
          toasts={toasts}
          onDismiss={(id) => setToasts((all) => all.filter((x) => x.id !== id))}
        />
      </>
    );

  return (
    <div className="shell">
      <nav className="rail" aria-label={t("app.nav.label")}>
        <div className="logo" aria-hidden="true">
          S
        </div>
        <RailButton
          icon="book"
          label={t("app.nav.books")}
          active={page === "books"}
          onClick={() => setPage("books")}
        />
        <RailButton
          icon="settings"
          label={t("app.nav.settings")}
          active={page !== "books"}
          onClick={() => setPage(page === "books" ? "providers" : page)}
        />
        <span className="grow" />
        <LanguageMenu api={api} variant="rail" onError={(lines) => push("error", lines)} />
      </nav>

      <div className="main">
        <header className="topbar">
          <button
            type="button"
            className="project-button"
            title={project.root}
            onClick={() =>
              void (async () => {
                if (dirty && !window.confirm(t("app.edit.leave"))) return;
                const result = await api.project.open();
                if (result?.ok) setProject(result.value);
                else if (result) push("error", result.error);
              })()
            }
          >
            <Icon name="folder" size={16} />
            <span>{project.name}</span>
          </button>
          <span className="grow" />
          {view ? (
            <QuickSwitcher view={view} actions={actions} onManage={() => setPage("providers")} />
          ) : null}
        </header>

        <div className="books-host" hidden={page !== "books"}>
          <BooksPage
            key={project.root}
            api={api}
            projectRoot={project.root}
            notify={push}
            onDirtyChange={setDirty}
          />
        </div>
        {page !== "books" ? (
          <div className="settings">
            <nav className="settings-nav" aria-label={t("app.nav.settings")}>
              <h1>{t("app.nav.settings")}</h1>
              <button
                type="button"
                className={page === "providers" ? "active" : ""}
                onClick={() => setPage("providers")}
              >
                {t("app.settings.providers")}
              </button>
              <button
                type="button"
                className={page === "models" ? "active" : ""}
                onClick={() => setPage("models")}
              >
                {t("app.settings.models")}
              </button>
              <p className="muted small config-path" title={view?.configFile}>
                {t("app.settings.savedIn")}
                <br />
                <code>storyloom.config.yaml</code>
              </p>
            </nav>
            {view === null ? (
              <p className="muted loading">
                <span className="spinner" /> {t("app.common.loading")}
              </p>
            ) : page === "providers" ? (
              <ProvidersPage view={view} actions={actions} />
            ) : (
              <ModelsPage view={view} actions={actions} onManage={() => setPage("providers")} />
            )}
          </div>
        ) : null}
      </div>
      <Toasts
        toasts={toasts}
        onDismiss={(id) => setToasts((all) => all.filter((x) => x.id !== id))}
      />
    </div>
  );
}

function RailButton({
  icon,
  label,
  active,
  onClick,
}: {
  icon: string;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`rail-button${active ? " active" : ""}`}
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-current={active}
    >
      <Icon name={icon} size={20} />
    </button>
  );
}

/** The top bar's model switcher: one click changes the model for all agents or one route. */
function QuickSwitcher({
  view,
  actions,
  onManage,
}: {
  view: SettingsView;
  actions: Actions;
  onManage: () => void;
}) {
  const t = useT();
  const [target, setTarget] = useState<string>("");
  const route = view.routes.find((r) => r.route === target);
  const value =
    target === ""
      ? view.defaultModel
      : route?.override
        ? { provider: route.provider, model: route.model }
        : null;
  return (
    <ModelMenu
      value={value}
      choices={view.choices}
      label={t("app.switcher.label")}
      placeholder={t("app.models.usesDefault", { model: view.defaultModel.model })}
      header={
        <label className="switcher-target">
          <span className="muted small">{t("app.switcher.for")}</span>
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            aria-label={t("app.switcher.for")}
          >
            <option value="">{t("app.switcher.allAgents")}</option>
            {view.routes.map((r) => (
              <option key={r.route} value={r.route}>
                {r.route}
              </option>
            ))}
          </select>
        </label>
      }
      {...(target !== ""
        ? {
            resetLabel: t("app.models.useDefault", {
              model: `${view.defaultModel.provider}/${view.defaultModel.model}`,
            }),
            onReset: () => void actions.change({ type: "clearRoute", route: target }),
          }
        : {})}
      onPick={(ref) =>
        void actions.change({ type: "useModel", ...ref, route: target === "" ? null : target })
      }
      footer={(close) => (
        <button
          type="button"
          className="link"
          onClick={() => {
            close();
            onManage();
          }}
        >
          {t("app.switcher.manage")}
        </button>
      )}
    />
  );
}

function Welcome({
  api,
  onOpen,
  onError,
}: {
  api: StoryloomApi;
  onOpen: (project: ProjectInfo) => void;
  onError: (lines: string[]) => void;
}) {
  const t = useT();
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    void api.project.recent().then(setRecent);
  }, [api]);
  const handle = (result: AppResult<ProjectInfo> | null) => {
    if (result?.ok) onOpen(result.value);
    else if (result) onError(result.error);
  };
  return (
    <main className="welcome">
      <div className="welcome-corner">
        <LanguageMenu api={api} variant="button" onError={onError} />
      </div>
      <div className="welcome-card">
        <div className="logo big" aria-hidden="true">
          S
        </div>
        <h1>{t("app.welcome.title")}</h1>
        <p className="muted">{t("app.welcome.text")}</p>
        <div className="row center">
          <button
            type="button"
            className="button primary"
            onClick={() => void api.project.open().then(handle)}
          >
            <Icon name="folder" size={16} /> {t("app.welcome.open")}
          </button>
          <button
            type="button"
            className="button"
            onClick={() => void api.project.create().then(handle)}
          >
            <Icon name="plus" size={16} /> {t("app.welcome.create")}
          </button>
        </div>
        {recent.length > 0 ? (
          <div className="recent">
            <h2>{t("app.welcome.recent")}</h2>
            <ul>
              {recent.map((dir) => (
                <li key={dir}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => void api.project.openPath(dir).then(handle)}
                  >
                    {dir}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </main>
  );
}
