<script setup lang="ts">
import { computed } from 'vue';
import type { MoveDirection, MovePosition } from '../../core/move';
import { state } from '../store';
import * as store from '../store';
import { t } from '../texts';

const props = defineProps<{
  ids: string[];
}>();

const emit = defineEmits<{
  (e: 'done'): void;
}>();

const groups = computed(() => state.snapshot?.groups ?? []);
const disabled = computed(() => props.ids.length === 0);

function run(request: Parameters<typeof store.moveTabs>[0]): void {
  if (props.ids.length === 0) return;
  void store.moveTabs(request);
  emit('done');
}

function relative(direction: MoveDirection): void {
  run({ kind: 'relative', ids: props.ids, direction });
}

function toTop(position: MovePosition): void {
  run({ kind: 'top', ids: props.ids, position });
}

function toPinned(): void {
  run({ kind: 'pinned', ids: props.ids, position: 'end' });
}

function toGroup(groupId: string): void {
  run({ kind: 'group', ids: props.ids, groupId, position: 'end' });
}
</script>

<template>
  <div class="move-actions">
    <div class="move-grid">
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('up')">
        ↑ {{ t.moveUp }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('down')">
        ↓ {{ t.moveDown }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('start')">
        ⤒ {{ t.moveStart }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="relative('end')">
        ⤓ {{ t.moveEnd }}
      </button>
    </div>

    <div class="move-title">{{ t.moveContainer }}</div>
    <div class="move-col">
      <button type="button" class="move-btn" :disabled="disabled" @click="toPinned">
        📌 {{ t.moveToPinned }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="toTop('start')">
        {{ t.moveToTopStart }}
      </button>
      <button type="button" class="move-btn" :disabled="disabled" @click="toTop('end')">
        {{ t.moveToTopEnd }}
      </button>
    </div>

    <div class="move-title">{{ t.moveToGroup }}</div>
    <div v-if="groups.length > 0" class="move-col">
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
