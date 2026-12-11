# Проверка Miracle 0.21.0

Стабильный выпуск опубликован 11 декабря 2026 года в 00:06 МСК. Тег `v0.21.0` указывает на коммит `5be21da553164a42faabd6a1e59f397acb395f37`. [Релиз](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.21.0) · [Проверки кандидата](release-validation-0.21.0-candidate.md) · [Проверки 0.20.0](release-validation-0.20.0-public.md).

## Сборка

На Node.js 24.22.2 локально прошли 4 330 тестов в 307 файлах. Опциональный тест удалённого Jupyter с SSH и Pandas прошёл в отдельном прогоне. В GitHub Actions на macOS ARM64, Linux ARM64 и Linux x64 прошли тесты, сборка архива, установка, резервное копирование, восстановление и обновление с публичной 0.20.0. Для тега workflow взял все три архива из успешного запуска на том же коммите `main`. [Релизный PR #52](https://github.com/Manannikov-Nikita/miracle/pull/52) · [Проверки PR](https://github.com/Manannikov-Nikita/miracle/actions/runs/48641315401) · [Нативные сборки](https://github.com/Manannikov-Nikita/miracle/actions/runs/48644478415) · [Публикация](https://github.com/Manannikov-Nikita/miracle/actions/runs/48647548734).

## Публичные файлы

Все семь файлов скачаны без авторизации. Размеры и SHA-256 совпали с метаданными GitHub. Для каждого архива также сверили отдельный файл `.sha256`. Установщики по ссылкам на тег и `latest` побайтно совпали со скриптом, сгенерированным из исходников тега.

| Файл | Размер в байтах | SHA-256 |
| --- | ---: | --- |
| `install.sh` | 3 985 | `6daa7e4524c46976b22f5929ac22a92dcc10582b1fd3965fb66db2ae5215ad04` |
| `miracle-0.21.0-darwin-arm64.tar.gz` | 82 624 652 | `c67f6dbbad898283900ddacda26c9528c622399163139aa479ec4dd8e927fc69` |
| `miracle-0.21.0-linux-arm64.tar.gz` | 94 601 646 | `cbf47133fa80f9bc29de33e933bea4adb9117f876a2d993df0aba29eb6cfe7f2` |
| `miracle-0.21.0-linux-x64.tar.gz` | 96 483 060 | `cc95b60f987eefbdfca61f713dab6e39d862dcbb6aef457cc2c5dee0c7b6fb09` |

## Установка и обновление с GitHub

На macOS ARM64 и Debian 12.15 ARM64 проверили чистую установку через `latest`. Встроенный DuckDB вернул `42` на запрос `SELECT 42`. В отдельном проекте на каждой платформе выполнили `miracle update --check` при работающей 0.20.0, затем обновили приложение командой `miracle update`. После запуска 0.21.0 по прежнему адресу сохранились идентификатор рабочей области, запрос, доска, файлы и ключ шифрования. Схема SQLite осталась 11. Повторный `miracle update --check` подтвердил, что установлена актуальная версия.

На macOS дополнительно сверили сохранённый профиль Jupyter и его зашифрованное значение. В настольном браузере открылась доска `Release smoke board`, на ней отобразилась заметка `Smoke note` из 0.20.0 и статус «Сохранено». На Linux проверили пользовательский каталог данных, запрос к DuckDB до и после обновления и целостность SQLite командой `PRAGMA integrity_check`.
