import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createI18n } from "../i18n/index.ts";
import { OversightApp } from "./OversightApp.tsx";
import "../styles.css";

const root = document.getElementById("root");
if (root === null) throw new Error("#root missing from oversight.html");
const i18n = await createI18n();
document.documentElement.lang = i18n.language;
createRoot(root).render(
  <StrictMode>
    <OversightApp i18n={i18n} />
  </StrictMode>,
);
