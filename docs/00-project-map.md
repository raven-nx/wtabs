# 00. Карта проекта

## Назначение и как читать

Краткая навигационная карта WTabs для агентов: **где что лежит, как ходит и куда идти с
задачей**. Это не спецификация: при расхождении источник правды — [docs/02](02-architecture.md)–[docs/05](05-ui-spec.md).
Карту обновляют при изменении структуры проекта (см. последний раздел); детали, алгоритмы и
инварианты здесь не дублируются.

## Стек и команды

- WXT + Vue 3 + TypeScript + Vite; IndexedDB через `idb`; порядок — `fractional-indexing`.
- MV3; Chrome/Chromium — основная сборка, Firefox — дополнительная; без сети и бэкенда.
- Node.js 20+.
- Версия: `0.3.0` — источник `package.json`, дублируется в `APP_VERSION` (`src/shared/defaults.ts`).

| Команда | Что делает |
|---|---|
| `npm run dev` | dev-сборка Chromium (`.output/chrome-mv3`) |
| `npm run build` | production Chromium |
| `npm run build:firefox` | production Firefox |
| `npm run zip` | zip-архив сборки |
| `npm run typecheck` | `vue-tsc --noEmit` |
| `npm test` | Vitest (`vitest run`) |

## Слои и зависимости

```
UI (src/ui, entrypoints/app, entrypoints/popup)
        │ RPC (runtime.connect)
        ▼
Service Worker (entrypoints/background.ts → src/service)
        │
        ├─ core (src/core)      — чистые функции и типы, общие для всех слоёв
        ├─ shared               — константы по умолчанию (defaults.ts)
        └─ storage / browser    — IndexedDB (idb) и tabs/tabGroups/windows
```

- **Single writer:** UI не пишет в IndexedDB и не вызывает `tabs.*`/`tabGroups.*` на изменение.
- **Состояние SW** — только в IndexedDB и `browser.storage.local/session`, не в памяти.
- **Мутации** — через `WTabsService.enqueue` (очередь, без параллельных Pull/Apply).
- **Ядро чистое:** `core/*` без `browser`/`chrome`, DOM, Vue, `idb`.
- **Различия браузеров** — только в `src/browser/adapter.ts` и `capabilities`.

## Карта модулей

| Путь | Ответственность |
|---|---|
| `src/core/types.ts` | Модель данных, отчёты, `Snapshot`, список UI-китов (`UI_KITS`, `UiKit`, `isUiKit`) |
| `src/core/ids.ts` | Генерация UUID (`newId`) |
| `src/core/order.ts` | Fractional-ключи, `sortByKey`, `needsRebalance`/`planRebalance` |
| `src/core/fields.ts` | Системные поля, `ViewConfig` по умолчанию, форматирование |
| `src/core/plan.ts` | Плоский порядок, проверка открываемости URL |
| `src/core/reconcile.ts` | Сопоставление записей с live-вкладками и `DiffSummary` |
| `src/core/search.ts` | Поиск записей по всем сессиям (`searchTabsAcrossSessions`): название/URL/группа/сессия, релевантность (M5-03) |
| `src/core/pull.ts` | План Pull (`pullSession`): что создать/обновить и новые `sortKey` |
| `src/core/move.ts` | План перемещения записей (`planMove`) |
| `src/core/duplicate.ts` | План дублирования вкладок и групп (`planDuplicateTabs`, `planDuplicateGroup`) (M5-04) |
| `src/core/transfer.ts` | План переноса/копирования вкладок и групп между сессиями (`planTransfer`) (M5-05) |
| `src/core/dnd.ts` | Валидация drop-зон и преобразование в цели `transferRecords`/`moveTabs` (`isValidDndDrop`, `zoneContainer`, `zoneToTransferTarget`, `zoneToMoveRequest`) (M5-06) |
| `src/core/rebalance.ts` | План перебалансировки `sortKey` по контейнерам сессии (`planSessionRebalance`) |
| `src/core/autosave.ts` | Чистый план автосохранения активной сессии (`planAutoSave` → `AutoSavePlan`): новые/обновлённые/отсутствующие вкладки, пересборка `sortKey` как в Pull, пакет корзины `missingTrashBatch` «Удалены автосохранением», пустые группы остаются, идемпотентность (`changed`); запись в БД и политика — сервис (M5-08) |
| `src/core/selection.ts` | Выделение: клик, диапазон, инверсия, рамка |
| `src/core/import.ts` | Валидация и нормализация импорта (`normalizeExportFile`, лимиты) |
| `src/core/export-format.ts` | Конверт экспорта v2, миграция v1→v2, `formatExportJson` |
| `src/core/trash.ts` | Политика корзины: 30 дней / 50 пакетов, `tombstonesForBatch` |
| `src/storage/db.ts` | Схема IndexedDB `wtabs` v2, миграции, `ensureSchemaVersion` |
| `src/storage/repositories.ts` | CRUD сущностей, настройки и runtime в `storage.local/session` |
| `src/browser/adapter.ts` | `BrowserAdapter`/`ChromiumAdapter`, `capabilities`, события вкладок |
| `src/service/rpc.ts` | Типы RPC-протокола, коды ошибок, read-only методы |
| `src/service/service.ts` | `WTabsService`: очередь, `dispatch`, Pull/Apply, корзина, экспорт/импорт |
| `src/shared/defaults.ts` | Настройки по умолчанию (`DEFAULT_SETTINGS`, включая `autoSave`/`autoSaveMissingPolicy`), `APP_VERSION`, режимы переключения (`SESSION_SWITCH_MODES`, `AUTO_SAVE_MISSING_POLICIES`) |
| `src/ui/rpc-client.ts` | Порт к SW, запросы/таймауты, авто-переподключение, события |
| `src/ui/store.ts` | Единый реактивный стор и экшены (обёртки над RPC) |
| `src/ui/dnd.ts` | Общее состояние drag&drop между панелью и сайдбаром, маршрутизация сброса в RPC (M5-06) |
| `src/ui/derive.ts` | Чистые производные для UI: модель панели, колонки, favicon |
| `src/ui/texts.ts` | Русские тексты интерфейса, подписи и описания UI-китов (`KIT_LABELS`, `KIT_HINTS`), форматтеры сообщений |
| `src/ui/navigation.ts` | URL и открытие страницы приложения |
| `src/ui/export-bytes.ts` | gzip/распаковка экспорта через Web Streams |
| `src/ui/theme.css` | CSS-токены `--wt-*`: темы, киты `flat`/`contrast`, правила оформления дерева и списка групп для `tree`/`cards`/`mixed`/`unified` |
| `src/ui/components/` | Компоненты Vue: `TabPane` (панель, DnD, выделение), `SessionsSidebar`, `TrashDrawer`, `SettingsDrawer`, `TabContextMenu`, `RowActions`, `MoveActions`, `GroupPicker`, `Modal` и диалоги `SwitchDialog`, `ApplyDialog`, `ApplyReportDialog`, `ImportDialog`, `ConfirmDialog` |
| `entrypoints/background.ts` | SW: RPC-порт, рассылка событий, подписка на вкладки |
| `entrypoints/app/` | Страница приложения (`app.html`, `App.vue`, `main.ts`) |
| `entrypoints/popup/` | Попап (`popup.html`, `App.vue`, `main.ts`) |
| `tests/` | Vitest: юнит-тесты ядра и интеграционные тесты сервиса (`fake-indexeddb`, `fake-adapter`, `fake-browser`, `fixtures/`) |

## Хранилища

- **IndexedDB `wtabs` v2:** `sessions`, `groups` (`bySession`, `bySessionSort`), `tabs` (`bySession`, `bySessionSort`), `fields`, `trash`, `tombstones`, `meta`; миграция v1→v2 добавляет составные индексы и чистит `data:`-favicon. Схема — [docs/03 §3.5](03-data-model.md#35-indexeddb).
- **`browser.storage.local`:** ключи `settings` (`LocalSettings`) и `activeSessionId`.
- **`browser.storage.session`:** ключ `runtime` (`managedWindowId`, `bindings`, `groupBindings`, `orphanBindings`). Детали — [docs/03 §3.6](03-data-model.md#36-локальное-состояние).

## Основные потоки

- **RPC:** UI → `rpc-client` → порт SW (`entrypoints/background.ts` → `WTabsService.handle`). Read-only `getSnapshot`/`getTrash`/`getSessionDetails`/`exportData` не рассылают `state-changed`; события — `state-changed` и `live-changed`. См. [docs/02 §2.3](02-architecture.md#23-service-worker-жизненный-цикл-rpc-очередь).
- **Просмотр сессий:** `viewedSessionId` — локальное состояние UI-стора (`src/ui/store.ts`); состав произвольной сессии — read-only `getSessionDetails`; мутации работают по явному `sessionId`/ID сущности для любой сессии без изменения runtime-привязок активной; активная переключается только `switchSession` («Сделать активной и применить»). См. [docs/02 §2.17.1](02-architecture.md#2171-просматриваемая-и-активная-сессии-m5-01--реализовано).
- **Попап-поиск (M5-03):** read-only `searchRecords(query)` + чистая `searchTabsAcrossSessions` в `src/core/search.ts`; результат содержит запись, сессию и группу; без запроса попап показывает просматриваемую сессию через `getSessionDetails`/снимок и `buildPopupModel`, с запросом — плоские результаты через `buildSearchPopupModel`. См. [docs/02 §2.17.3](02-architecture.md#2173-попап-поиск-m5-03--реализовано).
- **Дублирование (M5-04):** RPC `duplicateTabs`/`duplicateGroup` + чистое ядро `src/core/duplicate.ts` (`planDuplicateTabs`, `planDuplicateGroup`); копии пишутся одной readwrite-транзакцией IDB в любой сессии без изменения runtime, дубликаты привязок не получают. См. [docs/02 §2.17.4](02-architecture.md#2174-дублирование-перенос-и-копирование-m5-04m5-06--реализовано).
- **Перенос/копирование между сессиями (M5-05):** RPC `transferRecords` (move/copy) и `pasteTabs` (copy) + чистое ядро `src/core/transfer.ts` (`planTransfer`) и `src/core/rebalance.ts` (`planSessionRebalance`); цели — верхний уровень, группа, `before`/`after` якоря; одна readwrite-транзакция IDB с перебалансировкой целевой сессии, браузерные API не вызываются; при переносе из активной сессии runtime-привязки перенесённых записей/групп удаляются, копии привязок не получают. См. [docs/02 §2.17.4](02-architecture.md#2174-дублирование-перенос-и-копирование-m5-04m5-06--реализовано).
- **DnD между сессиями (M5-06):** источники — строки/выделение и заголовки групп панели, вкладки и группы дерева сайдбара; цели — заголовок сессии, группа, позиция между элементами, пустое место; проверка инвариантов в `src/core/dnd.ts`, общее состояние в `src/ui/dnd.ts`, вызовы `transferRecords`/`pasteTabs` (или `moveTabs`/дублирование внутри одной сессии) через `src/ui/store.ts`, `Ctrl/Cmd` — копия с тостом «Скопировано». См. [docs/02 §2.17.4](02-architecture.md#2174-дублирование-перенос-и-копирование-m5-04m5-06--реализовано).
- **Pull (capture):** чтение реальных вкладок/групп → `reconcile`/diff → `pullSession` → сохранение в БД; записи, отсутствующие в браузере, не удаляются. См. [docs/02 §2.6](02-architecture.md).
- **Apply:** предпросмотр, опция «Добавить новые вкладки», `skipped` для неоткрывающихся URL, закрываемые вкладки — в корзину; идемпотентно, записи из БД не удаляет. См. [docs/02 §2.7](02-architecture.md).
- **Переключение сессий:** режимы `ask` / `save-and-switch` / `switch-without-saving`. См. [docs/02 §2.8](02-architecture.md#28-переключение-сессий).
- **Корзина:** ленивая загрузка (`Snapshot.trashCount` + RPC `getTrash`), автоочистка 30 дней / 50 пакетов с записью `tombstones`. См. [docs/02 §2.9](02-architecture.md#29-хранение), [docs/03 §3.2](03-data-model.md#32-сущности).
- **Экспорт/импорт:** `ExportFile` `schemaVersion: 2`, миграция v1→v2, pretty/compact JSON, опциональный gzip с автоопределением по сигнатуре; импорт — режим `replace` (merge не реализован, M3-04). См. [docs/03 §3.7](03-data-model.md).
- **Порядок:** fractional `sortKey`, перебалансировка после `moveTabs` и Pull при необходимости. См. [docs/02 §2.5](02-architecture.md#25-модель-порядка).

## Куда идти с задачей

| Тип задачи | Файлы и разделы документации |
|---|---|
| Новый RPC-метод | `src/service/rpc.ts`, `src/service/service.ts`, `src/ui/rpc-client.ts`, `src/ui/store.ts`; [docs/02 §2.3](02-architecture.md#23-service-worker-жизненный-цикл-rpc-очередь), [docs/04](04-functional-spec.md) |
| Изменение модели или схемы IDB | `src/core/types.ts`, `src/storage/db.ts` (**миграция!**), `src/storage/repositories.ts`; [docs/03 §3.2–3.6](03-data-model.md#32-сущности) |
| Новая чистая логика ядра | `src/core/*` + юнит-тест в `tests/`; [docs/02 §2.2](02-architecture.md#22-слои-и-правила-зависимостей), [docs/03 §3.4](03-data-model.md#34-инварианты) |
| UI, тексты, темы | `src/ui/components/`, `src/ui/store.ts`, `src/ui/texts.ts`, `src/ui/theme.css`; [docs/05](05-ui-spec.md) |
| Импорт/экспорт | `src/core/export-format.ts`, `src/core/import.ts`, `src/ui/export-bytes.ts`; [docs/03 §3.7](03-data-model.md) |
| Различие браузеров | `src/browser/adapter.ts` (`capabilities`), `wxt.config.ts`; [docs/02 §2.11](02-architecture.md#211-браузерный-адаптер-и-совместимость) |
| Выбор задачи из backlog | [docs/06](06-roadmap.md) (активные задачи и DoD) |
| Правила процесса и документации | [AGENTS.md](../AGENTS.md), [docs/07](07-ai-development-guide.md) |

## Текущее состояние

v0.3.0: M0 и M1 закрыты; M2 и M3 закрыты частично; M4 в работе; в M5 закрыты M5-01…M5-06
(просмотр сессий, дерево в сайдбаре, попап-поиск, дублирование, перенос и копирование между
сессиями, DnD между сессиями), осталось M5-07…M5-09; добавлены шесть UI-китов. Актуальные задачи и
критерии приёмки — в [docs/06-roadmap.md](06-roadmap.md), история изменений — в
[CHANGELOG.md](../CHANGELOG.md). `docs/archive/` — только история, при работе не читается.

## Что и когда обновлять в карте

Обновлять `docs/00-project-map.md` в том же коммите, что и изменение, если:

- добавлен, удалён или переименован модуль/папка;
- добавлен RPC-метод или событие;
- изменились хранилища, схема IDB или версия схемы;
- появился новый entrypoint, команда или зависимость;
- изменились слои или ответственности модулей.

Без структурных изменений карту не трогать.
