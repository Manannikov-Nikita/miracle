# Проверка Miracle 0.17.1

Выпуск опубликован 04.12.2026 в 11:09 МСК. Тег `v0.17.1` указывает на `a8a04023d99d1e8a7d39e10f0019afc2fff5c0e7`. Предыдущая стабильная версия — 0.17.0. [Скачать Miracle 0.17.1](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.17.1) · [Коммит выпуска](https://github.com/Manannikov-Nikita/miracle/commit/a8a04023d99d1e8a7d39e10f0019afc2fff5c0e7) · [Изменения](../.github/release-notes/0.17.1.md) · [Проверки 0.17.0](release-validation-0.17.0-public.md).

## Сборка и обновление

Локально прошли 3 413 тестов в 259 файлах. CI собрал архивы с Node.js 24.22.2 на машинах GitHub Actions для macOS ARM64, Linux ARM64 и Linux x64. На каждой платформе прошли тесты, чистая установка, проверка DuckDB, восстановление резервной копии и обновление с публичной 0.17.0. Отдельно прошли интеграции с ClickHouse и Trino, включая TLS для ClickHouse. [Релизный PR](https://github.com/Manannikov-Nikita/miracle/pull/29) · [Проверки трёх платформ](https://github.com/Manannikov-Nikita/miracle/actions/runs/47292760545) · [Проверка коннекторов](https://github.com/Manannikov-Nikita/miracle/actions/runs/47292763955/job/144904892556) · [Публикация](https://github.com/Manannikov-Nikita/miracle/actions/runs/47294184054).

В первом дополнительном прогоне `main` на macOS тест автономного HTML-экспорта презентации не нашёл ячейку с ожидаемым текстом. Этот же тест прошёл в CI релизного PR, на теге и отдельно со встроенным Node.js 24.22.2. [Прогон на коммите выпуска](https://github.com/Manannikov-Nikita/miracle/actions/runs/47294100526).

## Размер контекста агента

В проверке кандидата обе версии получили одинаковые синтетические данные. В таблице приведён размер промпта или ответа MCP в байтах UTF-8. Расход токенов у провайдеров в этом эксперименте не измерялся. [Условия измерения и остальные сценарии](release-validation-0.17.1-candidate.md).

| Сценарий | 0.17.0, байт | 0.17.1, байт |
| --- | ---: | ---: |
| Продолжение с выбранным SQL-редактором | 69 007 | 380 |
| Превью таблицы из 12 текстовых колонок | 81 425 | 4 969 |
| Статус запуска с длинным SQL и ошибкой | 26 440 | 674 |

## Установка из публичного выпуска

04.12.2026 в 11:14 МСК завершились проверки на macOS ARM64. В одном временном проекте установка по публичной ссылке `releases/latest/download/install.sh` дала 0.17.1. Во втором команда `miracle update --check` обнаружила 0.17.1 на работающей 0.17.0 и сохранила PID. Команда `miracle update` скачала и установила выпуск. После запуска на прежнем порту сохранились доска, SQL, профиль агента, настройки чата, история запуска и снимок из 513 строк. Совпали контрольные суммы ключа и зашифрованных данных подключения. Схема SQLite осталась на версии 8. Оба проекта вернули итог 41 000 при вычислении таблицы во встроенном DuckDB. Повторные `miracle update --check` и `miracle update` на 0.17.1 сохранили PID. [Установка и обновление](local-installation.md).

## Публичные файлы

Публичные API тега и `latest` указали на один выпуск. Все семь файлов скачаны без авторизации. Размер и SHA-256 каждого файла совпали с метаданными GitHub, контрольные суммы трёх архивов также совпали с их файлами `.sha256`. Установщики тега и `latest` побайтно совпали с установщиком, подготовленным из исходников релиза.

| Файл | Байт | SHA-256 |
| --- | ---: | --- |
| [`install.sh`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/install.sh) | 3145 | `71c64dc35f98692d0738bb318c5675cc0455d060e75d53a1766ed1b77ecd9234` |
| [`miracle-0.17.1-darwin-arm64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/miracle-0.17.1-darwin-arm64.tar.gz) | 70880850 | `ca39108ddd22af5e26007a493476ec56df68a1e967af4cbf89cb11d719e517d1` |
| [`miracle-0.17.1-darwin-arm64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/miracle-0.17.1-darwin-arm64.tar.gz.sha256) | 101 | `8e8c1950bc6b4509a7e5b64c541911b42c935a8bac6c2f1f4ee55ab2fda87136` |
| [`miracle-0.17.1-linux-arm64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/miracle-0.17.1-linux-arm64.tar.gz) | 82851238 | `e9d60c3dc4af524241e499b16e098f54f69bed9d5c4755941e9bff776d196fa5` |
| [`miracle-0.17.1-linux-arm64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/miracle-0.17.1-linux-arm64.tar.gz.sha256) | 100 | `fc503ce6609ea924fa4c938a9d9ba650f5ab81f9fce0973377bff2309b708080` |
| [`miracle-0.17.1-linux-x64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/miracle-0.17.1-linux-x64.tar.gz) | 84735767 | `806325cb75f15b071c9a5ff1a3948712f160e8f2697e3b4ec28fe0abc3bd623d` |
| [`miracle-0.17.1-linux-x64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.1/miracle-0.17.1-linux-x64.tar.gz.sha256) | 98 | `81c0316bcd4438efda485acf4c1ad9e50d5a326d5827ac0b55d21867be3ce45b` |

## Зависимости поставки

На момент выпуска Dependabot показывал четыре открытых предупреждения для зависимостей времени выполнения `glob 14.0.3` и `minimatch 11.0.3`, включая одно высокой серьёзности. [Предупреждение для glob](https://github.com/advisories/GHSA-qxr8-q827-836c) · [Предупреждение высокой серьёзности для minimatch](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) · [Предупреждения проекта](https://github.com/Manannikov-Nikita/miracle/security/dependabot).
