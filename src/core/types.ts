// Модель данных WTabs. Смысл и инварианты — docs/03-data-model.md.

export const GROUP_COLORS = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
] as const;

export type GroupColor = (typeof GROUP_COLORS)[number];

export function isGroupColor(value: unknown): value is GroupColor {
  return typeof value === 'string' && (GROUP_COLORS as readonly string[]).includes(value);
}

export type FieldValue = string | number | boolean | string[] | null;

export type FieldType = 'text' | 'number' | 'checkbox' | 'select' | 'multiSelect' | 'date' | 'url';

export interface SelectOption {
  id: string;
  name: string;
  color?: string;
}

/** Пользовательское поле. Системные поля заданы в коде (src/core/fields.ts). */
export interface FieldDef {
  id: string;
  name: string;
  type: FieldType;
  options: SelectOption[];
  createdAt: number;
  updatedAt: number;
}

export type UrlDisplay = 'hover' | 'under-title' | 'hidden';
export type ViewMode = 'compact' | 'expanded';

export interface SortConfig {
  fieldId: string;
  direction: 'asc' | 'desc';
}

export interface ViewConfig {
  mode: ViewMode;
  urlDisplay: UrlDisplay;
  visibleFields: string[];
  fieldWidths: Record<string, number>;
  sort: SortConfig | null;
  /** Секция «Закреплённые» свёрнута в панели сессии. */
  pinnedCollapsed: boolean;
}

export interface Session {
  id: string;
  name: string;
  sortKey: string;
  createdAt: number;
  updatedAt: number;
  lastCapturedAt: number | null;
  lastAppliedAt: number | null;
  view: ViewConfig;
}

export interface TabGroup {
  id: string;
  sessionId: string;
  name: string;
  color: GroupColor;
  collapsed: boolean;
  sortKey: string;
  createdAt: number;
  updatedAt: number;
}

export interface TabRecord {
  id: string;
  sessionId: string;
  groupId: string | null;
  url: string;
  title: string;
  originalTitle: string;
  titleCustomized: boolean;
  faviconUrl: string | null;
  sortKey: string;
  pinned: boolean;
  favorite: boolean;
  read: boolean;
  custom: Record<string, FieldValue>;
  createdAt: number;
  updatedAt: number;
}

export interface TrashBatch {
  id: string;
  createdAt: number;
  label: string;
  originSessionId: string;
  originSessionName: string;
  groups: TabGroup[];
  tabs: TabRecord[];
}

export type TombstoneEntity = 'session' | 'group' | 'tab' | 'field';

export interface Tombstone {
  /** `${entityType}:${entityId}` */
  id: string;
  entityType: TombstoneEntity;
  entityId: string;
  deletedAt: number;
}

// --- Реальная картина браузера (не хранится в доменной БД) ---

export interface LiveTab {
  nativeId: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  faviconUrl: string | null;
  pinned: boolean;
  nativeGroupId: number | null;
  active: boolean;
}

export interface LiveGroup {
  nativeId: number;
  title: string;
  color: GroupColor;
  collapsed: boolean;
}

// --- Diff и снимок для UI ---

export interface DiffSummary {
  liveCount: number;
  dbCount: number;
  newLiveCount: number;
  missingCount: number;
  urlMismatchCount: number;
  pinnedMismatchCount: number;
  orderChanged: boolean;
}

export interface SessionSummary extends Session {
  tabCount: number;
}

/** Состав произвольной сессии для просмотра/раскрытия (RPC `getSessionDetails`). */
export interface SessionDetails {
  session: Session;
  groups: TabGroup[];
  tabs: TabRecord[];
  view: ViewConfig | null;
}

/** UI-киты: базовые (flat, contrast) и варианты оформления дерева/списка групп. */
export const UI_KITS = ['flat', 'contrast', 'tree', 'cards', 'mixed', 'unified'] as const;

export type UiKit = (typeof UI_KITS)[number];

export function isUiKit(value: unknown): value is UiKit {
  return typeof value === 'string' && (UI_KITS as readonly string[]).includes(value);
}

export interface LocalSettings {
  theme: 'light' | 'dark' | 'system';
  uiKit: UiKit;
  sessionSwitchMode: 'ask' | 'save-and-switch' | 'switch-without-saving';
  sessionDisplay: 'list' | 'tabs';
  paneLayout: 1 | 2;
  confirmApply: boolean;
  /** Включать корзину в файл резервной копии (локальная настройка, не экспортируется). */
  includeTrashInExport: boolean;
  /** Сжимать файл резервной копии gzip (локальная настройка, не экспортируется). */
  compressExport: boolean;
  /** Форматировать JSON резервной копии с отступами (локальная настройка, не экспортируется). */
  prettyExport: boolean;
  /** Автосохранение активной сессии (локальная настройка, не экспортируется). */
  autoSave: boolean;
  /** Что делать с вкладками, отсутствующими в браузере при автосохранении. */
  autoSaveMissingPolicy: 'ask' | 'trash' | 'keep';
}

export type SessionSwitchMode = LocalSettings['sessionSwitchMode'];
export type AutoSaveMissingPolicy = LocalSettings['autoSaveMissingPolicy'];

export interface PendingAutoSavePrompt {
  sessionId: string;
  missing: Array<{ recordId: string; title: string; url: string }>;
  createdAt: number;
}

export interface RuntimeState {
  managedWindowId: number | null;
  /** recordId → native tab id */
  bindings: Record<string, number>;
  /** groupId → native group id */
  groupBindings: Record<string, number>;
  /** recordId → native tab id для удалённых записей, чьи реальные вкладки ещё открыты */
  orphanBindings: Record<string, number>;
  /** M5-08: отложенный вопрос автосохранения (ui не мог показать диалог сразу). */
  pendingAutoSavePrompt?: PendingAutoSavePrompt | null;
}

export interface AutoSaveResult {
  changed: boolean;
  added: number;
  updated: number;
  missing: Array<{ recordId: string; title: string; url: string }>;
  trashed: number;
  deferred: boolean;
  policy: AutoSaveMissingPolicy;
}

export interface Snapshot {
  activeSessionId: string | null;
  sessions: SessionSummary[];
  groups: TabGroup[];
  tabs: TabRecord[];
  fields: FieldDef[];
  /** Число пакетов в корзине; сами пакеты загружаются отдельно RPC `getTrash`. */
  trashCount: number;
  live: LiveTab[];
  newLive: LiveTab[];
  missingIds: string[];
  diff: DiffSummary;
  settings: LocalSettings;
  activeView: ViewConfig | null;
}

// --- Отчёты операций ---

export interface CaptureReport {
  added: number;
  updated: number;
  liveCount: number;
  missingCount: number;
  groupsCreated: number;
}

export interface SkippedRecord {
  recordId: string;
  url: string;
  reason: string;
}

export interface ApplyReport {
  closed: number;
  opened: number;
  grouped: number;
  pinnedUpdated: number;
  skipped: SkippedRecord[];
  warnings: string[];
}

export interface SessionSwitchResult {
  changed: boolean;
  sessionId: string;
  capture: CaptureReport | null;
  apply: ApplyReport | null;
}

export interface ImportReport {
  sessions: number;
  groups: number;
  tabs: number;
  fields: number;
  trash: number;
  skipped: number;
}

export interface MoveReport {
  /** Сколько записей получило новые позиции. */
  moved: number;
  /** Сколько выбранных записей пропущено из-за несовместимой зоны. */
  skipped: number;
  /** Причина, если переместить ничего не удалось. */
  reason: string | null;
}

export interface TransferReport {
  /** Сколько записей перенесено или скопировано (включая вкладки групп). */
  tabs: number;
  /** Сколько групп перенесено или скопировано. */
  groups: number;
  /** Сколько выбранных вкладок и групп пропущено (группа считается за один элемент). */
  skipped: number;
  /** Причина, если ничего не перенесено и не скопировано. */
  reason: string | null;
}

export interface ExportData {
  sessions: Session[];
  groups: TabGroup[];
  tabs: TabRecord[];
  fields: FieldDef[];
  trash: TrashBatch[];
  tombstones: Tombstone[];
}

// Формат экспорта и константы определены в export-format.ts; здесь — реэкспорт
// для совместимости существующих импортов.
export type {
  ExportCounts,
  ExportFile,
  ExportFileV1,
  ExportFileV2,
} from './export-format';
export { EXPORT_FORMAT, EXPORT_SCHEMA_VERSION } from './export-format';
