import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AppleLogo,
  ArrowRight,
  ArrowUpRight,
  CaretDown,
  Check,
  Copy,
  DownloadSimple,
  LinuxLogo,
  Terminal,
  WindowsLogo,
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
const formula = "brew install --formula Manannikov-Nikita/tap/miracle";
const cli = "curl -fsSL " + repo + "/releases/latest/download/install.sh | sh";
const cask = "brew install --cask Manannikov-Nikita/tap/miracle";
const scoop = [
  "scoop bucket add miracle https://github.com/Manannikov-Nikita/homebrew-tap.git",
  "scoop install miracle",
].join("\n");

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

function InstallCommand({ command }: { command: string }) {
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
      if (!code.current) return;
      const range = document.createRange();
      range.selectNodeContents(code.current);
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
        aria-label={
          command.includes("\n") ? "Скопировать команды" : "Скопировать команду"
        }
      >
        {status === "Скопировано" ? <Check /> : <Copy />}
      </button>
      <span role="status">{status}</span>
    </div>
  );
}

const platforms = [
  {
    name: "macOS",
    icon: AppleLogo,
    command: formula,
    description: "Desktop и CLI для Mac с Apple Silicon",
    next: "Все способы установки",
  },
  {
    name: "Windows",
    icon: WindowsLogo,
    command: scoop,
    description: "Desktop через Scoop в PowerShell",
    next: "Далее установите CLI в WSL 2",
  },
  {
    name: "Linux",
    icon: LinuxLogo,
    command: cli,
    description: "CLI для Linux x64 и ARM64",
    next: "Как запустить Miracle в браузере",
  },
] as const;

type Platform = (typeof platforms)[number];
type PlatformProps = {
  platform: Platform;
  onChange: (platform: Platform) => void;
};

function PlatformSwitch({ platform, onChange }: PlatformProps) {
  return (
    <div
      className="install-platforms"
      role="group"
      aria-label="Операционная система"
    >
      {platforms.map((option) => (
        <button
          key={option.name}
          aria-pressed={option.name === platform.name}
          onClick={() => onChange(option)}
        >
          <option.icon size={18} /> {option.name}
        </button>
      ))}
    </div>
  );
}

function BrowserInstall() {
  return (
    <>
      <p>
        Если вы работаете в браузере, достаточно CLI. Скрипт установит локальный
        сервер и команду <code>miracle</code>.
      </p>
      <InstallCommand command={cli} />
      <p>
        В папке проекта выполните <code>miracle open</code>. Для обновления
        используйте <code>miracle update</code>.
      </p>
    </>
  );
}

function Install(props: PlatformProps) {
  const platform = props.platform.name;
  return (
    <section className="install wrap" id="install">
      <h2>Установить Miracle</h2>
      <PlatformSwitch {...props} />
      <div className="install-guide" key={platform}>
        {platform === "macOS" && (
          <>
            <h3>
              Desktop и CLI через Homebrew <span>Рекомендуем</span>
            </h3>
            <p>
              Для Mac с Apple Silicon и macOS 13.5 или новее. Нужны{" "}
              <a href="https://brew.sh/ru/">Homebrew</a> и актуальные Command
              Line Tools или Xcode. Формула собирает приложение из исходников на
              вашем Mac. Это займёт несколько минут.
            </p>
            <InstallCommand command={formula} />
            <p>
              Запустите <code>miracle-desktop</code>, чтобы выбрать проект, или{" "}
              <code>miracle-desktop .</code>, чтобы открыть текущую папку.
              Команда <code>miracle</code> работает с тем же сервером.
            </p>
            <p>
              Обновление через{" "}
              <code>brew upgrade --formula Manannikov-Nikita/tap/miracle</code>.
            </p>
            <details>
              <summary>
                Готовое приложение через Homebrew Cask <CaretDown />
              </summary>
              <p>
                Быстрее, если хотите пропустить сборку. Cask помещает Miracle в
                «Программы» и не добавляет CLI в терминал. У приложения нет
                нотариального заверения Apple, поэтому при первом запуске macOS
                может попросить подтверждение в настройках.
              </p>
              <InstallCommand command={cask} />
              <p>
                Обновление через{" "}
                <code>brew upgrade --cask Manannikov-Nikita/tap/miracle</code>.
              </p>
            </details>
            <details>
              <summary>
                Только CLI для работы в браузере <CaretDown />
              </summary>
              <BrowserInstall />
            </details>
          </>
        )}
        {platform === "Windows" && (
          <>
            <h3>Desktop через Scoop и CLI в WSL 2</h3>
            <p>
              Для Windows x64 нужны WebView2, Git, Scoop и дистрибутив Linux в
              WSL 2. Установите приложение в PowerShell. Первую команду
              достаточно выполнить один раз.
            </p>
            <InstallCommand command={scoop} />
            <p>
              Затем в терминале WSL установите CLI той же версии, что и
              приложение. Он запускает сервер проекта внутри Linux.
            </p>
            <InstallCommand command={cli} />
            <p>
              Откройте Miracle из меню «Пуск». При обновлении выполните{" "}
              <code>scoop update miracle</code> в PowerShell и{" "}
              <code>miracle update</code> в WSL.
            </p>
          </>
        )}
        {platform === "Linux" && (
          <>
            <h3>CLI для Linux x64 и ARM64</h3>
            <BrowserInstall />
          </>
        )}
      </div>
      <a
        href={
          docs +
          (platform === "Linux"
            ? "local-installation.md"
            : platform === "Windows"
              ? "desktop.md#windows-x64-с-wsl-2"
              : "desktop.md#macos-на-apple-silicon")
        }
      >
        Подробная инструкция для {platform} <ArrowUpRight />
      </a>
    </section>
  );
}

function Site() {
  const [platform, setPlatform] = useState<Platform>(platforms[0]);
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
          <PlatformSwitch platform={platform} onChange={setPlatform} />
          <InstallCommand key={platform.name} command={platform.command} />
          <a className="quick-start" href="#install">
            {platform.description}
            <span>
              {platform.next} <ArrowRight />
            </span>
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
        <Suspense
          fallback={
            <>
              <div id="examples" />
              <div id="features" />
            </>
          }
        >
          <BoardExamples />
          <Features />
        </Suspense>
        <Changelog />
        <Install platform={platform} onChange={setPlatform} />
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
