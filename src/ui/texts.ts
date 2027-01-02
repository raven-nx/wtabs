// Тексты интерфейса WTabs (русский язык). Формат — простые функции и объект `t`.

import type {
  ApplyReport,
  CaptureReport,
  DiffSummary,
  GroupColor,
  ImportReport,
  LocalSettings,
  TabRecord,
  TransferReport,
} from '../core/types';

export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

export const recordsCount = (n: number): string => `${n} ${plural(n, 'запись', 'записи', 'записей')}`;
export const tabsCount = (n: number): string => `${n} ${plural(n, 'вкладка', 'вкладки', 'вкладок')}`;
export const groupsCount = (n: number): string => `${n} ${plural(n, 'группа', 'группы', 'групп')}`;
export const batchesCount = (n: number): string => `${n} ${plural(n, 'пакет', 'пакета', 'пакетов')}`;

export const GROUP_COLOR_NAMES: Record<GroupColor, string> = {
  grey: 'Серая',
  blue: 'Синяя',
  red: 'Красная',
  yellow: 'Жёлтая',
  green: 'Зелёная',
  pink: 'Розовая',
  purple: 'Фиолетовая',
  cyan: 'Бирюзовая',
  orange: 'Оранжевая',
};

export const SWITCH_MODE_LABELS: Record<LocalSettings['sessionSwitchMode'], string> = {
  ask: 'Спрашивать при переключении',
  'save-and-switch': 'Сохранять текущую сессию и переключаться',
  'switch-without-saving': 'Переключаться без сохранения',
};

export const AUTO_SAVE_MISSING_POLICY_LABELS: Record<LocalSettings['autoSaveMissingPolicy'], string> = {
  ask: 'Спрашивать',
  trash: 'В корзину',
  keep: 'Оставить как не открытые',
};

export const THEME_LABELS: Record<LocalSettings['theme'], string> = {
  system: 'Как в системе',
  light: 'Светлая',
  dark: 'Тёмная',
};

export const KIT_LABELS: Record<LocalSettings['uiKit'], string> = {
  flat: 'Плоский',
  contrast: 'Контрастный',
  tree: 'Проводник',
  cards: 'Карточки групп',
  mixed: 'Гибрид',
  unified: 'Единый проводник',
};

export const KIT_HINTS: Record<LocalSettings['uiKit'], string> = {
  flat: 'Базовый плоский стиль: плотные строки, список на фоне рабочей области, группы выделены фоном только в панели вкладок.',
  contrast: 'Контрастный компактный стиль: меньше радиусы и высота строк, заметнее границы и акценты.',
  tree: 'Дерево сессии в стиле «Проводник»: группа — тонированная полоса, вкладки группы вдоль направляющей линии; у раскрытой сессии плашка только у заголовка. Основной список без изменений.',
  cards: 'Группы — скруглённые карточки в дереве сессии и в основном списке; обычные вкладки без фона, у раскрытой сессии плашка только у заголовка.',
  mixed: 'Слева дерево «Проводник» с плашкой у заголовка сессии, справа группы — карточки в основном списке.',
  unified: 'Единый стиль «Проводник»: слева дерево с плашкой у заголовка, справа основной список с полосой-заголовком группы и вкладками группы вдоль направляющей линии.',
};

export const DISPLAY_LABELS: Record<LocalSettings['sessionDisplay'], string> = {
  list: 'Список',
  tabs: 'Вкладки',
};

export const EXPORT_FORMAT_LABELS = {
  pretty: 'Читаемый',
  compact: 'Компактный',
} as const;

export type ExportFormat = keyof typeof EXPORT_FORMAT_LABELS;

export const t = {
  brand: 'WTabs',

  // Верхняя панель
  capture: 'Считать из браузера',
  captureTitle: 'Считать вкладки и группы браузера в активную сессию',
  capturing: 'Считываю…',
  apply: 'Применить',
  applyTitle: 'Привести вкладки браузера к виду базы активной сессии',
  applying: 'Применяю…',
  allMatch: 'Всё совпадает',
  allMatchTitle: 'База активной сессии совпадает с вкладками браузера',
  searchPlaceholder: 'Поиск по названию, ссылке, группе…',
  searchAria: 'Поиск по записям просматриваемой сессии',
  clearSearch: 'Очистить поиск',
  settings: 'Настройки',
  trash: 'Корзина',
  themeButton: 'Переключить тему',
  sessionSelectAria: 'Просматриваемая сессия',
  noSessions: 'Сессий нет',
  rename: 'Переименовать',
  noActiveSession: 'Нет активной сессии',
  noActiveSessionHint: 'Создайте сессию или считайте вкладки из браузера — появится сессия «Основная».',
  createSessionBtn: 'Создать сессию',

  // Служебные подписи занятости
  busySwitch: 'Переключаю сессию…',
  busyImport: 'Импортирую…',
  busyExport: 'Экспортирую…',
  busyApply: 'Применяю…',
  busyCapture: 'Считываю…',

  // Боковая панель
  sessions: 'Сессии',
  addSession: 'Новая сессия',
  sessionNamePlaceholder: 'Название сессии',
  create: 'Создать',
  collapseSidebar: 'Свернуть панель сессий',
  expandSidebar: 'Развернуть панель сессий',
  activeSessionMark: 'Активная сессия',
  viewedSessionMark: 'Просматриваемая сессия',
  activeBadge: 'активна',
  viewedBadge: 'просмотр',
  makeActive: 'Сделать активной и применить',
  makeActiveHint: 'Сделать сессию активной и применить её вкладки к браузеру',
  viewedLoadError: 'Не удалось загрузить сессию',
  expandSession: 'Развернуть сессию',
  collapseSession: 'Свернуть сессию',
  sessionTree: 'Состав сессии',
  sessionEmpty: 'В сессии пока нет записей',
  diffTooltipPrefix: 'Расхождения с браузером',

  // Панель базы
  pinnedSection: 'Закреплённые',
  pinnedCollapse: 'Свернуть закреплённые',
  pinnedExpand: 'Развернуть закреплённые',
  compact: 'Компактно',
  expanded: 'Расширенно',
  viewModeAria: 'Режим отображения',
  newLivePrefix: 'В браузере есть новые вкладки:',
  emptySessionTitle: 'В сессии пока нет записей',
  emptySessionHint: 'Нажмите «Считать из браузера» — вкладки и группы управляемого окна попадут в базу этой сессии.',
  emptySearch: 'Ничего не найдено',
  emptySearchHint: 'Попробуйте изменить запрос или очистите поиск.',
  groupEmpty: 'В группе нет вкладок',
  missingHint: 'Не открыта в браузере',
  openHint: 'Открыть в новой вкладке',
  switchToTabHint: 'Переключиться на вкладку в браузере',
  copyLinkHint: 'Копировать ссылку',
  duplicateTabHint: 'Дублировать вкладку',
  deleteTabHint: 'Удалить вкладку (в корзину)',
  renameHint: 'Переименовать (F2)',
  favoriteOn: 'В избранное',
  favoriteOff: 'Убрать из избранного',
  readOn: 'Отметить прочитанной',
  readOff: 'Снять отметку «прочитано»',
  pinOn: 'Закрепить',
  pinOff: 'Открепить',
  groupCollapse: 'Свернуть группу',
  groupExpand: 'Развернуть группу',
  groupColor: 'Цвет группы',
  duplicateGroup: 'Дублировать группу',
  deleteGroup: 'Удалить группу',
  titleColumn: 'Название',
  noTitle: 'Без названия',
  notOpenable: 'Эту ссылку нельзя открыть из расширения',

  // Тулбар выделения
  selectedPrefix: 'Выбрано:',
  selFavorite: 'В избранное',
  selUnfavorite: 'Убрать из избранного',
  selRead: 'Прочитано',
  selUnread: 'Не прочитано',
  selPin: 'Закрепить',
  selUnpin: 'Открепить',
  selCopy: 'Копировать ссылки',
  selDuplicate: 'Дублировать',
  selDelete: 'Удалить',
  selClear: 'Снять выделение',
  selMove: 'Переместить',
  quickSelectAria: 'Быстрое выделение',
  selAll: 'Выделить все',
  selAllShort: 'Все',
  selInvert: 'Инвертировать выделение',
  selInvertShort: 'Инвертировать',
  selNoneShort: 'Снять',

  // Перемещение
  moveUp: 'Выше',
  moveDown: 'Ниже',
  moveStart: 'В начало',
  moveEnd: 'В конец',
  moveContainer: 'Контейнер',
  moveToPinned: 'В закреплённые',
  moveGroup: 'Группа',
  moveToGroup: 'В группу',
  moveGroupsEmpty: 'Групп пока нет',
  moveToGroupHint: 'Переместить в группу',
  dragHandleHint: 'Перетащить',

  // Контекстное меню записи
  ctxMove: 'Переместить',
  ctxOpen: 'Открыть в новой вкладке',
  ctxSwitch: 'Переключиться на вкладку',
  ctxRename: 'Переименовать',
  ctxDuplicate: 'Дублировать',
  ctxCopy: 'Копировать ссылку',
  ctxCopyMany: 'Копировать ссылки',
  ctxDelete: 'Удалить',

  // Корзина
  trashTitle: 'Корзина',
  trashEmpty: 'Корзина пуста',
  trashEmptyHint: 'Удалённые записи и закрытые при применении вкладки попадут сюда — их можно будет восстановить.',
  trashClear: 'Очистить корзину',
  trashRestore: 'Восстановить',
  trashOrigin: 'Сессия:',
  trashCollapseBatch: 'Свернуть пакет',
  trashExpandBatch: 'Развернуть пакет',
  trashShowLess: 'Свернуть',
  trashClosedAtApply: 'Закрыты при применении',
  trashWillBeDeleted: 'Пакеты корзины будут удалены безвозвратно. Восстановить их будет нельзя.',
  trashLoadError: 'Не удалось загрузить корзину',

  // Настройки
  settingsTitle: 'Настройки',
  sectionAppearance: 'Внешний вид',
  sectionSessions: 'Сессии',
  sectionApply: 'Применение',
  sectionAutoSave: 'Автосохранение',
  autoSaveLabel: 'Автосохранять активную сессию перед переключением/применением',
  autoSavePolicyLabel: 'Если вкладки нет в браузере',
  autoSaveMissingTitle: 'вкладок нет в браузере',
  sectionData: 'Данные',
  themeLabel: 'Тема',
  kitLabel: 'UI-кит',
  switchModeLabel: 'Поведение при переключении сессий',
  sessionDisplayLabel: 'Отображение сессий',
  confirmApplyLabel: 'Подтверждать применение (показывать предпросмотр)',
  confirmApplyHint: 'Перед применением показывается сводка изменений и список новых вкладок браузера.',
  exportLabel: 'Экспортировать в JSON',
  includeTrashInExportLabel: 'Включать корзину в резервную копию',
  compressExportLabel: 'Сжимать файл (gzip)',
  compressExportUnsupported: 'Сжатие gzip недоступно в этом браузере — экспорт будет обычным JSON.',
  exportFormatLabel: 'Формат JSON',
  exportFormatHint: 'Читаемый — с отступами и переносами строк; компактный — без лишних пробелов, файл меньше.',
  exportHint: 'Сохраняет все сессии, записи, группы, поля и (если включено) корзину в один файл.',
  exportGzipFailed: 'Не удалось сжать файл — сохранён обычный JSON.',
  importLabel: 'Импортировать из JSON',
  importHint: 'Загружает резервную копию WTabs (JSON или gzip). Текущие данные заменяются содержимым файла.',
  storageNote: 'Все данные хранятся локально в браузере. Расширение не использует сеть.',

  // Диалоги
  cancel: 'Отмена',
  close: 'Закрыть',
  confirm: 'Подтвердить',
  ok: 'Понятно',
  restore: 'Восстановить',
  switchTitlePrefix: 'Переключиться на',
  switchSavePrefix: 'Сохранить в',
  switchSaveSuffix: 'и переключиться',
  switchWithoutSaving: 'Переключиться без сохранения',
  switchRemember: 'Запомнить выбор (изменить можно в настройках)',
  switchNoChanges: 'Расхождений нет — сохранять нечего.',
  switchTargetPrefix: 'В сессии',
  switchTargetSuffix: 'записей. Вкладки браузера будут заменены вкладками этой сессии.',
  switchWithoutSavingWarning:
    'Текущие вкладки браузера будут заменены вкладками целевой сессии. Несохранённые вкладки закроются — их снимок попадёт в корзину.',

  applyDialogPrefix: 'Применить сессию',
  applyDialogSuffix: 'к браузеру?',
  applyOpen: 'Открыть',
  applyClose: 'Закрыть',
  applyCloseNote: 'Новые вкладки браузера будут сохранены в корзину и закрыты.',
  applyUpdateUrl: 'Обновить URL',
  applyPinned: 'Закрепить / открепить',
  applyGroups: 'Групп',
  applySkippedTitle: 'Будут пропущены (браузер не разрешает открыть):',
  applyAddNew: 'Добавить новые вкладки в сессию',
  applyAddNewHint: 'Новые вкладки браузера сначала попадут в базу сессии, а затем будут применены.',
  applyMore: 'ещё',
  applyReportTitle: 'Готово: сессия применена',
  applyReportTitleWarn: 'Сессия применена, но есть замечания',
  reportOpened: 'Открыто',
  reportClosed: 'Закрыто',
  reportGrouped: 'Групп создано',
  reportPinned: 'Изменено закрепление',
  reportCaptureSaved: 'Сохранено в текущую сессию',
  reportWarnings: 'Предупреждения',
  reportSkipped: 'Пропущено',

  importTitle: 'Импортировать данные из файла?',
  importReplace: 'Заменить данные',
  importWarning:
    'Текущие данные WTabs (сессии, записи, группы, поля и корзина) будут полностью заменены содержимым файла. Привязки к открытым вкладкам будут сброшены.',
  importInvalidJson: 'Файл не является корректным JSON.',
  importInvalidFormat: 'Файл не является резервной копией WTabs.',
  importInvalidVersion: 'Неподдерживаемая версия файла резервной копии.',
  importFileTooLarge: 'Файл больше 50 МБ — импорт невозможен.',
  importUnpackedTooLarge: 'Распакованный файл больше 50 МБ — импорт невозможен.',
  importGzipInvalid: 'Не удалось распаковать gzip-файл. Возможно, файл повреждён.',
  importReadFailed: 'Не удалось прочитать файл.',
  importDonePrefix: 'Импорт завершён:',

  // Попап
  popupInBrowser: 'Вкладок в браузере',
  popupInSession: 'В сессии',
  popupNewLive: 'Новых в браузере',
  popupOpenApp: 'Открыть WTabs',
  popupOpenAppHint: 'Открыть полную страницу WTabs',
  popupSearchPlaceholder: 'Поиск по всем сессиям…',
  popupSearchAria: 'Поиск записей во всех сессиях',
  popupSearchLoading: 'Ищу…',
  popupSearchError: 'Не удалось выполнить поиск',
  popupNothingFound: 'Ничего не найдено',
  popupSessionEmpty: 'В сессии пока нет записей',
  popupSession: 'Сессия',
  popupGroup: 'Группа',
  popupOpenInBrowser: 'открыта в браузере',
  popupPinned: 'Закреплённые',
  popupResultsAria: 'Результаты поиска',

  // Служебные сообщения
  loading: 'Загрузка…',
  loadErrorTitle: 'Нет связи с фоновой службой расширения',
  loadErrorHint: 'Попробуйте повторить. Если не помогает — перезагрузите расширение в браузере.',
  retry: 'Повторить',
  connectionLost: 'Связь с фоновой службой потеряна. Повторите действие.',
} as const;

// ---------- Динамические фразы ----------

export function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export function pinnedSectionLabel(n: number): string {
  return `${t.pinnedSection} (${n})`;
}

export function trashShowMoreLabel(n: number): string {
  return `Показать ещё ${n}`;
}

export function newLiveLabel(n: number): string {
  return `${t.newLivePrefix} ${n}`;
}

export function sessionTabCount(n: number): string {
  return recordsCount(n);
}

export function selectedLabel(n: number): string {
  return `${t.selectedPrefix} ${n}`;
}

export function foundLabel(shown: number, total: number): string {
  return `Найдено: ${shown} из ${total}`;
}

export function openHintWithKey(): string {
  return 'Открыть в браузере (Enter)';
}

export function titleTooltip(): string {
  return 'Двойной клик — переименовать, Enter — открыть или переключиться на вкладку';
}

/** Подсказка в рабочей области при просмотре неактивной сессии (FR-NAV-2). */
export function viewingInactiveNotice(viewedName: string, activeName: string | null): string {
  const activePart = activeName ? ` «${activeName}»` : '';
  return `Просматривается сессия «${viewedName}». «Считать из браузера», diff и «Применить» относятся к активной сессии${activePart}.`;
}

/** Части описания расхождений между базой и браузером (для диалога переключения). */
export function diffParts(diff: DiffSummary): string[] {
  const parts: string[] = [];
  if (diff.newLiveCount > 0) {
    parts.push(`+${diff.newLiveCount} ${plural(diff.newLiveCount, 'новая вкладка', 'новые вкладки', 'новых вкладок')} в браузере`);
  }
  if (diff.missingCount > 0) {
    parts.push(`${diff.missingCount} ${plural(diff.missingCount, 'запись отсутствует', 'записи отсутствуют', 'записей отсутствуют')} в браузере`);
  }
  if (diff.urlMismatchCount > 0) {
    parts.push(`URL отличаются у ${diff.urlMismatchCount} ${plural(diff.urlMismatchCount, 'записи', 'записей', 'записей')}`);
  }
  if (diff.pinnedMismatchCount > 0) {
    parts.push(`закрепление отличается у ${diff.pinnedMismatchCount} ${plural(diff.pinnedMismatchCount, 'записи', 'записей', 'записей')}`);
  }
  if (diff.orderChanged) parts.push('порядок вкладок отличается');
  return parts;
}

export function diffTotal(diff: DiffSummary): number {
  return (
    diff.newLiveCount +
    diff.missingCount +
    diff.urlMismatchCount +
    diff.pinnedMismatchCount +
    (diff.orderChanged ? 1 : 0)
  );
}

export function captureToast(report: CaptureReport): string {
  const parts = [`добавлено ${report.added}`, `обновлено ${report.updated}`];
  if (report.groupsCreated > 0) parts.push(`новых групп ${report.groupsCreated}`);
  let text = `Считано из браузера: ${parts.join(', ')}.`;
  if (report.missingCount > 0) {
    text += ` Нет в браузере: ${report.missingCount} ${plural(report.missingCount, 'запись', 'записи', 'записей')} — остались в базе.`;
  }
  return text;
}

export function applyReportHeadline(report: ApplyReport): string {
  const parts: string[] = [];
  if (report.opened > 0) parts.push(`открыто ${report.opened}`);
  if (report.closed > 0) parts.push(`закрыто ${report.closed}`);
  if (report.grouped > 0) parts.push(`групп ${report.grouped}`);
  if (report.pinnedUpdated > 0) parts.push(`закрепление изменено у ${report.pinnedUpdated}`);
  return parts.length > 0 ? `Готово: ${parts.join(', ')}.` : 'Готово: изменения не потребовались.';
}

export function switchResultToast(
  sessionName: string,
  capture: CaptureReport | null,
  opened: number,
  closed: number,
): string {
  const parts: string[] = [`Активна сессия «${sessionName}»`];
  if (capture) parts.push(`в прошлую сохранено: +${capture.added}, обновлено ${capture.updated}`);
  if (opened > 0) parts.push(`открыто ${opened}`);
  if (closed > 0) parts.push(`закрыто ${closed}`);
  return `${parts.join('; ')}.`;
}

export function importDoneToast(report: ImportReport): string {
  const parts = [
    `сессий ${report.sessions}`,
    `записей ${report.tabs}`,
    `групп ${report.groups}`,
    `полей ${report.fields}`,
    `пакетов корзины ${report.trash}`,
  ];
  if (report.skipped > 0) parts.push(`пропущено ${report.skipped}`);
  return `${t.importDonePrefix} ${parts.join(', ')}.`;
}

export function copiedToast(n: number): string {
  if (n === 1) return 'Ссылка скопирована в буфер обмена.';
  return `Скопировано ссылок: ${n}.`;
}

export function movedToTrashToast(n: number): string {
  return `Перенесено в корзину: ${recordsCount(n)}. Вкладки в браузере останутся открытыми до применения.`;
}

export function duplicatedTabsToast(n: number): string {
  if (n === 1) return 'Вкладка продублирована.';
  return `Продублировано вкладок: ${n}.`;
}

export function duplicatedGroupToast(name: string, tabs: number): string {
  return `Дубликат группы «${name}» создан (${recordsCount(tabs)}).`;
}

/** Тост после переноса или копирования записей/групп между сессиями (FR-XFER-4). */
export function transferToast(report: TransferReport, copy: boolean): string {
  const verb = copy ? 'Скопировано' : 'Перенесено';
  const parts: string[] = [];
  if (report.tabs > 0) parts.push(tabsCount(report.tabs));
  if (report.groups > 0) parts.push(groupsCount(report.groups));
  let text = `${verb}: ${parts.join(', ')}.`;
  if (report.skipped > 0) text += ` Пропущено: ${report.skipped}.`;
  if (copy) text += ' Вкладки браузера не изменены.';
  return text;
}

export function restoredToast(n: number): string {
  return `Восстановлено: ${recordsCount(n)}.`;
}

export function skippedList(records: readonly TabRecord[]): string[] {
  return records.map((r) => `${r.title} — ${r.url}`);
}
