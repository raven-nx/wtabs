// Общее состояние drag&drop между панелью вкладок и деревом сайдбара.
// UI не пишет в БД напрямую: сброс маршрутизируется в RPC через store (single writer).

import { reactive } from 'vue';
import type { DndItems, DndSessionData, DndZone } from '../core/dnd';
import { isValidDndDrop, zoneToMoveRequest, zoneToTransferTarget } from '../core/dnd';
import * as store from './store';

export interface DragState {
  active: boolean;
  sessionId: string | null;
  tabIds: string[];
  groupIds: string[];
  /** Снимок исходной сессии на момент начала перетаскивания (для проверки инвариантов). */
  source: DndSessionData | null;
}

export const dnd = reactive<DragState>({
  active: false,
  sessionId: null,
  tabIds: [],
  groupIds: [],
  source: null,
});

export function startDrag(
  source: DndSessionData,
  tabIds: readonly string[],
  groupIds: readonly string[] = [],
): void {
  dnd.active = true;
  dnd.sessionId = source.sessionId;
  dnd.tabIds = [...tabIds];
  dnd.groupIds = [...groupIds];
  dnd.source = source;
}

export function endDrag(): void {
  dnd.active = false;
  dnd.sessionId = null;
  dnd.tabIds = [];
  dnd.groupIds = [];
  dnd.source = null;
}

export function dragItems(): DndItems | null {
  if (!dnd.active || !dnd.sessionId) return null;
  return { sessionId: dnd.sessionId, tabIds: dnd.tabIds, groupIds: dnd.groupIds };
}

export function copyModifier(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.metaKey;
}

export interface DropCheck {
  zone: DndZone;
  valid: boolean;
  copy: boolean;
}

/** Проверка зоны сброса с учётом зажатого Ctrl/Cmd (копирование). */
export function checkDrop(zone: DndZone, target: DndSessionData, copy: boolean): DropCheck {
  const items = dragItems();
  const valid = Boolean(items && dnd.source && isValidDndDrop(items, zone, dnd.source, target));
  return { zone, valid, copy };
}

export function setDropEffect(event: DragEvent, check: DropCheck): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.dropEffect = !check.valid ? 'none' : check.copy ? 'copy' : 'move';
}

/**
 * Выполняет сброс: между сессиями — `transferRecords`/`pasteTabs`,
 * внутри одной сессии — `moveTabs` или дублирование.
 */
export function commitDrop(
  zone: DndZone,
  target: DndSessionData,
  copy: boolean,
  sourceOverride?: DndSessionData,
): boolean {
  const items = dragItems();
  const source = sourceOverride ?? dnd.source;
  if (!items || !source || !isValidDndDrop(items, zone, source, target)) return false;
  const ids = [...items.tabIds, ...items.groupIds];

  if (items.sessionId !== target.sessionId) {
    void store.transferToSession(
      {
        ids,
        sessionId: items.sessionId,
        targetSessionId: target.sessionId,
        target: zoneToTransferTarget(zone),
      },
      copy ? 'copy' : 'move',
    );
    return true;
  }

  if (copy) {
    if (items.groupIds.length > 0) {
      const groupId = items.groupIds[0];
      if (groupId !== undefined) void store.duplicateGroup(groupId);
    } else if (items.tabIds.length > 0) {
      void store.duplicateTabs(items.tabIds, target.sessionId);
    }
    return true;
  }
  void store.moveTabs(zoneToMoveRequest(zone, items.tabIds), target.sessionId);
  return true;
}
