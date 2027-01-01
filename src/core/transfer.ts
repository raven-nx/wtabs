// Перенос и копирование записей и групп между сессиями: чистые функции планирования.
// FR-XFER-1…3, FR-XFER-5, docs/02 §2.17.4, модель порядка — docs/03 §3.3–3.4.

import { newId } from './ids';
import { keysBetween, sortByKey } from './order';
import { groupChildren } from './plan';
import type { FieldValue, TabGroup, TabRecord, TransferReport } from './types';

export type TransferMode = 'move' | 'copy';

/**
 * Куда в целевой сессии помещаются записи:
 * - `top` — начало/конец верхнего уровня;
 * - `group` — начало/конец конкретной группы целевой сессии;
 * - `before`/`after` — перед/после записи или группы целевой сессии.
 */
export type TransferTarget =
  | { kind: 'top'; position: 'start' | 'end' }
  | { kind: 'group'; groupId: string; position: 'start' | 'end' }
  | { kind: 'before'; anchorId: string }
  | { kind: 'after'; anchorId: string };

export interface TransferRequest {
  mode: TransferMode;
  /** ID вкладок и групп исходной сессии; группа переносится/копируется целиком. */
  ids: readonly string[];
  target: TransferTarget;
}

export interface TransferSession {
  sessionId: string;
  tabs: readonly TabRecord[];
  groups: readonly TabGroup[];
}

export interface TransferPlanResult {
  /** Записи для записи в БД: перенесённые (те же ID) или копии (новые ID). */
  tabs: TabRecord[];
  /** Группы для записи в БД: перенесённые или копии. */
  groups: TabGroup[];
  report: TransferReport;
}

type Container =
  | { kind: 'pinned' }
  | { kind: 'top' }
  | { kind: 'group'; groupId: string };

interface Sibling {
  id: string;
  sortKey: string;
  tie: string;
  kind: 'tab' | 'group';
}

interface TargetIndex {
  groupIds: Set<string>;
  pinned: Sibling[];
  top: Sibling[];
  groupChildren: Map<string, Sibling[]>;
}

type SelectedEntry =
  | { kind: 'tab'; tab: TabRecord }
  | { kind: 'group'; group: TabGroup; tabs: TabRecord[] };

interface Batch {
  container: Container;
  index: number;
  entries: SelectedEntry[];
}

/** Глубокая копия `custom`: массивы значений не разделяются с оригиналом. */
function cloneCustom(custom: Record<string, FieldValue>): Record<string, FieldValue> {
  const copy: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(custom)) {
    copy[key] = Array.isArray(value) ? [...value] : value;
  }
  return copy;
}

function compareSiblings(a: Sibling, b: Sibling): number {
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  if (a.tie !== b.tie) return a.tie < b.tie ? -1 : 1;
  return 0;
}

/** Верхний уровень сессии: незакреплённые одиночные записи и группы. */
function topSiblings(tabs: readonly TabRecord[], groups: readonly TabGroup[]): Sibling[] {
  const groupIds = new Set(groups.map((group) => group.id));
  const out: Sibling[] = [];
  for (const tab of tabs) {
    if (tab.pinned) continue;
    if (tab.groupId !== null && groupIds.has(tab.groupId)) continue;
    out.push({ id: tab.id, sortKey: tab.sortKey, tie: `t:${tab.id}`, kind: 'tab' });
  }
  for (const group of groups) {
    out.push({ id: group.id, sortKey: group.sortKey, tie: `g:${group.id}`, kind: 'group' });
  }
  return out.sort(compareSiblings);
}

function buildTargetIndex(target: TransferSession): TargetIndex {
  const groupIds = new Set(target.groups.map((group) => group.id));
  const pinned: Sibling[] = sortByKey(target.tabs.filter((tab) => tab.pinned)).map((tab) => ({
    id: tab.id,
    sortKey: tab.sortKey,
    tie: `t:${tab.id}`,
    kind: 'tab',
  }));
  const top = topSiblings(target.tabs, target.groups);
  const children = new Map<string, Sibling[]>();
  for (const group of target.groups) {
    children.set(
      group.id,
      sortByKey(target.tabs.filter((tab) => !tab.pinned && tab.groupId === group.id)).map((tab) => ({
        id: tab.id,
        sortKey: tab.sortKey,
        tie: `t:${tab.id}`,
        kind: 'tab',
      })),
    );
  }
  return { groupIds, pinned, top, groupChildren: children };
}

/**
 * Ключи для вставки `count` элементов между `prev` и `next`.
 * При корректном диапазоне и отсутствии коллизий — `keysBetween`; иначе
 * запасные ключи из пустого диапазона с обходом занятых (`used`).
 */
function allocateKeys(
  prev: string | null,
  next: string | null,
  count: number,
  used: ReadonlySet<string>,
): string[] {
  if (count <= 0) return [];
  const validRange = prev === null || next === null || prev < next;
  if (validRange) {
    try {
      const keys = keysBetween(prev, next, count);
      const unique = new Set(keys).size === keys.length;
      if (unique && keys.every((key) => !used.has(key))) return keys;
    } catch {
      // Повреждённые (слишком длинные/некорректные) ключи: запасной путь ниже.
    }
  }
  // Запасной путь для повреждённых контейнеров: ключи из пустого диапазона,
  // гарантированно не пересекающиеся с занятыми. Сервис предварительно
  // перебалансирует целевой контейнер, поэтому штатно путь не используется.
  const result: string[] = [];
  let attempt = count;
  while (result.length < count) {
    const candidates = keysBetween(null, null, attempt + used.size + count);
    for (const key of candidates) {
      if (used.has(key) || result.includes(key)) continue;
      result.push(key);
      if (result.length === count) break;
    }
    attempt *= 2;
  }
  return result;
}

type ResolvedPlace = { container: Container; index: number } | { reason: string };

function resolveTarget(
  targetIndex: TargetIndex,
  target: TransferSession,
  requestTarget: TransferTarget,
): ResolvedPlace {
  switch (requestTarget.kind) {
    case 'top':
      return {
        container: { kind: 'top' },
        index: requestTarget.position === 'start' ? 0 : targetIndex.top.length,
      };
    case 'group': {
      if (!targetIndex.groupIds.has(requestTarget.groupId)) {
        return { reason: 'Группа не найдена.' };
      }
      const siblings = targetIndex.groupChildren.get(requestTarget.groupId) ?? [];
      return {
        container: { kind: 'group', groupId: requestTarget.groupId },
        index: requestTarget.position === 'start' ? 0 : siblings.length,
      };
    }
    case 'before':
    case 'after': {
      const anchorId = requestTarget.anchorId;
      const delta = requestTarget.kind === 'after' ? 1 : 0;
      const anchorTab = target.tabs.find((tab) => tab.id === anchorId);
      if (anchorTab) {
        if (anchorTab.pinned) {
          const index = targetIndex.pinned.findIndex(
            (sibling) => sibling.kind === 'tab' && sibling.id === anchorId,
          );
          if (index === -1) return { reason: 'Целевая запись не найдена.' };
          return { container: { kind: 'pinned' }, index: index + delta };
        }
        if (anchorTab.groupId !== null && targetIndex.groupIds.has(anchorTab.groupId)) {
          const siblings = targetIndex.groupChildren.get(anchorTab.groupId) ?? [];
          const index = siblings.findIndex(
            (sibling) => sibling.kind === 'tab' && sibling.id === anchorId,
          );
          if (index === -1) return { reason: 'Целевая запись не найдена.' };
          return {
            container: { kind: 'group', groupId: anchorTab.groupId },
            index: index + delta,
          };
        }
        const index = targetIndex.top.findIndex(
          (sibling) => sibling.kind === 'tab' && sibling.id === anchorId,
        );
        if (index === -1) return { reason: 'Целевая запись не найдена.' };
        return { container: { kind: 'top' }, index: index + delta };
      }
      const anchorGroup = target.groups.find((group) => group.id === anchorId);
      if (anchorGroup) {
        const index = targetIndex.top.findIndex(
          (sibling) => sibling.kind === 'group' && sibling.id === anchorId,
        );
        if (index === -1) return { reason: 'Целевая запись не найдена.' };
        return { container: { kind: 'top' }, index: index + delta };
      }
      return { reason: 'Целевая запись не найдена.' };
    }
  }
}

/**
 * Упорядоченные незакреплённые выбранные элементы в порядке отображения исходной сессии:
 * группы и одиночные записи верхнего уровня, а также выбранные записи из невыбранных групп
 * (на месте своей группы).
 */
function orderedUnpinnedItems(
  source: TransferSession,
  selectedGroups: ReadonlyMap<string, TabGroup>,
  standaloneUnpinned: readonly TabRecord[],
): SelectedEntry[] {
  const selectedGroupIds = new Set(selectedGroups.keys());
  const standalone = new Map(standaloneUnpinned.map((tab) => [tab.id, tab]));
  const sourceTop = topSiblings(source.tabs, source.groups);
  const result: SelectedEntry[] = [];

  for (const sibling of sourceTop) {
    if (sibling.kind === 'group') {
      const group = selectedGroups.get(sibling.id);
      if (group) {
        result.push({ kind: 'group', group, tabs: groupChildren(source.tabs, group.id) });
        continue;
      }
      if (selectedGroupIds.has(sibling.id)) continue;
      const children = sortByKey(standaloneUnpinned.filter((tab) => tab.groupId === sibling.id));
      for (const tab of children) result.push({ kind: 'tab', tab });
    } else {
      const tab = standalone.get(sibling.id);
      if (tab) result.push({ kind: 'tab', tab });
    }
  }
  return result;
}

/**
 * Планирует перенос или копирование записей и групп из одной сессии в другую.
 *
 * - `move` сохраняет ID и данные, меняет `sessionId`/`groupId`/`sortKey` и `updatedAt = now`;
 * - `copy` создаёт новые ID, копирует все поля и `custom` глубокой копией, `createdAt/updatedAt = now`;
 * - группа переносится/копируется целиком со своими вкладками в исходном порядке;
 * - инвариант `pinned → groupId = null`: закреплённую запись нельзя поместить в группу
 *   (цель запрещена, запись пропускается с причиной);
 * - `sortKey` уникальны в контейнерах целевой сессии (защита от коллизий);
 * - исходные массивы и объекты не изменяются.
 *
 * Сервис сохраняет результат одной `readwrite`-транзакцией IDB.
 */
export function planTransfer(
  source: TransferSession,
  target: TransferSession,
  request: TransferRequest,
  now: number,
  createId: () => string = newId,
): TransferPlanResult {
  const idSet = new Set(request.ids);
  const selectedGroups = new Map<string, TabGroup>();
  for (const group of source.groups) {
    if (idSet.has(group.id)) selectedGroups.set(group.id, group);
  }
  const selectedGroupIds = new Set(selectedGroups.keys());
  const standaloneTabs = source.tabs.filter(
    (tab) =>
      idSet.has(tab.id) &&
      !(tab.groupId !== null && !tab.pinned && selectedGroupIds.has(tab.groupId)),
  );
  const selectedUnits = selectedGroups.size + standaloneTabs.length;
  const emptyReport = (skipped: number, reason: string | null): TransferPlanResult => ({
    tabs: [],
    groups: [],
    report: { tabs: 0, groups: 0, skipped, reason },
  });
  if (selectedUnits === 0) return emptyReport(0, null);
  if (source.sessionId === target.sessionId) {
    return emptyReport(selectedUnits, 'Целевая сессия совпадает с исходной.');
  }

  const targetIndex = buildTargetIndex(target);
  const resolved = resolveTarget(targetIndex, target, request.target);
  if ('reason' in resolved) return emptyReport(selectedUnits, resolved.reason);

  const pinnedTabs = sortByKey(standaloneTabs.filter((tab) => tab.pinned));
  const unpinnedTabs = standaloneTabs.filter((tab) => !tab.pinned);
  const unpinnedEntries = orderedUnpinnedItems(source, selectedGroups, unpinnedTabs);
  const pinnedEntries: SelectedEntry[] = pinnedTabs.map((tab) => ({ kind: 'tab', tab }));

  const batches: Batch[] = [];
  let skipped = 0;
  let skipReason: string | null = null;
  const noteSkip = (reason: string, count: number): void => {
    if (count <= 0) return;
    skipped += count;
    if (skipReason === null) skipReason = reason;
  };

  if (resolved.container.kind === 'top') {
    if (pinnedEntries.length > 0) {
      const startOfPinned =
        request.target.kind === 'top' && request.target.position === 'start'
          ? 0
          : targetIndex.pinned.length;
      batches.push({
        container: { kind: 'pinned' },
        index: startOfPinned,
        entries: pinnedEntries,
      });
    }
    if (unpinnedEntries.length > 0) {
      batches.push({
        container: { kind: 'top' },
        index: resolved.index,
        entries: unpinnedEntries,
      });
    }
  } else if (resolved.container.kind === 'pinned') {
    if (pinnedEntries.length > 0) {
      batches.push({
        container: { kind: 'pinned' },
        index: resolved.index,
        entries: pinnedEntries,
      });
    }
    if (unpinnedEntries.length > 0) {
      let groupCount = 0;
      for (const entry of unpinnedEntries) if (entry.kind === 'group') groupCount += 1;
      noteSkip(
        'Обычные вкладки нельзя поместить в закреплённую зону.',
        unpinnedEntries.length - groupCount,
      );
      noteSkip('Группу можно перенести только на верхний уровень.', groupCount);
    }
  } else {
    // Контейнер — конкретная группа целевой сессии.
    const tabEntries = unpinnedEntries.filter(
      (entry): entry is { kind: 'tab'; tab: TabRecord } => entry.kind === 'tab',
    );
    if (tabEntries.length > 0) {
      batches.push({
        container: { kind: 'group', groupId: resolved.container.groupId },
        index: resolved.index,
        entries: tabEntries,
      });
    }
    const skippedGroups = unpinnedEntries.length - tabEntries.length;
    noteSkip('Группу нельзя поместить в группу.', skippedGroups);
    noteSkip('Закреплённые вкладки нельзя переместить в группу.', pinnedEntries.length);
  }

  const outTabs: TabRecord[] = [];
  const outGroups: TabGroup[] = [];
  let movedTabs = 0;
  let movedGroups = 0;

  for (const batch of batches) {
    const siblings =
      batch.container.kind === 'pinned'
        ? targetIndex.pinned
        : batch.container.kind === 'top'
          ? targetIndex.top
          : (targetIndex.groupChildren.get(batch.container.groupId) ?? []);
    const index = Math.max(0, Math.min(batch.index, siblings.length));
    const prev = index > 0 ? siblings[index - 1]!.sortKey : null;
    const next = index < siblings.length ? siblings[index]!.sortKey : null;
    const used = new Set(siblings.map((sibling) => sibling.sortKey));
    const keys = allocateKeys(prev, next, batch.entries.length, used);

    batch.entries.forEach((entry, i) => {
      const sortKey = keys[i]!;
      if (entry.kind === 'group') {
        movedGroups += 1;
        // Вкладки группы получают свежие уникальные ключи в её собственном
        // пространстве ключей (относительный порядок сохраняется).
        const childKeys = keysBetween(null, null, entry.tabs.length);
        if (request.mode === 'move') {
          outGroups.push({
            ...entry.group,
            sessionId: target.sessionId,
            sortKey,
            updatedAt: now,
          });
          entry.tabs.forEach((child, childIndex) => {
            movedTabs += 1;
            outTabs.push({
              ...child,
              sessionId: target.sessionId,
              groupId: entry.group.id,
              pinned: false,
              sortKey: childKeys[childIndex]!,
              updatedAt: now,
            });
          });
        } else {
          const newGroupId = createId();
          outGroups.push({
            ...entry.group,
            id: newGroupId,
            sessionId: target.sessionId,
            sortKey,
            createdAt: now,
            updatedAt: now,
          });
          entry.tabs.forEach((child, childIndex) => {
            movedTabs += 1;
            outTabs.push({
              ...child,
              id: createId(),
              sessionId: target.sessionId,
              groupId: newGroupId,
              pinned: false,
              sortKey: childKeys[childIndex]!,
              custom: cloneCustom(child.custom),
              createdAt: now,
              updatedAt: now,
            });
          });
        }
        return;
      }

      const tab = entry.tab;
      movedTabs += 1;
      const pinned = tab.pinned;
      const groupId =
        pinned || batch.container.kind !== 'group' ? null : batch.container.groupId;
      if (request.mode === 'move') {
        outTabs.push({
          ...tab,
          sessionId: target.sessionId,
          groupId,
          pinned,
          sortKey,
          updatedAt: now,
        });
      } else {
        outTabs.push({
          ...tab,
          id: createId(),
          sessionId: target.sessionId,
          groupId,
          pinned,
          sortKey,
          custom: cloneCustom(tab.custom),
          createdAt: now,
          updatedAt: now,
        });
      }
    });
  }

  const reason = movedTabs === 0 && movedGroups === 0 && skipped > 0 ? skipReason : null;
  return {
    tabs: outTabs,
    groups: outGroups,
    report: {
      tabs: movedTabs,
      groups: movedGroups,
      skipped,
      reason,
    },
  };
}
