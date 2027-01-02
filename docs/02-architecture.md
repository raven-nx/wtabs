# 02. Архитектура

## 2.1. Обзор

```
┌───────────────────────────── Страница приложения (app.html) ─────────────────────────────┐
│  Vue 3: Sidebar сессий │ Панель 1 │ Панель 2 │ Корзина │ Настройки │ Диалоги              │
│  selection engine, marquee, drag&drop, виртуализация списка, UI-киты                     │
└───────────────────────────────────┬──────────────────────────────────────────────────────┘
                                    │ RPC по runtime.connect (запросы/ответы + события)
┌───────────────────────────────────▼──────────────────────────────────────────────────────┐
│                     Popup (popup.html, Vue 3) — быстрые действия                          │
└───────────────────────────────────┬──────────────────────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼──────────────────────────────────────────────────────┐
│                         Background Service Worker — single writer                         │
│  WTabsService: очередь команд, RPC-роутер, рассылка событий                               │
│    ├─ core/ (чистый TypeScript, без браузерных API)                                       │
│    │    matching, diff, apply-plan, порядок, выделение, поля, merge                       │
│    ├─ storage/ (IndexedDB через idb: repositories, миграции)                              │
│    ├─ browser/adapter.ts (обёртка над tabs/tabGroups/windows, capabilities)               │
│    └─ runtime (bindings, managedWindowId в chrome.storage.session)                        │
└───────────────┬─────────────────────────────────────────────┬─────────────────────────────┘
                │                                             │
        IndexedDB «wtabs»                          chrome.tabs / tabGroups / windows
        (sessions, groups, tabs, fields,            события onCreated/onRemoved/onUpdated/
         trash, tombstones, meta)                    onMoved/onAttached/onDetached, tabGroups
```

Поток данных однонаправленный:

```
UI (намерение пользователя) ──RPC──▶ Service Worker ──▶ core (план) ──▶ IDB / Browser API
       ▲                                      │
       └──────── событие «state-changed» ─────┘  (UI перечитывает снимок состояния)
```

## 2.2. Слои и правила зависимостей

| Слой | Папка | Можно | Нельзя |
|---|---|---|---|
| Ядро | `src/core` | Чистые функции, типы, константы | `chrome.*`/`browser.*`, DOM, Vue, IndexedDB |
| Хранилище | `src/storage` | `idb`, типы ядра | Браузерные API вкладок, Vue |
| Браузерный адаптер | `src/browser` | `browser.tabs/tabGroups/windows`, capabilities | IndexedDB, Vue |
| Сервис | `src/service` | Ядро, хранилище, адаптер, `storage.local/session` | DOM, Vue |
| UI | `src/ui`, `entrypoints/app`, `entrypoints/popup` | Vue, RPC-клиент, CSS-токены | Прямые записи в IDB, прямые вызовы `tabs.*` для изменения вкладок |

Правила:

1. **Single writer.** Все изменения доменных данных (IndexedDB) и вкладок браузера идут через
   Service Worker. UI только отправляет команды и читает снимки.
2. **Ядро тестируемо без браузера.** Pull/Apply/порядок/выделение/слияние — чистые функции,
   покрытые Vitest.
3. **Один код для Chromium и Firefox.** Различия изолированы в `browser/adapter.ts` и в
   проверках возможностей; UI и ядро о браузере не знают.
4. **Никакого удалённого кода и сети** в MVP. Сеть не используется вообще.

## 2.3. Service Worker: жизненный цикл, RPC, очередь

MV3 Service Worker может быть выгружен в любой момент. Поэтому:

- модульный singleton `service` пересоздаётся при пробуждении; постоянное состояние — только в
  IndexedDB, `storage.local` (настройки), `storage.session` (привязки и управляемое окно);
- все мутирующие команды выполняются последовательно через внутреннюю очередь
  (`enqueue(fn)` — цепочка промисов), чтобы исключить гонки между Pull, Apply и правками;
- чтение снимка тоже проходит через очередь (согласованный срез);
- при первом вызове `handle` после пробуждения SW (внутри очереди, после `await this.ready`,
  флаг в памяти экземпляра сервиса) один раз выполняется автоочистка корзины
  `pruneTrashInternal()` — состояние SW вне IndexedDB не хранится; из `this.ready`/конструктора
  `enqueue` не вызывается (иначе deadlock с `handle`).

### RPC-протокол

Транспорт: `browser.runtime.connect({ name: 'wtabs' })` из app и popup. Долгоживущий порт
выбран ради событий; при выгрузке SW порт закрывается, клиент переподключается с задержкой и
заново запрашивает снимок.

```ts
// UI → SW
{ kind: 'req', id: string, method: RpcMethod, params?: unknown }
// SW → UI (ответ)
{ kind: 'res', id: string, ok: true, result: unknown }
{ kind: 'res', id: string, ok: false, error: { code: string, message: string } }
// SW → UI (событие, всем подключённым портам)
{ kind: 'event', event: 'state-changed' | 'live-changed' }
```

Методы MVP (реализованы в прототипе, кроме отмеченных):

| Метод | Назначение |
|---|---|
| `getSnapshot` | Снимок состояния для UI (сессии со счётчиками записей, активная сессия, записи, группы, поля, `trashCount`, live, diff, настройки). Список пакетов корзины не читает; данные и diff относятся к активной сессии |
| `getTrash` | `TrashBatch[]` — все пакеты корзины, отсортированные по `createdAt` по убыванию; загружается UI лениво при открытии корзины |
| `getSessionDetails` | Read-only (M5-01): состав произвольной сессии (`session`, `groups`, `tabs` по `sortKey`, `view`) для просмотра и раскрытия в сайдбаре; для несуществующей сессии — `NOT_FOUND`; не шлёт `state-changed` |
| `searchRecords` | read-only (M5-03): поиск по всем сессиям (чистая функция ядра `searchTabsAcrossSessions` + чтение БД), результат содержит запись, сессию и группу; не шлёт `state-changed` |
| `capture` | Pull: считать управляемое окно в активную сессию |
| `apply` | Apply: применить активную сессию к управляемому окну; при включённом `autoSave` предваряется автосохранением (M5-08) |
| `createSession`, `renameSession`, `switchSession` | Управление сессиями; с M5-01 `switchSession` — только явное переключение активной сессии, с M5-08 при `autoSave` предваряется автосохранением |
| `updateTab` / `setFlag` | Переименование, флаги избранное/прочитано/закреплено (в т.ч. массово); с M5-01 работают по ID записи в любой сессии |
| `deleteTabs`, `deleteGroup` | Удаление в корзину; с M5-01 работают по явному `sessionId`/ID сущности для любой сессии |
| `restoreTrash`, `clearTrash` | Корзина |
| `updateView` | Настройки отображения указанной сессии (с M5-01 — явный `sessionId` для любой сессии, по умолчанию активная; неизвестный `sessionId` — `NOT_FOUND`) |
| `updateSettings` | Локальные настройки (включая `autoSave` и `autoSaveMissingPolicy`, M5-07 — реализовано) |
| `openRecord` | Открыть URL записи в новой вкладке управляемого окна |
| `activateRecord` | Открыть/активировать запись из любой сессии (M5-01): если в управляемом окне есть live-вкладка (для активной — по привязке или точному URL, для неактивной — только по точному URL, без runtime-привязок), активировать её и сфокусировать окно; иначе открыть URL записи в новой вкладке (неоткрываемый URL — `VALIDATION`) |
| `exportData` | `exportData(includeTrash: boolean): Promise<ExportFileV2>`; RPC-параметры `{ includeTrash?: boolean }` (по умолчанию `true`), одна readonly-транзакция по шести хранилищам, детерминированный порядок (`sessions`/`groups` по `sortKey`, `tabs` по `sessionId` → `sortKey` → `id`), `meta { includeTrash, counts }` |
| `importData` | Импорт JSON с режимом замены; принимает формат v1 (миграция v1 → v2) и v2 через чистое ядро `normalizeExportFile` |
| `moveTabs` | Перемещение записей внутри сессии: reorder, смена группы и контейнера (drag&drop, меню, кнопки); после перемещения — перебалансировка `sortKey`; с M5-01 работает по явному `sessionId` |
| `transferRecords` | *(M5-05, реализовано)* перенос (`mode: 'move'`) или копирование (`mode: 'copy'`) вкладок и групп между сессиями: `ids`, `sessionId` (источник, по умолчанию активная), `targetSessionId`, `target` (`top`/`group` с `position: 'start' \| 'end'`, `before`/`after` с `anchorId`), `mode`; одна readwrite-транзакция IDB вместе с перебалансировкой целевой сессии; браузерные API не вызываются |
| `pasteTabs` | *(M5-05, реализовано)* копирование записей и групп между сессиями: те же параметры, что у `transferRecords`, режим принудительно `copy` (новые ID, без привязок к браузеру) |
| `duplicateTabs`, `duplicateGroup` | Дублирование записей и групп одной readwrite-транзакцией IDB в любой сессии (M5-04, реализовано); `duplicateTabs` принимает `ids` и `sessionId`, `duplicateGroup` — `groupId`; runtime не меняется, копии привязок не получают |
| `autoSave`, `autoSaveResolve` | *(M5-08, реализовано)* `autoSave({ uiAvailable? })` → `AutoSaveResult` (changed/added/updated/missing/trashed/deferred/policy); `autoSaveResolve({ decision, remember?, pending?, sessionId?, missingIds? })` → `{ trashed, kept }` |
| `reorderSessions` | *(M2)* порядок сессий |

После успешного выполнения мутирующего метода фон рассылает событие `state-changed`.
Read-only методы (`READ_ONLY_RPC_METHODS`, `isReadOnlyRpcMethod`, `shouldBroadcastStateChanged`
в `src/service/rpc.ts`: `getSnapshot`, `getTrash`, `getSessionDetails`, `exportData`, `searchRecords`)
событие не порождают — иначе UI перезапускал бы
загрузку снимка по кругу (например, `getTrash` при открытой корзине).

Ошибки RPC имеют стабильные коды (`NOT_FOUND`, `VALIDATION`, `NO_ACTIVE_SESSION`,
`BROWSER_API`, `IMPORT_INVALID`, `IMPORT_VERSION`, `INTERNAL`). UI показывает человекочитаемый
текст, технические детали пишет в `console.error`.

### События браузера

SW подписан на:

- `tabs.onCreated`, `tabs.onRemoved`, `tabs.onMoved`, `tabs.onAttached`, `tabs.onDetached`,
  `tabs.onUpdated` (только изменения `title`, `url`, `favIconUrl`, `pinned`), `tabs.onReplaced`;
- `tabGroups.onCreated/onUpdated/onRemoved` — если API доступно.

Обработчики не пишут в доменную БД (никаких «тихих» изменений сессии). Они только:

1. убирают привязки удалённых вкладок из runtime;
2. рассылают `live-changed` (с дебаунсом ~150 мс).

UI по событию перечитывает снимок и пересчитывает индикаторы расхождений.

## 2.4. Реальная картина, привязки и сопоставление

### Управляемое окно

- `runtime.managedWindowId` хранится в `chrome.storage.session`.
- Если окно не задано или закрыто — берётся последнее активное обычное окно
  (`windows.getLastFocused({ windowTypes: ['normal'] })`).
- `captureLive()` возвращает вкладки этого окна, **кроме** служебных вкладок WTabs
  (`url` начинается с `browser.runtime.getURL('')`), и его нативные группы.
- Все операции Apply и открытие URL работают только с управляемым окном.

### Привязки

В `storage.session` лежат:

```ts
bindings: Record<recordId, nativeTabId>
groupBindings: Record<groupId, nativeGroupId>
orphanBindings: Record<recordId, nativeTabId>
```

Они нужны, чтобы отличить «та же вкладка, изменившая URL» от «запись без вкладки + новая
вкладка». После перезапуска браузера `storage.session` очищается, поэтому сопоставление
выполняется заново.

**Осиротевшие привязки (`orphanBindings`).** Удаление записи в корзину не закрывает её реальную
вкладку — это делает только Apply. Чтобы такая вкладка не считалась «новой» и не попадала в
корзину повторно, её привязка переносится в `orphanBindings`:

- Pull игнорирует `orphanBindings` (вкладка — новая live-вкладка);
- Apply закрывает осиротевшую вкладку, не добавляя её в корзину повторно;
- восстановление записи из корзины возвращает привязку в `bindings` и убирает orphan;
- `onTabRemoved` и смена активной сессии очищают осиротевшие привязки.

### Алгоритм эффективного сопоставления (чистая функция `src/core/reconcile.ts`)

Вход: записи сессии, `bindings`, `live`.

1. Оставить привязки, где запись существует и `nativeTabId` есть среди live-вкладок.
2. Для оставшихся live-вкладок и несопоставленных записей выполнить жадное сопоставление по
   точному совпадению URL в порядке live (сначала закреплённые зоны, затем остальные).
3. Результат: `matches: Map<recordId, LiveTab>`, `newLive: LiveTab[]`, `missing: TabRecord[]`.
   Это сопоставление используется и для отображения diff, и как основа Pull/Apply.
   В Pull/Apply эффективные привязки сохраняются в runtime.

### Diff для UI

```ts
interface DiffSummary {
  liveCount: number;          // реальных вкладок (без служебных)
  dbCount: number;            // записей в активной сессии
  newLiveCount: number;       // вкладок в браузере, которых нет в базе
  missingCount: number;       // записей в базе, которых нет в браузере
  urlMismatchCount: number;   // у сопоставленных вкладок URL отличается от записи
  pinnedMismatchCount: number;
  orderChanged: boolean;      // плоский порядок в браузере отличается от порядка базы
}
```

Diff не меняет данные. Признак «порядок изменён» вычисляется сравнением
последовательности `recordId` в эффективном сопоставлении, отсортированной по индексу live-вкладок,
с желаемым плоским порядком базы (без записей, отсутствующих в браузере).

## 2.5. Модель порядка

Подробно поля описаны в `03-data-model.md`. Правила:

- **Закреплённая зона**: закреплённые записи (`pinned: true`, `groupId: null`) сортируются по
  `sortKey` и всегда идут первыми.
- **Верхний уровень**: незакреплённые одиночные записи (`groupId: null`) и **группы** делят одно
  пространство ключей `sortKey` и могут чередоваться.
- **Внутри группы**: записи группы сортируются по своему `sortKey` (отдельное пространство).
- `sortKey` — строка fractional indexing (`fractional-indexing`), вставка между соседями не
  требует переиндексации.
- **Перебалансировка ключей (OPT-06).** Чистое ядро `src/core/order.ts`:
  `MAX_SORT_KEY_LENGTH = 32`, `needsRebalance(items, maxLength)` (дубль ключа или длина больше
  порога), `planRebalance` (алиас `rebalanceKeys`) — сортирует через `sortByKey` (`sortKey`,
  при равенстве `id`), назначает последовательные ключи `keysBetween(null, null, n)` и
  возвращает только изменившиеся `{ id, sortKey }`, не мутируя вход. Сервис перебалансирует
  три вида контейнеров сессии: закреплённые (`pinned && groupId === null`), верхний уровень
  (незакреплённые `groupId === null` вместе с **всеми** группами сессии) и записи каждой
  группы. Приватный `rebalanceSessionIfNeeded(sessionId)` пишет изменённые сущности одной
  `readwrite`-транзакцией (`updatedAt = Date.now()` только для изменённых), при отсутствии
  изменений в БД не пишет. Вызывается внутри очереди `enqueue` после `moveTabs` и
  `captureInternal` (Pull); при коротких уникальных ключах — no-op, контракты RPC и отчётов
  не меняются.
- Инвариант: закреплённая запись не может находиться в группе (как в Chrome). При закреплении
  запись выходит из группы.

Плоский порядок (`buildFlatOrder`): закреплённые по `sortKey` → далее верхнеуровневые элементы
по `sortKey`: одиночная запись или группа (её записи по `sortKey`). Именно этот порядок
применяется к браузеру и используется для Shift-выделения и навигации.

## 2.6. Pull — «Считать из браузера»

Команда: `capture()`. Чистая часть — планирование изменений — вынесена в `src/core/pull.ts`
(`planPull`), сервис только применяет план к IndexedDB. `bindings` с осиротевшими записями
(удалёнными в корзину) в сопоставлении не участвуют.

1. Если активной сессии нет — создать сессию «Основная» и сделать активной.
2. Получить `live` и эффективные привязки.
3. Для каждой live-вкладки:
   - если сопоставлена с записью — обновить `url`, `originalTitle`, `faviconUrl`, `pinned`;
     если `titleCustomized = false`, обновить и `title`; сохранить `favorite`, `read`,
     пользовательские поля, группу;
   - если не сопоставлена — создать новую запись (новый UUID) в этой сессии.
4. Нативные группы: для каждой live-группы найти запись группы по `groupBindings`; если
   привязки нет (перезапуск браузера/обновление расширения очищают `storage.session`, смена
   окна), сопоставить live-группу с существующей непривязанной группой WTabs — сначала по
   группе записей, сопоставленных вкладкам этой live-группы, затем по совпадению названия
   (сначала непустые группы); одна существующая группа привязывается не более чем к одной
   live-группе. Только если ничего не найдено — создать группу (`name` = название или
   «Группа», `color`, `collapsed`). Обновить название, цвет, свёрнутость. Записи live-вкладок
   получают `groupId` своей нативной группы (или `null`).
5. **Записи, отсутствующие в браузере, не удаляются и не меняют группу.** Они остаются в базе
   с пометкой «не открыта».
6. Пересчитать `sortKey`:
   - закреплённые: live-закреплённые по порядку live, затем отсутствующие по старому порядку;
   - верхний уровень: live-одиночные и live-группы в порядке первого появления в live, затем
     отсутствующие одиночные записи и группы без live-вкладок по старому порядку;
   - внутри каждой группы: live-вкладки по порядку live, затем отсутствующие по старому порядку.
7. Сохранить сессию (`lastCapturedAt`, `updatedAt`), записи, группы и эффективные привязки
   одной транзакцией IndexedDB; сразу после неё вызвать `rebalanceSessionIfNeeded(session.id)`
   (страховка инвариантов `sortKey`; Pull обычно уже даёт короткие уникальные ключи, поэтому
   это no-op без записи в БД).
8. Вернуть отчёт: `{ added, updated, liveCount, missingCount }`.

Свойства: Pull идемпотентен; повторный вызов без изменений в браузере не создаёт дублей и не
меняет пользовательские пометки.

## 2.7. Apply — «Применить»

Команда: `apply({ addNewLive?: boolean })`. Выполняется как **идемпотентное сведение к цели**,
а не как атомарная транзакция (браузерные API не дают транзакций).

### Предпросмотр (UI)

До вызова Apply UI показывает диалог по данным `diff` и плана:

- будет открыто: `missingCount` минус неоткрывающиеся URL;
- будет закрыто: `newLiveCount` (с галочкой «Добавить новые вкладки в сессию» — по умолчанию
  включена; если включена, сначала выполняется Pull-добавление, затем Apply);
- будет перемещено/закреплено/распределено по группам: по флагам diff.

Если расхождений нет — кнопка неактивна или показывает «Всё совпадает».

### Алгоритм (реализация в сервисе; чистые помощники — `src/core/plan.ts`, `src/core/pull.ts`)

1. Получить `live`, эффективные привязки. Если `addNewLive = true` и есть новые live-вкладки —
   сначала выполнить Pull (они попадут в сессию, включая перебалансировку ключей внутри
   `captureInternal`), пересчитать. При `addNewLive = true` лишних (закрываемых) вкладок не
   остаётся.
2. `desired` — плоский порядок записей сессии (`buildFlatOrder`), `targetIds` — множество id.
3. **Лишние реальные вкладки** (есть в live, не сопоставлены ни с одной записью и не в
   `orphanBindings`): сохранить их снимок в корзину пакетом «Закрыты при применении» (страховка
   от потери), затем закрыть `tabs.remove`. Вкладки из `orphanBindings` закрываются без
   повторного добавления в корзину. Служебные вкладки WTabs в live отсутствуют и не закрываются
   никогда.
4. Для сопоставленных записей с отличающимся URL — `tabs.update(tabId, { url })`.
5. Для записей без вкладки — создать:
   - `chrome://newtab*`, `about:newtab`, `edge://newtab` → `tabs.create({ windowId })` без URL;
   - `http:`, `https:`, `file:`, `about:blank`, `data:` → `tabs.create({ windowId, url, active: false })`;
   - иначе (внутренние страницы) → пропустить, добавить в `skipped` (запись остаётся в базе).
   Ошибку `tabs.create` на конкретной вкладке считать `skipped`, не прерывать Apply.
6. Выставить `pinned` согласно записям (`tabs.update`). Chrome сам переносит закреплённые в
   начало. Инвариант «pinned не в группе» гарантирован моделью.
7. Снять нативные группы со всех наших вкладок (`tabs.ungroup`), если API доступно.
8. **Порядок**: получить текущий список вкладок окна; идти по `desired` с индексом `i`; если
   вкладка записи стоит не на позиции `i` — `tabs.move(tabId, { index: i })`. Пропущенные
   (неоткрывающиеся) записи из `desired` исключаются.
9. **Группы**: для каждой группы, у которой есть хотя бы одна вкладка (и есть `tabGroups`):
   `groupId = tabs.group({ tabIds, createProperties: { windowId } })`, затем
   `tabGroups.update(groupId, { title, color, collapsed })`. Пустые группы в браузере не
   создаются, но остаются в базе.
10. Обновить привязки (записи ↔ актуальные `tab.id`, группы ↔ `group.id`), `lastAppliedAt`,
    `updatedAt`, удалить старые привязки закрытых вкладок. Сохранить корзину и сессию.
11. Вернуть отчёт: `{ closed, opened, skipped: [{ recordId, url, reason }], grouped, pinnedUpdated, warnings }`.
    `warnings` — нефатальные замечания (например, сбой `tabs.create` или `tabGroups` для отдельной
    вкладки/группы); UI показывает отчёт диалогом, если `skipped` или `warnings` не пусты.

Свойства и ограничения:

- Apply **не удаляет записи** из базы. Неоткрывающиеся URL остаются в записях и показываются
  с предупреждением в отчёте.
- Повторный Apply без изменений — no-op (все вкладки уже на местах).
- Частичный сбой (одна вкладка не открылась) не откатывает остальное; пользователь видит отчёт
  и может исправить/повторить.
- Окно может на время «мигнуть» перестановкой — это нормально для идемпотентного сведения.

## 2.8. Переключение сессий

Команда: `switchSession({ sessionId, saveCurrent?: boolean, rememberMode?: SessionSwitchMode })`.

Режим по умолчанию — настройка `sessionSwitchMode`:

| Режим | Поведение |
|---|---|
| `ask` (по умолчанию) | UI показывает диалог выбора действия |
| `save-and-switch` | Pull активной сессии → сделать целевой → Apply целевой |
| `switch-without-saving` | Сделать целевой → Apply целевой; база покидаемой сессии не обновляется |

Диалог при `ask`:

- «В браузере сейчас N вкладок. В сессии «A» — M записей, есть отличия: …»
- Основная кнопка: **«Сохранить в „A“ и переключиться»** (`saveCurrent: true`).
- Вторая: **«Переключиться без сохранения»** (`saveCurrent: false`) — с пояснением, что
  несохранённые изменения реальных вкладок будут потеряны.
- «Отмена».
- Чекбокс «Запомнить выбор» → сохраняет соответствующий режим в настройки.

Алгоритм:

1. Если целевая сессия = активной — no-op.
2. Если `saveCurrent = true` — выполнить Pull для текущей активной сессии (шаги 2–7 из 2.6;
   отсутствующие в браузере записи сохраняются).
3. Записать `activeSessionId = target` в `storage.local`, очистить `bindings`/`groupBindings`/
   `orphanBindings`.
4. Выполнить Apply для целевой сессии. Ошибки/предупреждения вернуть в отчёт; активной
   сессия остаётся в любом случае (её база — источник истины).
5. UI показывает тост с итогом; при `skipped` — предупреждение.

Сессия без активной привязки к браузеру хранит только базу. Пустая новая сессия при переключении
просто закроет текущие вкладки (они попадут в корзину как «Закрыты при применении», если не
были сохранены).

Смена **просматриваемой** сессии (M5-01: клик в сайдбаре, селектор в шапке или выбор в
попапе) не вызывает `switchSession`, не меняет `activeSessionId` и не трогает вкладки
браузера; переключение активной сессии выполняется только явным действием «Сделать активной
и применить». С M5-08 при
включённом `autoSave` перед явным `switchSession` (и перед Apply активной сессии) автоматически
выполняется автосохранение, и оно главнее режимов `ask` / `save-and-switch` /
`switch-without-saving`: диалог «Сохранить?» не показывается (FR-AUTO-3).

## 2.9. Хранение

| Что | Где | Синхронизируется файлом |
|---|---|---|
| Доменные данные: `sessions`, `groups`, `tabs`, `fields`, `trash`, `tombstones` | IndexedDB `wtabs` | Да |
| Настройки устройства, `activeSessionId`, состояние UI | `chrome.storage.local` | Нет |
| Привязки, `managedWindowId` | `chrome.storage.session` | Нет |

### IndexedDB (`idb`)

- Открывается лениво, singleton на контекст SW.
- Транзакции записи группируют связанные изменения (например, Pull сохраняет сессию, записи и
  группы одной readwrite-транзакцией). Перебалансировка `sortKey` (`rebalanceSessionIfNeeded`)
  пишет изменённые записи и группы одной readwrite-транзакцией по `tabs`/`groups` и только при
  наличии изменений; `updatedAt` обновляется лишь у изменённых сущностей.
- **Корзина и tombstones.** Политика ограничения корзины — чистое ядро `src/core/trash.ts`:
  `planTrashCleanup(batches, now)` (возраст > 30 дней и лимит 50 пакетов, `TRASH_MAX_AGE_DAYS`,
  `TRASH_MAX_BATCHES`) и `tombstonesForBatch(batch, deletedAt)`. Сервис вызывает приватный
  `pruneTrashInternal()`: читает все `trash`, строит план, в одной readwrite-транзакции по
  `trash` + `tombstones` удаляет `removed` и записывает `tombstones` (на вкладки и группы с
  `deletedAt = now`, дубли схлопываются по максимальному `deletedAt`); если удалять нечего — в
  БД не пишет. Очистка выполняется внутри очереди `enqueue`: после каждого добавления пакета
  (`deleteTabs`, `deleteGroup`, закрытие лишних вкладок в `applyInternal`), после `importData`
  (замена БД могла принести старую/большую корзину) и один раз при первом `handle` после
  пробуждения SW. `clearTrash` переиспользует `tombstonesForBatch` и пишет надгробия одной
  транзакцией с очисткой `trash`.
- **Ленивая загрузка корзины (OPT-04).** `getSnapshot` не читает хранилище `trash` целиком:
  в снимок входит только `trashCount = await db.count('trash')`, а список пакетов отдаёт
  отдельный RPC `getTrash` (сортировка по `createdAt` по убыванию). Счётчики записей сессий
  берутся одним `readonly`-проходом `getTabCountsBySession()` по индекс-курсору `bySession`
  (`openKeyCursor`, без чтения значений), а не N последовательными `countFromIndex`. UI
  загружает пакеты при открытии корзины и перечитывает их при `refreshSnapshot()`, пока
  корзина открыта; точка-индикатор на кнопке работает по `trashCount` без загрузки списка.
- **Схема и индексы (IDB v2).** База `wtabs` версии 2; на `tabs` и `groups` есть индексы
  `bySession` (`sessionId`) и `bySessionSort` (`['sessionId', 'sortKey']`). `getTabsBySession` и
  `getGroupsBySession` читают `bySessionSort` диапазоном
  `IDBKeyRange.bound([sessionId, ''], [sessionId, '\uffff'])` и получают записи сразу в порядке
  `sortKey`; `bySession` оставлен для совместимости и `getTabCountsBySession()`. Состав схемы —
  в `03-data-model.md` §3.5.
- **Миграции IDB** выполняются в `upgrade(db, oldVersion, newVersion, tx)` при открытии БД в
  одной транзакции `versionchange`, без внешних `await`: `oldVersion < 1` создаёт хранилища и
  индексы `bySession`, `oldVersion < 2` создаёт `bySessionSort` и курсорами по `tabs` и `trash`
  заменяет `faviconUrl` со схемой `data:` на `null` (в `trash` — у `batch.tabs`, изменённые
  пакеты пишутся обратно).
- **`getDb` и `ensureSchemaVersion`.** `getDb()` — ленивый singleton на контекст SW; при ошибке
  `openDB` кеш `dbPromise` сбрасывается, поэтому следующий вызов повторяет открытие (ошибка не
  «залипает»). `ensureSchemaVersion()` вызывается сервисом после `getDb()`: создаёт
  `meta.initializedAt`, если его нет; записывает `CURRENT_SCHEMA_VERSION` (2), если
  `meta.schemaVersion` отсутствует или меньше; при значении больше текущего (откат расширения)
  не перезаписывает его и выводит `console.warn`. Миграция данных происходит в `upgrade`, а
  `ensureSchemaVersion` только синхронизирует `meta`. Миграция v1→v2 покрыта
  `tests/db-migration.test.ts`.

### `chrome.storage.local` — настройки

```ts
interface LocalSettings {
  theme: 'light' | 'dark' | 'system';        // по умолчанию 'system'
  uiKit: UiKit;                               // 'flat' (по умолчанию) | 'contrast' | 'tree' | 'cards' | 'mixed' | 'unified'
  sessionSwitchMode: 'ask' | 'save-and-switch' | 'switch-without-saving';
  sessionDisplay: 'list' | 'tabs';            // способ показа сессий в боковой панели (позже — folders)
  paneLayout: 1 | 2;                          // одна или две панели
  confirmApply: boolean;                      // показывать предпросмотр Apply (по умолчанию true)
  includeTrashInExport: boolean;              // включать корзину в файл экспорта (локально, по умолчанию true)
  compressExport: boolean;                    // gzip-сжатие файла экспорта (локально, по умолчанию false)
  prettyExport: boolean;                      // читаемый JSON экспорта (локально, по умолчанию true)
  autoSave: boolean;                          // M5-07: автосохранение активной сессии (по умолчанию false)
  autoSaveMissingPolicy: 'ask' | 'trash' | 'keep'; // M5-07: что делать с отсутствующими вкладками (по умолчанию 'ask')
}
```

`autoSave` и `autoSaveMissingPolicy` — локальные настройки устройства: в файл экспорта не
попадают, схема IndexedDB не меняется. `viewedSessionId` в `storage.local` не хранится — это
состояние UI (см. §2.17).

`UiKit` и список `UI_KITS` (`flat`, `contrast`, `tree`, `cards`, `mixed`, `unified`) объявлены
в `src/core/types.ts` вместе с проверкой `isUiKit`; её используют `sanitizeSettings`
(`src/storage/repositories.ts`, неизвестное значение → `flat`) и `updateSettings`
(`src/service/service.ts`, неизвестное значение игнорируется).

### `chrome.storage.session` — runtime

```ts
interface RuntimeState {
  managedWindowId: number | null;
  bindings: Record<string, number>;        // recordId → native tab id
  groupBindings: Record<string, number>;   // groupId → native group id
  orphanBindings: Record<string, number>;  // recordId → native tab id удалённых в корзину записей
  pendingAutoSavePrompt?: PendingAutoSavePrompt | null; // M5-08: отложенный вопрос автосохранения
}
```

`pendingAutoSavePrompt` (M5-08) хранит `sessionId`, список отсутствующих записей и время
создания; используется, когда UI не может показать вопрос сразу (например, действие из попапа),
и очищается после ответа пользователя или выполнения отложенного решения. Подробности — §2.17.5
и `03-data-model.md` §3.6.

## 2.10. UI-архитектура

- Vue 3 (`<script setup lang="ts">`), без vue-router и без Pinia: один реактивный стор
  `src/ui/store.ts` (снимок + локальное UI-состояние: выделение, поиск, открытые диалоги,
  активная панель).
- RPC-клиент `src/ui/rpc-client.ts`: подключение порта, очередь запросов по `id`, таймауты,
  авто-переподключение, подписка на события, уведомление стора.
- Стор: `snapshot` (ответ `getSnapshot`), `refresh()` по событиям с дебаунсом, экшены —
  обёртки над RPC с оптимистичным обновлением только для мгновенных флагов (при ошибке —
  откат и перечитывание).
- Стор хранит `viewedSessionId` (M5-01; локальное состояние UI, не хранится в БД и
  `storage.local`): панель и её правки строятся по данным просматриваемой сессии, а `live`,
  `newLive`, `missingIds`, `diff` и кнопки Pull/Apply остаются привязаны к активной сессии.
  Для неактивной просматриваемой сессии стор держит `viewedDetails` (`SessionDetails`),
  `viewedLoading`/`viewedError`: детали загружаются через read-only `getSessionDetails` и
  перечитываются при `refreshSnapshot`/`state-changed` и после мутаций; для активной сессии
  используются `snapshot.tabs`/`groups`/`activeView`. Мутации из стора (`updateView`,
  `deleteTabs`, `moveTabs`) передают `sessionId` просматриваемой сессии; `updateTab`/`setFlag`/
  `updateGroup`/`deleteGroup` работают по ID сущности. При просмотре неактивной сессии
  рабочая область показывает подсказку, что Pull/Apply и diff относятся к активной сессии,
  и действие «Сделать активной и применить».
- Корзина в сторе: `trashBatches: TrashBatch[] | null` (`null` — не загружено),
  `trashLoading`/`trashError`, `loadTrash(force?)` → RPC `getTrash`, `openTrash()`/`closeTrash()`.
  Пока корзина открыта, каждый `refreshSnapshot()` (включая `state-changed`) перечитывает
  пакеты; при открытии — сбрасывает кеш и показывает состояние загрузки. Сам `getTrash` —
  read-only RPC и не порождает `state-changed`, поэтому цикл «снимок → `getTrash` → событие →
  снимок» не возникает; кнопка «Очистить корзину» блокируется только при первичной загрузке
  (`trashBatches === null`) или пустой корзине, но не во время фонового обновления списка.
- Компоненты прототипа (`src/ui/components/`): `TabPane.vue` (заголовок, баннер новых вкладок,
  тулбар выделения, быстрые кнопки выделения, список, drag&drop, контекстное меню, рамка
  выделения, клавиатура), `RowActions.vue`, `MoveActions.vue`, `TabContextMenu.vue`,
  `SessionsSidebar.vue`, `TrashDrawer.vue`, `SettingsDrawer.vue`, `Modal.vue` и диалоги
  `SwitchDialog.vue`, `ApplyDialog.vue`, `ApplyReportDialog.vue`, `ImportDialog.vue`,
  `ConfirmDialog.vue`.
  Верхняя панель, тосты и подключение диалогов — в `entrypoints/app/App.vue`; попап —
  `entrypoints/popup/App.vue`. Чистые функции вывода — `src/ui/derive.ts`; открытие вкладки
  приложения — `src/ui/navigation.ts`.
- Целевая структура (по мере роста): `AppShell.vue`, `TopBar.vue`, `TabList.vue`
  (виртуализация), `TabRow.vue`, `GroupHeader.vue`, `MarqueeLayer.vue`, `ViewSettingsModal.vue`,
  `FieldEditor.vue`, `ToastHost.vue`.
- **Виртуализация** (M2): рендер только видимых строк + буфер; высота строки компактного вида
  фиксирована (32 px), расширенного — 56–72 px, что упрощает расчёт. В прототипе — обычный
  `v-for` (до сотен записей работает приемлемо).
- **Выделение** — чистая логика в `src/core/selection.ts` (диапазон, Ctrl-переключение,
  пересечение прямоугольника с строками), UI только передаёт координаты и порядок.
- **Перемещение** — чистая логика в `src/core/move.ts` (`planMove`): вычисляет новые `sortKey`,
  `groupId` и `pinned` только для изменившихся записей; сервис сохраняет их одной транзакцией.
  Поддерживаются относительные сдвиги, вставка до/после записи, перенос в группу/на верхний
  уровень/в закреплённые; несовместимые зоны пропускаются с причиной.
- **Drag&drop** — HTML5 DnD (desktop-only) с зонами: до/после записи, внутрь группы, на
  заголовок группы, на пустое место списка (в конец верхнего уровня), на другую панель (M2).
  Во время drag показывается линия-индикатор; запрещённые цели подсвечиваются красным.
  Ctrl при drop между панелями = копия. Альтернатива при проблемах с HTML5 DnD в Firefox —
  pointer-events.
- **Темы и UI-киты**: семантические CSS-переменные (`--wt-bg`, `--wt-surface`, `--wt-text`,
  `--wt-muted`, `--wt-border`, `--wt-accent`, `--wt-danger`, `--wt-radius`, `--wt-row-h`,
  `--wt-font`). `document.documentElement.dataset.theme = 'light'|'dark'`,
  `dataset.kit = 'flat'|'contrast'|'tree'|'cards'|'mixed'|'unified'`. Компоненты используют только
  токены; смена кита не меняет библиотеку компонентов и разметку. Киты `flat` и `contrast` задают
  токены (`:root`, `[data-kit='contrast']`, тёмные переопределения), а `tree`, `cards`, `mixed` и
  `unified` работают на токенах `flat` и добавляют в `src/ui/theme.css` правила
  `[data-kit='...'] .sidebar ...` / `.workspace .list ...` для оформления дерева сессии и групп
  основного списка (выше специфичности scoped-стилей Vue, поэтому без `!important`).
- **Локализация**: строки интерфейса — по-русски, собраны в `src/ui/texts.ts` (задел под i18n).

## 2.11. Браузерный адаптер и совместимость

`src/browser/adapter.ts`:

```ts
interface BrowserAdapter {
  capabilities: { nativeGroups: boolean; favicons: boolean; sessionStorage: boolean };
  getManagedWindowId(): Promise<number>;
  listTabs(windowId: number): Promise<LiveTab[]>;
  listGroups(windowId: number): Promise<LiveGroup[]>;
  createTab(input: { windowId: number; url?: string; active: boolean }): Promise<LiveTab>;
  updateTab(nativeId: number, patch: { url?: string; pinned?: boolean }): Promise<void>;
  removeTabs(nativeIds: number[]): Promise<void>;
  moveTab(nativeId: number, index: number): Promise<void>;
  activateTab(nativeId: number): Promise<void>;
  ungroupTabs(nativeIds: number[]): Promise<void>;
  groupTabs(input: { windowId: number; tabIds: number[]; title: string; color: GroupColor; collapsed: boolean }): Promise<number>;
  onTabsChanged(cb: () => void): () => void;
}
```

Реализация `ChromiumAdapter` использует `browser.tabs`/`browser.tabGroups`/`browser.windows` и
проверяет `'tabGroups' in browser && browser.tabGroups`. В сборке Firefox при отсутствии API
`groupTabs` не вызывается, `listGroups` возвращает `[]`, `ungroupTabs` — no-op. Группы WTabs
продолжают отображаться в интерфейсе как секции, а реальные вкладки выстраиваются в плоском
порядке. Favicon: в Chromium используется `favIconUrl` из `tabs`, для записей без открытой
вкладки — `chrome-extension://<id>/_favicon/?pageUrl=…&size=32` (разрешение `favicon`), иначе
заглушка-буква.

Тяжёлые `data:`-favicon не сохраняются в БД (`faviconUrl` очищается при миграции IDB 1→2 и
импорте; в экспорт не попадают).

Разрешения манифеста:

| Разрешение | Зачем | Предупреждение пользователю |
|---|---|---|
| `tabs` | читать URL/название/favicon, управлять вкладками | «Чтение истории просмотров» — обосновано в описании |
| `tabGroups` | нативные группы (Chromium) | нет отдельного предупреждения |
| `storage` | настройки, runtime-привязки | нет |
| `unlimitedStorage` | большая база в IndexedDB | нет |
| `favicon` (Chromium) | иконки сохранённых URL | нет |
| `downloads` | не требуется: экспорт через `<a download>` | — |
| host permissions | **нет** | — |

## 2.12. Безопасность и приватность

- Все данные локальны; сетевые запросы отсутствуют.
- Формат экспорта версионируется в `src/core/export-format.ts`: `EXPORT_SCHEMA_VERSION = 2`,
  чистая цепочка миграций (`migrateExport_1_to_2`, `migrateExportToCurrent`) без браузерных
  API, DOM и IDB. Импорт принимает v1 (через миграцию) и v2; `schemaVersion > 2` или
  нечисловая → `IMPORT_VERSION`; неверный `format` или некорректный `meta` у v2 →
  `IMPORT_INVALID`. Экспорт с `includeTrash = false` не содержит `trash`, но всегда содержит
  `tombstones`; `meta.counts` — справочные счётчики (авторитетны массивы `data`).
- Импортируемый JSON валидируется и нормализуется в чистом ядре `src/core/import.ts`
  (`normalizeExportFile`, `normalizeImported*`, `sanitizeCustom`) — без браузерных API, DOM и
  IDB; сервис только записывает результат одной транзакцией. Проверяются конверт (`format`,
  `schemaVersion`, обязательные разделы), типы и обязательные поля, ссылки на существующие
  сессии, инварианты (`pinned ⇒ groupId === null`, уникальность `sortKey` в контейнерах),
  допустимые URL-схемы, `custom` по импортированным `fields`/`options`, tombstones
  (`id === "${entityType}:${entityId}"`). Лимиты: размер файла ≤ 50 МБ
  (`MAX_IMPORT_FILE_BYTES`, проверяется в UI до чтения файла) и не более 200 000 сущностей
  (`MAX_IMPORT_ENTITIES`, включая вложенные снимки корзины); превышение → `IMPORT_INVALID`.
- Сериализация экспорта: чистая `formatExportJson(file, pretty)` в `src/core/export-format.ts`
  по локальной настройке `LocalSettings.prettyExport` (по умолчанию `true`) — читаемый JSON с
  отступами 2 пробела и переносами строк (`JSON.stringify(file, null, 2)`) или компактный JSON
  без отступов (`JSON.stringify(file)`). Обе формы парсятся в один объект и не меняют конверт,
  `schemaVersion: 2` и `data`; `prettyExport` в экспорт не попадает.
- Транспортное сжатие экспорта (`LocalSettings.compressExport`, по умолчанию `false`): UI
  берёт отформатированный `formatExportJson` текст, кодирует в UTF-8 и сжимает через
  `CompressionStream('gzip')` (`src/ui/export-bytes.ts`), сохраняя `.json.gz` с MIME
  `application/gzip`; при ошибке сжатия — тост и fallback на обычный `.json` с тем же
  отформатированным текстом. Импорт читает `file.arrayBuffer()` и определяет gzip только по
  сигнатуре `0x1f 0x8b` (не по расширению), распаковывает через `DecompressionStream('gzip')` с
  лимитом `MAX_IMPORT_FILE_BYTES`; повреждённый gzip или превышение распакованного лимита
  отклоняются до записи в БД. Конверт, `schemaVersion: 2` и содержимое `data` не меняются;
  `compressExport` и `prettyExport` в экспорт не попадают.
- `TabRecord.url` со схемой `javascript:` или `data:` (без учёта регистра/пробелов) при импорте
  отбрасывается (в `tabs` и `trash[].tabs`), `faviconUrl` с `data:` молча заменяется на `null`.
  Неизвестные поля игнорируются, битые сущности пропускаются с подсчётом в `skipped` (файл
  целиком не отклоняется, кроме ошибок конверта/версии/лимитов), импорт не выполняет код и не
  меняет БД при ошибке.
- Заголовки и URL рендерятся как текст (`{{ }}`), `v-html` запрещён.
- Открытие URL: разрешены `http:`, `https:`, `file:`, `about:blank`; `javascript:` и `data:`
  запрещены к открытию и к хранению в `TabRecord.url` после импорта. `tabs.create` вызывается
  только из Service Worker.
- Никаких `eval`, `new Function`, удалённых скриптов, внешних шрифтов и CDN.
- Экспорт не включает runtime-привязки, `activeSessionId`, настройки устройства (включая
  `includeTrashInExport`, `compressExport` и `prettyExport`); файл записывается в читаемом
  (`prettyExport = true`, отступы 2 пробела) или компактном (`prettyExport = false`) виде, а
  gzip-сжатие является только транспортом и не меняет формат.

## 2.13. Производительность

Цели для слабых ПК (ориентир — 4 ГБ ОЗУ, встроенный GPU) и базы 2 000 записей:

| Метрика | Цель |
|---|---|
| JS приложения (gzip, без lazy) | ≤ 150 КБ (Vue 3 + код; `idb` и `fractional-indexing` — единицы КБ) |
| Открытие страницы приложения | ≤ 400 мс до интерактивности (локально) |
| Память вкладки приложения на 2 000 записей | ≤ 80 МБ |
| Перерисовка при выделении/наведении | ≤ 16 мс на кадр; без перерисовки всего списка |
| Apply для 100 вкладок | ≤ 3–5 с (ограничено API браузера) |
| Снимок `getSnapshot` для 2 000 записей | ≤ 100 мс |

Меры: виртуализация списков, `shallowRef`/`markRaw` для тяжёлых массивов, вычисляемые
`flatOrder` по индекс-картам, выделение через `Set` и CSS-класс по `data-id` (без реактивных
объектов на каждую строку), дебаунс событий браузера, отсутствие тяжёлых UI-библиотек.
`getSnapshot` не читает корзину и не делает N последовательных `countFromIndex`: `trashCount`
берётся через `db.count('trash')`, счётчики сессий — одним курсором по ключам индекса
`bySession`, а тяжёлые пакеты корзины загружаются только при открытии панели (`getTrash`).
Записи и группы активной сессии читаются по составному индексу `bySessionSort` сразу в порядке
`sortKey` (без сортировки в JS), а тяжёлые `data:`-favicon не хранятся в БД. Длина
fractional-ключей ограничена перебалансировкой (`MAX_SORT_KEY_LENGTH = 32`) после `moveTabs` и
Pull, поэтому частые вставки между соседями не приводят к неограниченному росту `sortKey`.

## 2.14. Точки расширения

| Точка | Как расширять |
|---|---|
| Новое поле | Тип в `FieldType`, редактор значения, сериализатор в `core/fields.ts`; миграция не нужна |
| Новый UI-кит | id в `UI_KITS` (`src/core/types.ts`), подписи/описания в `src/ui/texts.ts`, набор CSS-переменных или правила `[data-kit='<id>']` в `src/ui/theme.css` (только на токенах `--wt-*`) |
| Новый провайдер синхронизации | Отдельный модуль `SyncProvider { pull(), push() }` поверх формата экспорта; в MVP отсутствует |
| Новый браузер | Реализация `BrowserAdapter`, проверка `capabilities` |
| Новый язык | Словарь в `texts.ts` |

## 2.15. Ключевые решения (ADR-резюме)

| # | Решение | Альтернатива | Почему |
|---|---|---|---|
| 1 | WXT + Vue 3 + TS | React, vanilla | Лёгкий рантайм, один проект для Chromium/Firefox, хорошая поддержка ИИ |
| 2 | IndexedDB + `idb` | `chrome.storage.local` | Нужны коллекции, индексы, транзакции, большой объём |
| 3 | Single-writer Service Worker + RPC | Прямые вызовы из UI | Нет гонок между app, popup и событиями; одна точка правды |
| 4 | Две картины + явные Pull/Apply | Автосинхронизация с браузером | Предсказуемость, защита от потери вкладок, соответствует ТЗ |
| 5 | Свои группы WTabs + маппинг на нативные | Только нативные группы | Работает в Firefox и в базе без открытых вкладок |
| 6 | Файл JSON, без сервера | Свой backend, OAuth-облако | Ноль инфраструктуры и приватность; можно развить до автосинка |
| 7 | UI-кит = CSS-токены | Сменная библиотека компонентов | Легко и предсказуемо; не раздувает бандл |
| 8 | Одно управляемое окно в MVP | Все окна | Простая и безопасная модель; расширяемо позже |

## 2.16. Структура репозитория

Актуальная структура папок и модулей — в [docs/00-project-map.md](00-project-map.md).
Архитектурные правила и границы слоёв — в §2.1–2.2 настоящего документа.

## 2.17. M5: просматриваемая сессия, поиск, перенос и автосохранение

Раздел фиксирует архитектурные решения этапа M5 (v0.3–0.5): M5-01…M5-06 реализованы
(§2.17.1…§2.17.4), из §2.17.5 реализована M5-07 (настройки и чистое ядро автосохранения),
M5-08 и M5-09 — план. Схема IndexedDB не меняется, миграция не требуется; новые зависимости
и разрешения манифеста не добавляются.

### 2.17.1. Просматриваемая и активная сессии (M5-01 — реализовано)

- **Активная (браузерная) сессия** — `activeSessionId` в `storage.local`. Только она привязана
  к вкладкам управляемого окна; `getSnapshot`, `live`, `newLive`, `missingIds`, `diff`, Pull и
  Apply относятся к ней.
- **Просматриваемая сессия** — `viewedSessionId` в UI-состоянии (не в БД и не в
  `storage.local`). При старте равна активной; клик по названию сессии в сайдбаре, селектор
  в шапке и выбор в попапе меняют только её. После явного переключения активной сессии
  (`switchSession`) просмотр следует за новой активной; при изменении активной извне просмотр
  сохраняется, пока сессия существует в списке.
- **`getSessionDetails(sessionId)`** — read-only RPC: возвращает `session`, `groups`, `tabs`
  (в порядке `sortKey`), `view`; не рассылает `state-changed`; для несуществующей сессии —
  `NOT_FOUND`. Входит в `READ_ONLY_RPC_METHODS`.
- **Мутации любой сессии.** `updateView`, `moveTabs` принимают необязательный `sessionId`
  (без него — активная; явный несуществующий — `NOT_FOUND`). `deleteTabs` принимает
  необязательный `sessionId`, ограничивая выборку записями этой сессии (без него — активная);
  `deleteGroup` определяет сессию по группе. `updateGroup`, `updateTab`/`setFlag`, а также
  будущие дублирование и перенос работают по ID сущности. Для неактивной сессии сервис не
  читает и не меняет runtime-привязки (`bindings`/`groupBindings`/`orphanBindings`); для
  активной сохраняется текущая логика `orphanBindings` при удалении в корзину. Операция всегда
  выполняется в очереди `enqueue` и одной транзакцией IDB, где это меняет несколько сущностей.
- **Открытие/активация записи** (`activateRecord`) из любой сессии: если в управляемом окне
  есть live-вкладка, найденная по привязке (для активной сессии) или точному URL, —
  активировать её; иначе открыть URL записи в новой вкладке (для неоткрываемого URL —
  `VALIDATION`, `javascript:`/`data:` запрещены). Для неактивной сессии runtime-привязки
  активной не используются и не изменяются. Это единая семантика для строк панели, сайдбара и
  попапа.
- **Явное «Сделать активной и применить»** вызывает существующий `switchSession` (с диалогом
  `ask` или режимом из настроек; при `autoSave` — с автосохранением по §2.17.5).
  Автоматического переключения активной сессии при просмотре нет. Кнопка доступна в строке
  неактивной сессии в сайдбаре и в подсказке рабочей области.

### 2.17.2. Раскрытие сессий в сайдбаре (M5-02)

- Состояние раскрытия (`Set<sessionId>`), кеш `getSessionDetails` и загрузка по требованию живут
  в UI-сторе; при `state-changed` раскрытые сессии перечитываются (или кеш помечается
  устаревшим).
- Дерево раскрытой сессии: закреплённые (с иконкой), группы (цвет, название, счётчик) и
  вкладки; вложенные элементы визуально подчинены заголовку. Группы в дереве по умолчанию
  свёрнуты (состояние развёрнутых групп `Map<sessionId, Set<groupId>>` живёт в
  `SessionsSidebar` и сбрасывается при сворачивании сессии); заголовок группы — кнопка со
  стрелкой ▸/▾, жирным названием и счётчиком. Строка сессии — колонка
  «`.session-head` + `.session-tree`»: дерево идёт под заголовком на всю ширину панели и не
  выходит за её границы; список сессий прокручивается вертикально (`overflow-x: hidden`),
  раскрытая сессия не сжимается (`flex: none`). Клик по названию открывает просмотр,
  стрелка/двойной клик раскрывает и сворачивает.
- Заголовок раскрытой сессии — `position: sticky` у верха списка сессий; сворачивание из него
  не прокручивает список наверх.
- Режим `sessionDisplay = tabs` в M5-02 не меняется (отдельная задача позже).

### 2.17.3. Попап-поиск (M5-03 — реализовано)

- Без запроса попап показывает выбранную в селекторе сессию (только просмотр в попапе, без
  смены активной сессии): закреплённые секцией, затем верхний уровень — одиночные записи и
  группы в порядке `sortKey`; группы по умолчанию свёрнуты (`defaultCollapsedGroupIds` в
  `src/ui/derive.ts`, хранятся только развёрнутые) и разворачиваются/сворачиваются по клику
  на заголовок, у открытых в браузере вкладок есть индикатор. Лимит 8 записей снят; список
  прокручивается колесом и ползунком, общая высота попапа ограничена (580 px, список — до
  460 px). Строки списка — `flex: none` (не сжимаются): три строки вкладки (название, URL,
  метаданные) помещаются целиком, прокручивается сам список.
- С запросом поиск идёт по всем сессиям: чистая функция `searchTabsAcrossSessions` в
  `src/core/search.ts` (совпадение по названию, URL, группе и сессии без учёта регистра;
  релевантность: название → URL → группа → сессия, затем порядок сессий/записей) + read-only RPC
  `searchRecords(query)` с дебаунсом 150 мс в UI. Результат содержит запись, сессию и группу; в
  попапе показываются название вкладки, URL, сессия, группа и признак «открыта в браузере».
- Клавиатура: `↑/↓` — выбор с автопрокруткой, `Enter` — активировать live-вкладку или открыть URL,
  `Esc` — очистить запрос (если он непустой) или закрыть попап. Клик мышью работает как `Enter`.
  После действия попап закрывается.
- Загрузка состава сессии в попапе — через `getSessionDetails` (состояние UI-стора); live-статус —
  из `getSnapshot`; `searchRecords` не меняет БД и не рассылает `state-changed`.
- Пустые состояния (пустая сессия, пустой поиск), загрузка и ошибка связи/поиска показываются
  понятным текстом; в шапке — версия и селектор сессии (меняет только просмотр).

### 2.17.4. Дублирование, перенос и копирование (M5-04…M5-06 — реализовано)

- **Дублирование (M5-04, реализовано).** Чистое ядро `src/core/duplicate.ts`:
  `planDuplicateTabs(tabs, groups, ids, now, createId?)` и
  `planDuplicateGroup(groups, tabs, groupId, now, createId?)`. Новые ID, все поля, флаги и
  `custom` глубокой копией (массивы значений не разделяются с оригиналом),
  `createdAt/updatedAt = now`, `sortKey` через `src/core/order.ts` (`keysBetween`, с защитой от
  коллизий), инвариант `pinned → groupId = null`. Копия вкладки встаёт сразу после оригинала в
  своём контейнере (закреплённые, группа, верхний уровень); при дублировании выделения копии
  создаются в порядке отображения. Копия группы встаёт сразу после оригинала на верхнем уровне
  и содержит копии всех своих вкладок в исходном порядке; название без суффикса.
- Сервис: RPC `duplicateTabs` (`ids`, `sessionId` — по умолчанию активная сессия) и
  `duplicateGroup` (`groupId`) выполняют операцию одной readwrite-транзакцией IDB в любой
  сессии; runtime (`bindings`/`groupBindings`/`orphanBindings`) не меняется, дубликаты
  привязок к браузеру не получают. После записи при необходимости перебалансируются
  `sortKey` сессии.
- **Перенос и копирование между сессиями (M5-05, реализовано).** Чистое ядро
  `src/core/transfer.ts`: `planTransfer(source, target, { mode, ids, target }, now, createId?)`
  возвращает `tabs`, `groups` для записи и `TransferReport { tabs, groups, skipped, reason }`.
  Цели `target`: `top` (`start`/`end`), `group` (`groupId`, `start`/`end`), `before`/`after`
  (`anchorId` — вкладка или группа целевой сессии; контейнер определяется по якорю). Группа
  переносится/копируется целиком со своими вкладками в исходном порядке; вкладки группы
  получают свежие уникальные ключи в её пространстве. `move` сохраняет ID и данные, меняет
  `sessionId`/`groupId`/`sortKey` и `updatedAt = now`; `copy` создаёт новые ID, копирует все
  поля и `custom` глубокой копией, `createdAt/updatedAt = now`. Закреплённые вкладки на
  верхнеуровневых целях попадают в закреплённую зону целевой сессии; закреплённую нельзя
  поместить в группу, группу — в группу, а обычные вкладки — в закреплённую зону: такие
  элементы пропускаются со счётчиком `skipped` (причина возвращается в `reason`, если ничего
  не перенесено). `src/core/rebalance.ts`
  (`planSessionRebalance`) планирует перебалансировку контейнеров сессии; сервис применяет её
  к целевой сессии до и после вставки, чтобы `sortKey` были валидными, уникальными и не длиннее
  `MAX_SORT_KEY_LENGTH`.
- Сервис: RPC `transferRecords` (`mode: 'move' | 'copy'`) и `pasteTabs` (всегда `copy`);
  параметры `ids`, `sessionId` (источник; по умолчанию активная сессия), `targetSessionId`,
  `target`. Исходная и целевая сессии должны существовать и различаться (`NOT_FOUND`/
  `VALIDATION`); смена просматриваемой сессии не требуется. Все изменения `tabs`/`groups`,
  включая перебалансировку целевой сессии, пишутся **одной** readwrite-транзакцией IDB;
  браузерные API не вызываются, live-вкладки не меняются до явного Apply/switch. При переносе
  из активной сессии из runtime удаляются `bindings`/`orphanBindings` перенесённых записей и
  `groupBindings` перенесённых групп (live-вкладка становится новой для активной сессии);
  при копировании и при переносе из неактивной сессии runtime не меняется, копии привязок не
  получают.
- **DnD между сессиями (M5-06, реализовано).** Источники: строки/выделение и заголовки групп
  панели (`TabPane.vue`), вкладки и группы раскрытого дерева (`SessionsSidebar.vue`). Зоны
  сброса (`DndZone` в `src/core/dnd.ts`): заголовок сессии (конец верхнего уровня), заголовок и
  область группы (конец группы), края заголовка группы/строк (позиция между элементами),
  пустое место раскрытой сессии; свёрнутая сессия авто-раскрывается при наведении (`dragenter`,
  таймер 300 мс, ленивая загрузка через `getSessionDetails`). Чистое ядро `src/core/dnd.ts`:
  `zoneContainer`, `isValidDndDrop`, `zoneToTransferTarget`, `zoneToMoveRequest` — проверяет
  инварианты до RPC (запрещены drop на себя, закреплённая в группу, обычная в закреплённую зону,
  группа в группу/закреплённые, перемещение групп внутри одной сессии). Общее состояние
  `src/ui/dnd.ts` фиксирует снимок исходной сессии и ведёт сброс через `src/ui/store.ts`:
  между сессиями — `transferRecords`/`pasteTabs` по `zoneToTransferTarget`, внутри — `moveTabs`
  или дублирование; без модификатора — перенос, с `Ctrl/Cmd` — копия с тостом «Скопировано».
  Линия вставки/подсветка и красная подсветка запрещённых зон показываются до отпускания;
  браузерные API не вызываются до явного Apply/switch. Юнит-тесты `tests/dnd.test.ts`.

### 2.17.5. Автосохранение (M5-07 — реализовано; M5-08…M5-09 — план)

- **Настройки (M5-07, реализовано):** `autoSave` (по умолчанию `false`) и
  `autoSaveMissingPolicy` (`'ask' | 'trash' | 'keep'`, по умолчанию `'ask'`) — в `LocalSettings`,
  локальные (`storage.local`), не экспортируются, миграции IDB нет. Дефолты — `DEFAULT_SETTINGS`
  (`src/shared/defaults.ts`, константа `AUTO_SAVE_MISSING_POLICIES`), тип `AutoSaveMissingPolicy`
  в `src/core/types.ts`. Валидация: `sanitizeSettings` в `src/storage/repositories.ts` при чтении
  и слиянии `saveSettings` + белый список в `WTabsService.updateSettings` (RPC `updateSettings`
  игнорирует невалидные значения).
- **Чистое ядро `src/core/autosave.ts` (M5-07, реализовано):** `planAutoSave(input: AutoSaveInput): AutoSavePlan`.
  Вход — `session`, `tabs`, `groups`, `live`, `liveGroups`, `bindings`, `groupBindings`,
  опционально `ignoredNativeIds` (вкладки-сироты из `runtime.orphanBindings` не считываются и
  не сопоставляются, как в Pull) и `now` (плюс необязательная `createId` для детерминированных тестов).
  Без `browser`/DOM/Vue/idb, вход не мутируется. Результат `AutoSavePlan`:
  - `tabs`/`groups`/`bindings`/`groupBindings`/`session` — итоговое состояние сессии после плана;
    отсутствующие в браузере записи **остаются** в `tabs` (удаление в корзину решает сервис по
    политике), пустые группы сохраняются, инварианты §3.4 (`pinned → groupId === null`, существование
    группы сессии, непустые уникальные `sortKey` внутри контейнера) соблюдаются;
  - `added` — новые `TabRecord` из live; `updated` — существующие записи, у которых изменились
    `url`/`originalTitle`/`title` (если `!titleCustomized`)/`faviconUrl`/`pinned`/`groupId`
    (`updatedAt = now` у них; пользовательские `title` при `titleCustomized`, `favorite`, `read`,
    `custom`, `createdAt` сохраняются). Сдвиг `sortKey` соседей при вставке не попадает в `updated`;
  - пересборка `sortKey` — как в Pull (`assignSequentialKeys`): закреплённые (live, затем
    отсутствующие по старому порядку), верхний уровень (live-одиночные и live-группы в порядке
    появления, затем отсутствующие по старому порядку), внутри групп (live-дети, затем отсутствующие);
  - `missing` — записи сессии, не сопоставленные текущему live-снимку; `missingTrashBatch` —
    готовый `TrashBatch` с подписью «Удалены автосохранением (N вкладка/вкладки/вкладок)»,
    `originSessionId`/`originSessionName` сессии, `groups: []` (группы не удаляются), снимками
    `tabs` (`null`, если `missing` пуст). Само обнаружение `missing` не ставит `changed = true`;
  - `changed` — `true`, если есть `added`/`updated`, изменения групп (`groupsChanged`) или
    изменился `sortKey` (`orderChanged`). При `changed = false` `session.updatedAt` и
    `session.lastCapturedAt` сохраняют прежние значения, повторный запуск на результате первого
    без изменений браузера — no-op (идемпотентность).
- **Триггеры (M5-08, реализовано):** при `autoSave = true` — перед явным `switchSession` и перед Apply
  активной сессии. Автосохранение главнее режимов `sessionSwitchMode` — диалог «Сохранить?» не
  показывается. Смена просматриваемой сессии, ручной Pull и операции в неактивной сессии
  автосохранение не запускают.
- **Политика отсутствующих (M5-08 сервис / M5-09 UI, реализовано):** новые и изменённые вкладки
  сохраняются всегда. Отсутствующие в браузере: при `trash` — в корзину готовым `missingTrashBatch`
  (в корзину, не навсегда; группы не удаляются), при `keep` — остаются как не открытые, при
  `ask` — диалог «В корзину» / «Оставить как не открытые» с «Запомнить выбор» (меняет
  `autoSaveMissingPolicy`). Действие `autoSaveResolve` (`decision`, `remember`, `missingIds`)
  выполняет решение UI; Esc/закрытие эквивалентны «Оставить как не открытые».
- **Отложенный вопрос (M5-08…M5-09, реализовано):** если UI не может показать вопрос сразу,
  новые/изменённые сохраняются, отсутствующие не трогаются, а `pendingAutoSavePrompt` пишется
  в `storage.session` и показывается при следующем открытии приложения/попапа.
- **Оркестрация UI (M5-09, реализовано):** `src/ui/store.ts` перед явным `switchSession` и
  перед Apply при `autoSave = true` вызывает RPC `autoSave({ uiAvailable: true })`; при
  `missing` и политике `ask` показывает диалог и после ответа вызывает `autoSaveResolve`,
  затем `runSwitch`/`runApply`; при `trash`/`keep` без вопроса. `SwitchDialog`/`ApplyDialog`
  при включённом `autoSave` не показываются, ручной Pull и смена просматриваемой сессии
  автосохранение не запускают.
- Таймер (`chrome.alarms`) отложен; разрешение `alarms` не добавляется.

