/** Settings › Agents and models: the default model, and which model each route uses. */
import type { SettingsView } from "../shared/api";
import { useT } from "./i18n";
import { ModelMenu } from "./ModelMenu";
import type { Actions } from "./ProvidersPage";

export function ModelsPage({
  view,
  actions,
  onManage,
}: {
  view: SettingsView;
  actions: Actions;
  onManage: () => void;
}) {
  const t = useT();
  const def = view.defaultModel;
  return (
    <section className="models-page">
      <div className="card">
        <h2>{t("app.models.defaultTitle")}</h2>
        <p className="muted">{t("app.models.defaultHint")}</p>
        <ModelMenu
          value={def}
          choices={view.choices}
          label={t("app.models.defaultTitle")}
          onPick={(ref) => void actions.change({ type: "useModel", ...ref, route: null })}
        />
      </div>

      <div className="card">
        <h2>{t("app.models.routesTitle")}</h2>
        <p className="muted">{t("app.models.routesHint")}</p>
        <table className="routes">
          <thead>
            <tr>
              <th>{t("app.models.route")}</th>
              <th>{t("app.models.agents")}</th>
              <th>{t("app.models.model")}</th>
            </tr>
          </thead>
          <tbody>
            {view.routes.map((route) => (
              <tr key={route.route}>
                <td className="route-name">{route.route}</td>
                <td className="muted small">
                  {route.agents.length > 0 ? route.agents.join(", ") : "—"}
                </td>
                <td>
                  <ModelMenu
                    compact
                    value={route.override ? { provider: route.provider, model: route.model } : null}
                    placeholder={t("app.models.usesDefault", { model: def.model })}
                    choices={view.choices}
                    label={t("app.models.modelFor", { route: route.route })}
                    resetLabel={t("app.models.useDefault", {
                      model: `${def.provider}/${def.model}`,
                    })}
                    onReset={() => void actions.change({ type: "clearRoute", route: route.route })}
                    onPick={(ref) =>
                      void actions.change({ type: "useModel", ...ref, route: route.route })
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          {t("app.models.moreHint")}{" "}
          <button type="button" className="link" onClick={onManage}>
            {t("app.models.manage")}
          </button>
        </p>
      </div>
    </section>
  );
}
