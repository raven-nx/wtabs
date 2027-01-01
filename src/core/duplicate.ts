// Дублирование записей и групп: чистые функции планирования.
// FR-DUP-1…3, docs/02 §2.17.4, модель порядка — docs/03 §3.3–3.4.

import { newId } from './ids';
import { keysBetween, sortByKey } from './order';
import { buildFlatOrder, groupChildren } from './plan';
import type { FieldValue, TabGroup, TabRecord } from './types';

export interface DuplicateGroupResult {
  /** Новая группа с новым ID. */
  group: TabGroup;
  /** Копии вкладок группы с новыми ID в исходном порядке. */
  tabs: TabRecord[];
}

interface TopEntry {
  sortKey: string;
  tie: string;
  tabId?: string;
}

function compareTopEntries(a: TopEntry, b: TopEntry): number {
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  return a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0;
}

/** Верхний уровень: незакреплённые одиночные записи и группы (как в buildFlatOrder). */
function topEntries(tabs: readonly TabRecord[], groups: readonly TabGroup[]): TopEntry[] {
  const groupIds = new Set(groups.map((group) => group.id));
  const entries: TopEntry[] = [];
  for (const tab of tabs) {
    if (tab.pinned) continue;
    if (tab.groupId !== null && groupIds.has(tab.groupId)) continue;
    entries.push({ sortKey: tab.sortKey, tie: `t:${tab.id}`, tabId: tab.id });
  }
  for (const group of groups) {
    entries.push({ sortKey: group.sortKey, tie: `g:${group.id}` });
  }
  return entries.sort(compareTopEntries);
}

/** Глубокая копия `custom`: массивы значений не разделяются с оригиналом. */
function cloneCustom(custom: Record<string, FieldValue>): Record<string, FieldValue> {
  const copy: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(custom)) {
    copy[key] = Array.isArray(value) ? [...value] : value;
  }
  return copy;
}

/**
 * Новый `sortKey` сразу после `prev` в контейнере: между `prev` и `next`,
 * если порядок корректен, иначе — после `prev`. `used` защищает от коллизий.
 */
function allocateAfter(prev: string, next: string | null, used: Set<string>): string {
  if (next !== null && prev < next) {
    const between = keysBetween(prev, next, 1)[0]!;
    if (!used.has(between)) {
      used.add(between);
      return between;
    }
  }
  let anchor = prev;
  let key = keysBetween(anchor, null, 1)[0]!;
  while (used.has(key)) {
    anchor = key;
    key = keysBetween(anchor, null, 1)[0]!;
  }
  used.add(key);
  return key;
}

/**
 * Планирует дублирование выбранных записей (FR-DUP-1, FR-DUP-3).
 *
 * Для каждой выделенной записи создаётся копия с новым ID сразу после оригинала
 * в том же контейнере (закреплённые, группа, верхний уровень). Порядок обхода —
 * как в плоском порядке списка; оригиналы не изменяются. Соблюдается инвариант
 * `pinned → groupId = null`; дубликаты не получают runtime-привязок (их новые ID
 * отсутствуют в runtime).
 */
export function planDuplicateTabs(
  tabs: readonly TabRecord[],
  groups: readonly TabGroup[],
  ids: readonly string[],
  now: number,
  createId: () => string = newId,
): TabRecord[] {
  const wanted = new Set(ids);
  if (wanted.size === 0) return [];

  // Порядок копий — в порядке отображения выделенных записей.
  const ordered = buildFlatOrder(tabs, groups).filter((tab) => wanted.has(tab.id));
  if (ordered.length === 0) return [];

  const groupIds = new Set(groups.map((group) => group.id));
  const nextByTab = new Map<string, string | null>();
  const usedByContainer = new Map<string, Set<string>>();

  // Закреплённая зона.
  const pinned = sortByKey(tabs.filter((tab) => tab.pinned));
  const pinnedKeys = new Set(pinned.map((tab) => tab.sortKey));
  pinned.forEach((tab, index) => {
    nextByTab.set(tab.id, pinned[index + 1]?.sortKey ?? null);
  });
  usedByContainer.set('pinned', pinnedKeys);

  // Группы (только незакреплённые дети).
  for (const group of groups) {
    const children = groupChildren(tabs, group.id);
    const keys = new Set(children.map((tab) => tab.sortKey));
    children.forEach((tab, index) => {
      nextByTab.set(tab.id, children[index + 1]?.sortKey ?? null);
    });
    usedByContainer.set(`g:${group.id}`, keys);
  }

  // Верхний уровень.
  const top = topEntries(tabs, groups);
  const topKeys = new Set(top.map((entry) => entry.sortKey));
  top.forEach((entry, index) => {
    if (entry.tabId !== undefined) {
      nextByTab.set(entry.tabId, top[index + 1]?.sortKey ?? null);
    }
  });
  usedByContainer.set('top', topKeys);

  const copies: TabRecord[] = [];
  for (const tab of ordered) {
    let container: string;
    if (tab.pinned) container = 'pinned';
    else if (tab.groupId !== null && groupIds.has(tab.groupId)) container = `g:${tab.groupId}`;
    else container = 'top';

    const used = usedByContainer.get(container);
    if (!used) continue;
    const next = nextByTab.get(tab.id) ?? null;
    const sortKey = allocateAfter(tab.sortKey, next, used);
    copies.push({
      ...tab,
      id: createId(),
      groupId: tab.pinned ? null : tab.groupId,
      sortKey,
      custom: cloneCustom(tab.custom),
      createdAt: now,
      updatedAt: now,
    });
  }
  return copies;
}

/**
 * Планирует дублирование группы вместе с её вкладками (FR-DUP-2).
 *
 * Копия группы получает новый ID и встаёт сразу после оригинала на верхнем
 * уровне; все вкладки группы копируются с новыми ID в исходном порядке и
 * помещаются в новую группу. Оригиналы не изменяются. Если группы нет — `null`.
 */
export function planDuplicateGroup(
  groups: readonly TabGroup[],
  tabs: readonly TabRecord[],
  groupId: string,
  now: number,
  createId: () => string = newId,
): DuplicateGroupResult | null {
  const original = groups.find((group) => group.id === groupId);
  if (!original) return null;

  const top = topEntries(tabs, groups);
  const index = top.findIndex((entry) => entry.tie === `g:${original.id}`);
  if (index === -1) return null;
  const next = top[index + 1]?.sortKey ?? null;
  const used = new Set(top.map((entry) => entry.sortKey));
  const groupSortKey = allocateAfter(original.sortKey, next, used);

  const group: TabGroup = {
    ...original,
    id: createId(),
    sortKey: groupSortKey,
    createdAt: now,
    updatedAt: now,
  };

  const children = groupChildren(tabs, original.id);
  const childKeys = keysBetween(null, null, children.length);
  const copiedTabs: TabRecord[] = children.map((tab, i) => ({
    ...tab,
    id: createId(),
    groupId: group.id,
    pinned: false,
    sortKey: childKeys[i]!,
    custom: cloneCustom(tab.custom),
    createdAt: now,
    updatedAt: now,
  }));

  return { group, tabs: copiedTabs };
}
