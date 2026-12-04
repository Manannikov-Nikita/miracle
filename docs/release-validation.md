# Проверка Miracle 0.17.0

Выпуск опубликован 04.12.2026 в 09:41 МСК. Тег `v0.17.0` указывает на `a508efdca526ecced8c2e5ce2d6534d67f0f72d2`. Предыдущая стабильная версия — 0.16.0. [Скачать Miracle 0.17.0](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.17.0) · [Изменения](../.github/release-notes/0.17.0.md) · [Проверки 0.16.0](release-validation-0.16.0-public.md).

## Сборка и обновление

Локально прошли 3 390 тестов в 254 файлах. CI собрал архивы с Node.js 24.22.2 для macOS ARM64, Linux ARM64 и Linux x64 на нативных runners. На каждой платформе проверены чистая установка, табличные вычисления DuckDB, обновление с публичной 0.16.0 и восстановление резервной копии. Интеграции проверены с ClickHouse и Trino, в том числе с TLS для ClickHouse. [Релизный PR](https://github.com/Manannikov-Nikita/miracle/pull/27) · [Платформенные проверки](https://github.com/Manannikov-Nikita/miracle/actions/runs/47280524760) · [Проверка коннекторов](https://github.com/Manannikov-Nikita/miracle/actions/runs/47280550007/job/144864816872) · [Публикация](https://github.com/Manannikov-Nikita/miracle/actions/runs/47281949233).

В настольном @Browser проверены редактирование и показ презентаций, экспорт 60 001 строки в Parquet и запрос к выгрузке с `count(*)`. На тестовом подключении Trino проверена подстановка имени таблицы для текущего каталога. [Подробности проверки интерфейса](release-validation-0.17.0-candidate.md).

## Установка из публичного выпуска

На macOS ARM64 проверены чистая установка по публичной ссылке `latest` и сетевое обновление с 0.16.0 командой `miracle update`. После перезапуска сохранились SQL, доска, настройки агента и чата, зашифрованное подключение и ключ. Версия схемы SQLite осталась 8, расчёт DuckDB вернул 41 000.

На работающей 0.16.0 команда `miracle update --check` обнаружила 0.17.0 и сохранила PID сервера. После обновления сервер запустился на прежнем порту. Повторные `miracle update --check` и `miracle update` с уже установленной 0.17.0 также сохранили PID.

## Публичные файлы

Без авторизации скачаны три архива, три файла контрольных сумм и установщик. Для каждого файла размер и SHA-256 совпали с метаданными GitHub. Для архивов суммы также совпали с опубликованными файлами `.sha256`. Установщик по ссылке `latest` побайтно совпал с установщиком тега.

| Файл | Байт | SHA-256 |
| --- | ---: | --- |
| `install.sh` | 3145 | `2ccb3b29bc7781ad521ec064605562eef2e082ebb437f67b34b02818fc3a8b7c` |
| `miracle-0.17.0-darwin-arm64.tar.gz` | 70872267 | `709376f3e51bb4fff5cceb07ea196db9fc012691c8fa6c204141caa1639fcf72` |
| `miracle-0.17.0-darwin-arm64.tar.gz.sha256` | 101 | `645e141582a92c3ccc31bae7de6e41127327396b8f1b9c1a20f1690c559c966d` |
| `miracle-0.17.0-linux-arm64.tar.gz` | 82841222 | `4b451bf30c80add820641980bff4abc4aea0595a764d53b45b2f9ebf262ce726` |
| `miracle-0.17.0-linux-arm64.tar.gz.sha256` | 100 | `adeaa631f8e211d4b37cc16e67c8a922c1144bc7b3354db3c9935d0ed0edaa05` |
| `miracle-0.17.0-linux-x64.tar.gz` | 84725509 | `745ee6f6882859bfcc4b66e6d2855670d9622f2d8b3f1835c90a63c0cc62fce3` |
| `miracle-0.17.0-linux-x64.tar.gz.sha256` | 98 | `036f8175155f32af43def1c2f4b4ee223c067f1617c034572952deefd0a9f1bc` |


## Зависимости поставки

В production-зависимостях остаются `glob 14.0.3` и `minimatch 11.0.3`. На момент выпуска на эти версии распространялись четыре открытых предупреждения Dependabot, включая одно высокой серьёзности. [Предупреждение для glob](https://github.com/advisories/GHSA-qxr8-q827-836c) · [Предупреждение высокой серьёзности для minimatch](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) · [Список предупреждений проекта](https://github.com/Manannikov-Nikita/miracle/security/dependabot).
