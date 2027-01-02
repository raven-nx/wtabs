<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { isValidDndDrop } from '../../core/dnd';
import type { DndSessionData, DndZone } from '../../core/dnd';
import type { SessionSummary, SessionDetails, TabGroup, TabRecord } from '../../core/types';
import { state } from '../store';
import * as store from '../store';
import * as dndUi from '../dnd';
import { rpc, RpcCallError } from '../rpc-client';
import { diffParts, recordsCount, t } from '../texts';

const sidebarEl = ref<HTMLElement | null>(null);

const sessions = computed(() => state.snapshot?.sessions ?? []);
const collapsed = computed(() => state.sidebarCollapsed);
const tabsDisplay = computed(() => state.snapshot?.settings.sessionDisplay === 'tabs');
const activeId = computed(() => state.snapshot?.activeSessionId ?? null);
const viewedId = computed(() => store.currentViewedId());
const diffCount = computed(() => store.totalDiff());

const creating = ref(false);
const newName = ref('');
const editingId = ref<string | null>(null);
const editName = ref('');

const expanded = ref<Set<string>>(new Set());
// Группы в дереве сессии по умолчанию свёрнуты: храним только явно развёрнутые.
const expandedTreeGroups = ref<Map<string, Set<string>>>(new Map());
const detailsById = ref<Record<string, SessionDetails | null>>({});
const loading = ref<Set<string>>(new Set());

function isExpanded(sessionId: string): boolean {
  return expanded.value.has(sessionId);
}

function isTreeGroupExpanded(sessionId: string, groupId: string): boolean {
  return expandedTreeGroups.value.get(sessionId)?.has(groupId) ?? false;
}

function toggleTreeGroup(sessionId: string, groupId: string): void {
  const next = new Map(expandedTreeGroups.value);
  const groups = new Set(next.get(sessionId) ?? []);
  if (groups.has(groupId)) groups.delete(groupId);
  else groups.add(groupId);
  if (groups.size > 0) next.set(sessionId, groups);
  else next.delete(sessionId);
  expandedTreeGroups.value = next;
}

function collapseTreeGroups(sessionId: string): void {
  if (!expandedTreeGroups.value.has(sessionId)) return;
  const next = new Map(expandedTreeGroups.value);
  next.delete(sessionId);
  expandedTreeGroups.value = next;
}

function isLoading(sessionId: string): boolean {
  return loading.value.has(sessionId);
}

async function ensureDetails(sessionId: string, force = false): Promise<SessionDetails> {
  const existing = detailsById.value[sessionId];
  if (!force && existing) return existing;
  loading.value.add(sessionId);
  try {
    const details = await rpc.call<SessionDetails>('getSessionDetails', { sessionId });
    detailsById.value[sessionId] = details;
    return details;
  } catch (error) {
    detailsById.value[sessionId] = null;
    throw error;
  } finally {
    loading.value.delete(sessionId);
  }
}

async function toggleExpanded(session: SessionSummary): Promise<void> {
  if (isExpanded(session.id)) {
    expanded.value.delete(session.id);
    // При следующем раскрытии группы снова свёрнуты по умолчанию.
    collapseTreeGroups(session.id);
    return;
  }
  expanded.value.add(session.id);
  try {
    await ensureDetails(session.id);
  } catch (error) {
    expanded.value.delete(session.id);
    collapseTreeGroups(session.id);
    console.error('M5-02: не удалось загрузить состав сессии', error);
  }
}

watch(
  () => state.snapshot,
  () => {
    for (const sessionId of expanded.value) {
      void ensureDetails(sessionId, true).catch(() => {
        // Ошибку показывает подсказка загрузки; повтор попытается при следующем изменении состояния.
      });
    }
  },
);

function focusInput(selector: string): void {
  void nextTick(() => {
    const input = sidebarEl.value?.querySelector<HTMLInputElement>(selector);
    input?.focus();
    input?.select();
  });
}

function startCreate(): void {
  creating.value = true;
  editingId.value = null;
  newName.value = '';
  focusInput('input.side-input');
}

function cancelCreate(): void {
  creating.value = false;
  newName.value = '';
}

async function submitCreate(): Promise<void> {
  const name = newName.value.trim();
  if (!name) {
    cancelCreate();
    return;
  }
  creating.value = false;
  newName.value = '';
  await store.createSession(name);
}

function onAddClick(): void {
  if (state.busy !== null) return;
  if (collapsed.value) {
    // В свёрнутой панели нет места для поля ввода — создаём сессию с именем по умолчанию.
    void store.createSession();
  } else {
    startCreate();
  }
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

function sessionTitle(session: SessionSummary): string {
  let text = `${session.name} — ${recordsCount(session.tabCount)}`;
  if (session.id === activeId.value) {
    const diff = state.snapshot?.diff;
    if (diff && diffCount.value > 0) {
      text += `. ${t.diffTooltipPrefix}: ${diffParts(diff).join('; ')}`;
    } else {
      text += `. ${t.activeSessionMark}`;
    }
  }
  if (session.id === viewedId.value && session.id !== activeId.value) {
    text += `. ${t.viewedSessionMark}`;
  }
  return text;
}

function onSessionClick(session: SessionSummary): void {
  if (editingId.value === session.id) return;
  void store.viewSession(session.id);
}

function makeActive(session: SessionSummary): void {
  store.requestSwitchSession(session.id);
}

function beginEdit(session: SessionSummary): void {
  creating.value = false;
  editingId.value = session.id;
  editName.value = session.name;
  focusInput('input.side-input');
}

function onSessionDblClick(session: SessionSummary): void {
  if (collapsed.value || editingId.value === session.id) return;
  void toggleExpanded(session);
}

function treeDetails(sessionId: string): SessionDetails | null {
  return detailsById.value[sessionId] ?? null;
}

function pinnedTabs(sessionId: string): TabRecord[] {
  return (treeDetails(sessionId)?.tabs ?? []).filter((tab) => tab.pinned);
}

function groupTabs(sessionId: string, groupId: string): TabRecord[] {
  return (treeDetails(sessionId)?.tabs ?? []).filter((tab) => tab.groupId === groupId);
}

function ungroupedTabs(sessionId: string): TabRecord[] {
  return (treeDetails(sessionId)?.tabs ?? []).filter((tab) => tab.groupId === null && !tab.pinned);
}

function cancelEdit(): void {
  editingId.value = null;
}

async function commitEdit(session: SessionSummary): Promise<void> {
  if (editingId.value !== session.id) return;
  const value = editName.value;
  editingId.value = null;
  if (value.trim() === session.name) return;
  await store.renameSession(session.id, value);
}

// ---------- Drag & drop между панелью и деревом сайдбара ----------

interface SidebarDrop {
  sessionId: string;
  zone: DndZone;
}

const dropState = ref<SidebarDrop | null>(null);
let autoExpandTimer: number | null = null;
let autoExpandSessionId: string | null = null;

function sessionData(sessionId: string): DndSessionData {
  const details = detailsById.value[sessionId];
  return { sessionId, tabs: details?.tabs ?? [], groups: details?.groups ?? [] };
}

function dropValid(zone: DndZone): boolean {
  const items = dndUi.dragItems();
  return Boolean(items && dndUi.dnd.source && isValidDndDrop(items, zone, dndUi.dnd.source, sessionData(zone.sessionId)));
}

function clearAutoExpand(): void {
  if (autoExpandTimer !== null) {
    window.clearTimeout(autoExpandTimer);
    autoExpandTimer = null;
  }
  autoExpandSessionId = null;
}

function clearDropState(): void {
  dropState.value = null;
  clearAutoExpand();
}

function onSessionDragEnter(session: SessionSummary): void {
  if (!dndUi.dnd.active || collapsed.value || isExpanded(session.id)) return;
  if (autoExpandSessionId === session.id) return;
  clearAutoExpand();
  autoExpandSessionId = session.id;
  // Свёрнутая сессия раскрывается при наведении во время перетаскивания (FR-XFER-4).
  autoExpandTimer = window.setTimeout(() => {
    autoExpandTimer = null;
    autoExpandSessionId = null;
    if (dndUi.dnd.active && !isExpanded(session.id)) void toggleExpanded(session);
  }, 300);
}

function onSessionDragLeave(event: DragEvent, session: SessionSummary): void {
  const related = event.relatedTarget as Node | null;
  const current = event.currentTarget as HTMLElement;
  if (related && current.contains(related)) return;
  if (autoExpandSessionId === session.id) clearAutoExpand();
  if (dropState.value?.sessionId === session.id) dropState.value = null;
}

function setDrop(zone: DndZone, event: DragEvent): void {
  if (!dndUi.dnd.active) return;
  event.preventDefault();
  event.stopPropagation();
  const copy = dndUi.copyModifier(event);
  dropState.value = { sessionId: zone.sessionId, zone };
  dndUi.setDropEffect(event, dndUi.checkDrop(zone, sessionData(zone.sessionId), copy));
}

function commitSidebarDrop(zone: DndZone, event: DragEvent): void {
  if (!dndUi.dnd.active) return;
  event.preventDefault();
  event.stopPropagation();
  const copy = dndUi.copyModifier(event);
  dndUi.commitDrop(zone, sessionData(zone.sessionId), copy);
  clearDropState();
  dndUi.endDrag();
}

function onSessionHeadDragOver(event: DragEvent, session: SessionSummary): void {
  setDrop({ kind: 'session', sessionId: session.id }, event);
}

function onSessionHeadDrop(event: DragEvent, session: SessionSummary): void {
  commitSidebarDrop({ kind: 'session', sessionId: session.id }, event);
}

function onTreeDragOver(event: DragEvent): void {
  // Пустое место раскрытой сессии (включая отступы и заголовок «пусто») — конец верхнего уровня.
  if (!dndUi.dnd.active) return;
  const target = event.target as HTMLElement | null;
  if (target && target.closest('.tree-link, .tree-group-head')) return;
  const session = (event.currentTarget as HTMLElement).closest('.session');
  const sessionId = session?.getAttribute('data-session-id');
  if (sessionId) setDrop({ kind: 'session', sessionId }, event);
}

function onTreeDrop(event: DragEvent): void {
  if (!dndUi.dnd.active) return;
  const target = event.target as HTMLElement | null;
  if (target && target.closest('.tree-link, .tree-group-head')) return;
  const session = (event.currentTarget as HTMLElement).closest('.session');
  const sessionId = session?.getAttribute('data-session-id');
  if (sessionId) commitSidebarDrop({ kind: 'session', sessionId }, event);
}

function tabAnchorZone(sessionId: string, tabId: string, event: DragEvent): DndZone {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return {
    kind: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after',
    sessionId,
    anchorId: tabId,
  };
}

function groupAnchorZone(sessionId: string, groupId: string, event: DragEvent): DndZone {
  // Края заголовка — вставка между элементами верхнего уровня, центр — в конец группы.
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const rel = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
  if (rel < 0.25) return { kind: 'before', sessionId, anchorId: groupId };
  if (rel > 0.75) return { kind: 'after', sessionId, anchorId: groupId };
  return { kind: 'group', sessionId, groupId };
}

function onTreeTabDragOver(event: DragEvent, sessionId: string, tabId: string): void {
  setDrop(tabAnchorZone(sessionId, tabId, event), event);
}

function onTreeTabDrop(event: DragEvent, sessionId: string, tabId: string): void {
  commitSidebarDrop(tabAnchorZone(sessionId, tabId, event), event);
}

function onTreeGroupDragOver(event: DragEvent, sessionId: string, groupId: string): void {
  setDrop(groupAnchorZone(sessionId, groupId, event), event);
}

function onTreeGroupDrop(event: DragEvent, sessionId: string, groupId: string): void {
  commitSidebarDrop(groupAnchorZone(sessionId, groupId, event), event);
}

function setDragTransfer(event: DragEvent, label: string): void {
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('text/plain', label);
  }
}

function onTreeTabDragStart(event: DragEvent, sessionId: string, tab: TabRecord): void {
  dndUi.startDrag(sessionData(sessionId), [tab.id]);
  clearDropState();
  setDragTransfer(event, tab.id);
}

function onTreeGroupDragStart(event: DragEvent, sessionId: string, group: TabGroup): void {
  dndUi.startDrag(sessionData(sessionId), [], [group.id]);
  clearDropState();
  setDragTransfer(event, group.id);
}

function onTreeDragEnd(): void {
  clearDropState();
  dndUi.endDrag();
}

function dropClasses(sessionId: string, key: string): Record<string, boolean> {
  const state = dropState.value;
  if (!state || state.sessionId !== sessionId) return {};
  const zone = state.zone;
  const valid = dropValid(zone);
  if ((zone.kind === 'before' || zone.kind === 'after') && zone.anchorId === key) {
    return {
      'drop-before': zone.kind === 'before',
      'drop-after': zone.kind === 'after',
      'drop-invalid': !valid,
    };
  }
  if (zone.kind === 'group' && zone.groupId === key) {
    return { 'drop-into': true, 'drop-invalid': !valid };
  }
  return {};
}

function sessionDropClasses(sessionId: string): Record<string, boolean> {
  const state = dropState.value;
  if (!state || state.sessionId !== sessionId || state.zone.kind !== 'session') return {};
  return {
    'drop-end': dropValid(state.zone),
    'drop-end-invalid': !dropValid(state.zone),
  };
}

function isTreeDragging(sessionId: string, id: string): boolean {
  return dndUi.dnd.active && dndUi.dnd.sessionId === sessionId &&
    (dndUi.dnd.tabIds.includes(id) || dndUi.dnd.groupIds.includes(id));
}

watch(
  () => dndUi.dnd.active,
  (active) => {
    if (!active) clearDropState();
  },
);
</script>

<template>
  <aside
    ref="sidebarEl"
    class="sidebar"
    :class="{ 'is-collapsed': collapsed, 'is-tabs': tabsDisplay && !collapsed }"
    :aria-label="t.sessions"
  >
    <header class="side-head">
      <span v-if="!collapsed" class="side-title">{{ t.sessions }}</span>
      <button
        type="button"
        class="wt-icon-btn side-add"
        :title="t.addSession"
        :aria-label="t.addSession"
        :disabled="state.busy !== null"
        @click="onAddClick"
      >
        +
      </button>
    </header>

    <form v-if="creating && !collapsed" class="side-form" @submit.prevent="submitCreate">
      <input
        v-model="newName"
        class="wt-input side-input"
        type="text"
        maxlength="80"
        :placeholder="t.sessionNamePlaceholder"
        :aria-label="t.sessionNamePlaceholder"
        @keydown.esc.stop.prevent="cancelCreate"
      />
      <div class="side-form-actions">
        <button type="submit" class="wt-btn wt-btn-sm wt-btn-primary">{{ t.create }}</button>
        <button type="button" class="wt-btn wt-btn-sm" @click="cancelCreate">{{ t.cancel }}</button>
      </div>
    </form>

    <div class="side-list" role="list" @dragend="onTreeDragEnd">
      <div
        v-for="session in sessions"
        :key="session.id"
        class="session"
        role="listitem"
        :data-session-id="session.id"
        :class="{
          'is-active': session.id === activeId,
          'is-viewed': session.id === viewedId,
          'is-editing': editingId === session.id,
          'is-expanded': isExpanded(session.id),
        }"
        :title="sessionTitle(session)"
        tabindex="0"
        @click="onSessionClick(session)"
        @dblclick.prevent="onSessionDblClick(session)"
        @dragenter="onSessionDragEnter(session)"
        @dragleave="onSessionDragLeave($event, session)"
        @keydown.enter.prevent="onSessionClick(session)"
        @keydown.space.prevent="onSessionClick(session)"
      >
        <div
          class="session-head"
          :class="sessionDropClasses(session.id)"
          @dragover="onSessionHeadDragOver($event, session)"
          @drop="onSessionHeadDrop($event, session)"
        >
          <template v-if="collapsed">
            <span class="session-initial">{{ initial(session.name) }}</span>
            <span v-if="session.id === activeId && diffCount > 0" class="session-dot" aria-hidden="true"></span>
          </template>
          <template v-else-if="editingId === session.id">
            <input
              v-model="editName"
              class="wt-input side-input"
              type="text"
              maxlength="80"
              :aria-label="t.rename"
              @click.stop
              @keydown.enter.prevent="commitEdit(session)"
              @keydown.esc.stop.prevent="cancelEdit"
              @blur="commitEdit(session)"
            />
          </template>
          <template v-else>
            <button
              type="button"
              class="wt-icon-btn session-chevron"
              :aria-expanded="isExpanded(session.id)"
              :aria-label="isExpanded(session.id) ? t.collapseSession : t.expandSession"
              :title="isExpanded(session.id) ? t.collapseSession : t.expandSession"
              :disabled="state.busy !== null"
              @click.stop="toggleExpanded(session)"
            >
              <span :class="{ 'is-open': isExpanded(session.id) }">{{ isExpanded(session.id) ? '▾' : '▸' }}</span>
            </button>
            <span class="session-name">{{ session.name }}</span>
            <span
              v-if="session.id === activeId"
              class="session-badge session-badge-active"
              :title="t.activeSessionMark"
            >{{ t.activeBadge }}</span>
            <span
              v-if="session.id === viewedId && session.id !== activeId"
              class="session-badge session-badge-viewed"
              :title="t.viewedSessionMark"
            >{{ t.viewedBadge }}</span>
            <span
              v-if="session.id === activeId && diffCount > 0"
              class="session-dot"
              :title="`${t.diffTooltipPrefix}: ${diffCount}`"
            ></span>
            <span class="session-count wt-muted">{{ session.tabCount }}</span>
            <button
              v-if="session.id !== activeId"
              type="button"
              class="wt-icon-btn session-make-active"
              :title="t.makeActiveHint"
              :aria-label="t.makeActive"
              :disabled="state.busy !== null"
              @click.stop="makeActive(session)"
            >
              ⇥
            </button>
            <button
              type="button"
              class="wt-icon-btn session-edit"
              :title="t.rename"
              :aria-label="t.rename"
              @click.stop="beginEdit(session)"
            >
              ✎
            </button>
          </template>
        </div>

        <ul
          v-if="!collapsed && editingId !== session.id && isExpanded(session.id) && !tabsDisplay"
          class="session-tree"
          role="group"
          :aria-label="t.sessionTree"
          @dragover="onTreeDragOver"
          @drop="onTreeDrop"
        >
          <li v-if="treeDetails(session.id) === null && isLoading(session.id)" class="tree-loading">
            <span class="wt-muted">{{ t.loading }}</span>
          </li>
          <template v-if="treeDetails(session.id)">
            <li v-for="tab in pinnedTabs(session.id)" :key="`p-${tab.id}`" class="tree-row">
              <button
                type="button"
                class="tree-link"
                :class="[dropClasses(session.id, tab.id), { 'is-dragging': isTreeDragging(session.id, tab.id) }]"
                :title="tab.url"
                draggable="true"
                @click.stop="store.openRecord(tab.id)"
                @dragstart="onTreeTabDragStart($event, session.id, tab)"
                @dragover="onTreeTabDragOver($event, session.id, tab.id)"
                @drop="onTreeTabDrop($event, session.id, tab.id)"
              >
                <span class="tree-pin"></span>
                <span class="tree-name">{{ tab.title }}</span>
                <span class="tree-count wt-muted">{{ tab.url }}</span>
              </button>
            </li>
            <li
              v-for="group in (treeDetails(session.id)?.groups ?? [])"
              :key="`g-${group.id}`"
              class="tree-group"
            >
              <button
                type="button"
                class="tree-group-head"
                :class="[dropClasses(session.id, group.id), { 'is-dragging': isTreeDragging(session.id, group.id) }]"
                :aria-expanded="isTreeGroupExpanded(session.id, group.id)"
                :title="isTreeGroupExpanded(session.id, group.id) ? t.groupCollapse : t.groupExpand"
                draggable="true"
                @click.stop="toggleTreeGroup(session.id, group.id)"
                @dblclick.stop
                @dragstart="onTreeGroupDragStart($event, session.id, group)"
                @dragover="onTreeGroupDragOver($event, session.id, group.id)"
                @drop="onTreeGroupDrop($event, session.id, group.id)"
              >
                <span class="tree-group-chevron" aria-hidden="true">
                  {{ isTreeGroupExpanded(session.id, group.id) ? '▾' : '▸' }}
                </span>
                <span class="tree-group-name">{{ group.name }}</span>
                <span class="tree-count wt-muted">{{ groupTabs(session.id, group.id).length }}</span>
              </button>
              <template v-if="isTreeGroupExpanded(session.id, group.id)">
                <button
                  v-for="tab in groupTabs(session.id, group.id)"
                  :key="tab.id"
                  type="button"
                  class="tree-link"
                  :class="[dropClasses(session.id, tab.id), { 'is-dragging': isTreeDragging(session.id, tab.id) }]"
                  :title="tab.url"
                  draggable="true"
                  @click.stop="store.openRecord(tab.id)"
                  @dragstart="onTreeTabDragStart($event, session.id, tab)"
                  @dragover="onTreeTabDragOver($event, session.id, tab.id)"
                  @drop="onTreeTabDrop($event, session.id, tab.id)"
                >
                  <span class="tree-name">{{ tab.title }}</span>
                </button>
              </template>
            </li>
            <li
              v-for="tab in ungroupedTabs(session.id)"
              :key="`u-${tab.id}`"
              class="tree-row"
            >
              <button
                type="button"
                class="tree-link"
                :class="[dropClasses(session.id, tab.id), { 'is-dragging': isTreeDragging(session.id, tab.id) }]"
                :title="tab.url"
                draggable="true"
                @click.stop="store.openRecord(tab.id)"
                @dragstart="onTreeTabDragStart($event, session.id, tab)"
                @dragover="onTreeTabDragOver($event, session.id, tab.id)"
                @drop="onTreeTabDrop($event, session.id, tab.id)"
              >
                <span class="tree-name">{{ tab.title }}</span>
              </button>
            </li>
            <li v-if="!treeDetails(session.id)?.groups.length && !pinnedTabs(session.id).length && !ungroupedTabs(session.id).length" class="wt-muted tree-empty">
              {{ t.sessionEmpty }}
            </li>
          </template>
        </ul>
      </div>
      <div v-if="sessions.length === 0 && !collapsed" class="side-empty wt-muted">{{ t.noSessions }}</div>
    </div>

    <footer class="side-foot">
      <button
        type="button"
        class="wt-btn wt-btn-ghost wt-btn-sm side-toggle"
        :title="collapsed ? t.expandSidebar : t.collapseSidebar"
        :aria-label="collapsed ? t.expandSidebar : t.collapseSidebar"
        @click="state.sidebarCollapsed = !state.sidebarCollapsed"
      >
        {{ collapsed ? '›' : '‹' }}
        <span v-if="!collapsed">{{ t.collapseSidebar }}</span>
      </button>
    </footer>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  flex: none;
  width: var(--wt-sidebar-w);
  min-height: 0;
  background: var(--wt-surface);
  border-right: 1px solid var(--wt-border);
}

.sidebar.is-collapsed {
  width: var(--wt-sidebar-collapsed-w);
}

.side-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wt-sp-3);
  height: var(--wt-pane-head-h);
  padding: 0 var(--wt-sp-3) 0 var(--wt-sp-5);
  border-bottom: 1px solid var(--wt-border);
  flex: none;
}

.sidebar.is-collapsed .side-head {
  justify-content: center;
  padding: 0;
}

.side-title {
  font-size: var(--wt-font-size-xs);
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--wt-muted);
}

.side-add {
  font-size: var(--wt-font-size-xl);
  font-weight: 400;
}

.side-form {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-4);
  border-bottom: 1px solid var(--wt-border);
  flex: none;
}

.side-input {
  width: 100%;
  height: calc(var(--wt-control-h) - 2px);
  padding: 0 var(--wt-sp-3);
}

.side-form-actions {
  display: flex;
  gap: var(--wt-sp-3);
}

.side-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: var(--wt-sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-1);
}

.sidebar.is-collapsed .side-list {
  align-items: center;
  padding: var(--wt-sp-2);
}

.sidebar.is-tabs .side-list {
  flex-direction: row;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: var(--wt-sp-2);
}

.session {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
  border-left: 3px solid transparent;
  border-radius: var(--wt-radius);
  cursor: pointer;
  user-select: none;
}

.session-head {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-2);
  min-width: 0;
  min-height: calc(var(--wt-control-h) + 2px);
  padding: 0 var(--wt-sp-2) 0 var(--wt-sp-4);
}

.session:hover {
  background: var(--wt-hover);
}

.session.is-active {
  background: var(--wt-accent-soft);
  border-left-color: var(--wt-accent);
}

.session.is-viewed:not(.is-active) {
  background: var(--wt-surface-2);
  box-shadow: inset 0 0 0 1px var(--wt-accent);
}

.sidebar.is-tabs .session {
  border-left: 0;
  border-bottom: 2px solid transparent;
  border-radius: var(--wt-radius) var(--wt-radius) 0 0;
}

.sidebar.is-tabs .session.is-active {
  border-bottom-color: var(--wt-accent);
}

.sidebar.is-tabs .session.is-viewed:not(.is-active) {
  border-bottom-color: var(--wt-accent);
  box-shadow: none;
}

.session-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session.is-active .session-name {
  font-weight: 600;
  color: var(--wt-accent);
}

.session.is-viewed:not(.is-active) .session-name {
  font-weight: 600;
}

.session-badge {
  flex: none;
  padding: 0 var(--wt-sp-2);
  border-radius: var(--wt-radius-sm);
  font-size: var(--wt-font-size-xs);
  line-height: 1.5;
  white-space: nowrap;
}

.session-badge-active {
  background: var(--wt-accent);
  color: var(--wt-accent-text);
}

.session-badge-viewed {
  border: 1px solid var(--wt-accent);
  color: var(--wt-accent);
}

.session-count {
  flex: none;
  font-size: var(--wt-font-size-xs);
}

.session-dot {
  flex: none;
  width: var(--wt-sp-3);
  height: var(--wt-sp-3);
  border-radius: 50%;
  background: var(--wt-warn);
}

.session-edit,
.session-make-active {
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  font-size: var(--wt-font-size-sm);
  opacity: 0;
}

.session:hover .session-edit,
.session:hover .session-make-active,
.session-edit:focus-visible,
.session-make-active:focus-visible {
  opacity: 1;
}

.session-make-active:disabled {
  opacity: 0.35;
  cursor: default;
}

.sidebar.is-collapsed .session {
  align-items: center;
  width: 100%;
  border-left-width: 0;
  border-bottom: 2px solid transparent;
  border-radius: var(--wt-radius);
}

.sidebar.is-collapsed .session-head {
  justify-content: center;
  width: 100%;
  padding: 0;
}

.sidebar.is-collapsed .session.is-active {
  border-bottom-color: var(--wt-accent);
}

.sidebar.is-collapsed .session.is-viewed:not(.is-active) {
  border-bottom-color: transparent;
  box-shadow: inset 0 0 0 1px var(--wt-accent);
}

.session-initial {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--wt-control-h) - 2px);
  height: calc(var(--wt-control-h) - 2px);
  border-radius: var(--wt-radius);
  background: var(--wt-surface-2);
  color: var(--wt-text);
  font-size: var(--wt-font-size-sm);
  font-weight: 600;
}

.session.is-active .session-initial {
  background: var(--wt-accent);
  color: var(--wt-accent-text);
}

.sidebar.is-collapsed .session-dot {
  position: absolute;
  top: var(--wt-sp-2);
  right: var(--wt-sp-2);
}

.side-empty {
  padding: var(--wt-sp-4);
  font-size: var(--wt-font-size-sm);
  text-align: center;
}

.side-foot {
  display: flex;
  padding: var(--wt-sp-3);
  border-top: 1px solid var(--wt-border);
  flex: none;
}

.side-toggle {
  justify-content: flex-start;
  width: 100%;
  color: var(--wt-muted);
  overflow: hidden;
}

.session-chevron {
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  padding: 0;
  font-size: 10px;
  color: var(--wt-muted);
  opacity: 1;
}

.session-chevron .is-open {
  transform: rotate(90deg);
}

.session.is-expanded {
  background: var(--wt-surface);
}

.session.is-expanded > .session-head {
  position: sticky;
  top: 0;
  z-index: 2;
  background: inherit;
}

.session.is-active.is-expanded {
  background: var(--wt-accent-soft);
}

.session.is-viewed:not(.is-active).is-expanded {
  background: var(--wt-surface-2);
}

.sidebar.is-tabs .session.is-expanded > .session-head,
.sidebar.is-collapsed .session.is-expanded > .session-head {
  position: static;
}

.session-tree {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  margin: 0 var(--wt-sp-2) var(--wt-sp-2) var(--wt-sp-5);
  padding: 0 0 0 var(--wt-sp-4);
  list-style: none;
  border-left: 1px solid var(--wt-border);
}

.tree-loading,
.tree-empty {
  padding: var(--wt-sp-1) var(--wt-sp-2);
  font-size: var(--wt-font-size-xs);
}

.tree-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.tree-group-head {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-2);
  width: 100%;
  padding: 2px var(--wt-sp-2);
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--wt-font-size-xs);
  text-align: left;
  cursor: pointer;
}

.tree-group-head:hover {
  background: var(--wt-hover);
}

.tree-group-head:focus-visible {
  outline: 1px solid var(--wt-accent);
  outline-offset: -1px;
}

.tree-group-chevron {
  flex: none;
  width: 10px;
  color: var(--wt-muted);
  font-size: 10px;
  line-height: 1.4;
  text-align: center;
}

.tree-group-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 700;
}

.tree-group-head .tree-count {
  font-weight: 400;
}

.tree-link {
  display: flex;
  align-items: baseline;
  gap: var(--wt-sp-2);
  width: 100%;
  padding: 2px var(--wt-sp-2);
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--wt-font-size-xs);
  text-align: left;
  cursor: pointer;
}

.tree-link:hover {
  background: var(--wt-hover);
}

.tree-link:focus-visible {
  outline: 1px solid var(--wt-accent);
  outline-offset: -1px;
}

.tree-pin {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wt-accent);
}

.tree-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-count {
  flex: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 60%;
}

.sidebar.is-collapsed .session-tree {
  display: none;
}

.sidebar.is-collapsed .side-toggle {
  justify-content: center;
  padding: 0;
}

/* Подсветка зон сброса (FR-DND-4, FR-DND-6, FR-XFER-4) */
.session-head.drop-end {
  background: var(--wt-accent-soft);
  box-shadow: inset 0 -2px 0 0 var(--wt-accent);
}

.session-head.drop-end-invalid {
  background: var(--wt-danger-soft);
  box-shadow: inset 0 -2px 0 0 var(--wt-danger);
}

.tree-link,
.tree-group-head {
  position: relative;
}

.tree-link.drop-before::before,
.tree-link.drop-after::after,
.tree-group-head.drop-before::before,
.tree-group-head.drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  z-index: 2;
  height: 2px;
  background: var(--wt-accent);
  pointer-events: none;
}

.tree-link.drop-before::before,
.tree-group-head.drop-before::before {
  top: -1px;
}

.tree-link.drop-after::after,
.tree-group-head.drop-after::after {
  bottom: -1px;
}

.tree-link.drop-invalid::before,
.tree-link.drop-invalid::after,
.tree-group-head.drop-invalid::before,
.tree-group-head.drop-invalid::after {
  background: var(--wt-danger);
}

.tree-group-head.drop-into {
  background: var(--wt-accent-soft);
  box-shadow: inset 2px 0 0 0 var(--wt-accent);
}

.tree-link.drop-invalid,
.tree-group-head.drop-invalid {
  background: var(--wt-danger-soft);
}

.tree-link.is-dragging,
.tree-group-head.is-dragging {
  opacity: 0.45;
}
</style>
