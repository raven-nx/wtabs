<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { TabRecord } from '../../core/types';
import { viewedTabs } from '../store';
import * as store from '../store';
import { t } from '../texts';
import GroupPicker from './GroupPicker.vue';
import MoveActions from './MoveActions.vue';

const props = defineProps<{
  x: number;
  y: number;
  tab: TabRecord;
  ids: string[];
  missing: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'rename', tab: TabRecord): void;
}>();

const menuEl = ref<HTMLElement | null>(null);
const pos = ref({ left: props.x, top: props.y });
const groupOpen = ref(false);
const moveOpen = ref(false);

const selectedTabs = computed<TabRecord[]>(() => {
  const wanted = new Set(props.ids);
  return viewedTabs.value.filter((tab) => wanted.has(tab.id));
});
const allFavorite = computed(
  () => selectedTabs.value.length > 0 && selectedTabs.value.every((tab) => tab.favorite),
);
const allRead = computed(
  () => selectedTabs.value.length > 0 && selectedTabs.value.every((tab) => tab.read),
);
const allPinned = computed(
  () => selectedTabs.value.length > 0 && selectedTabs.value.every((tab) => tab.pinned),
);
const menuStyle = computed(() => ({ left: `${pos.value.left}px`, top: `${pos.value.top}px` }));

function reposition(): void {
  const el = menuEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const pad = 8;
  pos.value = {
    left: Math.max(pad, Math.min(props.x, window.innerWidth - rect.width - pad)),
    top: Math.max(pad, Math.min(props.y, window.innerHeight - rect.height - pad)),
  };
}

onMounted(() => {
  void nextTick(reposition);
});

watch([groupOpen, moveOpen], () => {
  void nextTick(reposition);
});

function toggleGroup(): void {
  groupOpen.value = !groupOpen.value;
  if (groupOpen.value) moveOpen.value = false;
}

function openGroup(): void {
  if (groupOpen.value) return;
  groupOpen.value = true;
  moveOpen.value = false;
}

function toggleMove(): void {
  moveOpen.value = !moveOpen.value;
  if (moveOpen.value) groupOpen.value = false;
}

function openMove(): void {
  if (moveOpen.value) return;
  moveOpen.value = true;
  groupOpen.value = false;
}

function run(action: () => void | Promise<void>): void {
  emit('close');
  void action();
}

function runOpen(): void {
  run(() => store.openRecord(props.tab.id));
}

function runSwitch(): void {
  run(() => store.activateRecord(props.tab.id));
}

function runDuplicate(): void {
  const ids = [...props.ids];
  run(() => store.duplicateTabs(ids));
}

function runCopy(): void {
  const ids = [...props.ids];
  run(() => store.copyLinks(ids));
}

function runDelete(): void {
  const ids = [...props.ids];
  run(() => store.deleteTabs(ids));
}

function toggleFlag(flag: 'favorite' | 'read' | 'pinned', value: boolean): void {
  const ids = [...props.ids];
  run(() => store.setFlag(flag, value, ids));
}

function requestRename(): void {
  emit('close');
  emit('rename', props.tab);
}
</script>

<template>
  <div
    ref="menuEl"
    class="ctx-menu"
    role="menu"
    :style="menuStyle"
    @contextmenu.prevent
    @click.stop
    @mousedown.stop
  >
    <button
      type="button"
      class="ctx-item"
      role="menuitem"
      :aria-expanded="groupOpen"
      @click="toggleGroup"
      @mouseenter="openGroup"
    >
      <span class="ctx-ico" aria-hidden="true">📁</span>
      <span class="ctx-label">{{ t.moveToGroup }}</span>
      <span class="ctx-arrow" aria-hidden="true">{{ groupOpen ? '▾' : '▸' }}</span>
    </button>
    <div v-if="groupOpen" class="ctx-sub">
      <GroupPicker :ids="ids" @done="emit('close')" />
    </div>

    <div class="ctx-sep" role="separator"></div>

    <button
      type="button"
      class="ctx-item"
      role="menuitem"
      :aria-expanded="moveOpen"
      @click="toggleMove"
      @mouseenter="openMove"
    >
      <span class="ctx-ico" aria-hidden="true">↕</span>
      <span class="ctx-label">{{ t.ctxMove }}</span>
      <span class="ctx-arrow" aria-hidden="true">{{ moveOpen ? '▾' : '▸' }}</span>
    </button>
    <div v-if="moveOpen" class="ctx-sub">
      <MoveActions :ids="ids" :context-tab-id="tab.id" @done="emit('close')" />
    </div>

    <div class="ctx-sep" role="separator"></div>

    <button type="button" class="ctx-item" role="menuitem" @click="runOpen">
      <span class="ctx-ico" aria-hidden="true">＋</span>
      <span class="ctx-label">{{ t.ctxOpen }}</span>
    </button>
    <button v-if="!missing" type="button" class="ctx-item" role="menuitem" @click="runSwitch">
      <span class="ctx-ico" aria-hidden="true">➜</span>
      <span class="ctx-label">{{ t.ctxSwitch }}</span>
    </button>
    <button type="button" class="ctx-item" role="menuitem" @click="requestRename">
      <span class="ctx-ico" aria-hidden="true">✎</span>
      <span class="ctx-label">{{ t.ctxRename }}</span>
    </button>
    <button type="button" class="ctx-item" role="menuitem" @click="runDuplicate">
      <span class="ctx-ico" aria-hidden="true">❐</span>
      <span class="ctx-label">{{ t.ctxDuplicate }}</span>
    </button>
    <button type="button" class="ctx-item" role="menuitem" @click="runCopy">
      <span class="ctx-ico" aria-hidden="true">⧉</span>
      <span class="ctx-label">{{ ids.length > 1 ? t.ctxCopyMany : t.ctxCopy }}</span>
    </button>

    <div class="ctx-sep" role="separator"></div>

    <button
      type="button"
      class="ctx-item"
      role="menuitem"
      @click="toggleFlag('favorite', !allFavorite)"
    >
      <span class="ctx-ico" aria-hidden="true">{{ allFavorite ? '★' : '☆' }}</span>
      <span class="ctx-label">{{ allFavorite ? t.favoriteOff : t.favoriteOn }}</span>
    </button>
    <button type="button" class="ctx-item" role="menuitem" @click="toggleFlag('read', !allRead)">
      <span class="ctx-ico" aria-hidden="true">✓</span>
      <span class="ctx-label">{{ allRead ? t.readOff : t.readOn }}</span>
    </button>
    <button
      type="button"
      class="ctx-item"
      role="menuitem"
      @click="toggleFlag('pinned', !allPinned)"
    >
      <span class="ctx-ico" aria-hidden="true">📌</span>
      <span class="ctx-label">{{ allPinned ? t.pinOff : t.pinOn }}</span>
    </button>

    <div class="ctx-sep" role="separator"></div>

    <button type="button" class="ctx-item ctx-danger" role="menuitem" @click="runDelete">
      <span class="ctx-ico" aria-hidden="true">×</span>
      <span class="ctx-label">{{ t.ctxDelete }}</span>
    </button>
  </div>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: var(--wt-z-toast);
  display: flex;
  flex-direction: column;
  min-width: calc(var(--wt-sidebar-w) - var(--wt-sp-5));
  max-width: calc(var(--wt-sidebar-w) * 1.6);
  max-height: calc(100vh - 2 * var(--wt-sp-4));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--wt-sp-2);
  background: var(--wt-surface);
  border: 1px solid var(--wt-border-strong);
  border-radius: var(--wt-radius);
  box-shadow: var(--wt-shadow-pop);
}

.ctx-item {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-3);
  width: 100%;
  min-height: calc(var(--wt-control-h) - 2px);
  padding: var(--wt-sp-2) var(--wt-sp-4);
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: transparent;
  color: var(--wt-text);
  font-size: var(--wt-font-size-sm);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}

.ctx-item:hover {
  background: var(--wt-hover);
}

.ctx-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-icon);
  color: var(--wt-muted);
  font-size: var(--wt-font-size-sm);
  line-height: 1;
}

.ctx-label {
  flex: 1 1 auto;
}

.ctx-arrow {
  flex: none;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
}

.ctx-danger {
  color: var(--wt-danger);
}

.ctx-danger .ctx-ico {
  color: var(--wt-danger);
}

.ctx-danger:hover {
  background: var(--wt-danger-soft);
}

.ctx-sep {
  height: 1px;
  margin: var(--wt-sp-2) 0;
  background: var(--wt-border);
}

.ctx-sub {
  max-height: min(360px, 55vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--wt-sp-2) var(--wt-sp-3) var(--wt-sp-3);
  margin: var(--wt-sp-1) 0;
  border-radius: var(--wt-radius-sm);
  background: var(--wt-surface-2);
}
</style>
