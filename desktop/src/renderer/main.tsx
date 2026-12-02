import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getApi } from "./api";
import { App } from "./App";
import { I18nProvider } from "./i18n";
import "./styles.css";

const api = await getApi();
const [strings, project] = await Promise.all([api.app.strings(), api.project.current()]);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <I18nProvider strings={strings}>
        <App api={api} initial={project} />
      </I18nProvider>
    </StrictMode>,
  );
