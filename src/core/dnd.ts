// Валидация и преобразование drop-зон перетаскивания между сессиями и в дереве сайдбара.
// FR-DND-1…4, FR-XFER-4; схема переноса/копирования — docs/02 §2.17.4, инварианты — docs/03 §3.4.

import type { MoveRequest } from './move';
import type { TransferTarget } from './transfer';
import type { TabGroup, TabRecord } from './types';

/** Зона сброса: заголовок/пустое место сессии, группа, позиция до/после якоря. */
export type DndZone =
  | { kind: 'session'; sessionId: string }
  | { kind: 'group'; sessionId: string; groupId: string }
  | { kind: 'before' | 'after'; sessionId: string; anchorId: string };

/** Перетаскиваемые элементы исходной сессии (вкладки и/или группы). */
export interface DndItems {
  sessionId: string;
  /** ID вкладок в порядке отображения. */
  tabIds: readonly string[];
  /** ID групп (заголовок группы перетаскивается целиком со всеми вкладками). */
  groupIds: readonly string[];
}

/** Состав сессии для проверки зоны сброса и инвариантов. */
export interface DndSessionData {
  sessionId: string;
  tabs: readonly TabRecord[];
  groups: readonly TabGroup[];
}

export type DndContainer =
  | { kind: 'pinned' }
  | { kind: 'top' }
  | { kind: 'group'; groupId: string };

/** Контейнер целевой сессии, в который попадает зона; null — якорь/группа не найдены. */
export function zoneContainer(zone: DndZone, target: DndSessionData): DndContainer | null {
  if (zone.kind === 'session') return { kind: 'top' };
  if (zone.kind === 'group') {
    return target.groups.some((group) => group.id === zone.groupId)
      ? { kind: 'group', groupId: zone.groupId }
      : null;
  }
  const anchorTab = target.tabs.find((tab) => tab.id === zone.anchorId);
  if (anchorTab) {
    if (anchorTab.pinned) return { kind: 'pinned' };
    if (anchorTab.groupId !== null && target.groups.some((g) => g.id === anchorTab.groupId)) {
      return { kind: 'group', groupId: anchorTab.groupId };
    }
    return { kind: 'top' };
  }
  // Якорь-группа вставляется на верхний уровень (до/после группы).
  return target.groups.some((group) => group.id === zone.anchorId) ? { kind: 'top' } : null;
}

/**
 * Проверяет допустимость drop до вызова RPC: нельзя сбросить запись в саму себя,
 * закреплённую — в группу, обычную — в закреплённую зону, группу — в группу/закреплённые;
 * внутри одной сессии перемещение групп не поддерживается (перенос групп — только между сессиями).
 */
export function isValidDndDrop(
  items: DndItems,
  zone: DndZone,
  source: DndSessionData,
  target: DndSessionData,
): boolean {
  const draggedIds = new Set([...items.tabIds, ...items.groupIds]);
  if (draggedIds.size === 0) return false;
  const container = zoneContainer(zone, target);
  if (!container) return false;

  const sourceTabs = new Map(source.tabs.map((tab) => [tab.id, tab]));
  const draggedTabs = items.tabIds
    .map((id) => sourceTabs.get(id))
    .filter((tab): tab is TabRecord => tab !== undefined);
  if (draggedTabs.length + items.groupIds.length === 0) return false;

  const sameSession = items.sessionId === zone.sessionId;
  if (sameSession) {
    if (items.groupIds.length > 0) return false;
    if (zone.kind === 'before' || zone.kind === 'after') {
      // Нельзя бросить запись в саму себя; `moveTabs` принимает только якорь-вкладку.
      if (draggedIds.has(zone.anchorId)) return false;
      if (!target.tabs.some((tab) => tab.id === zone.anchorId)) return false;
    }
  }

  if (items.groupIds.length > 0 && container.kind !== 'top') return false;
  if (container.kind === 'group' && draggedTabs.some((tab) => tab.pinned)) return false;
  if (container.kind === 'pinned' && draggedTabs.some((tab) => !tab.pinned)) return false;
  // В той же сессии planMove не переносит закреплённые вкладки на верхний уровень;
  // при переносе в другую сессию planTransfer направит их в закреплённую зону цели.
  if (container.kind === 'top' && sameSession && draggedTabs.some((tab) => tab.pinned)) {
    return false;
  }
  return true;
}

/** Преобразование зоны в цель RPC `transferRecords`/`pasteTabs` (между сессиями). */
export function zoneToTransferTarget(zone: DndZone): TransferTarget {
  switch (zone.kind) {
    case 'session':
      return { kind: 'top', position: 'end' };
    case 'group':
      return { kind: 'group', groupId: zone.groupId, position: 'end' };
    case 'before':
    case 'after':
      return { kind: zone.kind, anchorId: zone.anchorId };
  }
}

/** Преобразование зоны в запрос RPC `moveTabs` (внутри одной сессии). */
export function zoneToMoveRequest(zone: DndZone, ids: readonly string[]): MoveRequest {
  switch (zone.kind) {
    case 'session':
      return { kind: 'top', ids: [...ids], position: 'end' };
    case 'group':
      return { kind: 'group', ids: [...ids], groupId: zone.groupId, position: 'end' };
    case 'before':
    case 'after':
      return { kind: zone.kind, ids: [...ids], anchorId: zone.anchorId };
  }
}
