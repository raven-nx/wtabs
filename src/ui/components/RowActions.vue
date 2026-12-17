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
    <span v-if="missing" class="missing-dot" :title="t.missingHint" :aria-label="t.missingHint">○</span>
    <span v-else class="missing-slot" aria-hidden="true"></span>
    <button
      type="button"
      class="row-btn btn-open"
      :title="t.openHint"
      :aria-label="t.openHint"
      @click="open"
    >
      ↗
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
</style>
