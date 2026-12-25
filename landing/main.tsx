import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  DownloadSimple,
  Terminal,
} from "@phosphor-icons/react";
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/cyrillic-400.css";
import "../src/client/styles.css";
import "../src/client/agents/agents.css";
import { Brand } from "../src/client/components/UI";
import { Showcase } from "./Showcase";
import { Changelog, currentRelease, releaseTopic } from "./changelog";
import "./site.css";

const BoardExamples = lazy(() => import("./BoardExamples"));
const Features = lazy(() => import("./Features"));
const repo = "https://github.com/Manannikov-Nikita/miracle";
const docs = repo + "/blob/main/docs/";
const command =
  "curl -fsSL " + repo + "/releases/latest/download/install.sh | sh";

function Logo() {
  return (
    <a className="logo" href="#top" aria-label="Miracle">
      <Brand />
    </a>
  );
}

function Github() {
  return (
    <a className="github" href={repo}>
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 .7a11.55 11.55 0 0 0-3.65 22.51c.58.1.79-.25.79-.56v-2.16c-3.22.7-3.9-1.37-3.9-1.37-.52-1.34-1.28-1.7-1.28-1.7-1.05-.71.08-.7.08-.7 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.71 1.27 3.38.98.1-.75.41-1.26.74-1.55-2.57-.29-5.27-1.28-5.27-5.71 0-1.26.45-2.3 1.19-3.1-.12-.3-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18a11.2 11.2 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.06.74.8 1.19 1.84 1.19 3.1 0 4.44-2.71 5.41-5.29 5.7.42.37.78 1.07.78 2.16v3.15c0 .31.21.67.8.56A11.55 11.55 0 0 0 12 .7Z" />
      </svg>
      GitHub
    </a>
  );
}

function InstallCommand() {
  const code = useRef<HTMLElement>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 3000);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus("Скопировано");
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code.current!);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      setStatus("Нажмите ⌘C или Ctrl+C");
    }
  }
  return (
    <div className="command">
      <Terminal size={20} />
      <code ref={code}>{command}</code>
      <button
        onClick={copy}
        className="control"
        aria-label="Скопировать команду"
      >
        {status === "Скопировано" ? <Check /> : <Copy />}
      </button>
      <span role="status">{status}</span>
    </div>
  );
}

function Install() {
  return (
    <section className="install wrap" id="install">
      <h2>Установить Miracle</h2>
      <p>
        Откройте терминал на macOS с Apple Silicon, Linux или Windows с WSL 2.
      </p>
      <InstallCommand />
      <p>
        Затем выполните <code>miracle start</code> в папке проекта.
      </p>
      <a href={docs + "local-installation.md"}>
        Инструкция по установке <ArrowUpRight />
      </a>
    </section>
  );
}

function Site() {
  return (
    <>
      <header className="topline">
        <div className="wrap">
          <Logo />
          <nav aria-label="Навигация по сайту">
            <a href="#tour">Инструменты</a>
            <a href="#agents">Агенты</a>
            <a href="#examples">Примеры</a>
            <a href="#features">Возможности</a>
            <a href="#changelog">Что нового</a>
            <a href={docs + "usage.md"}>
              Документация <ArrowUpRight />
            </a>
          </nav>
          <Github />
          <a className="cta" href="#install">
            <DownloadSimple />
            Установить
          </a>
        </div>
      </header>
      <main id="top">
        <header className="intro wrap">
          <a className="release" href="#changelog">
            <span>{currentRelease}</span>
            {releaseTopic} <ArrowRight />
          </a>
          <h1>Аналитика с ИИ-агентами</h1>
          <p>
            От SQL-запроса до готовой презентации. Исследуйте данные
            <br /> вместе с Codex и Claude Code в одном рабочем окне.
          </p>
          <InstallCommand />
          <a className="quick-start" href="#install">
            Установка на macOS, Linux и Windows с WSL 2 <ArrowRight />
          </a>
        </header>
        <div className="wrap showcase">
          <Showcase />
        </div>
        <section className="agents-block" id="agents">
          <div className="wrap">
            <h2>От вопроса до отчёта с агентом</h2>
            <p>
              Попросите агента найти район с самой высокой долей двушек. Он
              выполнит SQL, проверит расчёты в Jupyter и перенесёт вывод с доски
              на слайд.
            </p>
            <Showcase pipeline />
            <a href={docs + "usage.md#локальные-агенты"}>
              Как подключить Codex или Claude Code <ArrowUpRight />
            </a>
          </div>
        </section>
        <Suspense fallback={<><div id="examples" /><div id="features" /></>}>
          <BoardExamples />
          <Features />
        </Suspense>
        <Changelog />
        <Install />
      </main>
      <footer className="foot">
        <div className="wrap">
          <Logo />
          <span>Apache-2.0</span>
          <a href={docs + "usage.md"}>Документация</a>
          <a href={repo + "/releases"}>Релизы</a>
          <Github />
        </div>
      </footer>
    </>
  );
}

const root = createRoot(document.getElementById("landing")!);
root.render(<Site />);
import.meta.hot?.dispose(() => root.unmount());
