<script setup lang="ts">
import { computed } from 'vue';
import type { MoveDirection, MovePosition } from '../../core/move';
import type { TabGroup, TabRecord } from '../../core/types';
import { pane, state } from '../store';
import * as store from '../store';
import { t } from '../texts';

const props = defineProps<{
  ids: string[];
  /** Вкладка, по которой открыто контекстное меню (для категории «Группа»). */
  contextTabId?: string | null;
}>();

const emit = defineEmits<{
  (e: 'done'): void;
}>();

const disabled = computed(() => props.ids.length === 0);
const snap = computed(() => state.snapshot);
const tabsById = computed(
  () => new Map((snap.value?.tabs ?? []).map((tab) => [tab.id, tab] as const)),
);

const referenceTab = computed<TabRecord | null>(() => {
  if (!snap.value) return null;
  if (props.contextTabId) {
    const tab = tabsById.value.get(props.contextTabId);
    if (tab) return tab;
  }
  const wanted = new Set(props.ids);
  for (const id of pane.value.visibleIds) {
    if (!wanted.has(id)) continue;
    const tab = tabsById.value.get(id);
    if (tab) return tab;
  }
  for (const id of props.ids) {
    const tab = tabsById.value.get(id);
    if (tab) return tab;
  }
  return null;
});

const currentGroup = computed<TabGroup | null>(() => {
  const tab = referenceTab.value;
  if (!tab || tab.pinned || !tab.groupId) return null;
  return snap.value?.groups.find((group) => group.id === tab.groupId) ?? null;
});

const sameGroupIds = computed(() => {
  const group = currentGroup.value;
  if (!group) return [];
  return props.ids.filter((id) => {
    const tab = tabsById.value.get(id);
    return Boolean(tab && !tab.pinned && tab.groupId === group.id);
  });
});

function run(request: Parameters<typeof store.moveTabs>[0]): void {
  if (props.ids.length === 0) return;
  void store.moveTabs(request);
  emit('done');
}

function relative(direction: MoveDirection): void {
  run({ kind: 'relative', ids: props.ids, direction });
}

function groupRelative(direction: MoveDirection): void {
  const ids = sameGroupIds.value;
  if (ids.length === 0) return;
  run({ kind: 'relative', ids, direction });
}

function toPinned(position: MovePosition = 'end'): void {
  run({ kind: 'pinned', ids: props.ids, position });
}
</script>

<template>
  <div class="move-actions">
    <div class="move-grid">
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('start')">
        ⤒ {{ t.moveStart }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('end')">
        ⤓ {{ t.moveEnd }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('up')">
        ↑ {{ t.moveUp }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('down')">
        ↓ {{ t.moveDown }}
      </button>
    </div>

    <template v-if="currentGroup">
      <div class="move-title move-group-title">
        <span class="group-chip" :data-color="currentGroup.color" aria-hidden="true"></span>
        <span class="move-group-label">{{ t.moveGroup }}: {{ currentGroup.name }}</span>
      </div>
      <div class="move-grid">
        <button
          type="button"
          class="move-btn"
          :disabled="disabled || sameGroupIds.length === 0"
          :title="`${t.moveStart}: ${currentGroup.name}`"
          @click="groupRelative('start')"
        >
          ⤒ {{ t.moveStart }}
        </button>
        <button
          type="button"
          class="move-btn"
          :disabled="disabled || sameGroupIds.length === 0"
          :title="`${t.moveEnd}: ${currentGroup.name}`"
          @click="groupRelative('end')"
        >
          ⤓ {{ t.moveEnd }}
        </button>
      </div>
    </template>

    <div class="move-title">{{ t.moveContainer }}</div>
    <div class="move-col">
      <button type="button" class="move-btn" :disabled="disabled" @click="toPinned()">
        📌 {{ t.moveToPinned }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.move-actions {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  min-width: calc(var(--wt-sidebar-w) - var(--wt-sp-5));
}

.move-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--wt-sp-2);
}

.move-col {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
}

.move-title {
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.move-group-title {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-2);
  min-width: 0;
  text-transform: none;
  font-size: var(--wt-font-size-sm);
  letter-spacing: normal;
}

.move-group-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.move-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--wt-sp-3);
  min-height: calc(var(--wt-control-h) - 2px);
  padding: var(--wt-sp-2) var(--wt-sp-4);
  border: 1px solid var(--wt-border);
  border-radius: var(--wt-radius);
  background: var(--wt-surface);
  color: var(--wt-text);
  font-size: var(--wt-font-size-sm);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}

.move-btn:hover:not(:disabled) {
  background: var(--wt-hover);
  border-color: var(--wt-border-strong);
}

.move-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.group-chip {
  flex: none;
  width: var(--wt-group-chip);
  height: var(--wt-group-chip);
  border-radius: 50%;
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
</style>
