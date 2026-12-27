<script setup lang="ts">
import { computed } from 'vue';
import { prettyUrl } from '../derive';
import { state } from '../store';
import * as store from '../store';
import {
  batchesCount,
  formatDateTime,
  groupsCount,
  t,
  tabsCount,
} from '../texts';

const batches = computed(() => state.trashBatches ?? []);
</script>

<template>
  <template v-if="state.trashOpen">
    <div class="drawer-backdrop" @mousedown="store.closeTrash()"></div>
    <aside class="drawer" role="dialog" aria-modal="true" :aria-label="t.trashTitle">
      <header class="drawer-head">
        <h2 class="drawer-title">
          {{ t.trashTitle }}
          <span class="wt-badge wt-badge-muted">{{ batchesCount(batches.length) }}</span>
        </h2>
        <button
          type="button"
          class="wt-btn wt-btn-sm wt-btn-danger-outline"
          :disabled="batches.length === 0 || state.trashLoading"
          @click="store.requestClearTrash()"
        >
          {{ t.trashClear }}
        </button>
        <button
          type="button"
          class="wt-icon-btn"
          :title="t.close"
          :aria-label="t.close"
          @click="store.closeTrash()"
        >
          ×
        </button>
      </header>

      <div class="drawer-body">
        <div v-if="state.trashBatches === null" class="drawer-empty">
          <template v-if="state.trashError">
            <div class="empty-title">{{ t.trashLoadError }}</div>
            <div class="wt-muted">{{ state.trashError }}</div>
            <div class="empty-actions">
              <button type="button" class="wt-btn wt-btn-sm" @click="store.loadTrash(true)">
                {{ t.retry }}
              </button>
            </div>
          </template>
          <div v-else class="wt-muted">{{ t.loading }}</div>
        </div>

        <div v-else-if="batches.length === 0" class="drawer-empty">
          <div class="empty-title">{{ t.trashEmpty }}</div>
          <div class="wt-muted">{{ t.trashEmptyHint }}</div>
        </div>

        <article v-for="batch in batches" :key="batch.id" class="batch">
          <header class="batch-head">
            <div class="batch-label">{{ batch.label }}</div>
            <div class="batch-date wt-muted">{{ formatDateTime(batch.createdAt) }}</div>
          </header>
          <div class="batch-meta wt-muted">
            <span>{{ t.trashOrigin }} «{{ batch.originSessionName }}»</span>
            <span>· {{ tabsCount(batch.tabs.length) }}</span>
            <span v-if="batch.groups.length > 0">· {{ groupsCount(batch.groups.length) }}</span>
          </div>
          <ul v-if="batch.tabs.length > 0" class="wt-list-plain batch-tabs">
            <li v-for="tab in batch.tabs.slice(0, 5)" :key="tab.id" class="batch-tab" :title="tab.url">
              <span class="batch-tab-title">{{ tab.title || tab.url || t.noTitle }}</span>
              <span class="batch-tab-url wt-muted">{{ prettyUrl(tab.url, 56) }}</span>
            </li>
            <li v-if="batch.tabs.length > 5" class="wt-muted batch-more">
              … {{ t.applyMore }} {{ batch.tabs.length - 5 }}
            </li>
          </ul>
          <div class="batch-foot">
            <button type="button" class="wt-btn wt-btn-sm" @click="store.restoreTrash(batch.id)">
              {{ t.trashRestore }}
            </button>
          </div>
        </article>
      </div>
    </aside>
  </template>
</template>

<style scoped>
.drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--wt-z-drawer);
  background: var(--wt-backdrop);
}

.drawer {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: calc(var(--wt-z-drawer) + 1);
  display: flex;
  flex-direction: column;
  width: min(var(--wt-drawer-w), 100vw);
  background: var(--wt-surface);
  border-left: 1px solid var(--wt-border-strong);
}

.drawer-head {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  padding: var(--wt-sp-5);
  border-bottom: 1px solid var(--wt-border);
  flex: none;
}

.drawer-title {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  margin: 0;
  flex: 1 1 auto;
  font-size: var(--wt-font-size-lg);
  font-weight: 600;
}

.drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--wt-sp-5);
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-5);
  background: var(--wt-bg);
}

.drawer-empty {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-7) var(--wt-sp-5);
  text-align: center;
  font-size: var(--wt-font-size-sm);
}

.empty-title {
  font-size: var(--wt-font-size-lg);
  font-weight: 600;
}

.empty-actions {
  display: flex;
  justify-content: center;
}

.batch {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-5);
  background: var(--wt-surface);
  border: 1px solid var(--wt-border);
  border-radius: var(--wt-radius);
}

.batch-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wt-sp-4);
  flex-wrap: wrap;
}

.batch-label {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.batch-date {
  font-size: var(--wt-font-size-xs);
  white-space: nowrap;
}

.batch-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wt-sp-2);
  font-size: var(--wt-font-size-sm);
}

.batch-tabs {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
  padding: var(--wt-sp-3) var(--wt-sp-4);
  background: var(--wt-surface-2);
  border-radius: var(--wt-radius);
  font-size: var(--wt-font-size-sm);
}

.batch-tab {
  display: flex;
  align-items: baseline;
  gap: var(--wt-sp-3);
  min-width: 0;
}

.batch-tab-title {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.batch-tab-url {
  flex: 1 1 0;
  min-width: 0;
  font-size: var(--wt-font-size-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.batch-more {
  font-size: var(--wt-font-size-xs);
}

.batch-foot {
  display: flex;
  justify-content: flex-end;
}
</style>
