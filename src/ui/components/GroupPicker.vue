<script setup lang="ts">
import { computed } from 'vue';
import { sortByKey } from '../../core/order';
import { state } from '../store';
import * as store from '../store';
import { t } from '../texts';

const props = defineProps<{
  ids: string[];
}>();

const emit = defineEmits<{
  (e: 'done'): void;
}>();

// Порядок групп — как в браузере и в списке групп: по sortKey.
const groups = computed(() => sortByKey(state.snapshot?.groups ?? []));
const disabled = computed(() => props.ids.length === 0);

function toGroup(groupId: string): void {
  if (props.ids.length === 0) return;
  void store.moveTabs({ kind: 'group', ids: props.ids, groupId, position: 'end' });
  emit('done');
}
</script>

<template>
  <div class="group-picker">
    <div v-if="groups.length > 0" class="group-list">
      <button
        v-for="group in groups"
        :key="group.id"
        type="button"
        class="move-btn move-group-btn"
        :disabled="disabled"
        :title="`${t.moveToGroupHint}: ${group.name}`"
        @click="toGroup(group.id)"
      >
        <span class="group-chip" :data-color="group.color" aria-hidden="true"></span>
        <span class="move-group-name">{{ group.name }}</span>
      </button>
    </div>
    <div v-else class="move-empty wt-muted">{{ t.moveGroupsEmpty }}</div>
  </div>
</template>

<style scoped>
.group-picker {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
  min-width: calc(var(--wt-sidebar-w) - var(--wt-sp-5));
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
  max-height: min(320px, 45vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: var(--wt-sp-1);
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

.move-group-btn {
  min-width: 0;
}

.move-group-name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.move-empty {
  font-size: var(--wt-font-size-sm);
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
