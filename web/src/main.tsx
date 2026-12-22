import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./app";
import { ThemeProvider } from "./components/theme-provider";
import { ToastProvider } from "./components/ui/toast";
import "./styles.css";

const modifierKeys = new Set(["Shift", "Control", "Alt", "Meta"]);

function setupInputModality() {
  const root = document.documentElement;
  const setModality = (modality: "pointer" | "keyboard") => {
    if (root.dataset.inputModality !== modality) {
      root.dataset.inputModality = modality;
    }
  };
  setModality("pointer");
  window.addEventListener("pointerdown", () => setModality("pointer"), true);
  window.addEventListener("keydown", (event) => {
    if (!modifierKeys.has(event.key)) setModality("keyboard");
  }, true);
}

setupInputModality();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </ThemeProvider>
    </BrowserRouter>
  </StrictMode>
);
