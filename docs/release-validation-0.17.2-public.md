# Проверка Miracle 0.17.2

Выпуск опубликован 4 декабря 2026 года в 14:29 МСК. Тег `v0.17.2` указывает на `b93e0b8005c36a948864ceb06417ce8f276fb234`. Предыдущая стабильная версия — 0.17.1. [Выпуск 0.17.2](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.17.2) · [Коммит выпуска](https://github.com/Manannikov-Nikita/miracle/commit/b93e0b8005c36a948864ceb06417ce8f276fb234) · [Изменения](../.github/release-notes/0.17.2.md) · [Проверки 0.17.1](release-validation-0.17.1-public.md).

## Правки доски через MCP

Проверка воспроизвела ошибку в пакете правок. Агент получает путь к полю, например `operations[1].patch.width`. Ошибочная операция сохраняет предыдущую ревизию доски. Тест через HTTP MCP проверяет, что после исправления поля правка применяется. [Проверка операций](../tests/board-shape-schema.test.ts) · [Проверка через MCP](../tests/agent-mcp-integration.test.ts).

На тестовой доске с 12 заметками и 11 связями подтверждение изменения заголовка занимало 258 байт в 0.17.1 и 88 байт в 0.17.2. Чтение `textStyle` раньше требовало четырёх ответов общим размером 15 695 байт. С параметром `dataFields: ["textStyle"]` хватило одного ответа в 208 байт. Размер измерен в UTF-8 по JSON обработчика MCP. Каталог инструментов вырос с 34 788 до 37 436 байт. [Измерения на одинаковых данных](release-validation-0.17.2-candidate.md).

## Сборка и обновление

Локально прошли 3 434 теста в 259 файлах и интеграционные проверки с ClickHouse, Trino и SQLite. На теге CI собрал архивы с Node.js 24.22.2 для macOS ARM64, Linux ARM64 и Linux x64. На каждой платформе прошли тесты, чистая установка, проверка резервного копирования и восстановления и обновление с публичной версии 0.17.1. [Релизный PR](https://github.com/Manannikov-Nikita/miracle/pull/31) · [Проверки PR](https://github.com/Manannikov-Nikita/miracle/actions/runs/47322450293) · [Проверки коммита выпуска](https://github.com/Manannikov-Nikita/miracle/actions/runs/47323827314) · [Проверки тега и публикация](https://github.com/Manannikov-Nikita/miracle/actions/runs/47323887808).

## Проверка публичной установки

На macOS ARM64 проверены чистая установка по публичной ссылке `latest` и обновление работающей 0.17.1 командой `miracle update`. После обновления сервер открыл проект на прежнем порту. Сохранились доска с заметкой, SQL-запрос, профиль агента, настройки чата, запись о запуске и снимок из 513 строк. Контрольные суммы ключа и зашифрованных данных подключения совпали с исходными. Обе установки использовали Node.js 24.22.2 и схему SQLite 8. Расчёт во встроенном DuckDB вернул 41 000 в каждом проекте.

Команда `miracle update --check` на работающей 0.17.1 сохранила PID сервера. После установки 0.17.2 повторные `miracle update --check` и `miracle update` в обоих проектах также сохранили PID. [Установка и обновление](local-installation.md).

Через HTTP MCP свежей установки проверили изменение заголовка блока. Для ошибочного `patch.title` ответ с кодом `VALIDATION_ERROR` и лента действий указали на `operations[0].patch` и предложили `patch.data.title`. Доска сохранила предыдущую ревизию. После исправления заголовок появился в сохранённой доске, размер ответа составил 107 байт.

## Публичные файлы

Все семь файлов скачаны без авторизации по ссылкам тега и `latest`. Каждый файл в обеих загрузках побайтно совпал. Размеры и SHA-256 совпали с метаданными GitHub. Для трёх архивов дополнительно проверены опубликованные файлы `.sha256`.

| Файл | Байт | SHA-256 |
| --- | ---: | --- |
| [`install.sh`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/install.sh) | 3145 | `6672ba1a2f64ae5afca8adbacaa692817def17a3a1c731dbe3f825708547a501` |
| [`miracle-0.17.2-darwin-arm64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/miracle-0.17.2-darwin-arm64.tar.gz) | 70881737 | `4aceb0e08952dc8e2f2fd92f0180d91a7a8ed74a05c20d75b6c81da0b1aacdd6` |
| [`miracle-0.17.2-darwin-arm64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/miracle-0.17.2-darwin-arm64.tar.gz.sha256) | 101 | `2970dd041e560d0966d3272fd3f30d4ada907949ab55d073984142f6f169dc53` |
| [`miracle-0.17.2-linux-arm64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/miracle-0.17.2-linux-arm64.tar.gz) | 82855092 | `dc9e5c86e899ad36d0db9f421ccaa8a8916f6f4ab19108808f02bd1189838bea` |
| [`miracle-0.17.2-linux-arm64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/miracle-0.17.2-linux-arm64.tar.gz.sha256) | 100 | `126be913ed16ab10dd6267bf57cd5537f353e8d65d26d4e478e33f3e85318d90` |
| [`miracle-0.17.2-linux-x64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/miracle-0.17.2-linux-x64.tar.gz) | 84740075 | `cc459762ba9facb7175aa15a7677a9e3e3bec455faf9fc54debe35b344ff08a4` |
| [`miracle-0.17.2-linux-x64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.2/miracle-0.17.2-linux-x64.tar.gz.sha256) | 98 | `aeaf98660875df59f3c652131bf0c94339c91a7642ca5dd230ea588884027578` |
