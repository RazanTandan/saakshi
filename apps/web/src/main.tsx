import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { createI18n } from "./i18n/index.ts";
import { EventHub } from "./lib/events.ts";
import "./styles.css";
import "./landing.css";

const root = document.getElementById("root");
if (root === null) throw new Error("#root missing from index.html");
const i18n = await createI18n();
document.documentElement.lang = i18n.language;
createRoot(root).render(
  <StrictMode>
    <App i18n={i18n} events={new EventHub()} />
  </StrictMode>,
);
