# Разработка и сборка LibSaver

Здесь собраны технические детали для тех, кто хочет разобраться в проекте, собрать расширение или прислать изменения. Обычная пользовательская документация находится в [README.md](README.md) и [SETTINGS.md](SETTINGS.md).

## Локальный запуск (Chrome / Edge / Chromium)

В проекте нет `package.json` и шага сборки для Chromium — расширение работает напрямую из папки `src/`:

1. Откройте `chrome://extensions` (или `edge://extensions`).
2. Включите «Режим разработчика».
3. Нажмите «Загрузить распакованное расширение» и выберите папку `src/`.
4. После правок кода нажмите «Обновить» на карточке расширения (при изменении content-скриптов обновите также открытую вкладку сайта).

## Структура проекта

- `src/manifest.json` — манифест расширения (права, content-скрипты, ресурсы)
- `src/background.js` — фоновый service worker (обновления, зеркала, запросы картинок, сохранение очереди и файлов)
- `src/rules.json` — правила `declarativeNetRequest` (заголовки `Referer` / `User-Agent` для CDN и загрузок)
- `src/content/` — скрипты, работающие на странице сайта (`site-ui.js` — кнопки, плашка и окно поверх сайта; `SiteMenuRestorer.js` — меню сайтов)
- `src/core/` — основная логика окон и загрузки (`api.js`, `chapter-range.js`, `download.js`, `downloads-view.js`, `page-calls.js`, `page-helpers.js`, `panel.js`, `popup.js`, `quick.js`, `settings.js`, `site-download.js`, `snapshot.js`, `statistics.js`, `theme.js`, `title-loader.js`)
- `src/editors/` — редакторы глав/серий, метаданных и обложек
- `src/engine/` — фоновый движок очереди (`queue.js`, `engine.js`, `anime.js`, `queue-store.js`, `background-firefox.html`)
- `src/formatters/` — сборщики форматов (`base.js`, `cbz.js`, `epub.js`, `fb2.js`, `html.js`, `pdf.js`, `txt.js`)
- `src/html/` и `src/css/` — разметка и стили окон
- `src/utils/` — общие утилиты (автосохранение, хранилище тайтлов, заголовки глав, проверка обновлений и др.)
- `tools/` — скрипты сборки (`build-firefox.cjs`)
- `tests/` — тесты на встроенном `node:test`

## Сборка и подпись под Firefox

Для Firefox расширение собирается отдельно скриптом [build-firefox.cjs](tools/build-firefox.cjs) (нужен только Node.js, сторонние зависимости не требуются):

```bash
node tools/build-firefox.cjs
```

Результат складывается в `dist/firefox/`. В этой сборке подменяется `manifest.json`:
- вместо `service_worker` используется фоновая страница `engine/background-firefox.html`, в которой работают и фон расширения, и движок загрузки;
- убираются разрешения `offscreen` и `system.display`;
- добавляется `browser_specific_settings` с минимальной версией Firefox `140.0` на ПК (и `142.0` на Android) и `data_collection_permissions: { required: ['none'] }`;
- папка `_metadata/` (кэш правил Chrome) при копировании пропускается.

### Проверка без подписи (только на ПК)

Откройте `about:debugging` → «Этот Firefox» → «Загрузить временное дополнение…» → выберите `dist/firefox/manifest.json`. Временное дополнение удаляется после перезапуска браузера.

### Подпись для постоянной установки

Firefox ставит насовсем только подписанные расширения. Ключи (`AMO_JWT_ISSUER` и `AMO_JWT_SECRET`) получаются на addons.mozilla.org → Developer Hub → «API keys».

Подпись в канале `unlisted` (расширение не публикуется в каталоге):

```bash
node tools/build-firefox.cjs
npx web-ext sign --source-dir dist/firefox --channel unlisted --api-key $AMO_JWT_ISSUER --api-secret $AMO_JWT_SECRET
```

Готовый `.xpi` появится в папке `web-ext-artifacts/`. Ключи нигде не сохраняйте и не коммитьте - передавайте их только через переменные окружения.

### Установка подписанного `.xpi`

- **ПК**: `about:addons` → меню дополнений → «Установить дополнение из файла…» → выберите `.xpi`.
- **Android**:
  1. Скачайте `.xpi` на телефон (или перекиньте файлом).
  2. В Firefox для Android включите установку из файла: Настройки → «О Firefox» → пять раз нажмите на логотип (включится меню разработчика), затем Настройки → «Дополнения» → «Установить дополнение из файла». В Firefox Nightly можно вместо этого указать свою коллекцию дополнений («Custom Add-on collection»).
  3. Выберите `.xpi` в загрузках телефона и подтвердите установку.

### Ручная проверка на Android

На тайтле MangaLIB и на тайтле RanobeLIB нужно проверить:
- на странице тайтла появляются кнопки «Скачать» и настроек;
- окно LibSaver открывается на весь экран;
- навигация «список разделов → раздел → назад» работает;
- скачивание 3 глав завершается, готовый файл появляется в загрузках телефона.

> [!NOTE]
> **Статус Android:** ещё не проверено. Результат ручной проверки (что работает, способ установки, версия Firefox) можно дописать сюда после теста.
>
> Если `downloads.download` на Android вернёт ошибку сохранения уже собранного файла, на карточке в разделе «Загрузки» появится запасная кнопка **«Сохранить файл»**, сохраняющая его напрямую через страницу `downloads.html`.

### Заметки по Firefox MV3

- **Доступ к сайтам.** В Firefox (Manifest V3) доступ к сайтам может не выдаваться автоматически при установке. Если на странице тайтла нет кнопок или загрузка не идёт, нужно открыть `about:addons` → LibSaver → «Разрешения» и включить доступ к сайтам.
- **Если фоновая страница засыпает** посреди долгой загрузки (лог в разделе «Загрузки» останавливается), сборку можно перевести на Manifest V2 с постоянной фоновой страницей: в `tools/build-firefox.cjs` функция `firefoxManifest` должна отдавать `manifest_version: 2`, `background: { page, persistent: true }`, `browser_action` вместо `action`, адреса из `host_permissions` в `permissions`, а `web_accessible_resources` - массивом строк. Сейчас сборка использует Manifest V3.

## Тесты

В папке `tests/` лежат автотесты на встроенном модуле `node:test` (сторонние пакеты не нужны):
- `tests/anime.test.cjs`
- `tests/audit-regressions.test.cjs`
- `tests/features.test.cjs`
- `tests/on-site-ui.test.cjs`

Запуск всех тестов из корня репозитория:

```bash
node --test tests/*.test.cjs
```

## Поддерживаемые домены

При добавлении нового домена или зеркала обновлять нужно сразу несколько мест (они должны оставаться синхронными):
- `src/manifest.json` (`content_scripts[].matches` и `web_accessible_resources[].matches`)
- `src/utils/page-call.js` (`getSiteConfig`, `SITE_TAB_PATTERNS`, ссылки сайтов)
- `src/core/page-helpers.js` (`libsaverSiteConfig`)
- `src/rules.json` (правила заголовков `Referer` / `User-Agent` для CDN и загрузок)

## Баг-репорты, PR и документация

- **Баг-репорты:** используйте [шаблон issue](https://github.com/dfy-dpg/LibSaver/issues/new?template=bug_report.yml) — укажите версию расширения, сайт/ссылку на тайтл, выбранный формат и приложите лог (кнопка копирования в «Загрузках» или кнопка «Логи» в «Истории»).
- **Pull request'ы:** держите изменения небольшими и по одной задаче, перед отправкой прогоняйте `node --test tests/*.test.cjs`. Коммиты принято писать кратко на русском.
- **Документация:** если добавляете, меняете или убираете настройки, обновите [SETTINGS.md](SETTINGS.md). [README.md](README.md) остаётся простым и ориентированным на обычного пользователя — без технических подробностей сборки и без лишних эмодзи.
- **Не коммитьте:** ключи подписи, `dist/`, `web-ext-artifacts/` и кэш правил `src/_metadata/`.
