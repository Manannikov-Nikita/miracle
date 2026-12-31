import { createRoot } from "react-dom/client";
import { initializeAppearance } from "./appearance";
import { initializeFonts } from "./font-preferences";
import { installTooltips } from "./tooltips";
import App from "./App";
import "@fontsource-variable/roboto-condensed/wght.css";
import "@fontsource-variable/roboto-condensed/wght-italic.css";
import "@fontsource/pt-sans/400.css";
import "@fontsource/pt-sans/400-italic.css";
import "@fontsource/pt-sans/700.css";
import "@fontsource/pt-sans/700-italic.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/400-italic.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource/fira-code/400.css";
import "@fontsource/fira-code/700.css";
import "@fontsource/roboto-mono/400.css";
import "@fontsource/roboto-mono/400-italic.css";
import "@fontsource/roboto-mono/700.css";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/inter/wght-italic.css";
import "@fontsource-variable/onest/wght.css";
import "@fontsource-variable/caveat/wght.css";
import "@fontsource/marck-script/400.css";
import "@fontsource/press-start-2p/400.css";
import "@fontsource/rubik-pixels/400.css";
import "./styles.css";
import "./macos-titlebar.css";
import "./appearance.css";
import "./tooltips.css";

// Only the native macOS project window draws into the system title bar.
const project = (window as Window & { __MIRACLE_MACOS_PROJECT__?: string }).__MIRACLE_MACOS_PROJECT__;
if (project) document.documentElement.dataset.miracleMacos = project;

const stopAppearance = initializeAppearance();
const stopFonts = initializeFonts();
const stopTooltips = installTooltips(document);
if (import.meta.hot) import.meta.hot.dispose(() => {
  stopTooltips();
  stopAppearance();
  stopFonts();
});
const root = document.getElementById("root")!;
createRoot(root).render(<App />);
