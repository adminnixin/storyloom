/** Settings › Model providers: a list of providers, and the chosen provider's settings. */
import { useEffect, useMemo, useState } from "react";
import type {
  CheckView,
  ListedModel,
  ProviderView,
  SettingsChange,
  SettingsView,
  StoryloomApi,
} from "../shared/api";
import { useLocale, useT } from "./i18n";
import { Avatar, Icon, Modal, Switch } from "./ui";

export interface Actions {
  api: StoryloomApi;
  /** Applies a change; shows its errors. Resolves true when it worked. */
  change(change: SettingsChange): Promise<boolean>;
  setKey(provider: string, key: string): Promise<boolean>;
  error(lines: string[]): void;
  notice(line: string): void;
}

export function ProvidersPage({ view, actions }: { view: SettingsView; actions: Actions }) {
  const t = useT();
  const locale = useLocale();
  const [selected, setSelected] = useState<string | null>(view.providers[0]?.name ?? null);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (selected === null || !view.providers.some((p) => p.name === selected))
      setSelected(view.providers[0]?.name ?? null);
  }, [view.providers, selected]);

  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale);
    return view.providers.filter((p) =>
      `${p.label} ${p.name}`.toLocaleLowerCase(locale).includes(needle),
    );
  }, [view.providers, query, locale]);
  const provider = view.providers.find((p) => p.name === selected);

  return (
    <div className="providers">
      <aside className="provider-list">
        <label className="search">
          <Icon name="search" size={16} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("app.providers.search")}
            aria-label={t("app.providers.search")}
          />
        </label>
        <ul>
          {shown.map((p) => (
            <li
              key={p.name}
              className={`provider-row${p.name === selected ? " selected" : ""}${p.enabled ? "" : " off"}`}
            >
              <button
                type="button"
                className="provider-row-main"
                aria-current={p.name === selected}
                onClick={() => setSelected(p.name)}
              >
                <Avatar name={p.label} />
                <span className="provider-row-name">{p.label}</span>
                {p.key === "missing" && p.enabled ? (
                  <span className="dot warn" title={t("app.providers.keyMissing")} />
                ) : null}
              </button>
              <Switch
                checked={p.enabled}
                label={t(p.enabled ? "app.providers.turnOff" : "app.providers.turnOn", {
                  name: p.label,
                })}
                onChange={(enabled) =>
                  void actions.change({ type: "enableProvider", name: p.name, enabled })
                }
              />
            </li>
          ))}
        </ul>
        <button type="button" className="button add-provider" onClick={() => setAdding(true)}>
          <Icon name="plus" size={16} /> {t("app.providers.add")}
        </button>
      </aside>

      {provider ? (
        <ProviderDetail key={provider.name} provider={provider} view={view} actions={actions} />
      ) : (
        <section className="provider-detail empty-state">
          <p>{t("app.providers.none")}</p>
        </section>
      )}

      {adding ? (
        <AddProviderModal
          view={view}
          onClose={() => setAdding(false)}
          onAdd={async (preset, name) => {
            if (await actions.change({ type: "addProvider", preset, name })) {
              setAdding(false);
              setSelected(name);
            }
          }}
        />
      ) : null}
    </div>
  );
}

function ProviderDetail({
  provider,
  view,
  actions,
}: {
  provider: ProviderView;
  view: SettingsView;
  actions: Actions;
}) {
  const t = useT();
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [baseURL, setBaseURL] = useState(provider.baseURL);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<CheckView | { error: string[] } | null>(null);
  const [managing, setManaging] = useState(false);
  const [addingModel, setAddingModel] = useState(false);

  useEffect(() => setBaseURL(provider.baseURL), [provider.baseURL]);
  const preset = view.presets.find((p) => p.baseURL === provider.baseURL);
  const endpoint = `${provider.baseURL.replace(/\/+$/u, "")}/${provider.api === "chat" ? "chat/completions" : "responses"}`;

  const saveKey = async () => {
    if (await actions.setKey(provider.name, key)) {
      setKey("");
      actions.notice(t("app.providers.keySaved", { env: provider.apiKeyEnv ?? "" }));
    }
  };
  const runCheck = async () => {
    setChecking(true);
    setCheck(null);
    const result = await actions.api.settings.check(provider.name, null);
    setChecking(false);
    setCheck(result.ok ? result.value : { error: result.error });
  };

  return (
    <section className="provider-detail">
      <header className="detail-head">
        <Avatar name={provider.label} />
        <div>
          <h2>{provider.label}</h2>
          <p className="muted small">{provider.name}</p>
        </div>
        <span className="grow" />
        <Switch
          checked={provider.enabled}
          label={t(provider.enabled ? "app.providers.turnOff" : "app.providers.turnOn", {
            name: provider.label,
          })}
          onChange={(enabled) =>
            void actions.change({ type: "enableProvider", name: provider.name, enabled })
          }
        />
      </header>

      <div className="field">
        <div className="field-label">
          <span>{t("app.providers.apiKey")}</span>
          {preset?.keyURL ? (
            <button
              type="button"
              className="link"
              onClick={() => void actions.api.app.openExternal(preset.keyURL ?? "")}
            >
              {t("app.providers.getKey")} <Icon name="external" size={14} />
            </button>
          ) : null}
        </div>
        {provider.apiKeyEnv === null ? (
          <p className="muted">{t("app.providers.noKeyNeeded")}</p>
        ) : (
          <>
            <div className="row">
              <div className="input-with-button grow">
                <input
                  type={showKey ? "text" : "password"}
                  value={key}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setKey(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && key.trim() !== "" && void saveKey()}
                  placeholder={
                    provider.key === "set"
                      ? t("app.providers.keySetPlaceholder", { env: provider.apiKeyEnv })
                      : t("app.providers.keyPlaceholder")
                  }
                  aria-label={t("app.providers.apiKey")}
                />
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setShowKey(!showKey)}
                  aria-label={t(showKey ? "app.providers.hideKey" : "app.providers.showKey")}
                >
                  <Icon name={showKey ? "eyeOff" : "eye"} size={16} />
                </button>
              </div>
              <button
                type="button"
                className="button primary"
                disabled={key.trim() === ""}
                onClick={() => void saveKey()}
              >
                {t("app.common.save")}
              </button>
            </div>
            <p className="hint">
              {provider.key === "set"
                ? t("app.providers.keyIsSet", { env: provider.apiKeyEnv })
                : t("app.providers.keyNotSet", { env: provider.apiKeyEnv })}
            </p>
          </>
        )}
        <div className="row">
          <button
            type="button"
            className="button"
            disabled={checking}
            onClick={() => void runCheck()}
          >
            {checking ? <span className="spinner" /> : <Icon name="check" size={16} />}
            {t(checking ? "app.providers.checking" : "app.providers.check")}
          </button>
          <CheckResult check={check} />
        </div>
      </div>

      <div className="field">
        <div className="field-label">
          <span>{t("app.providers.baseURL")}</span>
        </div>
        <div className="row">
          <input
            className="grow"
            value={baseURL}
            spellCheck={false}
            onChange={(e) => setBaseURL(e.target.value)}
            onKeyDown={(e) =>
              e.key === "Enter" &&
              baseURL !== provider.baseURL &&
              void actions.change({
                type: "updateProvider",
                name: provider.name,
                fields: { baseURL },
              })
            }
            aria-label={t("app.providers.baseURL")}
          />
          {baseURL !== provider.baseURL ? (
            <>
              <button type="button" className="button" onClick={() => setBaseURL(provider.baseURL)}>
                {t("app.common.cancel")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() =>
                  void actions.change({
                    type: "updateProvider",
                    name: provider.name,
                    fields: { baseURL },
                  })
                }
              >
                {t("app.common.save")}
              </button>
            </>
          ) : null}
        </div>
        <p className="hint">
          {t("app.providers.endpoint", {
            url:
              provider.api === "auto"
                ? `${provider.baseURL.replace(/\/+$/u, "")}/responses → /chat/completions`
                : endpoint,
          })}
        </p>
      </div>

      <div className="field">
        <div className="field-label">
          <span>{t("app.providers.api")}</span>
        </div>
        <div className="segmented" role="radiogroup" aria-label={t("app.providers.api")}>
          {(["auto", "responses", "chat"] as const).map((api) => (
            <button
              key={api}
              type="button"
              role="radio"
              aria-checked={provider.api === api}
              className={provider.api === api ? "active" : ""}
              onClick={() =>
                provider.api !== api &&
                void actions.change({
                  type: "updateProvider",
                  name: provider.name,
                  fields: { api },
                })
              }
            >
              {t(`app.providers.api.${api}`)}
            </button>
          ))}
        </div>
        <p className="hint">{t(`app.providers.apiHint.${provider.api}`)}</p>
      </div>

      <div className="field">
        <div className="field-label">
          <span>{t("app.providers.models", { count: provider.models.length })}</span>
          <span className="grow" />
          <button type="button" className="button small" onClick={() => setManaging(true)}>
            <Icon name="refresh" size={14} /> {t("app.providers.fetch")}
          </button>
          <button type="button" className="button small" onClick={() => setAddingModel(true)}>
            <Icon name="plus" size={14} /> {t("app.providers.addModel")}
          </button>
        </div>
        {provider.models.length === 0 ? (
          <p className="muted empty-models">{t("app.providers.noModels")}</p>
        ) : (
          <ul className="saved-models">
            {provider.models.map((model) => {
              const choice = view.choices.find(
                (c) => c.provider === provider.name && c.model === model.id,
              );
              const isDefault =
                view.defaultModel.provider === provider.name &&
                view.defaultModel.model === model.id;
              return (
                <li key={model.id}>
                  <span className="model-id">{model.label ?? model.id}</span>
                  {model.label ? <span className="muted small">{model.id}</span> : null}
                  {model.contextWindow ? (
                    <span className="muted small">
                      {t("app.providers.window", { tokens: model.contextWindow })}
                    </span>
                  ) : null}
                  <span className="grow" />
                  {(choice?.usedBy ?? []).map((use) => (
                    <span key={use} className="chip">
                      {use === "default" ? t("app.models.defaultChip") : use}
                    </span>
                  ))}
                  <button
                    type="button"
                    className="icon-button"
                    disabled={isDefault || !provider.enabled}
                    title={t("app.providers.useForAll")}
                    aria-label={t("app.providers.useForAll")}
                    onClick={() =>
                      void actions.change({
                        type: "useModel",
                        provider: provider.name,
                        model: model.id,
                        route: null,
                      })
                    }
                  >
                    <Icon name="star" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-button danger"
                    title={t("app.providers.removeModel")}
                    aria-label={t("app.providers.removeModel")}
                    onClick={() =>
                      void actions.change({
                        type: "removeModels",
                        provider: provider.name,
                        ids: [model.id],
                      })
                    }
                  >
                    <Icon name="minus" size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="field danger-zone">
        <button
          type="button"
          className="button danger"
          onClick={() => {
            if (window.confirm(t("cli.provider.remove.confirm", { name: provider.label })))
              void actions.change({ type: "removeProvider", name: provider.name });
          }}
        >
          <Icon name="trash" size={16} /> {t("app.providers.remove")}
        </button>
        {provider.usedBy.length > 0 ? (
          <p className="hint">{t("app.providers.usedBy", { uses: provider.usedBy.join(", ") })}</p>
        ) : null}
      </div>

      {managing ? (
        <ManageModelsModal
          provider={provider}
          actions={actions}
          onClose={() => setManaging(false)}
        />
      ) : null}
      {addingModel ? (
        <AddModelModal
          provider={provider}
          onClose={() => setAddingModel(false)}
          onAdd={async (id) => {
            if (await actions.change({ type: "addModels", provider: provider.name, ids: [id] }))
              setAddingModel(false);
          }}
        />
      ) : null}
    </section>
  );
}

function CheckResult({ check }: { check: CheckView | { error: string[] } | null }) {
  const t = useT();
  if (check === null) return null;
  if ("error" in check)
    return (
      <div className="check-result bad">
        {check.error.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>
    );
  const works = check.results.find((r) => r.name === "text")?.value === true;
  return (
    <div className={`check-result${works ? " good" : " bad"}`}>
      <p>
        {t(works ? "app.providers.checkOk" : "app.providers.checkFailed", {
          model: check.model,
          api: check.api,
        })}
      </p>
      <p className="chips">
        {check.results
          .filter((r) => r.name !== "text" && typeof r.value === "boolean")
          .map((r) => (
            <span key={r.name} className={`chip${r.value === true ? " yes" : " no"}`}>
              {r.value === true ? "✓" : "✗"} {t(`cli.doctor.probe.name.${r.name}`)}
            </span>
          ))}
      </p>
    </div>
  );
}

function AddProviderModal({
  view,
  onClose,
  onAdd,
}: {
  view: SettingsView;
  onClose: () => void;
  onAdd: (preset: string, name: string) => Promise<void>;
}) {
  const t = useT();
  const taken = (name: string) => view.providers.some((p) => p.name === name);
  const freeName = (base: string) => {
    if (!taken(base)) return base;
    let n = 2;
    while (taken(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  };
  const [preset, setPreset] = useState(view.presets[0]?.id ?? "");
  const [name, setName] = useState(freeName(view.presets[0]?.id ?? "provider"));
  const [busy, setBusy] = useState(false);

  return (
    <Modal
      title={t("app.providers.addTitle")}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            {t("app.common.cancel")}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || preset === "" || name.trim() === ""}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onAdd(preset, name.trim());
                setBusy(false);
              })()
            }
          >
            {t("app.providers.addConfirm")}
          </button>
        </>
      }
    >
      <div className="preset-grid" role="radiogroup" aria-label={t("app.providers.presets")}>
        {view.presets.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={preset === p.id}
            className={`preset${preset === p.id ? " selected" : ""}`}
            onClick={() => {
              setPreset(p.id);
              setName(freeName(p.id));
            }}
          >
            <Avatar name={p.label} />
            <span className="preset-text">
              <span className="preset-label">{p.label}</span>
              <span className="muted small">{p.baseURL}</span>
            </span>
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">{t("app.providers.name")}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        <span className="hint">{t("app.providers.nameHint")}</span>
      </label>
    </Modal>
  );
}

function ManageModelsModal({
  provider,
  actions,
  onClose,
}: {
  provider: ProviderView;
  actions: Actions;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [models, setModels] = useState<ListedModel[] | null>(null);
  const [error, setError] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    void actions.api.settings.fetchModels(provider.name).then((result) => {
      if (!live) return;
      if (result.ok) setModels(result.value);
      else setError(result.error);
    });
    return () => {
      live = false;
    };
  }, [actions.api, provider.name]);

  const saved = new Set(provider.models.map((m) => m.id));
  const needle = query.trim().toLocaleLowerCase(locale);
  const shown = (models ?? []).filter((m) => m.id.toLocaleLowerCase(locale).includes(needle));
  const unsaved = shown.filter((m) => !saved.has(m.id)).map((m) => m.id);

  return (
    <Modal
      title={t("app.providers.manageTitle", { name: provider.label })}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="muted small grow">
            {t("app.providers.savedCount", { count: saved.size })}
          </span>
          <button
            type="button"
            className="button"
            disabled={unsaved.length === 0}
            onClick={() =>
              void actions.change({ type: "addModels", provider: provider.name, ids: unsaved })
            }
          >
            {t("app.providers.addAllShown", { count: unsaved.length })}
          </button>
          <button type="button" className="button primary" onClick={onClose}>
            {t("app.common.done")}
          </button>
        </>
      }
    >
      {error ? (
        <div className="check-result bad">
          {error.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
      ) : models === null ? (
        <p className="muted loading">
          <span className="spinner" /> {t("app.providers.fetching")}
        </p>
      ) : (
        <>
          <label className="search">
            <Icon name="search" size={16} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("app.models.search")}
              aria-label={t("app.models.search")}
            />
          </label>
          <p className="muted small">{t("app.providers.offered", { count: models.length })}</p>
          <ul className="fetched-models">
            {shown.map((m) => {
              const isSaved = saved.has(m.id);
              return (
                <li key={m.id} className={isSaved ? "saved" : ""}>
                  <span className="model-id">{m.id}</span>
                  {m.ownedBy ? <span className="muted small">{m.ownedBy}</span> : null}
                  <span className="grow" />
                  <button
                    type="button"
                    className={`icon-button${isSaved ? " danger" : " accent"}`}
                    aria-label={t(
                      isSaved ? "app.providers.removeModel" : "app.providers.saveModel",
                    )}
                    title={t(isSaved ? "app.providers.removeModel" : "app.providers.saveModel")}
                    onClick={() =>
                      void actions.change({
                        type: isSaved ? "removeModels" : "addModels",
                        provider: provider.name,
                        ids: [m.id],
                      })
                    }
                  >
                    <Icon name={isSaved ? "minus" : "plus"} size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Modal>
  );
}

function AddModelModal({
  provider,
  onClose,
  onAdd,
}: {
  provider: ProviderView;
  onClose: () => void;
  onAdd: (id: string) => Promise<void>;
}) {
  const t = useT();
  const [id, setId] = useState("");
  return (
    <Modal
      title={t("app.providers.addModelTitle", { name: provider.label })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            {t("app.common.cancel")}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={id.trim() === ""}
            onClick={() => void onAdd(id.trim())}
          >
            {t("app.providers.addModel")}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">{t("app.providers.modelId")}</span>
        <input
          value={id}
          spellCheck={false}
          onChange={(e) => setId(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && id.trim() !== "" && void onAdd(id.trim())}
          placeholder="qwen3:8b"
        />
        <span className="hint">{t("app.providers.modelIdHint")}</span>
      </label>
    </Modal>
  );
}
