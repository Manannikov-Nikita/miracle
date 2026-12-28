# Проверка Miracle 0.28.1

[Стабильный выпуск](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.28.1) · [Что изменилось](../.github/release-notes/0.28.1.md) · [Установка и обновление](https://github.com/Manannikov-Nikita/miracle/blob/v0.28.2/docs/local-installation.md#переход-на-0281) · [Проверки 0.28.0](release-validation-0.28.0-public.md)

28 декабря 2026 года. Тег `v0.28.1` указывает на [коммит слияния PR №83](https://github.com/Manannikov-Nikita/miracle/commit/056c68f1242b4def1e1397b5244608869715acfc). Состав файлов совпал с проверенной веткой. Версия схемы SQLite осталась прежней, 13.

## Проверки кандидата

- На macOS ARM64 с Node.js 24.22.2 прошли все 6 335 тестов. Прогон включал JDBC с H2 и подключение к Jupyter по SSH. Отдельно проверены чистая сборка приложения и сайта, список лицензий, установка CLI и обновление с 0.28.0. [Отчёт по инструментам MCP](mcp-validation-0.28.1.md) описывает работу агента с досками и презентациями.
- На коммите выпуска прошли [сборка приложения и сайта](https://github.com/Manannikov-Nikita/miracle/actions/runs/52307289776), [CodeQL](https://github.com/Manannikov-Nikita/miracle/actions/runs/52307290717) и все шесть заданий [Release checks](https://github.com/Manannikov-Nikita/miracle/actions/runs/52307324429). На macOS прошли 6 333 теста Vitest, пропущено 2. На Linux ARM64 и x64 прошли по 6 331 тесту, пропущено по 3. На macOS и Windows прошли по 7 тестов Rust.
- Прошли 11 групп интеграционных проверок SQLite, ClickHouse и Trino, а также 6 проверок ClickHouse с TLS. Стенд подтвердил 120 строк в ClickHouse, 15 000 заказов в Trino и 4 800 сделок в SQLite через Jupyter.
- [Публикация](https://github.com/Manannikov-Nikita/miracle/actions/runs/52309740132) использовала все шесть артефактов Release checks с того же коммита.

## Проверки после публикации

GitHub пометил 0.28.1 как последний стабильный выпуск. Все 13 файлов загружены без авторизации. Размеры и SHA-256 совпали с метаданными GitHub. Проверены контрольные суммы архивов и установщика macOS, целостность обоих ZIP и совпадение установщиков с шаблонами и загрузками по ссылкам `latest`.

После [развёртывания сайта](https://github.com/Manannikov-Nikita/miracle/actions/runs/52310000870) все 36 файлов сборки совпали с локальной копией и артефактом CI. Обе скачанные доски совпали с [примерами в репозитории](../examples/boards). В браузере проверены раскрытие и сворачивание записи [«Что нового»](https://manannikov-nikita.github.io/miracle/#changelog), инструкция для профилей Claude и переход к [настройкам SSH и Jupyter](https://manannikov-nikita.github.io/miracle/#changelog-0.28.1-6).

| Среда | Что проверено |
| --- | --- |
| macOS ARM64, Debian 12 ARM64 и x64 | Чистая установка CLI из GitHub без системного Node.js, несколько проектов, DuckDB, резервное копирование и восстановление. При переходе с 0.28.0 через публичный GitHub проверены `miracle update --check`, обычное обновление в папке проекта и `miracle update --to 0.28.1` с отдельным каталогом данных. |
| macOS ARM64 | Установка Desktop из опубликованного ZIP во временную папку, проверка локальной подписи и версий приложения и встроенного CLI. Два запуска полной копии приложения с тестовым проектом использовали один сервер. |
| Windows x64 | Сборка Desktop и тесты Rust на GitHub Actions, целостность опубликованного ZIP. |

Linux проверен на нативных раннерах GitHub Actions. Публичные архивы дополнительно проверены в изолированных контейнерах Debian, x64 под эмуляцией. Проверка обновления охватывает сохранность данных, истории и профиля Codex, а также отказ от установки при недоступности архива или неверной контрольной сумме. Для сохранённых профилей Claude требуется [подтверждение после обновления](https://github.com/Manannikov-Nikita/miracle/blob/v0.28.2/docs/local-installation.md#переход-на-0281).

Приложение для Mac подписано локально без нотариального заверения Apple. Работу интерфейса Windows с WSL 2 и корпоративный вход Trino SSO вручную не проверяли.
