// Чистые функции вывода для UI: дерево панели, фильтрация поиском, колонки расширенного вида.
// Не обращаются к браузеру и хранилищу — только преобразуют Snapshot.

import { SYSTEM_FIELDS, formatFieldValue } from '../core/fields';
import { sortByKey } from '../core/order';
import type { SearchResult } from '../core/search';
import type {
  FieldDef,
  FieldType,
  SelectOption,
  Session,
  Snapshot,
  TabGroup,
  TabRecord,
  ViewConfig,
} from '../core/types';

export type PaneItem =
  | { kind: 'section'; key: string; label: string; count: number; collapsed: boolean }
  | { kind: 'pinned-gap'; key: string }
  | { kind: 'group'; key: string; group: TabGroup; count: number }
  | { kind: 'tab'; key: string; tab: TabRecord; missing: boolean; inGroup: boolean }
  | { kind: 'group-empty'; key: string; groupId: string };

export interface PaneModel {
  items: PaneItem[];
  /** id видимых записей в порядке отображения (для Shift-диапазона, рамки, Ctrl+A). */
  visibleIds: string[];
  groupsById: Map<string, TabGroup>;
  total: number;
  shown: number;
  pinnedCount: number;
  hasQuery: boolean;
}

function buildHaystack(tab: TabRecord, groupName: string | null, fields: readonly FieldDef[]): string {
  const parts: string[] = [tab.title, tab.originalTitle, tab.url, groupName ?? ''];
  const known = new Set(fields.map((f) => f.id));
  for (const field of fields) {
    const value = tab.custom[field.id];
    if (value === undefined) continue;
    parts.push(field.name, formatFieldValue(value, field.type, field.options));
  }
  for (const [key, value] of Object.entries(tab.custom)) {
    if (known.has(key)) continue;
    parts.push(formatFieldValue(value, 'text'));
  }
  return parts.join('\n').toLowerCase();
}

type TopEntry =
  | { kind: 'tab'; sortKey: string; tie: string; tab: TabRecord }
  | { kind: 'group'; sortKey: string; tie: string; group: TabGroup; children: TabRecord[] };

/**
 * Строит модель панели: секция «Закреплённые», затем верхнеуровневые записи и группы по sortKey
 * (тот же порядок, что в buildFlatOrder ядра). Поиск фильтрует записи по названию, URL, группе
 * и значениям пользовательских полей; найденные группы показываются развёрнутыми.
 */
export function buildPaneModel(
  snapshot: Pick<Snapshot, 'tabs' | 'groups' | 'fields' | 'missingIds'>,
  search: string,
  options?: { pinnedCollapsed?: boolean },
): PaneModel {
  const { tabs, groups, fields } = snapshot;
  const query = search.trim().toLowerCase();
  const hasQuery = query.length > 0;
  const pinnedCollapsed = options?.pinnedCollapsed ?? false;
  const groupsById = new Map(groups.map((g) => [g.id, g]));
  const missingIds = new Set(snapshot.missingIds);

  const matches = new Map<string, boolean>();
  const isMatch = (tab: TabRecord): boolean => {
    if (!hasQuery) return true;
    const cached = matches.get(tab.id);
    if (cached !== undefined) return cached;
    const groupName = tab.groupId ? (groupsById.get(tab.groupId)?.name ?? null) : null;
    const ok = buildHaystack(tab, groupName, fields).includes(query);
    matches.set(tab.id, ok);
    return ok;
  };

  const items: PaneItem[] = [];
  const visibleIds: string[] = [];
  const missingOf = (tab: TabRecord): boolean => missingIds.has(tab.id) || false;

  const pinned = sortByKey(tabs.filter((t) => t.pinned)).filter(isMatch);
  let pinnedGapIndex: number | null = null;
  if (pinned.length > 0) {
    const showPinned = hasQuery || !pinnedCollapsed;
    items.push({
      kind: 'section',
      key: 'section:pinned',
      label: 'pinned',
      count: pinned.length,
      collapsed: pinnedCollapsed && !hasQuery,
    });
    if (showPinned) {
      for (const tab of pinned) {
        items.push({ kind: 'tab', key: `tab:${tab.id}`, tab, missing: missingOf(tab), inGroup: false });
        visibleIds.push(tab.id);
      }
    }
    pinnedGapIndex = items.length;
  }

  const unpinned = tabs.filter((t) => !t.pinned);
  const top: TopEntry[] = [];
  for (const tab of unpinned) {
    if (tab.groupId === null || !groupsById.has(tab.groupId)) {
      top.push({ kind: 'tab', sortKey: tab.sortKey, tie: `t:${tab.id}`, tab });
    }
  }
  for (const group of groups) {
    const children = sortByKey(unpinned.filter((t) => t.groupId === group.id));
    top.push({ kind: 'group', sortKey: group.sortKey, tie: `g:${group.id}`, group, children });
  }
  top.sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
    return a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0;
  });

  for (const entry of top) {
    if (entry.kind === 'tab') {
      if (!isMatch(entry.tab)) continue;
      items.push({ kind: 'tab', key: `tab:${entry.tab.id}`, tab: entry.tab, missing: missingOf(entry.tab), inGroup: false });
      visibleIds.push(entry.tab.id);
      continue;
    }
    const filtered = entry.children.filter(isMatch);
    if (hasQuery && filtered.length === 0) continue;
    const showChildren = hasQuery || !entry.group.collapsed;
    items.push({ kind: 'group', key: `group:${entry.group.id}`, group: entry.group, count: filtered.length });
    if (showChildren) {
      if (filtered.length === 0) {
        items.push({ kind: 'group-empty', key: `group-empty:${entry.group.id}`, groupId: entry.group.id });
      } else {
        for (const tab of filtered) {
          items.push({ kind: 'tab', key: `tab:${tab.id}`, tab, missing: missingOf(tab), inGroup: true });
          visibleIds.push(tab.id);
        }
      }
    }
  }

  // Отступ-разделитель — только если ниже секции закреплённых реально есть что показать.
  if (pinnedGapIndex !== null && items.length > pinnedGapIndex) {
    items.splice(pinnedGapIndex, 0, { kind: 'pinned-gap', key: 'pinned-gap' });
  }

  return {
    items,
    visibleIds,
    groupsById,
    total: tabs.length,
    shown: visibleIds.length,
    pinnedCount: pinned.length,
    hasQuery,
  };
}

// ---------- Расширенный вид: колонки ----------

export interface ColumnDef {
  id: string;
  name: string;
  type: FieldType;
  width: number;
  options?: readonly SelectOption[];
}

export function defaultFieldWidth(fieldId: string, type: FieldType): number {
  switch (fieldId) {
    case 'sys.title':
      return 280;
    case 'sys.url':
      return 320;
    case 'sys.group':
      return 140;
    case 'sys.pinned':
    case 'sys.favorite':
    case 'sys.read':
      return 76;
    case 'sys.createdAt':
      return 120;
    default:
      return type === 'checkbox' ? 76 : type === 'date' ? 120 : 160;
  }
}

/** Колонки расширенного вида: название всегда первое, затем visibleFields в заданном порядке. */
export function buildColumns(view: ViewConfig | null, fields: readonly FieldDef[]): ColumnDef[] {
  const titleSys = SYSTEM_FIELDS.find((f) => f.id === 'sys.title')!;
  const titleWidth = view?.fieldWidths['sys.title'] ?? defaultFieldWidth('sys.title', 'text');
  const columns: ColumnDef[] = [{ id: 'sys.title', name: titleSys.name, type: 'text', width: titleWidth }];
  const visible = view?.visibleFields ?? [];
  for (const id of visible) {
    if (id === 'sys.title') continue;
    const width = view?.fieldWidths[id];
    const sys = SYSTEM_FIELDS.find((f) => f.id === id);
    if (sys) {
      columns.push({
        id: sys.id,
        name: sys.name,
        type: sys.type,
        width: typeof width === 'number' && width > 0 ? width : defaultFieldWidth(sys.id, sys.type),
      });
      continue;
    }
    const def = fields.find((f) => f.id === id);
    if (!def) continue;
    columns.push({
      id: def.id,
      name: def.name,
      type: def.type,
      width: typeof width === 'number' && width > 0 ? width : defaultFieldWidth(def.id, def.type),
      options: def.options,
    });
  }
  return columns;
}

/** Значение ячейки расширенного вида (для системных и пользовательских полей). */
export function cellValue(
  tab: TabRecord,
  column: ColumnDef,
  groupsById: ReadonlyMap<string, TabGroup>,
): string {
  switch (column.id) {
    case 'sys.title':
      return tab.title;
    case 'sys.url':
      return tab.url;
    case 'sys.group':
      return tab.groupId ? (groupsById.get(tab.groupId)?.name ?? '—') : '—';
    case 'sys.pinned':
      return tab.pinned ? 'Да' : 'Нет';
    case 'sys.favorite':
      return tab.favorite ? 'Да' : 'Нет';
    case 'sys.read':
      return tab.read ? 'Да' : 'Нет';
    case 'sys.createdAt':
      return formatFieldValue(tab.createdAt, 'date');
    default:
      return formatFieldValue(tab.custom[column.id], column.type, column.options);
  }
}

/** Короткая подпись URL для строки под названием: без протокола, обрезанная. */
export function prettyUrl(url: string, maxLength = 90): string {
  if (!url) return '';
  const short = url.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  return short.length > maxLength ? `${short.slice(0, maxLength - 1)}…` : short;
}

/** Первая буква для заглушки favicon. */
export function faviconLetter(tab: Pick<TabRecord, 'url' | 'title'>): string {
  try {
    const host = new URL(tab.url).hostname.replace(/^www\./, '');
    if (host) return host.charAt(0).toUpperCase();
  } catch {
    // ignore
  }
  const title = tab.title.trim();
  return title ? title.charAt(0).toUpperCase() : '•';
}

/** Стабильный цвет заглушки favicon по домену (индекс палитры 0..5). */
export function faviconHue(tab: Pick<TabRecord, 'url' | 'title'>): number {
  const source = tab.url || tab.title;
  let hash = 0;
  for (let i = 0; i < source.length; i += 1) hash = (hash * 31 + source.charCodeAt(i)) | 0;
  return Math.abs(hash) % 6;
}

// ---------- Модель попапа (просмотр сессии и поиск по всем сессиям) ----------

export interface PopupRow {
  key: string;
  tab: TabRecord;
  group: TabGroup | null;
  /** null — просматриваемая (текущая) сессия; у результатов поиска — сессия записи. */
  session: Session | null;
  openInBrowser: boolean;
}

export interface PopupBlock {
  key: string;
  kind: 'pinned' | 'group' | 'tab';
  /** Подпись для секции/группы. */
  label?: string;
  count?: number;
  /** Свёрнутая группа: строк в `rows` нет. */
  collapsed?: boolean;
  rows: PopupRow[];
}

export interface PopupModel {
  blocks: PopupBlock[];
}

function popupRow(
  tab: TabRecord,
  groupsById: ReadonlyMap<string, TabGroup>,
  openInBrowser: ReadonlySet<string>,
): PopupRow {
  return {
    key: `tab:${tab.id}`,
    tab,
    group: tab.groupId ? groupsById.get(tab.groupId) ?? null : null,
    session: null,
    openInBrowser: openInBrowser.has(tab.url),
  };
}

/**
 * Множество свёрнутых групп попапа: по умолчанию свёрнуты все группы, кроме явно
 * развёрнутых пользователем.
 */
export function defaultCollapsedGroupIds(
  groups: readonly TabGroup[],
  expandedGroupIds?: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const group of groups) {
    if (!expandedGroupIds?.has(group.id)) ids.add(group.id);
  }
  return ids;
}

/**
 * Модель попапа без запроса: закреплённые секция, затем верхний уровень — одиночные записи
 * и группы в порядке sortKey. Группы сворачиваются по `collapsedGroupIds` (в UI — по клику
 * на заголовок); пустые группы остаются заголовком. Порядок совпадает с плоским порядком
 * сессии (закреплённые → верхний уровень).
 */
export function buildPopupModel(
  tabs: readonly TabRecord[],
  groups: readonly TabGroup[],
  options?: {
    collapsedGroupIds?: ReadonlySet<string>;
    openInBrowser?: ReadonlySet<string>;
    /** Подпись секции закреплённых; по умолчанию «Закреплённые». */
    pinnedLabel?: string;
  },
): PopupModel {
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const openInBrowser = options?.openInBrowser ?? new Set<string>();
  const collapsedGroupIds = options?.collapsedGroupIds ?? new Set<string>();
  const pinnedLabel = options?.pinnedLabel ?? 'Закреплённые';
  const row = (tab: TabRecord): PopupRow => popupRow(tab, groupsById, openInBrowser);

  const blocks: PopupBlock[] = [];
  const pinned = sortByKey(tabs.filter((tab) => tab.pinned));
  if (pinned.length > 0) {
    blocks.push({
      key: 'pinned',
      kind: 'pinned',
      label: pinnedLabel,
      count: pinned.length,
      rows: pinned.map(row),
    });
  }

  const unpinned = tabs.filter((tab) => !tab.pinned);
  type TopEntry =
    | { kind: 'tab'; sortKey: string; tie: string; tab: TabRecord }
    | { kind: 'group'; sortKey: string; tie: string; group: TabGroup; children: TabRecord[] };
  const top: TopEntry[] = [];
  for (const tab of unpinned) {
    if (tab.groupId === null || !groupsById.has(tab.groupId)) {
      top.push({ kind: 'tab', sortKey: tab.sortKey, tie: `t:${tab.id}`, tab });
    }
  }
  for (const group of groups) {
    top.push({
      kind: 'group',
      sortKey: group.sortKey,
      tie: `g:${group.id}`,
      group,
      children: sortByKey(unpinned.filter((tab) => tab.groupId === group.id)),
    });
  }
  top.sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
    return a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0;
  });

  for (const entry of top) {
    if (entry.kind === 'tab') {
      blocks.push({ key: `tab:${entry.tab.id}`, kind: 'tab', rows: [row(entry.tab)] });
      continue;
    }
    const collapsed = collapsedGroupIds.has(entry.group.id);
    blocks.push({
      key: `group:${entry.group.id}`,
      kind: 'group',
      label: entry.group.name,
      count: entry.children.length,
      collapsed,
      rows: collapsed ? [] : entry.children.map(row),
    });
  }

  return { blocks };
}

/** Модель попапа с запросом: плоские результаты поиска с сессией и группой. */
export function buildSearchPopupModel(
  results: readonly SearchResult[],
  openInBrowser: ReadonlySet<string>,
): PopupModel {
  const blocks: PopupBlock[] = results.map((result) => ({
    key: `tab:${result.tab.id}`,
    kind: 'tab',
    rows: [
      {
        key: `tab:${result.tab.id}`,
        tab: result.tab,
        group: result.group,
        session: result.session,
        openInBrowser: openInBrowser.has(result.tab.url),
      },
    ],
  }));
  return { blocks };
}
