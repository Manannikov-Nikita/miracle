# Miracle Desktop

[Скачать приложения и контрольные суммы](https://github.com/Manannikov-Nikita/miracle/releases/latest) · [Обновить установленную версию](#обновление-desktop) · [Работать в браузере](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/local-installation.md)

## macOS на Apple Silicon

Нужна macOS 13.5 или новее. Приложение включает Node.js, веб-интерфейс и сервер с DuckDB. Отдельно устанавливать CLI не нужно.

### Сборка через Homebrew

Начиная с выпуска 0.30.1 формула собирает Desktop и CLI из одних исходников. Установите актуальные для вашей macOS Command Line Tools или Xcode. Если Homebrew сообщает об устаревших Command Line Tools при установленном Xcode, обновите также отдельный пакет инструментов Apple.

```sh
brew install --formula Manannikov-Nikita/tap/miracle
miracle --version
miracle-desktop
```

Для сборки нужны интернет и несколько гигабайт свободного места. Homebrew проверяет SHA-256 исходников, Rust и Node.js. Инструменты сборки устанавливаются во временную папку. Пакеты npm и Cargo зафиксированы в lock-файлах. Повторная сборка при обновлении тоже занимает время.

Формула хранит локально подписанную `Miracle.app` в каталоге Homebrew. Запустите `miracle-desktop` для выбора проекта или `miracle-desktop .` для текущей папки. Для проекта с пробелами используйте кавычки, например `miracle-desktop "Мои отчёты"`. Чтобы найти приложение в Finder, выполните

```sh
open -R "$(brew --prefix Manannikov-Nikita/tap/miracle)/libexec/Miracle.app"
```

`miracle list` показывает запущенные проекты, а `miracle open` открывает проект в браузере. Если команда `miracle` показывает прежнюю версию, проверьте `type -a miracle`. Отдельно установленный CLI может стоять в `PATH` раньше Homebrew. Перед сменой установки [закройте проекты предыдущей версии](#обновление-desktop).

### Готовое приложение

**Homebrew Cask.** По умолчанию Homebrew устанавливает готовое приложение в `/Applications`. Этот способ не добавляет команду `miracle` в `PATH`. Если переходите с ручной установки, сначала [остановите проекты и сохраните копии](#обновление-desktop). Переместите прежнюю `Miracle.app` из `/Applications` или `~/Applications` в отдельную папку, чтобы не запускать старую версию по ошибке.

```sh
brew install --cask Manannikov-Nikita/tap/miracle
```

**Ручная установка.** Выполните эту команду в Терминале, чтобы установить приложение в `~/Applications/Miracle.app`.

```sh
curl -fsSL https://github.com/Manannikov-Nikita/miracle/releases/latest/download/install-macos.sh | sh
```

Установщик проверяет SHA-256 архива, подпись и версию приложения. Если путь занят, установка останавливается и прежняя копия сохраняется. Можно также распаковать архив `Miracle-X.Y.Z-macos-arm64.zip` нужной версии в отдельную папку.

**Первый запуск.** Откройте `Miracle.app` и выберите папку проекта. Приложение подписано локально и не проходило нотариальное заверение Apple. Если macOS не может проверить разработчика, следуйте [инструкции Apple](https://support.apple.com/ru-ru/102445) только при доверии к источнику. При предупреждении о повреждении или вредоносном ПО остановитесь. Проект также можно открыть в браузере через [CLI](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/local-installation.md#macos-и-linux).

## Windows x64 с WSL 2

Установите [WSL 2](https://learn.microsoft.com/windows/wsl/install) с дистрибутивом Linux и [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/), если его ещё нет. Графическая среда Linux не нужна.

**Scoop.** Понадобятся [Scoop](https://scoop.sh/) и Git. В PowerShell один раз подключите [репозиторий стабильных выпусков](https://github.com/Manannikov-Nikita/homebrew-tap), затем установите приложение и посмотрите его версию.

```powershell
scoop bucket add miracle https://github.com/Manannikov-Nikita/homebrew-tap.git
scoop install miracle
scoop list miracle
```

**Сервер в WSL 2.** Scoop устанавливает только приложение Windows. Версию рабочей области определяет CLI в выбранном дистрибутиве WSL. Выполняйте следующие команды в его терминале. Вместо `0.30.0` подставьте версию из `scoop list miracle` или имени скачанного архива, например `Miracle-0.30.0-windows-x64.zip`.

Если CLI ещё не установлен, скачайте установщик из того же выпуска.

```sh
curl -fsSL https://github.com/Manannikov-Nikita/miracle/releases/download/v0.30.0/install.sh | sh
```

Проверьте версию сервера.

```sh
~/.local/bin/miracle --version
```

Если версия CLI новее, [обновите приложение через Scoop](#обновление-desktop) или скачайте ZIP для Windows той же версии, что и CLI. Если версия CLI ниже, сначала [остановите проекты и сделайте резервные копии](#обновление-desktop), затем выполните команды.

```sh
~/.local/bin/miracle update --to 0.30.0
~/.local/bin/miracle --version
```

Когда версии совпадут, откройте Miracle и выберите папку проекта.

- **Scoop.** Используйте ярлык **Miracle** в меню «Пуск» или команду `miracle-desktop` в PowerShell.
- **ZIP.** Распакуйте в Windows весь ZIP в отдельную папку. Если в нём есть `WebView2Loader.dll`, оставьте её рядом с `Miracle.exe`. Запустите `Miracle.exe`.

Для папки на диске Windows используется дистрибутив по умолчанию. Путь преобразуется через `wslpath`. Можно выбрать папку Linux через `\\wsl.localhost\Ubuntu\home\user\project` или `\\wsl$\Ubuntu\home\user\project`. В таком случае Miracle запустит CLI в указанном дистрибутиве. Терминал, SSH, агенты и сервер работают в Linux. Окно подключается через [localhost](https://learn.microsoft.com/windows/wsl/networking#accessing-linux-networking-apps-from-windows-localhost).

## Обновление Desktop

Сохраните изменения, завершите запросы и задачи агентов, затем закройте приложение. Сервер проекта может продолжать работу даже после закрытия окна. Проверьте [список серверов](#работа-с-папками), остановите их и [сделайте резервную копию](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/local-installation.md#резервное-копирование-и-восстановление). Скопируйте также обычные файлы проекта и внешний каталог данных, если используете `--data-dir`.

Обновляйте приложение тем же способом, которым его установили.

**Формула Homebrew** пересобирает приложение и CLI вместе. Версией управляет Homebrew. Команды `miracle update` и `miracle rollback` для этой установки недоступны.

```sh
brew update
brew upgrade --formula Manannikov-Nikita/tap/miracle
```

**Homebrew Cask** обновляет готовое приложение вместе со встроенным сервером.

```sh
brew update
brew upgrade --cask Manannikov-Nikita/tap/miracle
```

**Scoop.** В PowerShell обновите список пакетов и приложение, затем посмотрите установленную версию.

```powershell
scoop update
scoop update miracle
scoop list miracle
```

До открытия проекта [обновите CLI в WSL 2](#windows-x64-с-wsl-2) до версии из `scoop list miracle`. Повторите это в каждом дистрибутиве, где работаете с Miracle.

**Ручная установка.**

- **На Mac** переместите прежнюю `Miracle.app` из `~/Applications` в отдельную папку и [установите новую версию](#macos-на-apple-silicon). Установщик остановится, если прежнее приложение осталось на месте. Для отдельно установленного CLI выполните [обновление в терминале](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/local-installation.md#обновление).
- **На Windows** сначала [обновите CLI в WSL 2](#windows-x64-с-wsl-2), затем распакуйте новый архив для Windows в отдельную папку.

Откройте проект в новом приложении и сравните версию в настройках с номером выпуска. Если видна прежняя версия, проверьте, остался ли запущен старый сервер проекта.

### Переход с 0.29.0 на 0.30.0

Схема SQLite осталась на версии 13. Сохраните копию проекта перед обновлением. В предыдущей версии нет рисования, графиков функций и новых настроек графиков. Для возврата к ней используйте копию проекта, сделанную до перехода.

### Переход с 0.28.2 на 0.29.0

Перед первым сообщением нажмите на щит в чате и проверьте [разрешения агента и помощников](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/agent-shell-0.29.0.md). По умолчанию действует **Спрашивать**. В режиме **Авто** обычные действия проверяет сам агент. **Полный доступ** позволяет без подтверждения менять файлы за пределами проекта. На Windows команды выполняются в WSL 2.

Для возврата на 0.28.2 [восстановите копию, сделанную до обновления](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/local-installation.md#резервное-копирование-и-восстановление), в отдельной папке. В прежней версии на доске допускается до 200 блоков. Если вы превысите этот предел в 0.29.0, прежняя версия не откроет изменённую доску. При восстановлении в те же каталоги проекта и данных проверьте сохранённые разрешения чата перед отправкой сообщения.

В новом проекте можно [подключить источник SQL, агента и Jupyter](https://github.com/Manannikov-Nikita/miracle/blob/main/docs/usage.md#первый-запуск-проекта) или нажать **Пропустить и открыть доску**. Встроенный DuckDB доступен сразу.

## Работа с папками

Нажмите **Открыть папку** или **⌘O** на Mac, **Ctrl+O** в Windows. В меню **Файл → Недавние папки** доступны пять последних открытых папок. На Mac также можно перетащить папку на значок приложения. Для прямого запуска из терминала передайте исполняемому файлу `--project-dir` и абсолютный путь к папке.

В окне проекта **⌘T** на Mac или **Ctrl+T** в Windows открывает меню «+». Можно сразу ввести имя файла или действие, например `sql` или `доска`. В пустом поле ← и → переключают действия, ↑ и ↓ выбирают файлы. Enter подтверждает выбор, Esc закрывает меню. На Mac вкладки и кнопки окна находятся в одном ряду. Перетащить окно можно за имя проекта или за свободное место рядом с вкладками.

При повторном открытии Miracle подключается к работающему серверу проекта. Закрытие окна освобождает его интерфейс. Сервер продолжает работать, чтобы выполняющиеся запросы и агенты могли завершиться. Перед закрытием сохраните изменения в редакторах.

Проверить список серверов можно командой `miracle list`. Для остановки конкретного проекта после завершения задач используйте `miracle stop --id ID`. На Windows выполняйте эти команды в нужном дистрибутиве WSL. На Mac при отсутствии отдельного CLI можно вызвать встроенный, указав путь к приложению. Для Homebrew Cask замените `$HOME/Applications` на `/Applications` в примере ниже.

```sh
runtime="$HOME/Applications/Miracle.app/Contents/Resources/runtime"
"$runtime/bin/node" "$runtime/dist/server/server/cli.js" list
```

## Сборка из исходников

Нужны Node.js из поддерживаемой проектом версии, Rust stable и [системные инструменты Tauri](https://v2.tauri.app/start/prerequisites/). Из корня репозитория запустите следующие команды.

- macOS ARM64 — `npm ci`, `npm ci --prefix desktop`, `npm run desktop:build`. Команда собирает клиент и сервер, проверяет архив Node.js по SHA-256, создаёт приложение в `desktop/target/release/bundle/macos/`, ставит локальную подпись и проверяет её. После правок только оболочки можно передать `-- --reuse-runtime`.
- Если проект запущен из предыдущей сборки, укажите другой каталог в `CARGO_TARGET_DIR` перед сборкой и проверкой `npm run desktop:smoke`. Оба шага используют один и тот же путь к приложению.
- Windows x64 — `npm run desktop:build` из терминала Windows с Rust MSVC и Visual Studio Build Tools. Сервер устанавливается отдельно внутри WSL. Пакеты Node для сервера на хосте Windows не требуются.
- Для кросс-сборки Windows x64 — `npm run desktop:build -- --windows-gnu` с установленным Rust target `x86_64-pc-windows-gnu`, совместимым MinGW-w64 и утилитой ditto на Mac.

Архивы и их контрольные суммы `.zip.sha256` создаются в `.local/desktop/`. Для проверки самой оболочки выполните `cargo test --locked --release --features custom-protocol --manifest-path desktop/Cargo.toml`. После сборки на Mac команда `npm run desktop:smoke` дважды открывает временный проект, проверяет запросы от интерфейса и повторное использование сервера, затем останавливает свой экземпляр. Она показывает задержку до запроса подключений и отдельные замеры RSS. Новые процессы WebKit могут включать процессы других приложений, а RSS разных процессов может учитывать общие страницы памяти несколько раз.

### Сборка в GitHub Actions

Обе задачи используют один коммит, Node.js из `release/node-checksums.json` и стабильный Rust. Перед упаковкой запустите проверки оболочки через `cargo test` с указанными выше флагами.

- На `macos-15` с архитектурой ARM64 установите зависимости через `npm ci` и `npm ci --prefix desktop`. Когда CLI-архив уже прошёл проверки в той же задаче, передайте его в `node scripts/desktop-runtime.mjs --from-release <путь-к-архиву>`, затем выполните `npm run desktop:build -- --reuse-runtime`. Для сборки с нуля достаточно `npm run desktop:build` после установки зависимостей. Проверьте запуск через `npm run desktop:smoke`.
- На `windows-latest` с архитектурой x64 используйте Rust MSVC и `npm run desktop:build`. Для проверки архива распакуйте его и проверьте наличие `Miracle.exe`. Проверка запуска рабочего пространства требует отдельной среды с WSL 2 и WebView2.
- Сохраните из `.local/desktop/` ZIP текущей версии и одноимённый файл `.zip.sha256`. Для `actions/upload-artifact` при загрузке из скрытого каталога укажите `include-hidden-files: true` и ограничьте путь двумя файлами нужной платформы. Перед публикацией сверьте контрольные суммы в каталоге с архивами.
