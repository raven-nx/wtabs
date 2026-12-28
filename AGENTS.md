# AGENTS.md — правила для ИИ-агентов в репозитории WTabs

## Что это

WTabs — браузерное расширение (WXT + Vue 3 + TypeScript + IndexedDB) для управления вкладками
через локальную базу данных. Документация — источник правды.

## Порядок чтения перед задачей

1. Этот файл.
2. `docs/02-architecture.md` (правила слоёв, алгоритмы Pull/Apply, RPC).
3. `docs/03-data-model.md` (сущности, инварианты, IDB, экспорт).
4. `docs/04-functional-spec.md` — требования с ID из задачи.
5. `docs/05-ui-spec.md` — если задача про интерфейс.
6. `docs/06-roadmap.md` — текущая задача и её критерии приёмки (только незакрытые/частичные
   задачи; история — в `CHANGELOG.md`).
7. `docs/07-ai-development-guide.md` — как отчитываться и проверять.

`docs/archive/` — только история: архивные документы при работе **не читают и не обновляют**.

## Жизненный цикл документов

Документы живут вместе с кодом: задача не считается завершённой, пока документация не отражает
новое состояние. При завершении **любой** задачи обязательно:

- [ ] Обновить статус в `docs/06-roadmap.md`: `Готово` / `Частично` / `Не начато`. Полностью
      закрытую задачу (или этап) убрать из активной таблицы, оставив краткий итог и ссылку на
      `CHANGELOG.md`; подробности в roadmap не дублировать.
- [ ] Добавить запись в `CHANGELOG.md` (в `[Unreleased]` или в текущую версию, если она явно
      указана в задаче) одной строкой в формате Keep a Changelog (`Added` / `Changed` /
      `Fixed` / `Security`). Версию приложения (`package.json`, `APP_VERSION`) менять только
      по явному указанию.
- [ ] Обновить затронутые разделы `docs/02-architecture.md`, `docs/03-data-model.md`,
      `docs/04-functional-spec.md`, `docs/05-ui-spec.md`.
- [ ] Если задача велась по отдельному плану в `docs/` — перенести его в `docs/archive/`
      (`git mv` + баннер «АРХИВ, выполнено» вверху со ссылкой на `CHANGELOG.md`), а не
      оставлять среди активных документов. Порядок — в `docs/archive/README.md`.
- [ ] При изменении состава документов обновить `README.md` (карту документации) и все ссылки.
- [ ] `docs/archive/` — только история: архивные документы **не читать и не редактировать**.

## Команды

```bash
npm run dev             # dev-сборка Chromium (.output/chrome-mv3)
npm run build           # production Chromium
npm run build:firefox   # production Firefox
npm run typecheck       # vue-tsc --noEmit
npm test                # vitest run
```

Перед завершением задачи обязательно: `npm run typecheck`, `npm test`, `npm run build`.

## Архитектурные правила (нарушать нельзя)

- **Single writer.** UI (`src/ui`, `entrypoints/app`, `entrypoints/popup`) не пишет в IndexedDB и
  не вызывает `tabs.*`/`tabGroups.*` для изменений. Только RPC в Service Worker:
  `src/ui/rpc-client.ts` → `src/service/service.ts`.
- **Ядро чистое.** `src/core/*` не импортирует `browser`/`chrome`, DOM, Vue, `idb`. Только
  чистые функции и типы; всё покрывается юнит-тестами в `tests/`.
- **Один код для Chromium/Firefox.** Различия браузеров — только в `src/browser/adapter.ts` и
  через `capabilities`. `tabGroups` может отсутствовать.
- **Состояние SW не в памяти.** Всё, что должно пережить выгрузку Service Worker, хранится в
  IndexedDB (`src/storage`) или `browser.storage.local/session`.
- **Мутации — через очередь** `WTabsService.enqueue`. Никаких параллельных Pull/Apply.
- **Pull/Apply идемпотентны.** Apply не удаляет записи из базы; неоткрывающиеся URL — в
  `skipped`. Закрываемые при Apply лишние вкладки сохраняются в корзину.
- **Порядок** — только fractional indexing через хелперы `src/core/order.ts`. Инварианты из
  `docs/03-data-model.md` §3.4 обязательны (`pinned → groupId === null` и др.).
- **Схему IDB/экспорта** менять только с обновлением `docs/03-data-model.md` и миграцией.

## Безопасность и приватность

- Никаких сетевых запросов, `fetch` на внешние домены, CDN, внешних шрифтов, телеметрии.
- Никаких `eval`, `new Function`, удалённого кода, `v-html`.
- Не добавлять разрешения манифеста без явного согласования. `host_permissions` не нужны.
- URL для `tabs.create`/открытия валидировать: запрещены `javascript:`, `data:`.
- Импорт JSON валидировать до записи в БД; при ошибке данные не менять.

## Код и стиль

- TypeScript strict; `any` в новом коде не использовать (для внешних данных — `unknown` +
  валидация).
- Vue 3: `<script setup lang="ts">`, Composition API. Без Pinia, vue-router и тяжёлых UI-библиотек.
- Идентификаторы в коде — английские; тексты интерфейса — русские, в `src/ui/texts.ts`;
  комментарии и документация — русские.
- Стили — только через CSS-переменные `var(--wt-*)` из `src/ui/theme.css`; обе темы и оба кита.
- Импорты — относительные внутри `src/` (или через алиас WXT, если он настроен).
- Не оставлять `console.log` в UI (кроме `console.error` для ошибок).
- Новые зависимости — только после согласования; предпочтительны существующие (`vue`, `idb`,
  `fractional-indexing`, dev: `vitest`).

## Где что лежит

- `src/core/types.ts` — модель данных; `src/core/fields.ts` — системные поля и значения;
  `src/core/order.ts` — порядок; `src/core/reconcile.ts` — сопоставление и diff;
  `src/core/plan.ts` — плоский порядок и неоткрывающиеся URL; `src/core/selection.ts` — выделение.
- `src/storage/db.ts` — схема IndexedDB; `src/storage/repositories.ts` — CRUD и настройки.
- `src/browser/adapter.ts` — доступ к вкладкам/группам/окнам.
- `src/service/rpc.ts` — типы протокола; `src/service/service.ts` — бизнес-логика.
- `entrypoints/background.ts` — порт, события вкладок, запуск сервиса.
- `entrypoints/app/` — страница приложения; `entrypoints/popup/` — попап.
- `src/ui/` — RPC-клиент, стор, тема, тексты, компоненты.
- `tests/` — юнит-тесты и интеграционные тесты сервиса (Vitest, `fake-indexeddb`).
- `docs/` — активная спецификация (`01`–`07`); при изменении поведения обновить
  соответствующий документ, статус в `docs/06-roadmap.md` и запись в `CHANGELOG.md`.
- `CHANGELOG.md` — история изменений по версиям (Keep a Changelog).
- `docs/archive/` — архив выполненных планов (только история, не читается и не обновляется).

## Отчёт о задаче

В конце ответа укажите: что изменено (файлы), какие проверки запущены и их результат, что
нужно проверить вручную в браузере, какие документы обновлены (включая `docs/06-roadmap.md`,
`CHANGELOG.md` и при необходимости `docs/archive/`). Если что-то не сделано или остались
вопросы — перечислите явно.
