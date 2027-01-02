# 03. Модель данных

Определения типов в коде: `src/core/types.ts` (этот документ — источник правды по смыслу и
инвариантам; при расхождении сначала обновляется документ).

## 3.1. Соглашения

- **ID** — строка, `crypto.randomUUID()`. Стабильна между устройствами и экспортами.
- **Время** — целое число, миллисекунды Unix (`Date.now()`).
- **`updatedAt`** — меняется при любом изменении сущности; используется для слияния импортов.
- **`sortKey`** — строка fractional indexing (`fractional-indexing`, алфавит base62).
  Для вставки в начало/середину/конец используются `generateKeyBetween` /
  `generateNKeysBetween`. Пустая строка не используется.
- **Синхронизируемые сущности** (экспортируются): `Session`, `TabGroup`, `TabRecord`,
  `FieldDef`, `TrashBatch`, `Tombstone`.
- **Локальные (не экспортируются)**: `LocalSettings`, `RuntimeState`, `activeSessionId`.

## 3.2. Сущности

### Session — рабочая сессия

```ts
interface Session {
  id: string;
  name: string;                 // по умолчанию «Основная», «Сессия N»
  sortKey: string;              // порядок в списке сессий
  createdAt: number;
  updatedAt: number;
  lastCapturedAt: number | null; // последний Pull
  lastAppliedAt: number | null;  // последний Apply
  view: ViewConfig;              // настройки отображения этой сессии
}
```

Активная сессия хранится отдельно — `activeSessionId` в `storage.local` (у каждого устройства
своя). Сессия без записей допустима (пустая новая сессия).

### TabGroup — группа вкладок

```ts
type GroupColor =
  | 'grey' | 'blue' | 'red' | 'yellow' | 'green' | 'pink' | 'purple' | 'cyan' | 'orange';

interface TabGroup {
  id: string;
  sessionId: string;
  name: string;                 // по умолчанию «Группа»
  color: GroupColor;
  collapsed: boolean;           // сохраняется из нативной группы, применяется обратно
  sortKey: string;              // позиция на верхнем уровне (вместе с одиночными записями)
  createdAt: number;
  updatedAt: number;
}
```

Группа принадлежит ровно одной сессии. Пустая группа допустима в базе (в браузере не
создаётся). Вложенных групп нет.

### TabRecord — запись вкладки

```ts
type FieldValue = string | number | boolean | string[] | null;

interface TabRecord {
  id: string;
  sessionId: string;
  groupId: string | null;       // null — верхний уровень
  url: string;                  // может быть пустой строкой только у «новой вкладки» браузера
  title: string;                // отображаемое название (пользовательское, если titleCustomized)
  originalTitle: string;        // последнее название из браузера/URL (на случай сброса переименования)
  titleCustomized: boolean;     // true — Pull не перезаписывает title
  faviconUrl: string | null;    // URL иконки (без data:-URL) или null; может устареть
  sortKey: string;              // см. 3.3
  pinned: boolean;
  favorite: boolean;
  read: boolean;
  custom: Record<string, FieldValue>; // ключ — id пользовательского поля
  createdAt: number;
  updatedAt: number;
}
```

Правила:

- `pinned === true` ⇒ `groupId === null`.
- `title` не пустой: при создании — из `tab.title`, иначе hostname/URL, иначе «Без названия».
- Переименование пользователем: `title = новое`, `titleCustomized = true`. Сброс (в будущем):
  `title = originalTitle || fallback`, `titleCustomized = false`.
- `faviconUrl` — подсказка; UI использует `_favicon` (Chromium) или заглушку, если иконка не
  загрузилась. `data:`-URL не хранятся: при миграции IDB 1→2 и при импорте такие значения
  заменяются на `null`. В экспорт попадает как есть (без `data:`-URL).
- Закрытие реальной вкладки в браузере не удаляет запись.

### ViewConfig — настройки вида сессии

```ts
type FieldId = string; // 'sys.title' | ... | uuid пользовательского поля

interface ViewConfig {
  mode: 'compact' | 'expanded';
  urlDisplay: 'hover' | 'under-title' | 'hidden';
  visibleFields: FieldId[];              // поля расширенного вида, в порядке показа
  fieldWidths: Record<FieldId, number>;  // px для табличного расширенного вида (опционально)
  sort: { fieldId: FieldId; direction: 'asc' | 'desc' } | null;
  pinnedCollapsed: boolean;              // секция «Закреплённые» свёрнута в панели сессии
}
```

Значения по умолчанию:

```ts
const DEFAULT_VIEW: ViewConfig = {
  mode: 'compact',
  urlDisplay: 'under-title',
  visibleFields: ['sys.url', 'sys.group', 'sys.pinned', 'sys.favorite', 'sys.read', 'sys.createdAt'],
  fieldWidths: {},
  sort: null,
  pinnedCollapsed: false,
};
```

Семантика:

- `compact` — строка: favicon, название, индикаторы (закреплена, избранное, прочитано,
  «не открыта в браузере»), URL согласно `urlDisplay`.
- `expanded` — таблица/карточки с колонками `visibleFields` (название всегда первое), значения
  можно редактировать (пользовательские поля и разрешённые системные).
- Скрытие поля = удаление из `visibleFields` (настройки вида). В компактном виде детали просто
  не показываются; расширенный вид показывает выбранные поля.
- `sort` влияет только на отображение и не меняет `sortKey`; ручной drag&drop при активной
  сортировке отключается (показывается подсказка).
- `pinnedCollapsed` хранит состояние сворачивания секции «Закреплённые» для панели сессии; при
  активном поиске секция временно разворачивается, чтобы найденные закреплённые записи были
  видны. В сессиях без поля оно нормализуется в `false`.

### FieldDef — пользовательское поле

```ts
type FieldType = 'text' | 'number' | 'checkbox' | 'select' | 'multiSelect' | 'date' | 'url';

interface SelectOption {
  id: string;
  name: string;
  color?: string; // токен цвета
}

interface FieldDef {
  id: string;         // UUID, он же ключ в TabRecord.custom
  name: string;       // «Статус», «Заметки»
  type: FieldType;
  options: SelectOption[]; // для select / multiSelect; иначе []
  createdAt: number;
  updatedAt: number;
}
```

Системные поля заданы в коде (`src/core/fields.ts`) и не хранятся в `fields`:

| ID | Название | Тип значения | Редактируемое | Комментарий |
|---|---|---|---|---|
| `sys.title` | Название | string | Да (переименование) | Всегда показывается |
| `sys.url` | Ссылка | string (url) | В MVP — нет (меняется Pull) | Копируется в буфер |
| `sys.group` | Группа | string \| null (название) | Через drag&drop | — |
| `sys.pinned` | Закреплена | boolean | Да | Флаг |
| `sys.favorite` | Избранное | boolean | Да | Флаг |
| `sys.read` | Прочитано | boolean | Да | Флаг |
| `sys.createdAt` | Создана | number (date) | Нет | — |

Пользовательские поля:
- `text` — строка; `url` — строка (валидный http/https/file URL или пустая);
- `number` — конечное число или null;
- `checkbox` — boolean;
- `select` — `option.id` или null;
- `multiSelect` — массив уникальных `option.id`;
- `date` — epoch ms или null.
Отсутствующее значение — `undefined`/`null`; пустые значения не хранятся в `custom`
(кроме `false`/`0`/`''`, которые допустимы).

### TrashBatch — запись корзины

```ts
interface TrashBatch {
  id: string;
  createdAt: number;
  label: string;              // «3 вкладки», «Группа „Работа“», «Закрыты при применении»
  originSessionId: string;
  originSessionName: string;  // снимок имени на случай переименования/удаления
  groups: TabGroup[];         // снимки групп (для группы с вкладками)
  tabs: TabRecord[];          // снимки записей
}
```

- Удаление выбранных вкладок → один пакет с `tabs` (и не входит `groups`).
- Удаление группы → пакет с `groups: [group]` и всеми `tabs` этой группы.
- Закрытие лишних реальных вкладок при Apply → пакет «Закрыты при применении» с записями,
  созданными из live-вкладок (новые ID).
- Восстановление удаляет пакет и возвращает сущности в `originSessionId` (сущности с теми же ID;
  группы, если их уже нет; записи — в конец своих контейнеров; `updatedAt = now`).
- Очистка корзины удаляет пакеты навсегда и пишет `Tombstone` на каждую сущность.
- **Автоочистка (OPT-03).** Корзина ограничена по возрасту и количеству пакетов: политика —
  `src/core/trash.ts` (`TRASH_MAX_AGE_DAYS = 30`, `TRASH_MAX_BATCHES = 50`,
  `TRASH_DAY_MS = 24 * 60 * 60 * 1000`, чистые функции `planTrashCleanup` и
  `tombstonesForBatch`). Пакеты с `createdAt < now - 30 дней` удаляются (пакет ровно на границе
  30 дней остаётся); из оставшихся сохраняются 50 самых новых по `createdAt` (при равенстве —
  по `id` по возрастанию для детерминизма). На каждую вкладку (`entityType: 'tab'`) и группу
  (`entityType: 'group'`) удалённых пакетов пишется `Tombstone` с `deletedAt = now`; дубли
  схлопываются по `id` с максимальным `deletedAt`. Автоочистка выполняется в очереди сервиса
  после каждого добавления пакета (`deleteTabs`, `deleteGroup`, закрытие лишних вкладок в
  `apply`), после `importData` и один раз при первом вызове `handle` после пробуждения Service
  Worker. Ручная очистка (`clearTrash`) использует те же `tombstonesForBatch`.

### Tombstone — надгробие удаления

```ts
interface Tombstone {
  id: string;                 // `${entityType}:${entityId}`
  entityType: 'session' | 'group' | 'tab' | 'field';
  entityId: string;
  deletedAt: number;          // время удаления (мс); при дублях остаётся максимальное значение
}
```

Нужны для будущего слияния импортов: не дают старой копии воскресить удалённую сущность.
Создаются при очистке корзины (ручной и автоматической по лимитам 30 дней / 50 пакетов; для
вкладок и групп — `deletedAt = now`, `id = "${entityType}:${entityId}"`, без дублей) и при
будущем удалении сессий/полей. При восстановлении сущности соответствующий tombstone удаляется.

## 3.3. Модель порядка

```
Плоский порядок сессии:
  1. Закреплённые записи (pinned = true, groupId = null) — по sortKey.
  2. Верхнеуровневые элементы — по sortKey:
       • одиночная запись (pinned = false, groupId = null), либо
       • группа → все её записи (groupId = group.id) по их sortKey.
```

- `sortKey` записи на верхнем уровне и `sortKey` группы живут в одном пространстве ключей.
- `sortKey` записи внутри группы — отдельное пространство ключей этой группы.
- При переносе записи из группы на верхний уровень ей назначается ключ между соседями
  верхнего уровня; при переносе в группу — ключ среди записей этой группы.
- При переносе/копировании между сессиями (`src/core/transfer.ts`, M5-05) записи встают в
  выбранный контейнер целевой сессии (`top`, конкретная группа, `before`/`after` якоря) с
  ключом между соседями; закреплённые вкладки верхнеуровневой цели попадают в закреплённую
  зону. Группа переносится/копируется целиком на верхний уровень, её вкладки получают свежие
  уникальные ключи в пространстве группы с сохранением относительного порядка. `pinned → groupId = null`:
  закреплённую вкладку нельзя поместить в группу, группу — в группу, обычные вкладки — в
  закреплённую зону (элементы пропускаются).
- При закреплении запись покидает группу (`groupId = null`) и получает ключ в закреплённой зоне
  (в конец зоны, если не указана позиция). При откреплении — ключ в конец верхнего уровня.
- Пустые группы имеют `sortKey` верхнего уровня и отображаются в списке.
- Функции ядра: `sortByKey`, `buildFlatOrder(tabs, groups)`, `keysBetween(prev, next, n)`,
  `needsRebalance`, `planRebalance` (алиас `rebalanceKeys`, оба экспортируются из
  `src/core/order.ts`).
- **Перебалансировка ключей (OPT-06).** Порог длины — `MAX_SORT_KEY_LENGTH = 32`;
  `needsRebalance(items, maxLength = MAX_SORT_KEY_LENGTH)` возвращает `true`, если в наборе
  есть дубль `sortKey` или длина какого-либо ключа больше порога. `planRebalance` — чистая
  функция: при отсутствии необходимости возвращает `[]`; иначе сортирует элементы через
  `sortByKey` (`sortKey`, при равенстве — `id`), назначает последовательные короткие ключи
  через `keysBetween(null, null, n)`/`assignSequentialKeys` и возвращает только изменившиеся
  пары `{ id, sortKey }` (порядок элементов сохраняется, вход не мутируется).
- **Контейнеры перебалансировки в сервисе:** закреплённые записи (`pinned && groupId === null`);
  верхний уровень — незакреплённые записи с `groupId === null` вместе со всеми группами сессии
  (общее пространство ключей); записи каждой группы (`!pinned && groupId === group.id`).
  Чистая функция `planSessionRebalance(tabs, groups)` в `src/core/rebalance.ts` возвращает
  изменившиеся пары `{ id, sortKey }` для всех контейнеров сессии; приватный
  `rebalanceSessionIfNeeded(sessionId)` читает `tabs` и `groups` сессии, применяет
  `planSessionRebalance` и пишет изменённые сущности **одной** `readwrite`-транзакцией с
  `updatedAt = Date.now()` только для изменённых; если изменений нет, в БД не пишет. Сервис
  вызывает перебалансировку после `moveTabs` и `captureInternal` (Pull, включая вызовы из
  `switchSession` и `apply` с `addNewLive = true`). При коротких уникальных ключах
  перебалансировка — no-op; RPC-контракты и отчёты (`MoveReport`, `CaptureReport`) не меняются.
  Для `transferRecords`/`pasteTabs` (M5-05) перебалансировка целевой сессии выполняется до и
  после вставки в памяти и записывается **в той же** readwrite-транзакции, что и перенесённые
  или скопированные записи (`updatedAt = now`).

## 3.4. Инварианты

1. `TabGroup.sessionId` и `TabRecord.sessionId` ссылаются на существующую сессию.
2. `TabRecord.groupId` — либо `null`, либо id группы той же сессии.
3. `pinned → groupId === null`.
4. Внутри одного контейнера (закреплённая зона, верхний уровень, конкретная группа) `sortKey`
   уникальны. Пустые строки запрещены. Дубли или длина ключа больше
   `MAX_SORT_KEY_LENGTH = 32` — признак необходимости перебалансировки контейнера
   (`needsRebalance`); после `moveTabs`, Pull и transfer-операций (`transferRecords`/
   `pasteTabs`, в той же транзакции) сервис перебалансирует затронутые контейнеры.
5. `TrashBatch.tabs/groups` — самодостаточные снимки; их `sessionId` не обязан существовать.
6. `title` не пустой; `url` — строка.
7. `ViewConfig.visibleFields` содержит только известные системные или существующие
   пользовательские поля (неизвестные отфильтровываются при чтении/импорте).
8. Одна активная сессия на устройство; `activeSessionId` либо `null`, либо id существующей сессии.
9. Привязки runtime не ссылаются на несуществующие записи (чистятся при каждом сопоставлении).

## 3.5. IndexedDB

База: `wtabs`, версия 2.

| Хранилище | keyPath | Индексы | Значение |
|---|---|---|---|
| `sessions` | `id` | — | `Session` |
| `groups` | `id` | `bySession` → `sessionId`; `bySessionSort` → `['sessionId', 'sortKey']` | `TabGroup` |
| `tabs` | `id` | `bySession` → `sessionId`; `bySessionSort` → `['sessionId', 'sortKey']` | `TabRecord` |
| `fields` | `id` | — | `FieldDef` |
| `trash` | `id` | — | `TrashBatch` |
| `tombstones` | `id` | — | `Tombstone` |
| `meta` | `key` | — | `{ key: string; value: unknown }` |

Записи `meta`: `schemaVersion` (число, = `CURRENT_SCHEMA_VERSION` = 2), `initializedAt` (время
первого запуска).

`getTabsBySession` и `getGroupsBySession` читают индекс `bySessionSort` с диапазоном
`IDBKeyRange.bound([sessionId, ''], [sessionId, '\uffff'])` — записи приходят в порядке
`sortKey`. Индекс `bySession` оставлен для совместимости и `getTabCountsBySession()`.

Миграции выполняются в `upgrade(db, oldVersion, newVersion, tx)` при открытии БД, в одной
транзакции `versionchange` (без внешних `await`, которые могут закрыть транзакцию):

- `oldVersion < 1` — создание хранилищ и индексов `bySession` на `tabs` и `groups`;
- `oldVersion < 2` — создание составных индексов `bySessionSort` (`['sessionId', 'sortKey']`) на
  `tabs` и `groups`; курсором по `tabs` и `trash` поле `faviconUrl` со схемой `data:`
  заменяется на `null` (в `trash` — у вкладок `batch.tabs`; изменённые пакеты записываются
  обратно).

`ensureSchemaVersion()` вызывается сервисом после `getDb()`: читает `meta.schemaVersion`, создаёт
`initializedAt`, если его нет; если `schemaVersion` отсутствует или меньше
`CURRENT_SCHEMA_VERSION` — записывает актуальное значение; если значение больше текущего
(откат расширения) — не перезаписывает его и выводит `console.warn`. Ошибка `openDB` сбрасывает
кеш подключения в `getDb`, поэтому следующий вызов повторяет открытие. Миграция данных
происходит именно в `upgrade`, а `ensureSchemaVersion` только синхронизирует `meta`. Экспортный
`schemaVersion` меняется независимо от версии IDB.

## 3.6. Локальное состояние

### `chrome.storage.local` (ключ `settings`, `activeSessionId`)

```ts
interface LocalSettings {
  theme: 'light' | 'dark' | 'system';
  uiKit: 'flat' | 'contrast' | 'tree' | 'cards' | 'mixed' | 'unified';
  sessionSwitchMode: 'ask' | 'save-and-switch' | 'switch-without-saving';
  sessionDisplay: 'list' | 'tabs';
  paneLayout: 1 | 2;
  confirmApply: boolean;
  /** Включать корзину в файл резервной копии (локально, не экспортируется). */
  includeTrashInExport: boolean;
  /** Сжимать файл резервной копии gzip (локально, не экспортируется). */
  compressExport: boolean;
  /** Форматировать JSON резервной копии с отступами (локально, не экспортируется). */
  prettyExport: boolean;
  /** M5-07: автосохранение активной сессии (локально, не экспортируется). */
  autoSave: boolean;
  /** M5-07: что делать с отсутствующими в браузере вкладками (локально, не экспортируется). */
  autoSaveMissingPolicy: 'ask' | 'trash' | 'keep';
}
const DEFAULT_SETTINGS: LocalSettings = {
  theme: 'system',
  uiKit: 'flat',
  sessionSwitchMode: 'ask',
  sessionDisplay: 'list',
  paneLayout: 1,
  confirmApply: true,
  includeTrashInExport: true,
  compressExport: false,
  prettyExport: true,
  autoSave: false,
  autoSaveMissingPolicy: 'ask',
};
```

`compressExport` — локальная настройка транспорта (по умолчанию `false`): в файл резервной
копии не попадает и на `schemaVersion` и структуру формата не влияет.

`prettyExport` — локальная настройка сериализации JSON (по умолчанию `true`): читаемый JSON с
отступами 2 пробела и переносами строк; при `false` — компактный JSON без отступов. В файл
резервной копии не попадает, на `schemaVersion` и структуру формата не влияет; значение
санитизируется как boolean (неверный тип → значение по умолчанию), `updateSettings` принимает
только boolean.

`uiKit` — локальная настройка оформления (в файл резервной копии не попадает): допустимые
значения — `UI_KITS` (`flat` по умолчанию, `contrast`, `tree`, `cards`, `mixed`, `unified`);
неизвестное значение при чтении сбрасывается в `flat`, `updateSettings` принимает только id из
списка. Схема IndexedDB и формат экспорта не меняются.

`autoSave` и `autoSaveMissingPolicy` (M5-07, реализовано) — локальные настройки автосохранения
активной сессии: в файл резервной копии не попадают, на `schemaVersion` и структуру формата не
влияют, миграция IndexedDB не требуется. `autoSave` санитизируется как boolean (по умолчанию
`false`), `autoSaveMissingPolicy` — только `'ask' | 'trash' | 'keep'` (по умолчанию `'ask'`);
RPC `updateSettings` принимает для них только валидные значения, неверные игнорирует.

`viewedSessionId` (M5-01) — **не** поле БД и не ключ `storage.local`/`storage.session`: это
локальное состояние UI-стора (какая сессия открыта на просмотр). В `storage.local` по-прежнему
хранится только `activeSessionId` — активная (браузерная) сессия.

### `chrome.storage.session` (ключ `runtime`)

```ts
interface PendingAutoSavePrompt {
  sessionId: string;
  missing: Array<{ recordId: string; title: string; url: string }>;
  createdAt: number;
}

interface RuntimeState {
  managedWindowId: number | null;
  bindings: Record<string, number>;        // recordId → native tab id
  groupBindings: Record<string, number>;   // groupId → native group id
  orphanBindings: Record<string, number>;  // recordId → native tab id для записей, удалённых в корзину,
                                           // чьи реальные вкладки ещё открыты
  /** M5-08: отложенный вопрос автосохранения; локально, не экспортируется. */
  pendingAutoSavePrompt?: PendingAutoSavePrompt | null;
}
```

`pendingAutoSavePrompt` заполняется сервисом (M5-08), когда при включённом `autoSave` есть
отсутствующие в браузере вкладки, а UI не может показать вопрос сразу: новые/изменённые
вкладки уже сохранены, отсутствующие не тронуты. Вопрос показывается при следующем открытии
приложения/попапа и очищается после ответа пользователя (`autoSaveResolve`). Схема IndexedDB не
меняется.

**Потеря `groupBindings`.** `storage.session` очищается при перезапуске браузера и обновлении
расширения. При следующем Pull live-группы без привязки сопоставляются с существующими
группами WTabs по сопоставленным вкладкам или по названию (см. `02-architecture.md` §2.6), а не
создаются заново — иначе старые группы оставались бы пустыми дублями.

**`orphanBindings` (осиротевшие привязки).** Когда запись (или группа целиком) удаляется в
корзину, её реальная вкладка остаётся открытой в браузере до ближайшего Apply. Привязка
переносится из `bindings` в `orphanBindings`:

- `Pull` игнорирует осиротевшие привязки: вкладка считается новой live-вкладкой и при Pull
  создаётся новая запись (старая остаётся в корзине);
- `Apply` закрывает осиротевшую вкладку, но **не** добавляет её повторно в корзину (снимок уже
  там);
- восстановление записи из корзины возвращает её в `bindings` (или сопоставляется заново по
  URL) и удаляет из `orphanBindings`;
- при закрытии вкладки браузером или переключении сессии осиротевшие привязки очищаются.

**Перенос между сессиями (M5-05).** При переносе записей/групп из активной сессии в другую
(`transferRecords`, `mode: 'move'`) сервис удаляет `bindings` (и `orphanBindings`, если есть)
перенесённых вкладок и `groupBindings` перенесённых групп: live-вкладка становится новой для
активной сессии. При копировании (`copy`/`pasteTabs`) и при переносе из неактивной сессии
runtime не меняется, копии привязок не получают.

### Снимок состояния для UI (`getSnapshot`)

```ts
interface SessionSummary extends Session { tabCount: number; }

interface Snapshot {
  activeSessionId: string | null;
  sessions: SessionSummary[];
  groups: TabGroup[];          // активной сессии
  tabs: TabRecord[];           // активной сессии
  fields: FieldDef[];          // пользовательские поля (глобальные)
  trashCount: number;          // число пакетов в корзине; список — отдельный RPC getTrash
  live: LiveTab[];             // управляемое окно (без служебных вкладок)
  newLive: LiveTab[];          // live-вкладки без пары в базе (баннер «Новые вкладки»)
  missingIds: string[];        // id записей активной сессии, отсутствующих в браузере
  diff: DiffSummary;
  settings: LocalSettings;
  activeView: ViewConfig | null;
}
```

Пакеты корзины в `Snapshot` не входят: `getSnapshot` отдаёт только `trashCount`, а список
`TrashBatch[]` (сортировка по `createdAt` по убыванию) возвращает RPC `getTrash` по требованию
UI. `Snapshot.trashCount` и `SessionSummary.tabCount` всегда согласованы с БД.

UI сам строит `view` из `activeView`; локальные временные переключатели (например, поиск)
живут в сторе и не сохраняются.

### Детали произвольной сессии (`getSessionDetails`, M5-01)

```ts
interface SessionDetails {
  session: Session;
  groups: TabGroup[];
  tabs: TabRecord[];
  view: ViewConfig | null;
}
```

Read-only RPC `getSessionDetails(sessionId)` возвращает состав просматриваемой/раскрываемой
сессии, не меняя `Snapshot` и не рассылая `state-changed`. `Snapshot` по-прежнему описывает
активную сессию (`groups`, `tabs`, `activeView`, `live`, `missingIds`, `diff`).

## 3.7. Формат экспорта / импорта

Текущая версия формата — **v2** (`EXPORT_FORMAT = 'wtabs-backup'`,
`EXPORT_SCHEMA_VERSION = 2` в `src/core/export-format.ts`; `ExportFile` — алиас
`ExportFileV2`). Сериализация файла — чистая функция `formatExportJson(file, pretty)` в
`src/core/export-format.ts`: при `pretty = true` — читаемый JSON с отступами 2 пробела и
переносами строк (`JSON.stringify(file, null, 2)`), при `pretty = false` — компактный JSON без
отступов (`JSON.stringify(file)`). Обе формы парсятся в один и тот же объект и не меняют
конверт, `schemaVersion: 2`, `meta` и `data`; выбор задаётся локальной настройкой
`LocalSettings.prettyExport` (по умолчанию `true`). Опционально тот же JSON (читаемый или
компактный) может быть сжат gzip как транспорт (`.json.gz`): это не новый формат и не новая
версия схемы — `schemaVersion` остаётся `2`, конверт и `data` не меняются.

```json
{
  "format": "wtabs-backup",
  "schemaVersion": 2,
  "exportedAt": 1790000000000,
  "appVersion": "0.3.0",
  "meta": {
    "includeTrash": true,
    "counts": {
      "sessions": 1,
      "groups": 1,
      "tabs": 2,
      "fields": 1,
      "trash": 1,
      "tombstones": 1
    }
  },
  "data": {
    "sessions": [],
    "groups": [],
    "tabs": [],
    "fields": [],
    "trash": [],
    "tombstones": []
  }
}
```

- `data` — те же синхронизируемые коллекции (`sessions`, `groups`, `tabs`, `fields`, `trash`,
  `tombstones`); `activeSessionId`, настройки устройства (включая `includeTrashInExport`,
  `compressExport`, `prettyExport`) и runtime в файл не попадают.
- `meta.includeTrash` — признак того, запрошена ли корзина при экспорте. При
  `includeTrash = false` сервис возвращает `data.trash = []` и `meta.includeTrash = false`;
  `tombstones` включаются всегда.
- `meta.counts` — справочные фактические количества сущностей в `data` (для предпросмотра).
  При импорте авторитетны массивы `data`, счётчики пересчитываются; расхождение `meta.counts`
  с длинами массивов ошибкой не является. Валидация v2: `meta` обязан быть объектом с
  boolean `includeTrash` и числовыми `counts` (все шесть полей) — иначе `IMPORT_INVALID`.
- Экспорт читает все шесть хранилищ IDB **одной readonly-транзакцией**; `sessions`/`groups`
  упорядочены по `sortKey`, `tabs` — детерминированно (`sessionId`, затем `sortKey`, затем
  `id`), `fields`/`trash`/`tombstones` — в исходном порядке чтения.
- Имя файла: `wtabs-backup-YYYY-MM-DD_HHMM.json` (при `compressExport = true` —
  `wtabs-backup-YYYY-MM-DD_HHMM.json.gz`, MIME `application/gzip`; время — чтобы копии за один
  день не перезаписывали друг друга); UI скачивает через Blob + `<a download>`. Внутри
  `.json.gz` — UTF-8 JSON в выбранном формате (`prettyExport`); при ошибке сжатия
  сохраняется `.json` с тем же отформатированным JSON.
- Миграция **v1 → v2** (`migrateExport_1_to_2`, чистая функция): `data` не меняется,
  `exportedAt`/`appVersion` сохраняются, добавляется
  `meta = { includeTrash: data.trash.length > 0, counts по data }`.
  `migrateExportToCurrent` / `normalizeExportFile` принимают v1 и v2; версия > 2 или нечисловая →
  `IMPORT_VERSION`, неверный `format` → `IMPORT_INVALID`.
- Favicon — строка URL или `null`; тяжёлые `data:`-URL не генерируются намеренно, не хранятся в
  БД (очистка при миграции IDB 1→2) и не попадают в экспорт. При импорте `faviconUrl`,
  начинающийся с `data:`, молча заменяется на `null` (не считается в `skipped`).
- Импорт, режим **replace** (MVP):
  1. UI: перед чтением файла проверить размер: `file.size > 50 МБ`
     (`MAX_IMPORT_FILE_BYTES` в `src/core/import.ts`) → показать тост «Файл больше 50 МБ —
     импорт невозможен.», файл не читать. Затем прочитать `file.arrayBuffer()`: если первые два
     байта — сигнатура gzip `0x1f 0x8b`, распаковать через `DecompressionStream('gzip')`
     (`gunzipBytes`) с лимитом распакованного размера `MAX_IMPORT_FILE_BYTES` (превышение
     прерывает распаковку до записи в БД), иначе декодировать байты как UTF-8. Формат
     определяется только по сигнатуре, не по расширению: обычный `.json` и `.json.gz` (включая
     файлы с переименованным расширением) импортируются одинаково. Повреждённый gzip или
     превышение лимита распаковки → понятный тост без изменения БД. Далее текст передаётся в
     `prepareImportFromText` и парсится как JSON; ошибка парсинга → `IMPORT_INVALID`. Проверка
     версии в предпросмотре делегируется `migrateExportToCurrent`.
  2. Проверку конверта и нормализацию выполняет чистое ядро `normalizeExportFile`
     (`src/core/import.ts`): `migrateExportToCurrent` проверяет `format === 'wtabs-backup'` →
     иначе `IMPORT_INVALID`; `schemaVersion` 1 (миграция v1 → v2) или 2 → иначе
     `IMPORT_VERSION`; валидность `meta` у v2 → иначе `IMPORT_INVALID`; затем наличие массивов
     `sessions/tabs/groups` → иначе `IMPORT_INVALID`; общий лимит сущностей
     `MAX_IMPORT_ENTITIES = 200 000` (включая вложенные `trash[].groups/tabs`) → иначе
     `IMPORT_INVALID`.
  3. Правила нормализации сущностей (битые сущности отбрасываются с `skipped += 1`, файл целиком
     из-за них не отклоняется):
     - нет/пустой `id` или дубль `id` → сущность отбрасывается, `skipped += 1`;
     - ссылка на несуществующую сессию (у группы или вкладки) → сущность отбрасывается,
       `skipped += 1`;
     - группа из чужой сессии у вкладки → вкладка остаётся, `groupId = null`;
     - `pinned = true` и `groupId != null` → `groupId = null`;
     - пустой `sortKey` → детерминированный ключ (`a0` и т.п.);
     - дубли `sortKey` в одном контейнере (закреплённые; верхний уровень `tabs + groups`;
       записи конкретной группы; снимки корзины) → переиндексация ключей только этого
       контейнера: сортировка по `sortKey`, затем `id`, и `assignSequentialKeys` (инвариант
       §3.4.4);
     - `url` вкладки в `tabs` и `trash[].tabs` со схемой `javascript:` или `data:` (без учёта
       регистра, пробелов и управляющих символов) → вкладка отбрасывается, `skipped += 1`;
       в снимке корзины запись удаляется из `trash[].tabs`;
     - `faviconUrl` с `data:` → молча `null` (не `skipped`);
     - `custom`: ключ должен существовать среди импортированных `fields`, значение — совпадать
       с типом поля: `text`/`url` — строка (для `url` запрещены `javascript:`/`data:`);
       `number`/`date` — конечное число; `checkbox` — boolean; `select` — строка, равная
       `option.id`; `multiSelect` — массив уникальных строк из `option.id`; `null` допустим для
       `select`/`multiSelect`/`number`/`date`. Неизвестный ключ или неверное значение молча
       отбрасываются. `fields` нормализуются до `tabs`, а пакеты `trash` — с уже собранным
       списком `fields`;
     - невалидные `options` у поля отбрасываются молча (как и раньше);
     - `tombstones`: допустимый `entityType`, непустые `id`/`entityId` и
       `id === "${entityType}:${entityId}"`; иначе запись отбрасывается, `skipped += 1`
       (дубли `id` также учитываются в `skipped`);
     - невалидный пакет `trash` (нет `id`/`originSessionId`, дубль `id`) → отбрасывается,
       `skipped += 1`; битые вложенные группы/вкладки удаляются из снимка и учитываются в
       `skipped`;
     - `ViewConfig.visibleFields` фильтруется по известным системным и импортированным
       пользовательским полям.
  4. В одной readwrite-транзакции очистить `sessions/groups/tabs/fields/trash/tombstones` и
     записать нормализованные данные. Валидация выполняется до записи: при ошибке конверта,
     версии или лимита текущие данные БД не меняются.
  5. Сбросить runtime-привязки; `activeSessionId` = текущая, если она есть в новом наборе,
     иначе первая сессия или `null`.
  6. Вернуть `{ sessions, tabs, groups, fields, trash, skipped }`.
- Экспорт: `getSnapshot`-независимый; сервис `exportData(includeTrash)` читает все шесть
  хранилищ IDB одной readonly-транзакцией, формирует `ExportFileV2` (компактный JSON), UI
  скачивает через Blob + `<a download>`. Флаг `includeTrash` берётся из локальной настройки
  `includeTrashInExport` (по умолчанию `true`) и действует одинаково для обычного и gzip-режима.
  При `compressExport = true` UI сериализует `ExportFileV2` компактно (`JSON.stringify(file)` без
  отступов), кодирует в UTF-8 и сжимает gzip через `CompressionStream('gzip')`
  (`src/ui/export-bytes.ts`); при ошибке сжатия показывает тост и выполняет fallback на обычный
  несжатый `.json`. Если `CompressionStream` недоступен, экспорт также остаётся обычным `.json`.
- Импорт, режим **merge** (v0.3, проектируется сейчас):
  - объединение по `id`; для сущностей с `updatedAt` побеждает запись с большим `updatedAt`
    (при равенстве — локальная);
  - сущность, для которой есть tombstone с `deletedAt ≥ updatedAt`, не импортируется
    (и локальная удаляется);
  - группы/записи, ссылающиеся на отсутствующие сессии, отбрасываются;
  - `trash` объединяется по `id` (побеждает новая `createdAt`), пустые/поглощённые пакеты
    убираются после проверки tombstone;
  - в конце — отчёт о конфликтах (сколько записей взято из файла, сколько локальных сохранено).
