// Перебалансировка sortKey внутри контейнеров сессии: чистая функция планирования.
// Правила контейнеров — docs/03-data-model.md §3.3, §3.4; OPT-06.

import { planRebalance } from './order';
import type { TabGroup, TabRecord } from './types';

export interface RebalanceChanges {
  tabs: Array<{ id: string; sortKey: string }>;
  groups: Array<{ id: string; sortKey: string }>;
}

/**
 * Планирует перебалансировку ключей сессии по контейнерам:
 * закреплённые (`pinned && groupId === null`), верхний уровень
 * (незакреплённые `groupId === null` вместе со всеми группами) и записи каждой группы.
 * Возвращает только изменившиеся пары `{ id, sortKey }`; вход не изменяется.
 */
export function planSessionRebalance(
  tabs: readonly TabRecord[],
  groups: readonly TabGroup[],
): RebalanceChanges {
  const tabKeys = new Map<string, string>();
  const groupKeys = new Map<string, string>();

  const collectTabs = (items: readonly TabRecord[]): void => {
    for (const change of planRebalance(items)) tabKeys.set(change.id, change.sortKey);
  };

  collectTabs(tabs.filter((tab) => tab.pinned && tab.groupId === null));

  const topTabs = tabs.filter((tab) => !tab.pinned && tab.groupId === null);
  const tabIds = new Set(tabs.map((tab) => tab.id));
  for (const change of planRebalance([...topTabs, ...groups])) {
    if (tabIds.has(change.id)) tabKeys.set(change.id, change.sortKey);
    else groupKeys.set(change.id, change.sortKey);
  }

  for (const group of groups) {
    collectTabs(tabs.filter((tab) => !tab.pinned && tab.groupId === group.id));
  }

  return {
    tabs: [...tabKeys].map(([id, sortKey]) => ({ id, sortKey })),
    groups: [...groupKeys].map(([id, sortKey]) => ({ id, sortKey })),
  };
}
