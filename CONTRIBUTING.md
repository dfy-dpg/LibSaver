# Разработка и сборка LibSaver

Здесь собраны технические детали, которые не нужны обычному пользователю: сборка и подпись под Firefox (ПК и Android), тестирование и список мест, где прописаны домены сайтов.

Обычная пользовательская документация находится в [README.md](README.md) и [SETTINGS.md](SETTINGS.md).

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

В папке `tests/` лежат тесты (Node.js):
- `tests/anime.test.cjs`
- `tests/audit-regressions.test.cjs`
- `tests/features.test.cjs`
- `tests/on-site-ui.test.cjs`

## Поддерживаемые домены

При добавлении нового домена или зеркала обновлять нужно сразу три места (они должны оставаться синхронными):
- `src/manifest.json` (`content_scripts[].matches` и `web_accessible_resources[].matches`)
- `src/utils/page-call.js` (`getSiteConfig`, `SITE_TAB_PATTERNS`, ссылки сайтов)
- `src/core/page-helpers.js` (`libsaverSiteConfig`)
