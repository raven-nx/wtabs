> **АРХИВ, выполнено (2026-12-28).** Это исторический документ: при работе его не читают и не
> обновляют. Задачи **OPT-01…OPT-07 закрыты** и влиты в `main` (PR #6–#12, коммиты `29dbac5`,
> `2c3f64c`, `e578d42`, `38ed6c7`, `d6d7c36`, `082d37d`, `a853ae4`); пост-оптимизационная
> полировка влита отдельно (PR #13, `ca7c884`). Итоги изменений — в
> [CHANGELOG.md](../../CHANGELOG.md) (раздел `[Unreleased]`). Ниже — исходный план без изменений.

# 08. План исправлений и оптимизации (для ИИ-агентов)

Документ составлен по анализу базы данных и формата экспорта/импорта WTabs. Каждая задача
рассчитана на выполнение одним агентом в отдельной сессии и отдельной ветке. Решения,
зафиксированные в §8.1, согласованы с пользователем — менять их без явного запроса нельзя.

## 8.1. Исходное состояние и согласованные решения

### Состояние репозитория на момент составления

- `main` = **0.2.1** (`6de07a6`), существует ветка `feat/0.2.3` (версия 0.2.3, не влита в `main`).
- Файлы `src/service/service.ts`, `src/storage/*`, `src/core/types.ts`, `src/ui/store.ts`
  в `main` и `feat/0.2.3` идентичны — задачи ниже одинаково применимы к `main`.
- Если `feat/0.2.3` влита в `main` до начала задачи — ветку делать от актуального `main`.
- Схема IndexedDB `wtabs` v1 и `schemaVersion` экспорта 1 одинаковы в 0.1.1–0.2.3.

### Выявленные проблемы (что исправляет план)

| # | Проблема | Где | Задача |
|---|---|---|---|
| 1 | Лимит 50 МБ из `docs/03-data-model.md` §3.7 не проверяется в коде | `SettingsDrawer.vue`, `service.ts` | OPT-01 |
| 2 | Нормализация импорта — приватные функции в сервисе, без юнит-тестов, нарушает правило «ядро чистое» | `src/service/service.ts` | OPT-01 |
| 3 | Импорт не проверяет уникальность `sortKey`, `id` tombstone, `custom` по `fields`, запрещённые URL-схемы | `service.ts` | OPT-01 |
| 4 | Экспорт читает 6 хранилищ отдельными запросами; `tabs` без детерминированного порядка; JSON с pretty-print; нельзя исключить корзину | `service.ts`, `store.ts` | OPT-02 |
| 5 | Формат экспорта не имеет цепочки миграций (`schemaVersion === 1` строго) | `types.ts`, `service.ts` | OPT-02 |
| 6 | Корзина растёт без ограничений: полные снимки записей дублируются в `trash`, попадают в каждый экспорт | `service.ts`, `trash` | OPT-03 |
| 7 | `getSnapshot` на каждое событие читает всю корзину, а `tabCount` считает N последовательными `countFromIndex` | `service.ts` | OPT-04 |
| 8 | `ensureSchemaVersion` не обновляет `meta.schemaVersion` при миграции; ошибка `openDB` кэшируется навсегда | `storage/db.ts` | OPT-05 |
| 9 | Нет составных индексов для выборки по сессии в порядке `sortKey`; в БД и экспорте могут храниться `data:`-favicon | `storage/db.ts`, `repositories.ts` | OPT-05 |
| 10 | Документированный `rebalanceKeys` не реализован — `sortKey` могут неограниченно расти | `core/order.ts` | OPT-06 |
| 11 | Экспорт/импорт всегда несжатые — для больших баз файл можно заметно уменьшить gzip | `store.ts`, `SettingsDrawer.vue` | OPT-07 (P3) |

### Согласованные решения (не пересматривать)

1. **Объём:** исправления + производительность + вынос импорта в ядро + корзина/экспорт.
   Merge-импорт (M3-04) в план **не входит** (только подготавливается почва: миграции формата,
   tombstones при автоочистке, строгие проверки).
2. **Ветвление:** каждая задача — отдельная ветка от `main` (`feat/...` или `fix/...`).
   Слияние в `main` — только после подтверждения пользователя.
3. **Формат экспорта:** можно поднять до `schemaVersion: 2` с чистой миграцией `v1 → v2`;
   импорт обязан принимать v1 (через миграцию) и v2, отвергать `> 2`.
4. **Корзина:** автоочистка по лимиту (возраст + количество пакетов) с записью `Tombstone` +
   опция «Экспорт без корзины».
5. **Строгость импорта:** битые сущности пропускаются с подсчётом в `skipped` (не отклонять файл
   целиком), проверки усиливаются.
6. **RPC/UI:** разрешено вынести корзину из `getSnapshot` в отдельный RPC и оптимизировать
   счётчики сессий.
7. **Зависимости:** согласовано добавление только `fake-indexeddb` в `devDependencies`.
   Других новых зависимостей не добавлять.
8. **Документ плана:** этот файл; задачи выполняются по порядку OPT-01 → OPT-07 (см. §8.3).

### Вне рамок плана

- Merge-импорт (M3-04), слияние с облаком, шифрование файла.
- Виртуализация списка, две панели, drag&drop между панелями, редактор пользовательских полей.
- Изменение алгоритмов Pull/Apply, кроме вызовов очистки корзины/перебалансировки ключей.
- Повышение версии приложения и запись в CHANGELOG — только по явной просьбе пользователя.

## 8.2. Общие правила для агента

Перед задачей прочитать: `AGENTS.md` → `docs/02-architecture.md` → `docs/03-data-model.md` →
`docs/06-roadmap.md` → этот документ (раздел своей задачи). Если задача про UI — также
`docs/05-ui-spec.md`.

Обязательно:

- **Ветка от `main`.** Если задача зависит от предыдущей, а её ветка ещё не влита в `main` —
  ветвиться от ветки зависимости и явно указать это в отчёте (либо запросить у пользователя
  порядок слияния). Не вливать в `main` самостоятельно.
- **Проверки перед завершением:** `npm run typecheck`, `npm test`, `npm run build`. Для задач,
  затрагивающих `browser/adapter.ts` или манифест (в этом плане таких нет), — также
  `npm run build:firefox`.
- **Правила слоёв:** ядро `src/core/*` — только чистые функции/типы (без `browser`/`chrome`,
  DOM, Vue, `idb`), покрывается тестами в `tests/`. UI пишет только через RPC. Запись в IDB —
  только из сервиса в очереди `enqueue`. Все изменения поведения — через одну транзакцию, где
  это было принято в существующем коде.
- **Схема/формат:** при изменении IDB или экспорта обновить `docs/03-data-model.md` и описать
  миграцию. Экспортный `schemaVersion` и версия IDB независимы.
- **Документация:** обновить затронутые разделы `docs/02`, `docs/03`, `docs/04`, `docs/05`
  (по необходимости) и статус/заметки в `docs/06-roadmap.md`. Не выдумывать новые версии.
- **Безопасность:** без сети, `eval`, `v-html`; URL-схемы `javascript:` и `data:` запрещены к
  открытию и к хранению в `TabRecord.url` после импорта; импорт валидируется до записи в БД.
- **Тесты:** чистые функции — обязательно юнит-тестами; для сервиса/хранилища использовать
  `fake-indexeddb/auto` (после добавления зависимости в OPT-04 или ранее при необходимости).
- **Завершение:** коммит на русском, `git push -u origin <ветка>`, в отчёте: изменённые файлы,
  запущенные проверки и результат, что проверить вручную в Chrome, обновлённые документы,
  нерешённые вопросы.

## 8.3. Карта задач

| ID | Ветка | Приоритет | Зависит от | Суть |
|---|---|---|---|---|
| OPT-01 | `feat/import-core-validation` | P1 | — | Валидация импорта в `core/import.ts`, усиленные проверки, лимит 50 МБ |
| OPT-02 | `feat/export-v2` | P1 | OPT-01 | Экспорт v2, миграция v1→v2, компактный JSON, экспорт без корзины, одна readonly-транзакция |
| OPT-03 | `feat/trash-auto-cleanup` | P1 | OPT-01 (желательно после OPT-02) | Автоочистка корзины (30 дней / 50 пакетов) + `Tombstone` |
| OPT-04 | `feat/snapshot-lazy-trash` | P1 | OPT-03 | `getSnapshot` без корзины, RPC `getTrash`, счётчики сессий одним запросом, `fake-indexeddb` |
| OPT-05 | `feat/idb-v2` | P2 | OPT-04 | IDB v2: индексы `bySessionSort`, миграция `data:`-favicon, `ensureSchemaVersion` |
| OPT-06 | `feat/rebalance-sort-keys` | P2 | OPT-05 (желательно) | `rebalanceKeys` и перебалансировка ключей после move/pull |
| OPT-07 | `feat/export-gzip` | P3 (опционально) | OPT-02 | Сжатие экспорта gzip, автоопределение при импорте |

Рекомендуемый порядок выполнения — по номерам. Задачи 01 и 03 частично независимы, но все
они затрагивают `src/service/service.ts`, поэтому последовательное слияние уменьшает конфликты.

---

## OPT-01. Валидация импорта в ядре и лимит размера файла

**Ветка:** `feat/import-core-validation`
**Цель:** вынести `normalizeImported*` из сервиса в чистое ядро, закрыть дыры валидации,
реализовать заявленный лимит размера файла.

### Изменения

1. Новый `src/core/import.ts` (чистый TypeScript, без `ServiceError`):
   - `export const MAX_IMPORT_FILE_BYTES = 50 * 1024 * 1024;`
   - `export const MAX_IMPORT_ENTITIES = 200_000;` — общий лимит сущностей во всех коллекциях
     (если больше — `IMPORT_INVALID`), защита от гигантских файлов.
   - Типы результата:
     ```ts
     export type ImportErrorCode = 'IMPORT_INVALID' | 'IMPORT_VERSION';
     export type NormalizedImport =
       | { ok: true; data: ExportData; report: ImportReport }
       | { ok: false; code: ImportErrorCode; message: string };
     ```
   - `export function normalizeExportFile(raw: unknown): NormalizedImport` — проверка
     конверта (`format`, `schemaVersion`, наличие массивов `sessions/tabs/groups`), нормализация
     всех сущностей, подсчёт `report`. На этом шаге (до OPT-02) поддерживается только
     `schemaVersion === 1`; в OPT-02 функция расширяется цепочкой миграций.
   - Экспортировать `normalizeImportedSession/Group/Tab/Field/Trash/Tombstone` и
     `sanitizeCustom` для юнит-тестов.
2. Правила нормализации (сохранить текущее поведение и добавить новое):

   | Ситуация | Поведение |
   |---|---|
   | Неверный `format` | `IMPORT_INVALID` |
   | `schemaVersion` не поддерживается | `IMPORT_VERSION` |
   | Нет массивов `sessions/tabs/groups` | `IMPORT_INVALID` |
   | Нет/пустой `id`, дубль `id` | сущность отбрасывается, `skipped += 1` |
   | Ссылка на несуществующую сессию | сущность отбрасывается, `skipped += 1` |
   | Группа из чужой сессии у записи | запись остаётся, `groupId = null` |
   | `pinned = true` и `groupId != null` | `groupId = null` |
   | Пустой `sortKey` | подставить детерминированный ключ (`a0` и т.п.) |
   | Дубли `sortKey` в одном контейнере (закреплённые; верхний уровень `tabs+groups`; записи группы) | детерминированно переназначить ключи только этого контейнера (`sortKey`, затем `id`, `assignSequentialKeys`) — инвариант §3.4.4 |
   | `url` вкладки (в `tabs` и в `trash[].tabs`) со схемой `javascript:` или `data:` (без учёта регистра/пробелов) | запись отбрасывается, `skipped += 1`; для корзины — запись удаляется из снимка |
   | `faviconUrl` начинается с `data:` | молча заменить на `null` (не `skipped`) |
   | `custom`: ключ отсутствует в импортированных `fields` или значение не соответствует типу поля/опциям | ключ/значение отбрасывается молча |
   | `fields` с невалидными `options` | лишние опции отбрасываются (как сейчас) |
   | `tombstones`: невалидная запись или `id !== "${entityType}:${entityId}"` | отбрасывается, `skipped += 1` (раньше молча терялась) |
   | Невалидный пакет `trash` | отбрасывается, `skipped += 1` |
   | Превышен `MAX_IMPORT_ENTITIES` | `IMPORT_INVALID` |

   Важно: `fields` нормализовать **до** `tabs`, чтобы фильтровать `custom`; для `trash` пакеты
   нормализовать с уже собранным списком `fields`.
   Значения `custom` по типам полей: `text`/`url` — строка (для `url` запрещены `javascript:`/
   `data:`); `number`/`date` — конечное число; `checkbox` — boolean; `select` — строка, равная
   `option.id`; `multiSelect` — массив уникальных строк из `option.id`; `null` допустим для
   `select`/`multiSelect`/`number`/`date`.
3. `src/service/service.ts`:
   - удалить приватные `normalizeImported*` и `sanitizeCustom`;
   - `importData` вызывает `normalizeExportFile(rawFile)`, при `ok: false` бросает
     `new ServiceError(result.code, result.message)`, при `ok: true` пишет `result.data` в той же
     транзакции и возвращает `result.report`.
4. `src/ui/components/SettingsDrawer.vue`: перед `file.text()` проверить
   `file.size > MAX_IMPORT_FILE_BYTES` → тост с новым текстом из `src/ui/texts.ts`
   (например, «Файл больше 50 МБ — импорт невозможен.»), файл не читать.
5. `tests/import.test.ts` (новый): покрыть каждое правило таблицы, включая:
   - v1-файл целиком → `report` и `data`;
   - дубли `sortKey` → уникальные ключи, порядок сохранён;
   - `pinned` с группой, чужая группа, `javascript:`/`data:` URL в `tabs` и `trash`;
   - `custom` с неизвестным полем/неверным типом;
   - `tombstones` с неверным `id` попал в `skipped`;
   - битый `format`/`schemaVersion`/отсутствие разделов/превышение лимита сущностей.

### Документация

`docs/03-data-model.md` §3.7 (правила импорта, лимиты, запрещённые схемы),
`docs/02-architecture.md` §2.12 (валидация импорта), при необходимости `docs/04-functional-spec.md`
(FR-SYNC-3/5), `docs/06-roadmap.md` (заметка о выполнении).

### Критерии приёмки

- `src/core/import.ts` не импортирует браузерные API/DOM/`idb`.
- Все тесты зелёные, новые тесты покрывают таблицу правил.
- Файл > 50 МБ отклоняется в UI до чтения.
- Ручная проверка в Chrome: экспорт → импорт валидного файла; импорт файла с `format: "x"`;
  импорт файла, где у вкладки `pinned: true` и задана группа, — запись закреплена без группы.

---

## OPT-02. Экспорт v2, миграция v1→v2, компактный JSON, экспорт без корзины

**Ветка:** `feat/export-v2`
**Зависит от:** OPT-01.
**Цель:** версионируемый формат экспорта с цепочкой миграций, компактная запись, атомарное
чтение из IDB и возможность не включать корзину в бэкап.

### Формат v2

```ts
export const EXPORT_FORMAT = 'wtabs-backup' as const;
export const EXPORT_SCHEMA_VERSION = 2 as const;

export interface ExportCounts {
  sessions: number;
  groups: number;
  tabs: number;
  fields: number;
  trash: number;
  tombstones: number;
}

export interface ExportFileV1 {
  format: 'wtabs-backup';
  schemaVersion: 1;
  exportedAt: number;
  appVersion: string;
  data: ExportData;
}

export interface ExportFileV2 {
  format: 'wtabs-backup';
  schemaVersion: 2;
  exportedAt: number;
  appVersion: string;
  meta: { includeTrash: boolean; counts: ExportCounts };
  data: ExportData;
}
```

- `data` — тот же `ExportData` (`sessions`, `groups`, `tabs`, `fields`, `trash`, `tombstones`).
- При `includeTrash = false` сервис возвращает `data.trash = []` и `meta.includeTrash = false`;
  `tombstones` включаются всегда.
- `meta.counts` — справочные (для предпросмотра импорта); при импорте авторитетны массивы `data`,
  счётчики пересчитываются. Валидация v2: `meta` обязан быть объектом с boolean `includeTrash`
  и числовыми `counts` (иначе `IMPORT_INVALID`); расхождение `counts` с фактическими длинами
  не ошибка.

### Изменения

1. Новый `src/core/export-format.ts`:
   - `migrateExport_1_to_2(file: ExportFileV1): ExportFileV2` — чистая функция: `data` без
     изменений, `meta = { includeTrash: file.data.trash.length > 0, counts: подсчёт по data }`,
     `exportedAt`/`appVersion` сохраняются.
   - `migrateExportToCurrent(raw: unknown): ExportFileV2 | { error: ImportErrorCode; message: string }`
     — цепочка последовательных миграций; `schemaVersion > 2` или нечисловой → `IMPORT_VERSION`;
     отсутствие `format === 'wtabs-backup'` → `IMPORT_INVALID`.
2. `src/core/import.ts` (из OPT-01): `normalizeExportFile` сначала вызывает
   `migrateExportToCurrent`, затем нормализует `data`; тип результата отдаёт `ExportFileV2`.
3. `src/core/types.ts`: оставить определения/константы в одном месте (реэкспорт из
   `export-format.ts` или наоборот) без дублирования `EXPORT_SCHEMA_VERSION`. Учесть, что
   импорт старого кода, ожидающего `ExportFile`, должен продолжить компилироваться (алиас
   `ExportFile = ExportFileV2`).
4. `src/service/service.ts`:
   - `exportData(includeTrash: boolean)` (RPC `exportData` с `{ includeTrash?: boolean }`,
     по умолчанию `true`): читать все 6 хранилищ **одной** `readonly`-транзакцией
     (`db.transaction([...6 stores], 'readonly')`), а не шестью независимыми вызовами;
   - `sessions`/`groups` — `sortByKey`; `tabs` — детерминированный порядок
     (`sessionId`, затем `sortKey`, затем `id`); `fields`, `trash`, `tombstones` — как сейчас;
   - возвращать `ExportFileV2` с `meta`.
   - `importData` — через обновлённый `normalizeExportFile`, поведение замены и сброса runtime
     привязок без изменений.
5. `src/shared/defaults.ts`, `src/core/types.ts` (`LocalSettings`), `src/storage/repositories.ts`
   (`sanitizeSettings`): новое локальное поле `includeTrashInExport: boolean` (по умолчанию
   `true`). Оно не экспортируется.
6. `src/ui/store.ts`:
   - `exportData()` вызывает RPC с `{ includeTrash: state.snapshot?.settings.includeTrashInExport ?? true }`;
   - `downloadJson`: `JSON.stringify(file)` **без** `null, 2` (компактный файл);
   - `prepareImportFromText`: принимать `schemaVersion` 1 и 2 (проверку версии лучше делегировать
     чистой функции из `core/export-format.ts`), при `> 2` — `importInvalidVersion`.
7. `src/ui/components/SettingsDrawer.vue`: в секции «Данные» рядом с кнопкой экспорта — чекбокс
   «Включать корзину в резервную копию» (тексты — в `texts.ts`), привязанный к
   `includeTrashInExport`. `ImportDialog.vue` показывает счётчики из `data` (уже так) —
   убедиться, что v2-файл отображается корректно.
8. Тесты:
   - `tests/export-format.test.ts`: миграция v1→v2 (фикстура v1 в `tests/fixtures/`), idempotence
     при повторном импорте, отказ версии 3, `includeTrash: false`;
   - расширить `tests/import.test.ts`: импорт v1-файла после поднятия версии формата, импорт v2
     без `meta` → ошибка, с некорректным `meta` → ошибка;
   - при наличии `fake-indexeddb`: интеграционный тест `exportData` (порядок, одна транзакция,
     отсутствие корзины при `includeTrash: false`, round-trip import→export).

### Документация

`docs/03-data-model.md` §3.7 (формат v2, пример JSON, миграция v1→v2, компактная запись,
`includeTrash`), §3.6 (`LocalSettings.includeTrashInExport`), `docs/02-architecture.md` §2.3
(сигнатура `exportData`), §2.12, `docs/04-functional-spec.md` FR-SYNC-1/2, `docs/05-ui-spec.md`
(секция «Данные» в настройках), `docs/06-roadmap.md`.

### Критерии приёмки

- Экспорт даёт валидный v2 JSON; файл компактный (без отступов).
- Старый v1-бэкап импортируется без потерь данных (миграция); файл с `schemaVersion: 3`
  отклоняется с `IMPORT_VERSION`.
- Экспорт с выключенной корзиной не содержит `trash`, но содержит `tombstones` и все остальные
  коллекции; после импорта корзина пуста.
- Ручная проверка в Chrome: экспорт со включённой и выключенной корзиной, импорт обоих файлов
  и старого бэкапа v1 (можно подготовить фикстуру).

---

## OPT-03. Автоочистка корзины и tombstones

**Ветка:** `feat/trash-auto-cleanup`
**Зависит от:** OPT-01; рекомендуется после OPT-02 (общий файл `service.ts`).
**Цель:** ограничить рост корзины и гарантировать, что удалённые при очистке сущности
помечаются `Tombstone` (нужно для будущего merge).

### Изменения

1. Новый `src/core/trash.ts` (чистый TypeScript):
   ```ts
   export const TRASH_MAX_AGE_DAYS = 30;
   export const TRASH_MAX_BATCHES = 50;
   export const TRASH_DAY_MS = 24 * 60 * 60 * 1000;

   export interface TrashCleanupPlan {
     keep: TrashBatch[];
     removed: TrashBatch[];
     tombstones: Tombstone[];
   }

   export function planTrashCleanup(batches: readonly TrashBatch[], now: number): TrashCleanupPlan;
   export function tombstonesForBatch(batch: TrashBatch, deletedAt: number): Tombstone[];
   ```
   Политика:
   - удалить пакеты с `createdAt < now - TRASH_MAX_AGE_DAYS * TRASH_DAY_MS`;
   - из оставшихся оставить `TRASH_MAX_BATCHES` самых новых (по `createdAt`, при равенстве — по
     `id` для детерминизма);
   - `tombstones`: для каждой записи (`entityType: 'tab'`) и группы (`entityType: 'group'`)
     удаляемых пакетов, `id = "${entityType}:${entityId}"`, `deletedAt = now`; дубликаты
     схлопнуть (оставить максимальный `deletedAt`).
2. `src/service/service.ts`:
   - `clearTrash` переиспользует `tombstonesForBatch` из ядра вместо дублирующей логики;
   - приватный `pruneTrashInternal(): Promise<number>`: прочитать все `trash`, построить план,
     в одной `readwrite`-транзакции по `trash` + `tombstones` удалить `removed` и записать
     `tombstones`; вернуть число удалённых пакетов;
   - вызывать `pruneTrashInternal` после каждого добавления пакета в корзину (`deleteTabs`,
     `deleteGroup`, закрытие лишних вкладок в `applyInternal`), а также после `importData`
     (замена БД могла принести старую/большую корзину);
   - при первом вызове `handle` после пробуждения SW (внутри очереди, после `await this.ready`,
     флаг в памяти сервиса — состояние SW не хранить вне IDB) выполнить `pruneTrashInternal` один
     раз. Внимание: не вызывать `enqueue` из `this.ready` — это даст deadlock с `handle`.
3. Тесты `tests/trash.test.ts`:
   - пустая корзина; граница ровно 30 дней; лишние пакеты сверх 50; приоритет новых;
   - tombstones для вкладок и групп, дедупликация, `deletedAt = now`;
   - сохранение порядка/содержимого `keep`.
   - При наличии `fake-indexeddb` — интеграционный тест сервиса: после добавления 51-го пакета
     старейший удалён и его сущности есть в `tombstones`.

### Документация

`docs/03-data-model.md` §3.2 (`TrashBatch`, `Tombstone` — автоочистка и лимиты),
`docs/02-architecture.md` §2.9/2.10 (политика корзины), `docs/04-functional-spec.md`
(FR-TRASH), `docs/05-ui-spec.md` (при необходимости упомянуть, что корзина ограничена),
`docs/06-roadmap.md`.

### Критерии приёмки

- Ядро не зависит от браузера/IDB; тесты зелёные.
- Ручная очистка, восстановление и удаление вкладок работают как раньше.
- Автоочистка не запускается вне очереди сервиса и не ломает `restoreTrash`.
- Ручная проверка: удалить несколько вкладок, убедиться, что корзина и восстановление работают;
  при необходимости проверить лимит через юнит-тесты/подмену `createdAt` в DevTools IDB.

---

## OPT-04. Оптимизация `getSnapshot` и ленивая загрузка корзины

**Ветка:** `feat/snapshot-lazy-trash`
**Зависит от:** OPT-03 (счётчик корзины и её содержимое).
**Цель:** убрать из горячего пути `getSnapshot` чтение всей корзины и N последовательных
подсчётов; загружать корзину по требованию.

### Изменения RPC и типов

- `Snapshot` (`src/core/types.ts`): поле `trash: TrashBatch[]` заменить на
  `trashCount: number`.
- Новый RPC-метод `getTrash` → `TrashBatch[]` (отсортированы `createdAt` по убыванию).
- `src/service/rpc.ts` — при необходимости расширить типизацию методов (сейчас строковые).

### Сервис и хранилище

1. `src/storage/repositories.ts`: новая функция
   `getTabCountsBySession(): Promise<Record<string, number>>` — один `readonly`-проход по индексу
   `bySession` хранилища `tabs` через `openKeyCursor` (без чтения значений записей), подсчёт в
   памяти. (После OPT-05 можно использовать любой доступный индекс.)
2. `src/service/service.ts`:
   - `getSnapshot`: не читать `trash`; `trashCount = await db.count('trash')`; счётчики сессий
     брать из `getTabCountsBySession()` (один запрос вместо цикла `await countFromIndex`);
     остальные чтения — как сейчас, по возможности объединить в одну `readonly`-транзакцию;
   - `dispatch`: `case 'getTrash': return this.getTrashInternal()`; `getTrashInternal` читает все
     пакеты и сортирует по `createdAt` убыв.;
   - `restoreTrash`/`clearTrash`/`deleteTabs`/`deleteGroup`/`apply`/`importData` не меняют
     контракт, но после них UI должен обновлять `trashCount` (через `state-changed`/refresh).
3. UI (`src/ui/store.ts`, компоненты):
   - в `state` добавить `trashBatches: TrashBatch[] | null` (null — не загружено) и флаг/статус
     загрузки; `loadTrash(force?: boolean)` вызывает RPC `getTrash`;
   - при каждом `refreshSnapshot()` (и по `state-changed`), если `state.trashOpen` —
     перезагружать корзину; при открытии корзины — загружать (см. `openTrash()` в store вместо
     прямого `state.trashOpen = true` в `App.vue`);
   - `TrashDrawer.vue`: источник — `state.trashBatches ?? []`, показывать состояние загрузки,
     если `null`;
   - `restoreTrash(batchId)`: искать пакет в `state.trashBatches`, а не в `snapshot.trash`;
   - `requestClearTrash()`: проверять `snapshot.trashCount === 0`, текст подтверждения — по
     `trashCount`;
   - `App.vue`: `trashCount` берёт из `state.snapshot?.trashCount ?? 0`;
   - `ImportDialog.vue` не трогать (читает данные файла). Проверить `store.ts` строки
     `state.snapshot?.trash` и другие вхождения `snapshot.trash` (grep по `src/`, `entrypoints/`).
4. `devDependencies`: добавить `fake-indexeddb` (согласовано). Настроить тестовый хелпер
   (например, `tests/idb-setup.ts` с `fake-indexeddb/auto`, сброс `resetDbCache()` между тестами)
   и минимальный фейковый `BrowserAdapter` для сервиса.
5. Тесты:
   - `tests/repository.test.ts`: `getTabCountsBySession` на нескольких сессиях/пустых сессиях;
   - тест сервиса `getSnapshot`: `trashCount` корректен, корзина в снимок не попадает, `getTrash`
     возвращает пакеты по убыванию `createdAt`.

### Документация

`docs/02-architecture.md` §2.3 (таблица методов: `getTrash`, уточнение `getSnapshot`),
§2.10/2.13 (производительность), `docs/03-data-model.md` §3.6 (`Snapshot`),
`docs/05-ui-spec.md` (корзина при необходимости), `docs/06-roadmap.md`.

### Критерии приёмки

- `getSnapshot` не читает хранилище `trash` целиком и не делает N последовательных `countFromIndex`.
- Корзина корректно отображается после открытия, обновляется после удаления/восстановления/
  очистки/импорта; точка на кнопке корзины работает без загрузки списка пакетов.
- Ручная проверка в Chrome: открыть корзину, восстановить пакет, очистить корзину, удалить
  вкладку и открыть корзину снова; проверить после перезагрузки страницы приложения.

---

## OPT-05. IndexedDB v2: составные индексы, миграция и очистка `data:`-favicon

**Ветка:** `feat/idb-v2`
**Зависит от:** OPT-04 (нужен `fake-indexeddb` в тестах; конфликтует с ним по `repositories.ts`).
**Цель:** подготовить полноценный механизм миграций IDB, ускорить выборку по сессии в порядке
`sortKey`, убрать тяжёлые `data:`-favicon из БД и экспорта.

### Изменения

1. `src/storage/db.ts`:
   - `DB_VERSION = 2`, `CURRENT_SCHEMA_VERSION = 2`;
   - `upgrade(db, oldVersion, _newVersion, tx)`:
     - `oldVersion < 1` — создание хранилищ как сейчас (включая `bySession`);
     - `oldVersion < 2` — создать составные индексы `bySessionSort` (`['sessionId', 'sortKey']`)
       на `tabs` и `groups`; миграция данных: курсор по `tabs` — если `faviconUrl` начинается с
       `data:`, заменить на `null`; курсор по `trash` — пройти `batch.tabs`, заменить такие же
       `faviconUrl` на `null` (если что-то изменилось — `put` пакета). Всё в транзакции upgrade;
   - `getDb`: при ошибке `openDB` сбрасывать `dbPromise = null` (не кэшировать отклонённый
     промис навсегда);
   - `ensureSchemaVersion`: читать `meta.schemaVersion`; если отсутствует или меньше
     `CURRENT_SCHEMA_VERSION` — записать актуальное значение (и `initializedAt`, если нет);
     если значение больше текущего (откат расширения) — не перезаписывать, вывести
     `console.warn`.
2. `src/storage/repositories.ts`: `getTabsBySession` и `getGroupsBySession` использовать индекс
   `bySessionSort` с диапазоном `IDBKeyRange.bound([sessionId, ''], [sessionId, '\uffff'])`;
   старый `bySession` оставить для совместимости. `getSnapshot`/`getTrash` при необходимости —
   без изменений контракта.
3. Тесты (`fake-indexeddb`):
   - `tests/db-migration.test.ts`: открыть БД v1 вручную (те же хранилища и индексы, что в
     старом `db.ts`), положить вкладку с `faviconUrl: 'data:image/png;base64,...'` и пакет
     корзины с такой же вкладкой, закрыть, затем открыть через `getDb()` (сбросить кэш) —
     проверить: есть `bySessionSort`, `faviconUrl === null` в `tabs` и `trash`, данные не
     потеряны, `meta.schemaVersion === 2`, `initializedAt` создан;
   - тест `getTabsBySession`/`getGroupsBySession` возвращают элементы в порядке `sortKey`;
   - тест `ensureSchemaVersion` обновляет `schemaVersion: 1 → 2`.
4. Проверить, что `tests/`-хелперы сбрасывают состояние БД между тестами (см. OPT-04).

### Документация

`docs/03-data-model.md` §3.5 (версия 2, индексы `bySessionSort`, состав `meta`, миграция
1→2 и очистка `data:`-favicon), §3.2 (`faviconUrl` не хранит `data:`), `docs/02-architecture.md`
§2.9/2.11, `docs/06-roadmap.md` (частично закрывает M4-04 «Миграции IDB: фикстуры v1→v2»;
отметить статус согласно правилам документа).

### Критерии приёмки

- Открытие существующей базы v1 автоматически мигрирует её до v2 без потери записей.
- `data:`-favicon не остаётся ни в `tabs`, ни в снимках `trash`.
- `getTabsBySession`/`getGroupsBySession` возвращают данные, отсортированные по `sortKey`.
- `npm test` зелёный (включая тесты миграции), ошибка открытия БД не «залипает».

---

## OPT-06. Перебалансировка fractional-ключей

**Ветка:** `feat/rebalance-sort-keys`
**Зависит от:** OPT-05 (желательно; иначе ветка от `main`/актуальной зависимости).
**Цель:** не дать `sortKey` расти бесконечно при частых вставках между соседями.

### Изменения

1. `src/core/order.ts`:
   - `export const MAX_SORT_KEY_LENGTH = 32;`
   - `export function needsRebalance(items: readonly { sortKey: string }[]): boolean` — true,
     если есть дубль `sortKey` или длина какого-либо ключа > `MAX_SORT_KEY_LENGTH`;
   - `export function planRebalance<T extends { id: string; sortKey: string }>(
     items: readonly T[], maxLength = MAX_SORT_KEY_LENGTH): Array<{ id: string; sortKey: string }>`
     — если `needsRebalance`, отсортировать `sortByKey` (при равенстве — по `id`) и назначить
     `keysBetween(null, null, n)` (`assignSequentialKeys`); вернуть только изменившиеся пары
     `{ id, sortKey }`; чистая функция, порядок не меняется.
2. `src/core/order.ts`: сохранить совместимость существующих экспортов; имя `rebalanceKeys`
   допустимо как алиас `planRebalance`.
3. `src/service/service.ts`:
   - контейнеры: закреплённые (`pinned && groupId === null`), верхний уровень
     (`!pinned && groupId === null` для `tabs` + все `groups`), записи каждой группы;
   - приватный `rebalanceSessionIfNeeded(sessionId): Promise<number>` — читает `tabs` и `groups`
     сессии, считает план по каждому контейнеру, пишет изменённые сущности в одной
     `readwrite`-транзакции (`updatedAt = Date.now()` для изменённых);
   - вызывать после `moveTabs` и `captureInternal` (внутри очереди; транзакцию лучше совмещать
     с уже существующей или следующей сразу после неё). Не менять порядок и не трогать записи
     без необходимости.
4. Тесты `tests/order.test.ts` (расширить) / при необходимости отдельный файл:
   - `needsRebalance` на коротких/длинных ключах и дублях;
   - `planRebalance` сохраняет порядок, возвращает только изменения, пустой массив при отсутствии
     необходимости;
   - повторная вставка ключей между соседями и последующая перебалансировка дают короткие ключи;
   - (при наличии `fake-indexeddb`) интеграционный тест `moveTabs`: после искусственно длинных
     ключей сервис переназначает их, порядок сохраняется.

### Документация

`docs/03-data-model.md` §3.3 (`rebalanceKeys` реализован, порог длины, семантика),
`docs/02-architecture.md` §2.5, `docs/06-roadmap.md`.

### Критерии приёмки

- Порядок записей/групп до и после перебалансировки совпадает (проверено тестом).
- Порог и константы описаны в документации; ключи после частых вставок снова короткие.
- `moveTabs`/Pull не меняют поведение при коротких ключах (no-op).

---

## OPT-07 (P3, опционально). Gzip-сжатие экспорта

**Ветка:** `feat/export-gzip`
**Зависит от:** OPT-02.
**Цель:** уменьшить размер файла резервной копии без новых зависимостей (Web Streams
`CompressionStream`/`DecompressionStream`).

### Изменения

1. `LocalSettings` (`types.ts`, `defaults.ts`, `repositories.ts`): `compressExport: boolean`
   (по умолчанию `false`), чекбокс в секции «Данные» настроек «Сжимать файл (gzip)»; если
   `typeof CompressionStream === 'undefined'` — чекбокс скрыт/заблокирован с подсказкой.
2. `src/ui/store.ts`:
   - при `compressExport`: сериализовать `ExportFileV2` компактно, сжать через
     `new CompressionStream('gzip')` (или `Response(blob.stream().pipeThrough(...)).blob()`),
     файл `wtabs-backup-YYYY-MM-DD_HHMM.json.gz`, `Blob` тип `application/gzip`; при ошибке —
     тост и fallback на обычный JSON;
   - импорт: читать `file.arrayBuffer()`, проверять сигнатуру gzip `0x1f 0x8b`; если сжато —
     распаковать `DecompressionStream('gzip')` в текст с ограничением распакованного размера
     (не более `MAX_IMPORT_FILE_BYTES`), иначе декодировать текст; далее существующий
     `prepareImportFromText`. Проверку размера файла выполнять до распаковки; при превышении
     лимита распакованных данных — ошибка импорта.
3. Чистые/крипто-независимые помощники (например, `src/ui/export-bytes.ts` или рядом с
   `downloadJson`): `gzipBytes`, `gunzipBytes`, `isGzipBytes`; тесты в `tests/` (Node 20+ имеет
   `CompressionStream`; если в окружении тестов недоступен — тест с условием пропуска, ручная
   проверка в Chrome обязательна).
4. Документация: `docs/03-data-model.md` §3.7 (транспортное сжатие `.json.gz`, автоопределение
   при импорте, лимит распаковки), §3.6 (`LocalSettings.compressExport`), `docs/05-ui-spec.md`
   (настройки), `docs/02-architecture.md` §2.12 (при необходимости), `docs/06-roadmap.md`.
5. Ручная проверка в Chrome: экспорт `.json.gz` → импорт; экспорт обычного `.json` (настройка
   выключена) → импорт; импорт gzip-файла с переименованным расширением.

### Критерии приёмки

- Без `CompressionStream` функциональность не ломается (обычный экспорт работает).
- Импорт автоматически распознаёт сжатый и несжатый файл по сигнатуре.
- Распакованный размер ограничен, «zip-бомбы» отклоняются до записи в БД.
- `npm run typecheck`, `npm test`, `npm run build` зелёные.

---

## 8.4. Рекомендуемая последовательность и заметки по слиянию

1. OPT-01 → OPT-02 → OPT-03 → OPT-04 → OPT-05 → OPT-06 → OPT-07.
2. Каждая ветка отправляется в `origin`; слияние в `main` — только после подтверждения
   пользователя. Пока предыдущая ветка не влита, следующий агент либо ждёт слияния, либо
   ветвится от ветки зависимости (указать в отчёте; при слиянии в `main` возможны конфликты в
   `service.ts`, `types.ts`, `store.ts`, `docs/03-data-model.md`, `docs/06-roadmap.md`).
3. Документация обновляется в той же ветке, что и код; после слияния всех задач `docs/03`,
   `docs/02`, `docs/05`, `docs/06` должны быть согласованы с кодом.
