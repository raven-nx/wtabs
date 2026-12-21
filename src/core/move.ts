// Перемещение записей по списку: чистые функции планирования нового порядка.
// Модель порядка — docs/03-data-model.md §3.3; инварианты — §3.4.

import { keysBetween, sortByKey } from './order';
import { buildFlatOrder } from './plan';
import type { MoveReport, TabGroup, TabRecord } from './types';

export type MoveDirection = 'up' | 'down' | 'start' | 'end';
export type MovePosition = 'start' | 'end';

/**
 * Запрос на перемещение выбранных записей.
 *
 * - `relative` — вверх/вниз/в начало/в конец контейнера первой выделенной записи
 *   (закреплённая зона, верхний уровень или группа);
 * - `before`/`after` — перед/после конкретной записи (drag&drop);
 * - `group` — в конец (или начало) группы; `groupId: null` — на верхний уровень;
 * - `top` — в начало/конец верхнего уровня;
 * - `pinned` — в начало/конец закреплённой зоны.
 */
export type MoveRequest =
  | { kind: 'relative'; ids: string[]; direction: MoveDirection }
  | { kind: 'before'; ids: string[]; anchorId: string }
  | { kind: 'after'; ids: string[]; anchorId: string }
  | { kind: 'group'; ids: string[]; groupId: string | null; position: MovePosition }
  | { kind: 'top'; ids: string[]; position: MovePosition }
  | { kind: 'pinned'; ids: string[]; position: MovePosition };

export interface MoveResult extends MoveReport {
  /** Изменённые записи (только они); остальные записи сессии не меняются. */
  changed: TabRecord[];
}

type Container =
  | { kind: 'pinned' }
  | { kind: 'top' }
  | { kind: 'group'; groupId: string };

interface Sibling {
  id: string;
  sortKey: string;
  tie: string;
}

function compareSiblings(a: Sibling, b: Sibling): number {
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  if (a.tie !== b.tie) return a.tie < b.tie ? -1 : 1;
  return 0;
}

function containerOf(tab: TabRecord, groupIds: ReadonlySet<string>): Container {
  if (tab.pinned) return { kind: 'pinned' };
  if (tab.groupId !== null && groupIds.has(tab.groupId)) {
    return { kind: 'group', groupId: tab.groupId };
  }
  return { kind: 'top' };
}

function zoneMatches(tab: TabRecord, container: Container): boolean {
  return container.kind === 'pinned' ? tab.pinned : !tab.pinned;
}

function zoneReason(container: Container): string {
  if (container.kind === 'pinned') return 'Обычные вкладки нельзя перемещать в закреплённую зону.';
  if (container.kind === 'group') return 'Закреплённые вкладки нельзя перемещать в группу.';
  return 'Закреплённые вкладки перемещаются только в закреплённой зоне.';
}

function siblingsOf(
  container: Container,
  tabs: readonly TabRecord[],
  groups: readonly TabGroup[],
): Sibling[] {
  if (container.kind === 'pinned') {
    return sortByKey(tabs.filter((tab) => tab.pinned)).map((tab) => ({
      id: tab.id,
      sortKey: tab.sortKey,
      tie: `t:${tab.id}`,
    }));
  }
  if (container.kind === 'group') {
    return sortByKey(tabs.filter((tab) => !tab.pinned && tab.groupId === container.groupId)).map(
      (tab) => ({ id: tab.id, sortKey: tab.sortKey, tie: `t:${tab.id}` }),
    );
  }
  const groupIds = new Set(groups.map((group) => group.id));
  const out: Sibling[] = [];
  for (const tab of tabs) {
    if (tab.pinned) continue;
    if (tab.groupId !== null && groupIds.has(tab.groupId)) continue;
    out.push({ id: tab.id, sortKey: tab.sortKey, tie: `t:${tab.id}` });
  }
  for (const group of groups) {
    out.push({ id: group.id, sortKey: group.sortKey, tie: `g:${group.id}` });
  }
  out.sort(compareSiblings);
  return out;
}

/**
 * Планирует перемещение записей. Возвращает только изменённые записи;
 * сервис сохраняет их одной транзакцией.
 */
export function planMove(
  tabs: readonly TabRecord[],
  groups: readonly TabGroup[],
  request: MoveRequest,
  now: number,
): MoveResult {
  const groupIds = new Set(groups.map((group) => group.id));
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
  const requestedIds = [...new Set(request.ids)].filter((id) => tabById.has(id));
  if (requestedIds.length === 0) {
    return { changed: [], moved: 0, skipped: 0, reason: null };
  }

  // Порядок выделения — как в плоском порядке списка, а не порядок прихода id.
  const flatOrder = buildFlatOrder(tabs, groups);
  const orderIndex = new Map(flatOrder.map((tab, index) => [tab.id, index]));
  const orderedIds = [...requestedIds].sort(
    (a, b) =>
      (orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
  const selected = orderedIds.map((id) => tabById.get(id)!);

  let container: Container = { kind: 'top' };
  let insertionIndex = 0;
  let movable: TabRecord[] = [];

  switch (request.kind) {
    case 'relative': {
      const first = selected[0]!;
      container = containerOf(first, groupIds);
      movable = selected.filter((tab) => zoneMatches(tab, container));
      if (movable.length === 0) {
        return { changed: [], moved: 0, skipped: selected.length, reason: zoneReason(container) };
      }
      const siblings = siblingsOf(container, tabs, groups);
      const movableIds = new Set(movable.map((tab) => tab.id));
      const firstIndex = siblings.findIndex((sibling) => sibling.id === first.id);
      const before = firstIndex === -1 ? siblings.length : firstIndex;
      const beforeCount = siblings
        .slice(0, before)
        .filter((sibling) => !movableIds.has(sibling.id)).length;
      let lastIndex = -1;
      for (let i = siblings.length - 1; i >= 0; i -= 1) {
        if (movableIds.has(siblings[i]!.id)) {
          lastIndex = i;
          break;
        }
      }
      const afterCount = siblings
        .slice(lastIndex + 1)
        .filter((sibling) => !movableIds.has(sibling.id)).length;
      const remainingCount = siblings.filter((sibling) => !movableIds.has(sibling.id)).length;
      if (request.direction === 'start') insertionIndex = 0;
      else if (request.direction === 'end') insertionIndex = remainingCount;
      else if (request.direction === 'up') {
        if (beforeCount === 0) {
          return { changed: [], moved: 0, skipped: selected.length - movable.length, reason: null };
        }
        insertionIndex = beforeCount - 1;
      } else {
        if (afterCount === 0) {
          return { changed: [], moved: 0, skipped: selected.length - movable.length, reason: null };
        }
        insertionIndex = beforeCount + 1;
      }
      break;
    }
    case 'before':
    case 'after': {
      const anchor = tabById.get(request.anchorId);
      if (!anchor) {
        return {
          changed: [],
          moved: 0,
          skipped: selected.length,
          reason: 'Целевая вкладка не найдена.',
        };
      }
      if (requestedIds.includes(anchor.id)) {
        return { changed: [], moved: 0, skipped: 0, reason: null };
      }
      container = containerOf(anchor, groupIds);
      movable = selected.filter((tab) => zoneMatches(tab, container));
      if (movable.length === 0) {
        return { changed: [], moved: 0, skipped: selected.length, reason: zoneReason(container) };
      }
      const siblings = siblingsOf(container, tabs, groups);
      const movableIds = new Set(movable.map((tab) => tab.id));
      const remaining = siblings.filter((sibling) => !movableIds.has(sibling.id));
      const anchorIndex = remaining.findIndex((sibling) => sibling.id === anchor.id);
      if (anchorIndex === -1) {
        return { changed: [], moved: 0, skipped: 0, reason: null };
      }
      insertionIndex = request.kind === 'before' ? anchorIndex : anchorIndex + 1;
      break;
    }
    case 'group': {
      if (request.groupId === null) {
        container = { kind: 'top' };
      } else {
        const group = groups.find((item) => item.id === request.groupId);
        if (!group) {
          return { changed: [], moved: 0, skipped: selected.length, reason: 'Группа не найдена.' };
        }
        container = { kind: 'group', groupId: group.id };
      }
      movable = selected.filter((tab) => !tab.pinned);
      if (movable.length === 0) {
        return { changed: [], moved: 0, skipped: selected.length, reason: zoneReason(container) };
      }
      const siblings = siblingsOf(container, tabs, groups);
      const movableIds = new Set(movable.map((tab) => tab.id));
      const remainingCount = siblings.filter((sibling) => !movableIds.has(sibling.id)).length;
      insertionIndex = request.position === 'start' ? 0 : remainingCount;
      break;
    }
    case 'top':
    case 'pinned': {
      container = request.kind === 'pinned' ? { kind: 'pinned' } : { kind: 'top' };
      movable = selected.filter((tab) => zoneMatches(tab, container));
      if (movable.length === 0) {
        return { changed: [], moved: 0, skipped: selected.length, reason: zoneReason(container) };
      }
      const siblings = siblingsOf(container, tabs, groups);
      const movableIds = new Set(movable.map((tab) => tab.id));
      const remainingCount = siblings.filter((sibling) => !movableIds.has(sibling.id)).length;
      insertionIndex = request.position === 'start' ? 0 : remainingCount;
      break;
    }
  }

  const siblings = siblingsOf(container, tabs, groups);
  const movableIds = new Set(movable.map((tab) => tab.id));
  const remaining = siblings.filter((sibling) => !movableIds.has(sibling.id));
  const index = Math.max(0, Math.min(insertionIndex, remaining.length));
  const skipped = selected.length - movable.length;

  // Если порядок в контейнере не изменился — не трогаем ключи (no-op).
  const oldOrder = siblings.map((sibling) => sibling.id);
  const newOrder = [
    ...remaining.slice(0, index).map((sibling) => sibling.id),
    ...movable.map((tab) => tab.id),
    ...remaining.slice(index).map((sibling) => sibling.id),
  ];
  if (oldOrder.length === newOrder.length && oldOrder.every((id, i) => id === newOrder[i])) {
    return { changed: [], moved: 0, skipped, reason: null };
  }

  const prev = index > 0 ? remaining[index - 1]!.sortKey : null;
  const next = index < remaining.length ? remaining[index]!.sortKey : null;
  // На случай дубликатов/битого порядка во вложениях — не падаем, а ставим после prev.
  const keys =
    prev !== null && next !== null && prev >= next
      ? keysBetween(prev, null, movable.length)
      : keysBetween(prev, next, movable.length);

  const changed: TabRecord[] = [];
  movable.forEach((tab, i) => {
    const sortKey = keys[i]!;
    const pinned = container.kind === 'pinned';
    const groupId = container.kind === 'group' ? container.groupId : null;
    if (tab.sortKey === sortKey && tab.pinned === pinned && tab.groupId === groupId) return;
    changed.push({ ...tab, sortKey, pinned, groupId, updatedAt: now });
  });

  return {
    changed,
    moved: changed.length,
    skipped,
    reason: changed.length === 0 && skipped > 0 ? zoneReason(container) : null,
  };
}
