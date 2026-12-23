import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { createI18n } from "./i18n/index.ts";
import "./styles.css";

const root = document.getElementById("root");
if (root === null) throw new Error("#root missing from index.html");
const i18n = await createI18n();
createRoot(root).render(
  <StrictMode>
    <App i18n={i18n} />
  </StrictMode>,
);
