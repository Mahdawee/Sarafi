import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { LicenseGate } from "./components/LicenseGate";
import { initI18n } from "./i18n/runtime";
import { applyPrefs, bindZoomGestures } from "./lib/prefs";
import "./styles/app.css";
import "./styles/theme.css";
import "./styles/mobile.css";
import "./styles/refine.css";

initI18n();
applyPrefs();
bindZoomGestures();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LicenseGate>
      <App />
    </LicenseGate>
  </React.StrictMode>
);

// نصب PWA و کارکرد آفلاین در نسخهٔ وب (در Tauri لازم نیست)
if ("serviceWorker" in navigator && import.meta.env.PROD && !("__TAURI_INTERNALS__" in window)) {
  window.addEventListener("load", () => {
    const base = import.meta.env.BASE_URL;
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch((e) => console.warn("SW registration failed", e));
  });
}
