# Проверка Miracle 0.16.0

Выпуск опубликован 01.12.2026 в 22:59 МСК. Тег `v0.16.0` указывает на коммит `b7cc69a91fae3b348edac89109c3df4c543c3325`. Предыдущая стабильная версия — 0.15.0. [Скачать 0.16.0](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.16.0) · [Что изменилось](../.github/release-notes/0.16.0.md) · [Проверки 0.15.0](release-validation-0.15.0-public.md).

## Сборка и интеграции

- Локально прошли 3 280 тестов в 245 файлах. CI проверил сборку нативных архивов, установку и обновление с 0.15.0 на macOS ARM64, Linux ARM64 и Linux x64. [PR #25](https://github.com/Manannikov-Nikita/miracle/pull/25) · [Проверки PR](https://github.com/Manannikov-Nikita/miracle/actions/runs/46728021718) · [Проверки main](https://github.com/Manannikov-Nikita/miracle/actions/runs/46731022635) · [Публикация](https://github.com/Manannikov-Nikita/miracle/actions/runs/46731094993).
- Интеграционные тесты выполнили запросы к тестовым серверам ClickHouse и Trino. Отдельно проверено подключение к ClickHouse по TLS. [Проверка коннекторов](https://github.com/Manannikov-Nikita/miracle/actions/runs/46728045014/job/142931414317).

## Установка из публичного выпуска

На macOS ARM64 проверены чистая установка 0.16.0 и сетевое обновление с 0.15.0 через `miracle update`. В двух изолированных проектах после повторного запуска сохранились идентификатор рабочей области, доска и ключ шифрования. Схема SQLite осталась на версии 8. Встроенный DuckDB пересчитал формулу с учётом ручной правки ячейки и вернул итог 41 000.

На работающей 0.15.0 команда `miracle update --check` обнаружила новую версию и сохранила PID сервера. На уже установленной 0.16.0 повторные `miracle update --check` и `miracle update` также сохранили PID.

## Публичные файлы

Без авторизации скачаны все семь файлов. Размеры и SHA-256 совпали с метаданными GitHub. Для каждого архива сумма также совпала с файлом `.sha256`. Установщик по ссылке `latest` побайтно совпал с установщиком тега.

| Файл | Байт | SHA-256 |
| --- | ---: | --- |
| `install.sh` | 3145 | `b92620465aa49c5ef626ccb3e343bb453e0d488fc0853c954f93d147cc64a384` |
| `miracle-0.16.0-darwin-arm64.tar.gz` | 69519703 | `76ba9b6d53f61175dc27df646ce46e82e3fdda03a827591223feeb668ca431ac` |
| `miracle-0.16.0-darwin-arm64.tar.gz.sha256` | 101 | `f01398770d0c2d97937f415a28d3c0f361553e47928a2944cacf4e64d08b417e` |
| `miracle-0.16.0-linux-arm64.tar.gz` | 81509283 | `7702a7539be26414001dd7ec2eca732de5333476fed457f17a2144e34de316ae` |
| `miracle-0.16.0-linux-arm64.tar.gz.sha256` | 100 | `f5ba78d1361276b2a51ecd7ff953b9f4460b1248f46a8c2906fd1f4576b15057` |
| `miracle-0.16.0-linux-x64.tar.gz` | 83385101 | `4a07d09f2952b51bb081814112c72503621dd9ae90bb4840cb0e1a5681e75080` |
| `miracle-0.16.0-linux-x64.tar.gz.sha256` | 98 | `7a4bacf36ab4834dee94e3e188fb124050663ccc0a618325e8bb93e2a7318aa9` |
