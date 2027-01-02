<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { isValidDndDrop } from '../../core/dnd';
import type { DndSessionData, DndZone } from '../../core/dnd';
import { isMarqueeTooSmall, marqueeSelect, normalizeRect } from '../../core/selection';
import type { Rect } from '../../core/selection';
import { GROUP_COLORS } from '../../core/types';
import type { GroupColor, TabGroup, TabRecord } from '../../core/types';
import * as dndUi from '../dnd';
import {
  buildColumns,
  cellValue,
  faviconHue,
  faviconLetter,
  prettyUrl,
} from '../derive';
import type { ColumnDef } from '../derive';
import { pane, state } from '../store';
import * as store from '../store';
import {
  GROUP_COLOR_NAMES,
  foundLabel,
  newLiveLabel,
  pinnedSectionLabel,
  recordsCount,
  selectedLabel,
  t,
  titleTooltip,
} from '../texts';
import RowActions from './RowActions.vue';
import GroupPicker from './GroupPicker.vue';
import MoveActions from './MoveActions.vue';
import TabContextMenu from './TabContextMenu.vue';

const paneEl = ref<HTMLElement | null>(null);
const listEl = ref<ListEl | null>(null);
type ListEl = HTMLElement;

const failedFavicons = reactive(new Set<string>());
const colorPickerGroupId = ref<string | null>(null);
const editValue = ref('');
const editGroupValue = ref('');
const marquee = ref<{ left: number; top: number; width: number; height: number } | null>(null);
let marqueeCleanup: (() => void) | null = null;
const movePopoverOpen = ref(false);
const groupPopoverOpen = ref(false);
const contextMenu = ref<{ x: number; y: number; tabId: string; ids: string[] } | null>(null);
const contextMenuData = computed(() => {
  const menu = contextMenu.value;
  if (!menu) return null;
  const snap = state.snapshot;
  const tab = store.viewedTabs.value.find((item) => item.id === menu.tabId);
  if (!tab) return null;
  return {
    x: menu.x,
    y: menu.y,
    tab,
    ids: menu.ids,
    missing: store.isViewingActive() && (snap?.missingIds.includes(tab.id) ?? false),
  };
});

const model = computed(() => pane.value);
const viewed = computed(() => store.viewedSession());
const viewingActive = computed(() => store.isViewingActive());
const viewedReady = computed(() => viewingActive.value || state.viewedDetails !== null);
const currentView = computed(() => store.viewedView.value);
const isExpanded = computed(() => currentView.value?.mode === 'expanded');
const urlDisplay = computed(() => currentView.value?.urlDisplay ?? 'under-title');
const columns = computed<ColumnDef[]>(() =>
  buildColumns(currentView.value, state.snapshot?.fields ?? []),
);
const newLiveCount = computed(() =>
  viewingActive.value ? (state.snapshot?.newLive.length ?? 0) : 0,
);
const countLabel = computed(() =>
  model.value.hasQuery ? foundLabel(model.value.shown, model.value.total) : recordsCount(model.value.total),
);

const gridStyle = computed(() => ({
  gridTemplateColumns: [
    'var(--wt-row-icon-w)',
    ...columns.value.map((col) => `${col.width}px`),
    'var(--wt-row-actions-w)',
  ].join(' '),
}));

const marqueeStyle = computed(() => {
  const m = marquee.value;
  if (!m) return undefined;
  return { left: `${m.left}px`, top: `${m.top}px`, width: `${m.width}px`, height: `${m.height}px` };
});

// ---------- Выделение и массовые действия ----------

const selectedTabs = computed<TabRecord[]>(() =>
  store.viewedTabs.value.filter((tab) => state.selected.has(tab.id)),
);
const selectedIds = computed(() => selectedTabs.value.map((tab) => tab.id));
const allFavorite = computed(() => selectedTabs.value.length > 0 && selectedTabs.value.every((tab) => tab.favorite));
const allRead = computed(() => selectedTabs.value.length > 0 && selectedTabs.value.every((tab) => tab.read));
const allPinned = computed(() => selectedTabs.value.length > 0 && selectedTabs.value.every((tab) => tab.pinned));

function massFlag(flag: 'favorite' | 'read' | 'pinned', value: boolean): void {
  void store.setFlag(flag, value, selectedIds.value);
}

function isSelected(id: string): boolean {
  return state.selected.has(id);
}

function onRowClick(event: MouseEvent, tab: TabRecord): void {
  const target = event.target as HTMLElement | null;
  if (target && target.closest('button, input, a, select, textarea')) return;
  colorPickerGroupId.value = null;
  store.selectTab(tab.id, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
  paneEl.value?.focus({ preventScroll: true });
}

// ---------- Контекстное меню и всплывающее перемещение ----------

function toggleMovePopover(): void {
  contextMenu.value = null;
  groupPopoverOpen.value = false;
  movePopoverOpen.value = !movePopoverOpen.value;
}

function toggleGroupPopover(): void {
  contextMenu.value = null;
  movePopoverOpen.value = false;
  groupPopoverOpen.value = !groupPopoverOpen.value;
}

function onRowContextMenu(event: MouseEvent, tab: TabRecord): void {
  event.preventDefault();
  movePopoverOpen.value = false;
  groupPopoverOpen.value = false;
  if (!state.selected.has(tab.id)) {
    store.selectTab(tab.id);
  }
  const ids = store.selectedInOrder().map((item) => item.id);
  contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    tabId: tab.id,
    ids: ids.length > 0 ? ids : [tab.id],
  };
}

function onContextRename(tab: TabRecord): void {
  beginTabEdit(tab);
}

function closeTransient(): void {
  contextMenu.value = null;
  movePopoverOpen.value = false;
  groupPopoverOpen.value = false;
}

function onWindowMouseDown(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (movePopoverOpen.value && !target?.closest('.sel-move')) movePopoverOpen.value = false;
  if (groupPopoverOpen.value && !target?.closest('.sel-group')) groupPopoverOpen.value = false;
  if (contextMenu.value && !target?.closest('.ctx-menu')) contextMenu.value = null;
}

function onWindowKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (contextMenu.value || movePopoverOpen.value || groupPopoverOpen.value) {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeTransient();
  }
}

watch(selectedIds, (ids) => {
  if (ids.length === 0) {
    movePopoverOpen.value = false;
    groupPopoverOpen.value = false;
  }
});

// ---------- Drag & drop ----------

const viewedData = computed<DndSessionData>(() => ({
  sessionId: store.currentViewedId() ?? '',
  tabs: store.viewedTabs.value,
  groups: store.viewedGroups.value,
}));

const dropTarget = ref<DndZone | null>(null);
let dragBlocked = false;

const dropTargetValid = computed(() => {
  const zone = dropTarget.value;
  if (!zone || !dndUi.dragItems() || !dndUi.dnd.source) return false;
  return isValidDndDrop(dndUi.dragItems()!, zone, dndUi.dnd.source, viewedData.value);
});

type LocalZone =
  | { kind: 'before' | 'after'; anchorId: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'session' };

function localZone(zone: LocalZone): DndZone {
  const sessionId = viewedData.value.sessionId;
  if (zone.kind === 'session') return { kind: 'session', sessionId };
  if (zone.kind === 'group') return { kind: 'group', sessionId, groupId: zone.groupId };
  return { kind: zone.kind, sessionId, anchorId: zone.anchorId };
}

function clearDragState(): void {
  dropTarget.value = null;
}

watch(
  () => dndUi.dnd.active,
  (active) => {
    if (!active) {
      dragBlocked = false;
      clearDragState();
    }
  },
);

function onRowMouseDown(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  dragBlocked = Boolean(target?.closest('button, input, a, select, textarea'));
}

function applyDragTransfer(event: DragEvent, label: string): void {
  closeTransient();
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('text/plain', label);
  }
}

function onRowDragStart(event: DragEvent, tab: TabRecord): void {
  if (dragBlocked) {
    dragBlocked = false;
    event.preventDefault();
    return;
  }
  if (!state.selected.has(tab.id)) {
    store.selectTab(tab.id);
  }
  const ids = state.selected.has(tab.id)
    ? store.selectedInOrder().map((item) => item.id)
    : [tab.id];
  dndUi.startDrag(viewedData.value, ids.length > 0 ? ids : [tab.id]);
  clearDragState();
  applyDragTransfer(event, tab.id);
}

function onGroupMouseDown(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  dragBlocked = Boolean(target?.closest('button, input, a, select, textarea'));
}

function onGroupDragStart(event: DragEvent, group: TabGroup): void {
  if (dragBlocked) {
    dragBlocked = false;
    event.preventDefault();
    return;
  }
  dndUi.startDrag(viewedData.value, [], [group.id]);
  clearDragState();
  applyDragTransfer(event, group.id);
}

function onDragEnd(): void {
  dragBlocked = false;
  clearDragState();
  dndUi.endDrag();
}

function onRowDragOver(event: DragEvent, tab: TabRecord): void {
  if (!dndUi.dnd.active) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const before = event.clientY < rect.top + rect.height / 2;
  const copy = dndUi.copyModifier(event);
  const zone = localZone({ kind: before ? 'before' : 'after', anchorId: tab.id });
  dropTarget.value = zone;
  dndUi.setDropEffect(event, dndUi.checkDrop(zone, viewedData.value, copy));
}

function onRowDragLeave(event: DragEvent, tab: TabRecord): void {
  const target = dropTarget.value;
  if (!target || (target.kind !== 'before' && target.kind !== 'after') || target.anchorId !== tab.id) {
    return;
  }
  const related = event.relatedTarget as Node | null;
  const current = event.currentTarget as HTMLElement;
  if (related && current.contains(related)) return;
  clearDragState();
}

function onRowDrop(event: DragEvent, tab: TabRecord): void {
  if (!dndUi.dnd.active) return;
  event.preventDefault();
  event.stopPropagation();
  const copy = dndUi.copyModifier(event);
  const zone = localZone({ kind: dropTarget.value?.kind === 'before' ? 'before' : 'after', anchorId: tab.id });
  dndUi.commitDrop(zone, viewedData.value, copy);
  clearDragState();
  dndUi.endDrag();
}

function onGroupDragOver(event: DragEvent, group: TabGroup): void {
  if (!dndUi.dnd.active) return;
  event.preventDefault();
  event.stopPropagation();
  const copy = dndUi.copyModifier(event);
  const zone = localZone({ kind: 'group', groupId: group.id });
  dropTarget.value = zone;
  dndUi.setDropEffect(event, dndUi.checkDrop(zone, viewedData.value, copy));
}

function onGroupDragLeave(event: DragEvent, group: TabGroup): void {
  const target = dropTarget.value;
  if (!target || target.kind !== 'group' || target.groupId !== group.id) return;
  const related = event.relatedTarget as Node | null;
  const current = event.currentTarget as HTMLElement;
  if (related && current.contains(related)) return;
  clearDragState();
}

function onGroupDrop(event: DragEvent, group: TabGroup): void {
  if (!dndUi.dnd.active) return;
  event.preventDefault();
  event.stopPropagation();
  const copy = dndUi.copyModifier(event);
  dndUi.commitDrop(localZone({ kind: 'group', groupId: group.id }), viewedData.value, copy);
  clearDragState();
  dndUi.endDrag();
}

function onListDragOver(event: DragEvent): void {
  if (!dndUi.dnd.active) return;
  const target = event.target as HTMLElement | null;
  if (target && target.closest('[data-tab-id], .group-block, .group-head')) return;
  event.preventDefault();
  const copy = dndUi.copyModifier(event);
  const zone = localZone({ kind: 'session' });
  dropTarget.value = zone;
  dndUi.setDropEffect(event, dndUi.checkDrop(zone, viewedData.value, copy));
}

function onListDragLeave(event: DragEvent): void {
  if (dropTarget.value?.kind !== 'session') return;
  const related = event.relatedTarget as Node | null;
  const current = event.currentTarget as HTMLElement;
  if (related && current.contains(related)) return;
  clearDragState();
}

function onListDrop(event: DragEvent): void {
  if (!dndUi.dnd.active) return;
  const target = event.target as HTMLElement | null;
  if (target && target.closest('[data-tab-id], .group-block, .group-head')) return;
  event.preventDefault();
  const copy = dndUi.copyModifier(event);
  dndUi.commitDrop(localZone({ kind: 'session' }), viewedData.value, copy);
  clearDragState();
  dndUi.endDrag();
}

function rowDropClass(id: string): Record<string, boolean> {
  const target = dropTarget.value;
  if (!target || (target.kind !== 'before' && target.kind !== 'after') || target.anchorId !== id) {
    return {};
  }
  return {
    'drop-before': target.kind === 'before',
    'drop-after': target.kind === 'after',
    'drop-invalid': !dropTargetValid.value,
  };
}

function isGroupDrop(groupId: string): boolean {
  const target = dropTarget.value;
  return target?.kind === 'group' && target.groupId === groupId;
}

function isGroupDropInvalid(groupId: string): boolean {
  return isGroupDrop(groupId) && !dropTargetValid.value;
}

function isDragging(id: string): boolean {
  return dndUi.dnd.tabIds.includes(id) || dndUi.dnd.groupIds.includes(id);
}

// ---------- Инлайн-переименование ----------

function focusEditInput(selector: string): void {
  void nextTick(() => {
    const input = listEl.value?.querySelector<HTMLInputElement>(selector);
    input?.focus();
    input?.select();
  });
}

function beginTabEdit(tab: TabRecord): void {
  colorPickerGroupId.value = null;
  editValue.value = tab.title;
  store.startRenameTab(tab.id);
  focusEditInput('input.row-input');
}

function commitTabEdit(tab: TabRecord): void {
  if (state.editingTabId !== tab.id) return;
  void store.renameTab(tab.id, editValue.value);
}

function beginGroupEdit(group: TabGroup): void {
  if (state.editingGroupId === group.id) return;
  colorPickerGroupId.value = null;
  editGroupValue.value = group.name;
  store.startRenameGroup(group.id);
  focusEditInput('input.group-input');
}

function commitGroupEdit(group: TabGroup): void {
  if (state.editingGroupId !== group.id) return;
  void store.renameGroup(group.id, editGroupValue.value);
}

// ---------- Группы ----------

function onGroupHeadClick(event: MouseEvent, group: TabGroup): void {
  const target = event.target as HTMLElement | null;
  if (target && target.closest('button, input, .palette')) return;
  if (colorPickerGroupId.value !== null) {
    colorPickerGroupId.value = null;
    return;
  }
  void store.toggleGroupCollapsed(group);
}

function toggleColorPicker(groupId: string): void {
  colorPickerGroupId.value = colorPickerGroupId.value === groupId ? null : groupId;
}

function pickColor(group: TabGroup, color: GroupColor): void {
  colorPickerGroupId.value = null;
  if (color === group.color) return;
  void store.updateGroup(group.id, { color });
}

// ---------- Расширенный вид ----------

function isBoolColumn(col: ColumnDef): boolean {
  return col.id === 'sys.pinned' || col.id === 'sys.favorite' || col.id === 'sys.read';
}

function boolValue(tab: TabRecord, col: ColumnDef): boolean {
  if (col.id === 'sys.pinned') return tab.pinned;
  if (col.id === 'sys.favorite') return tab.favorite;
  if (col.id === 'sys.read') return tab.read;
  return false;
}

function boolIcon(tab: TabRecord, col: ColumnDef): string {
  if (col.id === 'sys.pinned') return tab.pinned ? '📌' : '—';
  if (col.id === 'sys.favorite') return tab.favorite ? '★' : '☆';
  if (col.id === 'sys.read') return tab.read ? '☑' : '☐';
  return '';
}

function toggleCellFlag(tab: TabRecord, colId: string): void {
  if (colId === 'sys.pinned') void store.toggleFlag(tab, 'pinned');
  else if (colId === 'sys.favorite') void store.toggleFlag(tab, 'favorite');
  else if (colId === 'sys.read') void store.toggleFlag(tab, 'read');
}

// ---------- Выделение прямоугольником ----------

function onListMouseDown(event: MouseEvent): void {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (
    target.closest(
      '[data-tab-id], .group-head, .section-row, .pinned-gap, button, input, a, select, textarea, .palette, .pane-empty',
    )
  ) {
    return;
  }
  colorPickerGroupId.value = null;
  const startX = event.clientX;
  const startY = event.clientY;
  const additive = event.ctrlKey || event.metaKey;
  let activeDrag = false;
  let finalRect: Rect | null = null;
  event.preventDefault();
  paneEl.value?.focus({ preventScroll: true });

  const onMove = (moveEvent: MouseEvent): void => {
    const dx = moveEvent.clientX - startX;
    const dy = moveEvent.clientY - startY;
    if (!activeDrag && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    activeDrag = true;
    const rect = normalizeRect(startX, startY, moveEvent.clientX, moveEvent.clientY);
    finalRect = rect;
    marquee.value = {
      left: rect.left,
      top: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    };
  };

  const cleanup = (): void => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    marqueeCleanup = null;
  };

  const onUp = (): void => {
    cleanup();
    marquee.value = null;
    if (!activeDrag || !finalRect || isMarqueeTooSmall(finalRect)) {
      if (!additive) store.clearSelection();
      return;
    }
    const rows = Array.from(listEl.value?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? []);
    const items: Array<{ id: string; rect: Rect }> = [];
    for (const row of rows) {
      const id = row.dataset.tabId;
      if (!id) continue;
      const r = row.getBoundingClientRect();
      items.push({ id, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
    }
    const result = marqueeSelect(items, finalRect, additive ? state.selected : null);
    store.applyMarquee([...result], false);
    paneEl.value?.focus({ preventScroll: true });
  };

  marqueeCleanup = cleanup;
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

onMounted(() => {
  window.addEventListener('mousedown', onWindowMouseDown);
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('resize', closeTransient);
  window.addEventListener('blur', closeTransient);
});

onBeforeUnmount(() => {
  marqueeCleanup?.();
  window.removeEventListener('mousedown', onWindowMouseDown);
  window.removeEventListener('keydown', onWindowKeyDown);
  window.removeEventListener('resize', closeTransient);
  window.removeEventListener('blur', closeTransient);
});

// ---------- Клавиатура ----------

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function currentTargetTab(): TabRecord | null {
  if (selectedTabs.value.length === 1) return selectedTabs.value[0]!;
  if (state.anchorId !== null) {
    return store.viewedTabs.value.find((tab) => tab.id === state.anchorId) ?? null;
  }
  return null;
}

function scrollRowIntoView(id: string): void {
  const row = listEl.value?.querySelector<HTMLElement>(`[data-tab-id="${id}"]`);
  row?.scrollIntoView({ block: 'nearest' });
}

function onPaneKeydown(event: KeyboardEvent): void {
  if (isEditableTarget(event.target)) return;
  if (state.dialog !== null || state.settingsOpen || state.trashOpen) return;
  const ids = model.value.visibleIds;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (ids.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    let currentIndex = state.anchorId !== null ? ids.indexOf(state.anchorId) : -1;
    if (currentIndex === -1) {
      currentIndex = ids.findIndex((id) => state.selected.has(id));
    }
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    let nextIndex: number;
    if (currentIndex === -1) nextIndex = delta === 1 ? 0 : ids.length - 1;
    else nextIndex = Math.max(0, Math.min(ids.length - 1, currentIndex + delta));
    const nextId = ids[nextIndex]!;
    store.selectTab(nextId, { ctrl: false, shift: false });
    scrollRowIntoView(nextId);
    return;
  }
  if (event.key === 'Enter') {
    const tab = currentTargetTab();
    if (!tab) return;
    event.preventDefault();
    event.stopPropagation();
    void store.activateRecord(tab.id);
    return;
  }
  if (event.key === 'F2') {
    const tab = currentTargetTab();
    if (!tab) return;
    event.preventDefault();
    event.stopPropagation();
    beginTabEdit(tab);
  }
}
</script>

<template>
  <section ref="paneEl" class="pane" tabindex="0" :aria-label="t.brand" @keydown="onPaneKeydown">
    <header class="pane-head">
      <div class="pane-title">
        <span class="pane-name">{{ viewed?.name ?? '—' }}</span>
        <span
          v-if="viewingActive"
          class="pane-badge pane-badge-active"
          :title="t.activeSessionMark"
        >{{ t.activeBadge }}</span>
        <span v-else class="pane-badge pane-badge-viewed" :title="t.viewedSessionMark">
          {{ t.viewedBadge }}
        </span>
        <span class="pane-count wt-muted">{{ countLabel }}</span>
      </div>
      <div class="wt-spacer"></div>
      <div class="quick-select" role="group" :aria-label="t.quickSelectAria">
        <button
          type="button"
          class="quick-btn"
          :disabled="model.visibleIds.length === 0"
          :title="t.selAll"
          @click="store.selectAllVisible()"
        >
          {{ t.selAllShort }}
        </button>
        <button
          type="button"
          class="quick-btn"
          :disabled="state.selected.size === 0"
          :title="t.selClear"
          @click="store.clearSelection()"
        >
          {{ t.selNoneShort }}
        </button>
        <button
          type="button"
          class="quick-btn"
          :disabled="model.visibleIds.length === 0"
          :title="t.selInvert"
          @click="store.invertSelection()"
        >
          {{ t.selInvertShort }}
        </button>
      </div>
      <div class="wt-seg" role="group" :aria-label="t.viewModeAria">
        <button
          type="button"
          :class="{ 'is-active': !isExpanded }"
          :aria-pressed="!isExpanded"
          @click="store.setViewMode('compact')"
        >
          {{ t.compact }}
        </button>
        <button
          type="button"
          :class="{ 'is-active': isExpanded }"
          :aria-pressed="isExpanded"
          @click="store.setViewMode('expanded')"
        >
          {{ t.expanded }}
        </button>
      </div>
    </header>

    <div v-if="!viewingActive && !viewedReady" class="pane-state wt-muted">
      <template v-if="state.viewedError">
        <div class="pane-state-title">{{ t.viewedLoadError }}: {{ state.viewedError }}</div>
        <button type="button" class="wt-btn wt-btn-sm" @click="store.reloadViewed()">
          {{ t.retry }}
        </button>
      </template>
      <template v-else>
        <span class="state-spinner" aria-hidden="true">↻</span>
        <span>{{ t.loading }}</span>
      </template>
    </div>

    <div v-if="viewedReady && newLiveCount > 0" class="banner">
      <span class="banner-text">{{ newLiveLabel(newLiveCount) }}</span>
      <button type="button" class="wt-btn wt-btn-sm" :disabled="state.busy !== null" @click="store.capture()">
        ↻ {{ t.capture }}
      </button>
    </div>

    <div v-if="viewedReady && selectedTabs.length > 0" class="sel-toolbar">
      <span class="sel-count">{{ selectedLabel(selectedTabs.length) }}</span>
      <div class="sel-actions">
        <button
          type="button"
          class="sel-btn"
          :class="{ 'is-on': allFavorite }"
          :title="allFavorite ? t.selUnfavorite : t.selFavorite"
          @click="massFlag('favorite', !allFavorite)"
        >
          ★ <span>{{ allFavorite ? t.selUnfavorite : t.selFavorite }}</span>
        </button>
        <button
          type="button"
          class="sel-btn"
          :class="{ 'is-on': allRead }"
          :title="allRead ? t.selUnread : t.selRead"
          @click="massFlag('read', !allRead)"
        >
          ✓ <span>{{ allRead ? t.selUnread : t.selRead }}</span>
        </button>
        <button
          type="button"
          class="sel-btn"
          :class="{ 'is-on': allPinned }"
          :title="allPinned ? t.selUnpin : t.selPin"
          @click="massFlag('pinned', !allPinned)"
        >
          📌 <span>{{ allPinned ? t.selUnpin : t.selPin }}</span>
        </button>
        <button type="button" class="sel-btn" :title="t.selCopy" @click="store.copyLinks(selectedIds)">
          ⧉ <span>{{ t.selCopy }}</span>
        </button>
        <button
          type="button"
          class="sel-btn"
          :title="t.selDuplicate"
          @click="store.duplicateTabs(selectedIds)"
        >
          ❐ <span>{{ t.selDuplicate }}</span>
        </button>
        <div class="sel-group">
          <button
            type="button"
            class="sel-btn"
            :class="{ 'is-on': groupPopoverOpen }"
            :title="t.moveToGroupHint"
            :aria-expanded="groupPopoverOpen"
            @click="toggleGroupPopover"
          >
            📁 <span>{{ t.moveToGroup }}</span> ▾
          </button>
          <div v-if="groupPopoverOpen" class="sel-popover" role="dialog" :aria-label="t.moveToGroup">
            <GroupPicker :ids="selectedIds" @done="groupPopoverOpen = false" />
          </div>
        </div>
        <div class="sel-move">
          <button
            type="button"
            class="sel-btn"
            :class="{ 'is-on': movePopoverOpen }"
            :title="t.selMove"
            :aria-expanded="movePopoverOpen"
            @click="toggleMovePopover"
          >
            ↕ <span>{{ t.selMove }}</span> ▾
          </button>
          <div v-if="movePopoverOpen" class="sel-popover" role="dialog" :aria-label="t.selMove">
            <MoveActions :ids="selectedIds" @done="movePopoverOpen = false" />
          </div>
        </div>
        <button
          type="button"
          class="sel-btn sel-btn-danger"
          :title="t.selDelete"
          @click="store.deleteTabs(selectedIds)"
        >
          🗑 <span>{{ t.selDelete }}</span>
        </button>
        <button
          type="button"
          class="sel-btn sel-btn-icon"
          :title="t.selClear"
          :aria-label="t.selClear"
          @click="store.clearSelection()"
        >
          ⊘
        </button>
      </div>
    </div>

    <div
      v-if="viewedReady"
      ref="listEl"
      class="list"
      @mousedown="onListMouseDown"
      @dragover="onListDragOver"
      @dragleave="onListDragLeave"
      @drop="onListDrop"
      @scroll="closeTransient"
    >
      <div
        class="rows"
        :class="{
          'rows-expanded': isExpanded,
          'drop-end': dropTarget?.kind === 'session' && dropTargetValid,
          'drop-end-invalid': dropTarget?.kind === 'session' && !dropTargetValid,
        }"
      >
        <div v-if="isExpanded" class="row row-header" :style="gridStyle">
          <div class="cell cell-icon"></div>
          <div
            v-for="col in columns"
            :key="col.id"
            class="cell cell-head"
            :class="{ 'is-check': isBoolColumn(col) }"
          >
            {{ col.name }}
          </div>
          <div class="cell"></div>
        </div>

        <template v-for="item in model.items" :key="item.key">
          <!-- Секция «Закреплённые» -->
          <div v-if="item.kind === 'section'" class="section-row">
            <button
              type="button"
              class="section-toggle"
              :title="item.collapsed ? t.pinnedExpand : t.pinnedCollapse"
              :aria-label="item.collapsed ? t.pinnedExpand : t.pinnedCollapse"
              :aria-expanded="!item.collapsed"
              @click="store.togglePinnedCollapsed()"
            >
              {{ item.collapsed ? '▸' : '▾' }}
            </button>
            <span aria-hidden="true">📌</span>
            <span>{{ pinnedSectionLabel(item.count) }}</span>
          </div>

          <!-- Отступ-разделитель между закреплёнными и верхним уровнем -->
          <div v-else-if="item.kind === 'pinned-gap'" class="pinned-gap" aria-hidden="true"></div>

          <!-- Заголовок группы -->
          <div
            v-else-if="item.kind === 'group'"
            class="group-block"
            :class="{
              'drop-into': isGroupDrop(item.group.id),
              'drop-invalid': isGroupDropInvalid(item.group.id),
            }"
            @dragover="onGroupDragOver($event, item.group)"
            @dragleave="onGroupDragLeave($event, item.group)"
            @drop="onGroupDrop($event, item.group)"
          >
            <div
              class="group-head"
              :class="{
                'is-collapsed': item.group.collapsed && !model.hasQuery,
                'is-dragging': isDragging(item.group.id),
              }"
              :draggable="state.editingGroupId !== item.group.id"
              @mousedown="onGroupMouseDown"
              @dragstart="onGroupDragStart($event, item.group)"
              @dragend="onDragEnd"
              @click="onGroupHeadClick($event, item.group)"
            >
              <button
                type="button"
                class="group-toggle"
                :title="item.group.collapsed && !model.hasQuery ? t.groupExpand : t.groupCollapse"
                :aria-label="item.group.collapsed && !model.hasQuery ? t.groupExpand : t.groupCollapse"
                :aria-expanded="!item.group.collapsed || model.hasQuery"
                @click.stop="store.toggleGroupCollapsed(item.group)"
              >
                {{ item.group.collapsed && !model.hasQuery ? '▸' : '▾' }}
              </button>
              <div class="group-title-wrap">
                <input
                  v-if="state.editingGroupId === item.group.id"
                  v-model="editGroupValue"
                  class="wt-input group-input"
                  type="text"
                  maxlength="120"
                  :aria-label="t.rename"
                  @click.stop
                  @dblclick.stop
                  @keydown.enter.prevent="commitGroupEdit(item.group)"
                  @keydown.esc.stop.prevent="store.cancelRename()"
                  @blur="commitGroupEdit(item.group)"
                />
                <template v-else>
                  <span class="group-chip" :data-color="item.group.color" aria-hidden="true"></span>
                  <span class="group-name" :title="titleTooltip()" @dblclick.stop="beginGroupEdit(item.group)">
                    {{ item.group.name }}
                  </span>
                  <span class="group-count wt-muted">{{ recordsCount(item.count) }}</span>
                </template>
              </div>
              <div class="group-tools" @click.stop>
                <button
                  type="button"
                  class="group-btn"
                  :title="t.rename"
                  :aria-label="t.rename"
                  @click="beginGroupEdit(item.group)"
                >
                  ✎
                </button>
                <button
                  type="button"
                  class="group-btn"
                  :title="t.duplicateGroup"
                  :aria-label="t.duplicateGroup"
                  @click="store.duplicateGroup(item.group.id)"
                >
                  ❐
                </button>
                <button
                  type="button"
                  class="group-btn group-color-btn"
                  :title="t.groupColor"
                  :aria-label="t.groupColor"
                  @click="toggleColorPicker(item.group.id)"
                >
                  🎨
                </button>
                <button
                  type="button"
                  class="group-btn group-del-btn"
                  :title="t.deleteGroup"
                  :aria-label="t.deleteGroup"
                  @click="store.requestDeleteGroup(item.group)"
                >
                  🗑
                </button>
                <div
                  v-if="colorPickerGroupId === item.group.id"
                  class="palette"
                  role="group"
                  :aria-label="t.groupColor"
                >
                  <button
                    v-for="color in GROUP_COLORS"
                    :key="color"
                    type="button"
                    class="palette-swatch"
                    :class="{ 'is-current': color === item.group.color }"
                    :data-color="color"
                    :title="GROUP_COLOR_NAMES[color]"
                    :aria-label="GROUP_COLOR_NAMES[color]"
                    @click="pickColor(item.group, color)"
                  ></button>
                </div>
              </div>
            </div>
          </div>

          <!-- Пустая группа -->
          <div v-else-if="item.kind === 'group-empty'" class="group-empty">{{ t.groupEmpty }}</div>

          <!-- Строка записи -->
          <template v-else>
            <!-- Компактный вид -->
            <div
              v-if="!isExpanded"
              class="row row-compact"
              :class="[
                {
                  'is-selected': isSelected(item.tab.id),
                  'is-missing': item.missing,
                  'in-group': item.inGroup,
                  'is-dragging': isDragging(item.tab.id),
                },
                rowDropClass(item.tab.id),
              ]"
              :data-tab-id="item.tab.id"
              :draggable="state.editingTabId !== item.tab.id"
              @click="onRowClick($event, item.tab)"
              @contextmenu.prevent="onRowContextMenu($event, item.tab)"
              @mousedown="onRowMouseDown"
              @dragstart="onRowDragStart($event, item.tab)"
              @dragend="onDragEnd"
              @dragover="onRowDragOver($event, item.tab)"
              @dragleave="onRowDragLeave($event, item.tab)"
              @drop="onRowDrop($event, item.tab)"
            >
              <span class="cell-icon">
                <img
                  v-if="item.tab.faviconUrl && !failedFavicons.has(item.tab.id)"
                  class="favicon"
                  :src="item.tab.faviconUrl"
                  alt=""
                  draggable="false"
                  @error="failedFavicons.add(item.tab.id)"
                />
                <span v-else class="favicon favicon-fallback" :data-hue="faviconHue(item.tab)" aria-hidden="true">
                  {{ faviconLetter(item.tab) }}
                </span>
              </span>
              <div class="row-main">
                <input
                  v-if="state.editingTabId === item.tab.id"
                  v-model="editValue"
                  class="wt-input row-input"
                  type="text"
                  maxlength="500"
                  :aria-label="t.rename"
                  @click.stop
                  @dblclick.stop
                  @keydown.enter.prevent="commitTabEdit(item.tab)"
                  @keydown.esc.stop.prevent="store.cancelRename()"
                  @blur="commitTabEdit(item.tab)"
                />
                <template v-else>
                  <span
                    class="row-title"
                    :title="
                      urlDisplay === 'hover' && item.tab.url
                        ? `${item.tab.title}\n${item.tab.url}`
                        : titleTooltip()
                    "
                    @dblclick.stop="beginTabEdit(item.tab)"
                  >
                    {{ item.tab.title || t.noTitle }}
                  </span>
                  <span v-if="urlDisplay === 'under-title' && item.tab.url" class="row-url">
                    {{ prettyUrl(item.tab.url) }}
                  </span>
                </template>
              </div>
              <RowActions :tab="item.tab" :missing="item.missing" />
            </div>

            <!-- Расширенный вид -->
            <div
              v-else
              class="row row-expanded"
              :class="[
                {
                  'is-selected': isSelected(item.tab.id),
                  'is-missing': item.missing,
                  'in-group': item.inGroup,
                  'is-dragging': isDragging(item.tab.id),
                },
                rowDropClass(item.tab.id),
              ]"
              :style="gridStyle"
              :data-tab-id="item.tab.id"
              :draggable="state.editingTabId !== item.tab.id"
              @click="onRowClick($event, item.tab)"
              @contextmenu.prevent="onRowContextMenu($event, item.tab)"
              @mousedown="onRowMouseDown"
              @dragstart="onRowDragStart($event, item.tab)"
              @dragend="onDragEnd"
              @dragover="onRowDragOver($event, item.tab)"
              @dragleave="onRowDragLeave($event, item.tab)"
              @drop="onRowDrop($event, item.tab)"
            >
              <span class="cell-icon">
                <img
                  v-if="item.tab.faviconUrl && !failedFavicons.has(item.tab.id)"
                  class="favicon"
                  :src="item.tab.faviconUrl"
                  alt=""
                  draggable="false"
                  @error="failedFavicons.add(item.tab.id)"
                />
                <span v-else class="favicon favicon-fallback" :data-hue="faviconHue(item.tab)" aria-hidden="true">
                  {{ faviconLetter(item.tab) }}
                </span>
              </span>
              <div
                v-for="col in columns"
                :key="col.id"
                class="cell"
                :class="{ 'is-check': isBoolColumn(col) }"
                :title="col.id === 'sys.title' ? undefined : cellValue(item.tab, col, model.groupsById)"
              >
                <template v-if="col.id === 'sys.title'">
                  <input
                    v-if="state.editingTabId === item.tab.id"
                    v-model="editValue"
                    class="wt-input row-input"
                    type="text"
                    maxlength="500"
                    :aria-label="t.rename"
                    @click.stop
                    @dblclick.stop
                    @keydown.enter.prevent="commitTabEdit(item.tab)"
                    @keydown.esc.stop.prevent="store.cancelRename()"
                    @blur="commitTabEdit(item.tab)"
                  />
                  <span
                    v-else
                    class="row-title"
                    :title="titleTooltip()"
                    @dblclick.stop="beginTabEdit(item.tab)"
                  >
                    {{ item.tab.title || t.noTitle }}
                  </span>
                </template>
                <button
                  v-else-if="isBoolColumn(col)"
                  type="button"
                  class="cell-toggle"
                  :class="{ 'is-on': boolValue(item.tab, col) }"
                  :title="cellValue(item.tab, col, model.groupsById)"
                  @click.stop="toggleCellFlag(item.tab, col.id)"
                >
                  {{ boolIcon(item.tab, col) }}
                </button>
                <span v-else class="cell-text" :class="{ 'cell-url': col.id === 'sys.url' }">
                  {{ cellValue(item.tab, col, model.groupsById) }}
                </span>
              </div>
              <RowActions :tab="item.tab" :missing="item.missing" />
            </div>
          </template>
        </template>
      </div>

      <!-- Пустые состояния -->
      <div v-if="model.items.length === 0" class="pane-empty">
        <template v-if="model.hasQuery">
          <div class="empty-title">{{ t.emptySearch }}</div>
          <div class="empty-hint wt-muted">{{ t.emptySearchHint }}</div>
        </template>
        <template v-else>
          <div class="empty-title">{{ t.emptySessionTitle }}</div>
          <div class="empty-hint wt-muted">{{ t.emptySessionHint }}</div>
          <button
            v-if="viewingActive"
            type="button"
            class="wt-btn wt-btn-primary"
            :disabled="state.busy !== null"
            @click="store.capture()"
          >
            ↻ {{ t.capture }}
          </button>
        </template>
      </div>
    </div>

    <div v-if="marquee" class="marquee" :style="marqueeStyle" aria-hidden="true"></div>

    <TabContextMenu
      v-if="contextMenuData"
      :x="contextMenuData.x"
      :y="contextMenuData.y"
      :tab="contextMenuData.tab"
      :ids="contextMenuData.ids"
      :missing="contextMenuData.missing"
      @close="contextMenu = null"
      @rename="onContextRename"
    />
  </section>
</template>

<style scoped>
.pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--wt-surface);
  outline: none;
}

.pane:focus-visible {
  outline: 2px solid var(--wt-accent);
  outline-offset: -2px;
}

.pane-head {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  height: var(--wt-pane-head-h);
  padding: 0 var(--wt-sp-5);
  border-bottom: 1px solid var(--wt-border);
  flex: none;
}

.pane-title {
  display: flex;
  align-items: baseline;
  gap: var(--wt-sp-4);
  min-width: 0;
}

.pane-name {
  font-weight: 600;
  font-size: var(--wt-font-size-lg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pane-badge {
  flex: none;
  padding: 0 var(--wt-sp-2);
  border-radius: var(--wt-radius-sm);
  font-size: var(--wt-font-size-xs);
  line-height: 1.5;
  white-space: nowrap;
}

.pane-badge-active {
  background: var(--wt-accent);
  color: var(--wt-accent-text);
}

.pane-badge-viewed {
  border: 1px solid var(--wt-accent);
  color: var(--wt-accent);
}

.pane-count {
  font-size: var(--wt-font-size-sm);
  white-space: nowrap;
}

.pane-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wt-sp-4);
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--wt-sp-7) var(--wt-sp-5);
  font-size: var(--wt-font-size-sm);
  text-align: center;
}

.pane-state-title {
  color: var(--wt-text);
  font-weight: 600;
}

.state-spinner {
  display: inline-block;
  font-size: var(--wt-font-size-xl);
  animation: pane-spin 0.9s linear infinite;
}

@keyframes pane-spin {
  to {
    transform: rotate(360deg);
  }
}

.quick-select {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-1);
  flex: none;
}

.quick-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: calc(var(--wt-control-h) - 4px);
  padding: 0 var(--wt-sp-4);
  border: 1px solid var(--wt-border-strong);
  border-radius: var(--wt-radius);
  background: var(--wt-surface);
  color: var(--wt-text);
  font-size: var(--wt-font-size-sm);
  white-space: nowrap;
  cursor: pointer;
}

.quick-btn:hover:not(:disabled) {
  background: var(--wt-hover);
}

.quick-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.banner {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-5);
  padding: var(--wt-sp-3) var(--wt-sp-5);
  background: var(--wt-warn-soft);
  color: var(--wt-warn);
  border-bottom: 1px solid var(--wt-border);
  font-size: var(--wt-font-size-sm);
  flex: none;
}

.banner-text {
  flex: 1 1 auto;
}

.sel-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wt-sp-3) var(--wt-sp-5);
  padding: var(--wt-sp-3) var(--wt-sp-5);
  background: var(--wt-accent-soft);
  border-bottom: 1px solid var(--wt-border);
  flex: none;
}

.sel-count {
  color: var(--wt-accent);
  font-weight: 600;
  white-space: nowrap;
}

.sel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wt-sp-2);
}

.sel-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--wt-sp-2);
  height: calc(var(--wt-control-h) - 4px);
  padding: 0 var(--wt-sp-4);
  border: 1px solid var(--wt-border-strong);
  border-radius: var(--wt-radius);
  background: var(--wt-surface);
  color: var(--wt-text);
  font-size: var(--wt-font-size-sm);
  cursor: pointer;
  white-space: nowrap;
}

.sel-btn:hover {
  background: var(--wt-hover);
}

.sel-btn.is-on {
  color: var(--wt-accent);
  border-color: var(--wt-accent);
}

.sel-btn-danger {
  color: var(--wt-danger);
}

.sel-btn-danger:hover {
  background: var(--wt-danger-soft);
}

.sel-btn-icon {
  padding: 0 var(--wt-sp-3);
  font-size: var(--wt-font-size-lg);
  line-height: 1;
}

.sel-group,
.sel-move {
  position: relative;
}

.sel-popover {
  position: absolute;
  top: calc(100% + var(--wt-sp-2));
  left: 0;
  z-index: calc(var(--wt-z-drawer) - 1);
  max-height: min(360px, 60vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--wt-sp-4);
  background: var(--wt-surface);
  border: 1px solid var(--wt-border-strong);
  border-radius: var(--wt-radius);
  box-shadow: var(--wt-shadow-pop);
}

.list {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: var(--wt-bg);
}

.rows {
  padding: var(--wt-sp-2) 0 var(--wt-sp-7);
  min-height: 100%;
}

.rows-expanded {
  width: max-content;
  min-width: 100%;
  padding-top: 0;
}

/* ---------- Строки ---------- */

.row {
  position: relative;
  border-left: 3px solid transparent;
  padding: 0 var(--wt-sp-4) 0 var(--wt-sp-5);
  cursor: default;
  user-select: none;
}

.row.is-dragging {
  opacity: 0.45;
}

.row.drop-before::before,
.row.drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  z-index: 3;
  height: 2px;
  background: var(--wt-accent);
  pointer-events: none;
}

.row.drop-before::before {
  top: -1px;
}

.row.drop-after::after {
  bottom: -1px;
}

.row.drop-invalid.drop-before::before,
.row.drop-invalid.drop-after::after {
  background: var(--wt-danger);
}

.rows.drop-end::after,
.rows.drop-end-invalid::after {
  content: '';
  display: block;
  height: 2px;
  margin: var(--wt-sp-1) var(--wt-sp-4) 0;
  background: var(--wt-accent);
}

.rows.drop-end-invalid::after {
  background: var(--wt-danger);
}

.row:hover {
  background: var(--wt-hover);
}

.row.is-selected {
  background: var(--wt-accent-soft);
  border-left-color: var(--wt-accent);
}

.row-compact {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  min-height: var(--wt-row-h);
}

.row-compact.in-group {
  padding-left: calc(var(--wt-sp-5) + var(--wt-sp-6));
}

.cell-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-row-icon-w);
  height: var(--wt-row-icon-w);
  position: relative;
}

.row-expanded.in-group .cell-icon {
  transform: translateX(var(--wt-sp-4));
}

.favicon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-favicon);
  height: var(--wt-favicon);
  border-radius: var(--wt-radius-sm);
  object-fit: contain;
}

.favicon-fallback {
  background: var(--wt-group-grey);
  color: var(--wt-on-color);
  font-size: var(--wt-font-size-xs);
  font-weight: 700;
  line-height: 1;
}

.favicon-fallback[data-hue='0'] {
  background: var(--wt-group-blue);
}
.favicon-fallback[data-hue='1'] {
  background: var(--wt-group-red);
}
.favicon-fallback[data-hue='2'] {
  background: var(--wt-group-green);
}
.favicon-fallback[data-hue='3'] {
  background: var(--wt-group-purple);
}
.favicon-fallback[data-hue='4'] {
  background: var(--wt-group-orange);
}
.favicon-fallback[data-hue='5'] {
  background: var(--wt-group-cyan);
}

.row-main {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex: 1 1 auto;
  min-width: 0;
  padding: var(--wt-sp-1) 0;
}

.row-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-url {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
  line-height: 1.25;
}

.is-missing .row-title {
  color: var(--wt-muted);
}

.row-input {
  width: 100%;
  height: calc(var(--wt-control-h) - 2px);
  padding: 0 var(--wt-sp-3);
}

.row :deep(.btn-switch),
.row :deep(.btn-open),
.row :deep(.btn-copy),
.row :deep(.btn-edit),
.row :deep(.btn-pin),
.row :deep(.btn-delete) {
  opacity: 0;
}

.row:hover :deep(.drag-handle),
.row.is-dragging :deep(.drag-handle) {
  opacity: 1;
}

.row:hover :deep(.btn-switch),
.row:hover :deep(.btn-open),
.row:hover :deep(.btn-copy),
.row:hover :deep(.btn-edit),
.row:hover :deep(.btn-pin),
.row:hover :deep(.btn-delete),
.row :deep(.btn-switch:focus-visible),
.row :deep(.btn-open:focus-visible),
.row :deep(.btn-copy:focus-visible),
.row :deep(.btn-edit:focus-visible),
.row :deep(.btn-pin:focus-visible),
.row :deep(.btn-delete:focus-visible),
.row :deep(.btn-pin.is-on) {
  opacity: 1;
}

/* ---------- Расширенный вид ---------- */

.row-header {
  display: grid;
  align-items: center;
  position: sticky;
  top: 0;
  z-index: 2;
  height: calc(var(--wt-row-h) - 2px);
  background: var(--wt-surface-2);
  border-left-color: transparent;
  border-bottom: 1px solid var(--wt-border);
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  white-space: nowrap;
  cursor: default;
}

.row-header:hover {
  background: var(--wt-surface-2);
}

.row-header .cell-icon {
  height: auto;
}

.row-expanded {
  display: grid;
  align-items: center;
  gap: 0 var(--wt-sp-4);
  min-height: var(--wt-row-h);
  padding-right: var(--wt-sp-4);
}

.cell {
  min-width: 0;
  overflow: hidden;
}

.cell-head {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cell.is-check {
  display: flex;
  align-items: center;
  justify-content: center;
}

.cell-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-url {
  color: var(--wt-muted);
  font-size: var(--wt-font-size-sm);
}

.cell-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  padding: 0;
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: transparent;
  color: var(--wt-muted);
  font-size: var(--wt-font-size);
  cursor: pointer;
}

.cell-toggle:hover {
  background: var(--wt-hover);
}

.cell-toggle.is-on {
  color: var(--wt-accent);
}

/* ---------- Секции и группы ---------- */

.section-row {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-2) var(--wt-sp-5);
  background: var(--wt-surface-2);
  border-top: 1px solid var(--wt-border);
  border-bottom: 1px solid var(--wt-border);
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.section-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  margin-left: calc(-1 * var(--wt-sp-3));
  padding: 0;
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: transparent;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-sm);
  cursor: pointer;
}

.section-toggle:hover {
  background: var(--wt-border);
  color: var(--wt-text);
}

.pinned-gap {
  height: var(--wt-sp-5);
  background: var(--wt-bg);
  border-bottom: 1px solid var(--wt-border);
}

.group-block {
  border-top: 1px solid var(--wt-border);
}

.group-block.drop-into .group-head {
  background: var(--wt-accent-soft);
  box-shadow: inset 2px 0 0 0 var(--wt-accent);
}

.group-block.drop-invalid .group-head {
  background: var(--wt-danger-soft);
  box-shadow: inset 2px 0 0 0 var(--wt-danger);
}

.group-head {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-2);
  min-height: calc(var(--wt-row-h) + 2px);
  padding: 0 var(--wt-sp-4) 0 var(--wt-sp-3);
  background: var(--wt-surface);
  border-bottom: 1px solid var(--wt-border);
  cursor: pointer;
  user-select: none;
}

.group-head:hover {
  background: var(--wt-hover);
}

.group-head.is-dragging {
  opacity: 0.45;
}

.group-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  padding: 0;
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: transparent;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-sm);
  cursor: pointer;
}

.group-toggle:hover {
  background: var(--wt-border);
  color: var(--wt-text);
}

.group-title-wrap {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-3);
  flex: 1 1 auto;
  min-width: 0;
}

.group-chip {
  flex: none;
  width: var(--wt-group-chip);
  height: var(--wt-group-chip);
  border-radius: 50%;
}

.group-name {
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.group-count {
  font-size: var(--wt-font-size-sm);
  white-space: nowrap;
}

.group-input {
  flex: 1 1 auto;
  max-width: calc(var(--wt-sidebar-w) * 1.5);
  height: calc(var(--wt-control-h) - 2px);
  padding: 0 var(--wt-sp-3);
}

.group-tools {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--wt-sp-1);
  flex: none;
}

.group-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  padding: 0;
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: transparent;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-sm);
  cursor: pointer;
  opacity: 0;
}

.group-head:hover .group-btn,
.group-btn:focus-visible {
  opacity: 1;
}

.group-btn:hover {
  background: var(--wt-border);
  color: var(--wt-text);
}

.group-del-btn:hover {
  background: var(--wt-danger-soft);
  color: var(--wt-danger);
}

.palette {
  position: absolute;
  right: 0;
  top: calc(100% + var(--wt-sp-2));
  z-index: 5;
  display: grid;
  grid-template-columns: repeat(var(--wt-palette-cols), var(--wt-row-action));
  gap: var(--wt-sp-2);
  padding: var(--wt-sp-3);
  background: var(--wt-surface);
  border: 1px solid var(--wt-border-strong);
  border-radius: var(--wt-radius);
  box-shadow: var(--wt-shadow-pop);
}

.palette-swatch {
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  padding: 0;
  border: 2px solid transparent;
  border-radius: 50%;
  cursor: pointer;
}

.palette-swatch:hover {
  filter: brightness(1.1);
}

.palette-swatch.is-current {
  border-color: var(--wt-text);
}

[data-color='grey'] {
  background: var(--wt-group-grey);
}
[data-color='blue'] {
  background: var(--wt-group-blue);
}
[data-color='red'] {
  background: var(--wt-group-red);
}
[data-color='yellow'] {
  background: var(--wt-group-yellow);
}
[data-color='green'] {
  background: var(--wt-group-green);
}
[data-color='pink'] {
  background: var(--wt-group-pink);
}
[data-color='purple'] {
  background: var(--wt-group-purple);
}
[data-color='cyan'] {
  background: var(--wt-group-cyan);
}
[data-color='orange'] {
  background: var(--wt-group-orange);
}

.group-empty {
  padding: var(--wt-sp-3) var(--wt-sp-7);
  background: var(--wt-surface);
  border-bottom: 1px solid var(--wt-border);
  color: var(--wt-muted);
  font-size: var(--wt-font-size-sm);
}

/* ---------- Пустые состояния и рамка ---------- */

.pane-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--wt-sp-4);
  padding: var(--wt-sp-7) var(--wt-sp-6);
  text-align: center;
}

.empty-title {
  font-size: var(--wt-font-size-lg);
  font-weight: 600;
}

.empty-hint {
  max-width: calc(var(--wt-drawer-w) - var(--wt-sp-7));
  font-size: var(--wt-font-size-sm);
}

.marquee {
  position: fixed;
  z-index: var(--wt-z-drawer);
  pointer-events: none;
  background: var(--wt-marquee-bg);
  border: 1px solid var(--wt-marquee-border);
  border-radius: var(--wt-radius-sm);
}
</style>
