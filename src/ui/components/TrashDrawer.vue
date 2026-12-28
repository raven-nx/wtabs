<script setup lang="ts">
import { computed, reactive } from 'vue';
import type { TabRecord, TrashBatch } from '../../core/types';
import { prettyUrl } from '../derive';
import { state } from '../store';
import * as store from '../store';
import {
  batchesCount,
  formatDateTime,
  groupsCount,
  t,
  tabsCount,
  trashShowMoreLabel,
} from '../texts';

const TRASH_VISIBLE_TABS = 8;

const batches = computed(() => state.trashBatches ?? []);
/** Свёрнутые пакеты (по умолчанию все развёрнуты). */
const collapsedBatches = reactive(new Set<string>());
/** Пакеты, у которых список вкладок развёрнут целиком («Показать ещё»). */
const expandedTabs = reactive(new Set<string>());

const clearDisabled = computed(() => state.trashBatches === null || batches.value.length === 0);

function toggleBatch(batchId: string): void {
  if (collapsedBatches.has(batchId)) collapsedBatches.delete(batchId);
  else collapsedBatches.add(batchId);
}

function toggleTabs(batchId: string): void {
  if (expandedTabs.has(batchId)) expandedTabs.delete(batchId);
  else expandedTabs.add(batchId);
}

function visibleTabs(batch: TrashBatch): TabRecord[] {
  if (expandedTabs.has(batch.id)) return batch.tabs;
  return batch.tabs.slice(0, TRASH_VISIBLE_TABS);
}

function hiddenTabsCount(batch: TrashBatch): number {
  return Math.max(0, batch.tabs.length - TRASH_VISIBLE_TABS);
}

function tabsInGroup(batch: TrashBatch, groupId: string): number {
  return batch.tabs.filter((tab) => tab.groupId === groupId).length;
}

function tabTooltip(tab: TabRecord): string {
  const title = tab.title || tab.url || t.noTitle;
  return tab.url ? `${title}\n${tab.url}` : title;
}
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
          :disabled="clearDisabled"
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

        <article v-for="batch in batches" v-else :key="batch.id" class="batch">
          <header class="batch-head">
            <button
              type="button"
              class="batch-toggle"
              :title="collapsedBatches.has(batch.id) ? t.trashExpandBatch : t.trashCollapseBatch"
              :aria-label="collapsedBatches.has(batch.id) ? t.trashExpandBatch : t.trashCollapseBatch"
              :aria-expanded="!collapsedBatches.has(batch.id)"
              @click="toggleBatch(batch.id)"
            >
              {{ collapsedBatches.has(batch.id) ? '▸' : '▾' }}
            </button>
            <span class="batch-label" :title="batch.label">{{ batch.label }}</span>
            <span class="batch-date wt-muted">{{ formatDateTime(batch.createdAt) }}</span>
            <span class="batch-origin wt-muted" :title="`${t.trashOrigin} «${batch.originSessionName}»`">
              {{ t.trashOrigin }} «{{ batch.originSessionName }}»
            </span>
            <span class="batch-counts wt-muted">
              {{ tabsCount(batch.tabs.length) }}
              <template v-if="batch.groups.length > 0"> · {{ groupsCount(batch.groups.length) }}</template>
            </span>
            <span class="batch-spacer"></span>
            <button
              type="button"
              class="wt-btn wt-btn-sm batch-restore"
              @click="store.restoreTrash(batch.id)"
            >
              {{ t.trashRestore }}
            </button>
          </header>

          <div v-if="!collapsedBatches.has(batch.id)" class="batch-body">
            <div v-if="batch.groups.length > 0" class="batch-groups">
              <div v-for="group in batch.groups" :key="group.id" class="batch-row batch-group">
                <span class="group-chip" :data-color="group.color" aria-hidden="true"></span>
                <span class="batch-row-title">{{ group.name || t.noTitle }}</span>
                <span class="batch-row-meta wt-muted">{{ tabsCount(tabsInGroup(batch, group.id)) }}</span>
              </div>
            </div>

            <ul v-if="batch.tabs.length > 0" class="wt-list-plain batch-tabs">
              <li
                v-for="tab in visibleTabs(batch)"
                :key="tab.id"
                class="batch-row batch-tab"
                :title="tabTooltip(tab)"
              >
                <span class="batch-row-title">{{ tab.title || tab.url || t.noTitle }}</span>
                <span v-if="tab.url" class="batch-tab-url wt-muted">{{ prettyUrl(tab.url) }}</span>
              </li>
              <li v-if="hiddenTabsCount(batch) > 0" class="batch-more">
                <button
                  type="button"
                  class="wt-btn wt-btn-sm wt-btn-ghost"
                  @click="toggleTabs(batch.id)"
                >
                  {{
                    expandedTabs.has(batch.id)
                      ? t.trashShowLess
                      : trashShowMoreLabel(hiddenTabsCount(batch))
                  }}
                </button>
              </li>
            </ul>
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
  padding: var(--wt-sp-2) var(--wt-sp-4) var(--wt-sp-5);
  display: flex;
  flex-direction: column;
  background: var(--wt-bg);
}

.drawer-empty {
  flex: none;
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

/* ---------- Компактные пакеты корзины ---------- */

.batch {
  flex: none;
  border-bottom: 1px solid var(--wt-border);
}

.batch:last-child {
  border-bottom: 0;
}

.batch-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wt-sp-1) var(--wt-sp-3);
  min-height: var(--wt-row-h);
  padding: var(--wt-sp-2) 0;
}

.batch-toggle {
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

.batch-toggle:hover {
  background: var(--wt-hover);
  color: var(--wt-text);
}

.batch-label {
  flex: 0 1 auto;
  min-width: 0;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.batch-date,
.batch-origin,
.batch-counts {
  font-size: var(--wt-font-size-xs);
  white-space: nowrap;
}

.batch-origin {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.batch-spacer {
  flex: 1 1 auto;
}

.batch-restore {
  flex: none;
  margin-left: auto;
}

.batch-body {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-1);
  padding: 0 0 var(--wt-sp-3) calc(var(--wt-row-action) + var(--wt-sp-3));
}

.batch-groups,
.batch-tabs {
  display: flex;
  flex-direction: column;
}

.batch-row {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  min-width: 0;
  min-height: var(--wt-row-h);
  padding: 0 var(--wt-sp-3);
}

.batch-row-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.batch-row-meta {
  flex: none;
  font-size: var(--wt-font-size-xs);
  white-space: nowrap;
}

.batch-group .batch-row-title {
  flex: 1 1 auto;
  font-weight: 500;
}

.group-chip {
  flex: none;
  width: var(--wt-group-chip);
  height: var(--wt-group-chip);
  border-radius: 50%;
}

.group-chip[data-color='grey'] {
  background: var(--wt-group-grey);
}

.group-chip[data-color='blue'] {
  background: var(--wt-group-blue);
}

.group-chip[data-color='red'] {
  background: var(--wt-group-red);
}

.group-chip[data-color='yellow'] {
  background: var(--wt-group-yellow);
}

.group-chip[data-color='green'] {
  background: var(--wt-group-green);
}

.group-chip[data-color='pink'] {
  background: var(--wt-group-pink);
}

.group-chip[data-color='purple'] {
  background: var(--wt-group-purple);
}

.group-chip[data-color='cyan'] {
  background: var(--wt-group-cyan);
}

.group-chip[data-color='orange'] {
  background: var(--wt-group-orange);
}

.batch-tab-url {
  flex: 1 1 0;
  min-width: 0;
  font-size: var(--wt-font-size-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.batch-more {
  display: flex;
  align-items: center;
  min-height: calc(var(--wt-row-h) - 4px);
  padding: 0 var(--wt-sp-3);
}
</style>
