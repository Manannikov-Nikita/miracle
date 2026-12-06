# Проверка Miracle 0.17.3

Выпуск опубликован 4 декабря 2026 года в 17:13 МСК. Тег `v0.17.3` указывает на `a696de7b89833169469bf8f4020a8fa454f45b0d`. Предыдущая стабильная версия — 0.17.2. [Выпуск 0.17.3](https://github.com/Manannikov-Nikita/miracle/releases/tag/v0.17.3) · [Изменения](../.github/release-notes/0.17.3.md) · [Проверки 0.17.2](release-validation-0.17.2-public.md).

## Счётчик контекста

На macOS ARM64 сервер и Node.js из публичного архива запустили Codex CLI 0.167.0 и Claude Code 2.1.336 в одноразовом проекте. Оба CLI получили по одному ответу от локального имитатора API. Оба хода завершились, а Miracle сохранил счётчики в SQLite.

| CLI | Что сохранил Miracle |
| --- | --- |
| Codex | 18 064 из 31 129 токенов по отчёту CLI. Локальная оценка базовых инструкций текущей сессии составила 4 367 токенов. |
| Claude Code | Штатная оценка заполненности окна составила 20 444 из 200 000 токенов. Отдельно CLI сообщил 15 100 входных токенов последнего запроса, 3 выходных и резерв автосжатия в 33 000 токенов. |

На чистой установке сценарий с тестовыми CLI дополнительно проверил сохранение обоих снимков после перезапуска сервера. Для Codex в снимок вошли 652 токена последнего обращения при накопительном счётчике в 9 млн. Для Claude сохранились категории занятого и свободного места, резерва и отложенных инструментов.

Цвета и положение панели проверили в полном приложении на кандидате. При размере окна 1440 × 900 карточки Claude и Codex целиком поместились над полем ввода. При 390 × 700 содержимое прокручивалось до последнего счётчика, кнопка закрытия оставалась видимой. [Проверка интерфейса и протоколов CLI](release-validation-0.17.3-candidate.md).

## Сборка и обновление

CI собрал архивы с Node.js 24.22.2 для macOS ARM64, Linux ARM64 и Linux x64. На каждой платформе проверили чистую установку, резервное копирование, восстановление и обновление с публичной версии 0.17.2. На macOS прошли все 3 482 теста. Проверка запуска из нового терминала zsh пропускается на Linux при отсутствии `/bin/zsh`. Отдельно прошли интеграции ClickHouse, Trino, SQLite и TLS для ClickHouse. [Релизный PR](https://github.com/Manannikov-Nikita/miracle/pull/33) · [Проверки PR](https://github.com/Manannikov-Nikita/miracle/actions/runs/47348238616) · [Интеграции](https://github.com/Manannikov-Nikita/miracle/actions/runs/47348661296/job/145094980539) · [Сборка и публикация тега](https://github.com/Manannikov-Nikita/miracle/actions/runs/47349995968).

На macOS ARM64 проверили чистую установку из публичного `latest` и обновление работающей 0.17.2 командой `miracle update`. После обновления проект открылся на прежнем порту. Сохранились доска, SQL-запрос, настройки агента и чата, запись о запуске и снимок из 513 строк. Контрольные суммы ключа и зашифрованных данных подключения совпали с исходными. В обоих проектах сохранилась схема SQLite 8, а расчёт во встроенном DuckDB вернул 41 000.

Пока обновление было доступно, `miracle update --check` сохранил PID сервера. На уже установленной 0.17.3 проверка и повторный `miracle update` также сохранили PID. [Установка и обновление](local-installation.md).

## Публичные файлы

Все семь файлов скачаны без авторизации по ссылкам тега и `latest`. Каждая пара файлов совпала побайтно. Размеры и SHA-256 совпали с метаданными GitHub. Все три архива также прошли проверку по опубликованным файлам `.sha256`. Содержимое `install.sh` совпало с шаблоном тега после подстановки версии и репозитория.

| Файл | Байт | SHA-256 |
| --- | ---: | --- |
| [`install.sh`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/install.sh) | 3145 | `860537d60b0ec5e17e712b7770318741136e1669681ba2a78d4b21815f5eb7f7` |
| [`miracle-0.17.3-darwin-arm64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/miracle-0.17.3-darwin-arm64.tar.gz) | 80352070 | `f781d0f772e0d0edf3ca467532787832c5bea17de6ba75cfaebc00bf7ee98d80` |
| [`miracle-0.17.3-darwin-arm64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/miracle-0.17.3-darwin-arm64.tar.gz.sha256) | 101 | `e006e6a9e4c527cd554464becf409e1c66ba61cd11b64c4e00436f33a37b0b64` |
| [`miracle-0.17.3-linux-arm64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/miracle-0.17.3-linux-arm64.tar.gz) | 92333428 | `ef88b11e31e18be4df5badd4fffad4dca803285dcc60c2fa2c5df66a59f2f7d6` |
| [`miracle-0.17.3-linux-arm64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/miracle-0.17.3-linux-arm64.tar.gz.sha256) | 100 | `30f1ceff3a0bdd0077b54936b84cb792e7e539d6a122f9797fd2060a2bd1e643` |
| [`miracle-0.17.3-linux-x64.tar.gz`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/miracle-0.17.3-linux-x64.tar.gz) | 94218059 | `2b2b13bc847aed74bd0d348ad0a678029fe0c9ecf03aa61fb5c28e22c7a0c371` |
| [`miracle-0.17.3-linux-x64.tar.gz.sha256`](https://github.com/Manannikov-Nikita/miracle/releases/download/v0.17.3/miracle-0.17.3-linux-x64.tar.gz.sha256) | 98 | `d6691c28a4e5eec100c3a70f78d883a2f50dcffc480ca1a1f64d0c85d914e1b0` |
