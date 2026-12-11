import { createRoot } from "react-dom/client";
import { initializeAppearance } from "./appearance";
import App from "./App";
import "@fontsource-variable/roboto-condensed/wght.css";
import "@fontsource-variable/roboto-condensed/wght-italic.css";
import "@fontsource/pt-sans/400.css";
import "@fontsource/pt-sans/400-italic.css";
import "@fontsource/pt-sans/700.css";
import "@fontsource/pt-sans/700-italic.css";
import "@fontsource/jetbrains-mono/400.css";
import "./styles.css";
import "./appearance.css";

const stopAppearance = initializeAppearance();
if (import.meta.hot) import.meta.hot.dispose(stopAppearance);
createRoot(document.getElementById("root")!).render(<App />);
