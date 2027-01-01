<script setup lang="ts">
import { isOpenableUrl } from '../../core/plan';
import type { TabRecord } from '../../core/types';
import * as store from '../store';
import { t } from '../texts';

const props = defineProps<{
  tab: TabRecord;
  missing: boolean;
}>();

function open(): void {
  if (!isOpenableUrl(props.tab.url)) {
    store.toast('error', `${t.notOpenable}. Запись сохранена в базе.`);
    return;
  }
  void store.openRecord(props.tab.id);
}
</script>

<template>
  <div class="row-actions" @click.stop @dblclick.stop>
    <span class="drag-handle" :title="t.dragHandleHint" aria-hidden="true">
      <svg class="row-svg" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
        <circle cx="5.5" cy="4" r="1.2" />
        <circle cx="10.5" cy="4" r="1.2" />
        <circle cx="5.5" cy="8" r="1.2" />
        <circle cx="10.5" cy="8" r="1.2" />
        <circle cx="5.5" cy="12" r="1.2" />
        <circle cx="10.5" cy="12" r="1.2" />
      </svg>
    </span>
    <span v-if="missing" class="missing-dot" :title="t.missingHint" :aria-label="t.missingHint">○</span>
    <span v-else class="missing-slot" aria-hidden="true"></span>
    <button
      v-if="!missing"
      type="button"
      class="row-btn btn-switch"
      :title="t.switchToTabHint"
      :aria-label="t.switchToTabHint"
      @click="store.activateRecord(tab.id)"
    >
      <svg
        class="row-svg"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M6.5 3.5h-3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3" />
        <path d="M9.5 2.5h4v4" />
        <path d="M13.5 2.5 7.5 8.5" />
      </svg>
    </button>
    <button
      type="button"
      class="row-btn btn-open"
      :title="t.openHint"
      :aria-label="t.openHint"
      @click="open"
    >
      <svg
        class="row-svg"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="2.5" y="3.5" width="11" height="9.5" rx="1" />
        <path d="M8 5.6v5.2" />
        <path d="M5.4 8.2h5.2" />
      </svg>
    </button>
    <button
      type="button"
      class="row-btn btn-copy"
      :title="t.copyLinkHint"
      :aria-label="t.copyLinkHint"
      @click="store.copyLinks([tab.id])"
    >
      ⧉
    </button>
    <button
      type="button"
      class="row-btn btn-duplicate"
      :title="t.duplicateTabHint"
      :aria-label="t.duplicateTabHint"
      @click="store.duplicateTabs([tab.id])"
    >
      <svg
        class="row-svg"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
        <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
      </svg>
    </button>
    <button
      type="button"
      class="row-btn btn-edit"
      :title="t.renameHint"
      :aria-label="t.renameHint"
      @click="store.startRenameTab(tab.id)"
    >
      ✎
    </button>
    <button
      type="button"
      class="row-btn btn-pin"
      :class="{ 'is-on': tab.pinned }"
      :title="tab.pinned ? t.pinOff : t.pinOn"
      :aria-label="tab.pinned ? t.pinOff : t.pinOn"
      @click="store.toggleFlag(tab, 'pinned')"
    >
      📌
    </button>
    <button
      type="button"
      class="row-btn btn-star"
      :class="{ 'is-on': tab.favorite }"
      :title="tab.favorite ? t.favoriteOff : t.favoriteOn"
      :aria-label="tab.favorite ? t.favoriteOff : t.favoriteOn"
      @click="store.toggleFlag(tab, 'favorite')"
    >
      {{ tab.favorite ? '★' : '☆' }}
    </button>
    <button
      type="button"
      class="row-btn btn-read"
      :class="{ 'is-on': tab.read }"
      :title="tab.read ? t.readOff : t.readOn"
      :aria-label="tab.read ? t.readOff : t.readOn"
      @click="store.toggleFlag(tab, 'read')"
    >
      ✓
    </button>
    <button
      v-if="!tab.pinned"
      type="button"
      class="row-btn btn-delete"
      :title="t.deleteTabHint"
      :aria-label="t.deleteTabHint"
      @click="store.deleteTabs([tab.id])"
    >
      <span class="btn-cross" aria-hidden="true">×</span>
    </button>
  </div>
</template>

<style scoped>
.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wt-sp-1);
  flex: none;
  width: var(--wt-row-actions-w);
}

.drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-row-action);
  height: var(--wt-row-action);
  color: var(--wt-muted);
  opacity: 0;
  cursor: grab;
  line-height: 1;
}

.missing-slot,
.missing-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wt-icon);
  flex: none;
  font-size: var(--wt-font-size);
  line-height: 1;
}

.missing-dot {
  color: var(--wt-muted);
  cursor: help;
}

.row-btn {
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
  font-size: var(--wt-font-size);
  line-height: 1;
  cursor: pointer;
}

.row-btn:hover {
  background: var(--wt-hover);
  color: var(--wt-text);
}

.btn-pin {
  font-size: var(--wt-font-size-xs);
}

.btn-star.is-on {
  color: var(--wt-star);
}

.btn-read.is-on {
  color: var(--wt-read);
  font-weight: 700;
}

.btn-pin.is-on {
  opacity: 1;
}

.row-svg {
  display: block;
  flex: none;
}

.btn-cross {
  font-size: calc(var(--wt-font-size-lg) + 2px);
  line-height: 1;
}

.btn-delete:hover {
  background: var(--wt-danger-soft);
  color: var(--wt-danger);
}
</style>
