import { isNewTabUrl } from './plan';
import type {
  FieldDef,
  FieldType,
  FieldValue,
  SelectOption,
  TabGroup,
  TabRecord,
  ViewConfig,
} from './types';

export const FIELD_TYPES: readonly FieldType[] = [
  'text',
  'number',
  'checkbox',
  'select',
  'multiSelect',
  'date',
  'url',
];

export interface SystemField {
  id: string;
  name: string;
  type: FieldType;
  editable: boolean;
}

export const SYSTEM_FIELDS: readonly SystemField[] = [
  { id: 'sys.title', name: 'Название', type: 'text', editable: true },
  { id: 'sys.url', name: 'Ссылка', type: 'url', editable: false },
  { id: 'sys.group', name: 'Группа', type: 'text', editable: false },
  { id: 'sys.pinned', name: 'Закреплена', type: 'checkbox', editable: true },
  { id: 'sys.favorite', name: 'Избранное', type: 'checkbox', editable: true },
  { id: 'sys.read', name: 'Прочитано', type: 'checkbox', editable: true },
  { id: 'sys.createdAt', name: 'Создана', type: 'date', editable: false },
];

export const DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'sys.url',
  'sys.group',
  'sys.pinned',
  'sys.favorite',
  'sys.read',
  'sys.createdAt',
];

export function createDefaultView(): ViewConfig {
  return {
    mode: 'compact',
    urlDisplay: 'under-title',
    visibleFields: [...DEFAULT_VISIBLE_FIELDS],
    fieldWidths: {},
    sort: null,
    pinnedCollapsed: false,
  };
}

export function isFieldType(value: unknown): value is FieldType {
  return typeof value === 'string' && (FIELD_TYPES as readonly string[]).includes(value);
}

/** Запасное название, если браузер не дал title. */
export function fallbackTitle(url: string): string {
  if (isNewTabUrl(url)) return 'Новая вкладка';
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host) return host;
  } catch {
    // ignore
  }
  return url.trim() || 'Без названия';
}

export function formatDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString('ru-RU');
  } catch {
    return String(ms);
  }
}

export function systemFieldValue(
  tab: TabRecord,
  fieldId: string,
  groupsById: ReadonlyMap<string, TabGroup>,
): FieldValue | undefined {
  switch (fieldId) {
    case 'sys.title':
      return tab.title;
    case 'sys.url':
      return tab.url;
    case 'sys.group':
      return tab.groupId ? (groupsById.get(tab.groupId)?.name ?? null) : null;
    case 'sys.pinned':
      return tab.pinned;
    case 'sys.favorite':
      return tab.favorite;
    case 'sys.read':
      return tab.read;
    case 'sys.createdAt':
      return tab.createdAt;
    default:
      return undefined;
  }
}

export function formatFieldValue(
  value: FieldValue | undefined,
  type: FieldType,
  options?: readonly SelectOption[],
): string {
  if (value === null || value === undefined || value === '') return '—';
  if (type === 'checkbox') return value ? 'Да' : '—';
  if (type === 'date' && typeof value === 'number') return formatDate(value);
  if (type === 'select' && typeof value === 'string') {
    return options?.find((o) => o.id === value)?.name ?? value;
  }
  if (type === 'multiSelect' && Array.isArray(value)) {
    return value.map((id) => options?.find((o) => o.id === id)?.name ?? id).join(', ') || '—';
  }
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

/** Название системного или пользовательского поля по id. */
export function fieldName(fieldId: string, fields: readonly FieldDef[]): string {
  const sys = SYSTEM_FIELDS.find((f) => f.id === fieldId);
  if (sys) return sys.name;
  return fields.find((f) => f.id === fieldId)?.name ?? fieldId;
}
