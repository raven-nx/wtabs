<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import type { SearchResult } from '../../src/core/search';
import type { PopupModel, PopupRow } from '../../src/ui/derive';
import {
  buildPopupModel,
  buildSearchPopupModel,
  defaultCollapsedGroupIds,
  faviconHue,
  faviconLetter,
  prettyUrl,
} from '../../src/ui/derive';
import { rpc } from '../../src/ui/rpc-client';
import { openAppPage } from '../../src/ui/navigation';
import { errorText, state, toast, viewedGroups, viewedTabs } from '../../src/ui/store';
import * as store from '../../src/ui/store';
import AutoSaveMissingDialog from '../../src/ui/components/AutoSaveMissingDialog.vue';
import { t } from '../../src/ui/texts';
import { APP_VERSION } from '../../src/shared/defaults';

const POPUP_SEARCH_DEBOUNCE_MS = 150;

const failedFavicons = reactive(new Set<string>());
const query = ref('');
const results = ref<SearchResult[]>([]);
const searchStatus = ref<'idle' | 'loading' | 'error'>('idle');
const searchError = ref('');
// Группы по умолчанию свёрнуты: храним только явно развёрнутые группы.
const expandedGroups = ref(new Set<string>());
const selectedIndex = ref(0);
const listRef = ref<HTMLElement | null>(null);
let searchSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;

const sessions = computed(() => state.snapshot?.sessions ?? []);
const activeId = computed(() => state.snapshot?.activeSessionId ?? '');
const viewedId = computed(() => store.currentViewedId() ?? '');
const viewingActive = computed(() => store.isViewingActive());
const viewedReady = computed(() => viewingActive.value || state.viewedDetails !== null);
const liveCount = computed(() => state.snapshot?.live.length ?? 0);
const sessionCount = computed(
  () => store.viewedSession()?.tabCount ?? viewedTabs.value.length,
);
const newLiveCount = computed(() =>
  viewingActive.value ? (state.snapshot?.newLive.length ?? 0) : 0,
);
const diffCount = computed(() => store.totalDiff());
const busy = computed(() => state.busy !== null);

const captureLabel = computed(() => (state.busy === 'capture' ? t.capturing : t.capture));
const applyLabel = computed(() => {
  if (state.busy === 'apply') return t.applying;
  return diffCount.value > 0 ? t.apply : t.allMatch;
});
const applyDisabled = computed(
  () =>
    busy.value ||
    diffCount.value === 0 ||
    !state.snapshot?.activeSessionId,
);
const applyTitle = computed(() => (diffCount.value > 0 ? t.applyTitle : t.allMatchTitle));

const hasQuery = computed(() => query.value.trim().length > 0);

const liveUrls = computed(() => {
  const urls = new Set<string>();
  for (const tab of state.snapshot?.live ?? []) {
    if (tab.url) urls.add(tab.url);
  }
  return urls;
});

const popupModel = computed<PopupModel>(() => {
  if (hasQuery.value) return buildSearchPopupModel(results.value, liveUrls.value);
  return buildPopupModel(viewedTabs.value, viewedGroups.value, {
    collapsedGroupIds: defaultCollapsedGroupIds(viewedGroups.value, expandedGroups.value),
    openInBrowser: liveUrls.value,
    pinnedLabel: t.popupPinned,
  });
});

type PopupEntry =
  | { key: string; kind: 'section' | 'group'; label?: string; count?: number; collapsed?: boolean }
  | { key: string; kind: 'tab'; row: PopupRow };

const displayEntries = computed<PopupEntry[]>(() => {
  const entries: PopupEntry[] = [];
  for (const block of popupModel.value.blocks) {
    if (block.kind === 'tab') {
      const row = block.rows[0];
      if (row) entries.push({ key: row.key, kind: 'tab', row });
      continue;
    }
    if (block.kind === 'pinned') {
      entries.push({ key: block.key, kind: 'section', label: block.label, count: block.count });
    } else {
      entries.push({
        key: block.key,
        kind: 'group',
        label: block.label,
        count: block.count,
        collapsed: block.collapsed,
      });
    }
    for (const row of block.rows) entries.push({ key: row.key, kind: 'tab', row });
  }
  return entries;
});

const flatRows = computed(() =>
  displayEntries.value.filter((entry): entry is Extract<PopupEntry, { kind: 'tab' }> => entry.kind === 'tab'),
);
const rowIndexByKey = computed(
  () => new Map(flatRows.value.map((entry, index) => [entry.row.key, index] as const)),
);
const activeIndex = computed(() => Math.min(selectedIndex.value, Math.max(flatRows.value.length - 1, 0)));
const activeRow = computed(() => flatRows.value[activeIndex.value]?.row ?? null);

watch(results, () => {
  selectedIndex.value = 0;
});

watch(viewedId, () => {
  expandedGroups.value = new Set();
  selectedIndex.value = 0;
});

watch(activeIndex, () => {
  void scrollActiveIntoView();
});

watch(query, () => {
  selectedIndex.value = 0;
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  searchSeq += 1;
  if (!hasQuery.value) {
    results.value = [];
    searchStatus.value = 'idle';
    searchError.value = '';
    return;
  }
  searchStatus.value = 'loading';
  const seq = searchSeq;
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void runSearch(seq, query.value.trim());
  }, POPUP_SEARCH_DEBOUNCE_MS);
});

async function runSearch(seq: number, value: string): Promise<void> {
  try {
    const rows = await rpc.call<SearchResult[]>('searchRecords', { query: value });
    if (seq !== searchSeq) return;
    results.value = rows;
    searchStatus.value = 'idle';
    searchError.value = '';
  } catch (error) {
    if (seq !== searchSeq) return;
    results.value = [];
    searchStatus.value = 'error';
    searchError.value = errorText(error);
  }
}

function retrySearch(): void {
  if (!hasQuery.value) return;
  searchStatus.value = 'loading';
  const seq = (searchSeq += 1);
  void runSearch(seq, query.value.trim());
}

function toggleGroup(key: string): void {
  const groupId = key.startsWith('group:') ? key.slice('group:'.length) : key;
  const next = new Set(expandedGroups.value);
  if (next.has(groupId)) next.delete(groupId);
  else next.add(groupId);
  expandedGroups.value = next;
}

async function scrollActiveIntoView(): Promise<void> {
  await nextTick();
  const element = listRef.value?.querySelector<HTMLElement>('[data-active="true"]');
  if (!element) return;
  element.scrollIntoView({ block: 'nearest' });
  // Пока фокус остался в списке на другой строке, переносим его на активную,
  // чтобы Enter активировал именно выбранную строку.
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest('.pop-list') !== null && active !== element) {
    element.focus({ preventScroll: true });
  }
}

async function activateRow(id: string): Promise<void> {
  try {
    await rpc.call('activateRecord', { id });
  } catch (error) {
    toast('error', errorText(error));
    return;
  }
  window.close();
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  // В селекторе сессии стрелки и Enter работают нативно, Esc — как обычно.
  if (target instanceof HTMLSelectElement && event.key !== 'Escape') return;
  // Enter на любой кнопке (строка вкладки, заголовок группы и т. п.) — нативный клик.
  if (event.key === 'Enter' && target instanceof HTMLButtonElement) {
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (flatRows.value.length === 0) return;
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    selectedIndex.value = (activeIndex.value + delta + flatRows.value.length) % flatRows.value.length;
  } else if (event.key === 'Enter') {
    const row = activeRow.value;
    if (!row) return;
    event.preventDefault();
    void activateRow(row.tab.id);
  } else if (event.key === 'Escape') {
    if (query.value) {
      event.preventDefault();
      query.value = '';
      return;
    }
    window.close();
  }
}

function toastIcon(kind: 'info' | 'success' | 'error'): string {
  if (kind === 'success') return '✓';
  if (kind === 'error') return '!';
  return 'ℹ';
}

// ---------- Действия ----------

async function openApp(): Promise<void> {
  try {
    await openAppPage();
    window.close();
  } catch (error) {
    toast('error', errorText(error));
  }
}

function onCapture(): void {
  if (busy.value) return;
  void store.capture();
}

function onApply(): void {
  const s = state.snapshot;
  if (!s || busy.value || diffCount.value === 0) return;
  if (s.settings.confirmApply) {
    // Предпросмотр применения показывается на полной странице WTabs.
    void openApp();
    return;
  }
  void store.runApply(false);
}

// ---------- Просматриваемая сессия (только попап) ----------

function onSessionSelect(event: Event): void {
  const select = event.target as HTMLSelectElement;
  const targetId = select.value;
  if (!targetId || busy.value) {
    select.value = viewedId.value;
    return;
  }
  // Выбор в попапе меняет только просматриваемую сессию, активная остаётся прежней.
  // При смене сессии поиск сбрасывается, а группы свёрнуты по умолчанию.
  query.value = '';
  expandedGroups.value = new Set();
  selectedIndex.value = 0;
  void store.viewSession(targetId);
}

onMounted(async () => {
  await store.init();
  const s = state.snapshot;
  if (!s || !s.settings.autoSave) return;
  try {
    const res = await rpc.call<{ missing: Array<{ recordId: string; title: string; url: string }> }>('autoSave', {
      uiAvailable: true,
    });
    if (res.missing && res.missing.length > 0 && s.settings.autoSaveMissingPolicy === 'ask') {
      state.dialog = { kind: 'autosave-missing', missing: res.missing };
    }
  } catch (error) {
    toast('error', errorText(error));
  }
});
</script>

<template>
  <div class="popup" @keydown="onKeydown">
    <header class="pop-head">
      <div class="pop-brand">
        <span class="pop-mark" aria-hidden="true">W</span>
        <span class="pop-name">{{ t.brand }}</span>
        <span class="pop-version">v{{ APP_VERSION }}</span>
      </div>
      <select
        v-if="sessions.length > 0"
        class="wt-select pop-session"
        :value="viewedId"
        :aria-label="t.sessionSelectAria"
        :title="t.sessionSelectAria"
        :disabled="busy"
        @change="onSessionSelect"
      >
        <option v-for="item in sessions" :key="item.id" :value="item.id">
          {{ item.name }}{{ item.id === activeId ? ` — ${t.activeBadge}` : '' }}
        </option>
      </select>
    </header>

    <div v-if="!state.snapshot" class="pop-state">
      <template v-if="state.loadError">
        <div class="pop-state-title">{{ t.loadErrorTitle }}</div>
        <div class="wt-muted">{{ state.loadError }}</div>
        <button type="button" class="wt-btn wt-btn-primary" @click="store.retryConnect()">
          {{ t.retry }}
        </button>
      </template>
      <template v-else>
        <span class="spin" aria-hidden="true">↻</span>
        <div class="wt-muted">{{ t.loading }}</div>
      </template>
    </div>

    <template v-else>
      <div class="pop-summary">
        <div class="pop-summary-line">
          {{ t.popupInBrowser }}: <strong>{{ liveCount }}</strong> · {{ t.popupInSession }}:
          <strong>{{ sessionCount }}</strong>
        </div>
        <div v-if="newLiveCount > 0" class="pop-warn">
          ⚠ {{ t.popupNewLive }}: {{ newLiveCount }}
        </div>
      </div>

      <div class="pop-actions">
        <button
          type="button"
          class="wt-btn wt-btn-primary pop-open-app"
          :title="t.popupOpenAppHint"
          @click="openApp"
        >
          {{ t.popupOpenApp }}
        </button>
        <div class="pop-row">
          <button
            type="button"
            class="wt-btn"
            :title="t.captureTitle"
            :disabled="busy"
            @click="onCapture"
          >
            <span class="btn-icon" :class="{ spin: state.busy === 'capture' }" aria-hidden="true">↻</span>
            <span>{{ captureLabel }}</span>
          </button>
          <button
            type="button"
            class="wt-btn"
            :class="{ 'wt-btn-primary': diffCount > 0 }"
            :title="applyTitle"
            :disabled="applyDisabled"
            @click="onApply"
          >
            <span class="btn-icon" :class="{ spin: state.busy === 'apply' }" aria-hidden="true">✓</span>
            <span>{{ applyLabel }}</span>
            <span v-if="diffCount > 0" class="wt-badge pop-badge" aria-hidden="true">{{ diffCount }}</span>
          </button>
        </div>
      </div>

      <div class="pop-search">
        <span class="pop-search-icon" aria-hidden="true">🔍</span>
        <input
          v-model="query"
          class="wt-input pop-search-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t.popupSearchPlaceholder"
          :aria-label="t.popupSearchAria"
        />
      </div>

      <div ref="listRef" class="pop-list" role="listbox" :aria-label="t.popupResultsAria">
          <div v-if="!viewingActive && !viewedReady" class="pop-empty wt-muted">
            <template v-if="state.viewedError">
              {{ t.viewedLoadError }}: {{ state.viewedError }}
              <button type="button" class="wt-btn wt-btn-sm" @click="store.reloadViewed()">
                {{ t.retry }}
              </button>
            </template>
            <template v-else>{{ t.loading }}</template>
          </div>

          <template v-else>
            <div v-if="hasQuery && searchStatus === 'loading'" class="pop-empty wt-muted">
              {{ t.popupSearchLoading }}
            </div>
            <div v-else-if="hasQuery && searchStatus === 'error'" class="pop-empty wt-muted">
              <div>{{ t.popupSearchError }}: {{ searchError }}</div>
              <button type="button" class="wt-btn wt-btn-sm" @click="retrySearch">{{ t.retry }}</button>
            </div>
            <div v-else-if="displayEntries.length === 0" class="pop-empty wt-muted">
              {{ hasQuery ? t.popupNothingFound : t.popupSessionEmpty }}
            </div>

            <template v-if="displayEntries.length > 0">
              <template v-for="entry in displayEntries" :key="entry.key">
                <button
                  v-if="entry.kind === 'tab'"
                  type="button"
                  role="option"
                  class="pop-item"
                  :class="{ 'is-active': (rowIndexByKey.get(entry.row.key) ?? 0) === activeIndex }"
                  :data-active="(rowIndexByKey.get(entry.row.key) ?? 0) === activeIndex ? 'true' : 'false'"
                  :title="entry.row.tab.url"
                  @mouseenter="selectedIndex = rowIndexByKey.get(entry.row.key) ?? 0"
                  @click="activateRow(entry.row.tab.id)"
                >
                  <span class="cell-icon">
                    <img
                      v-if="entry.row.tab.faviconUrl && !failedFavicons.has(entry.row.tab.id)"
                      class="favicon"
                      :src="entry.row.tab.faviconUrl"
                      alt=""
                      draggable="false"
                      @error="failedFavicons.add(entry.row.tab.id)"
                    />
                    <span
                      v-else
                      class="favicon favicon-fallback"
                      :data-hue="faviconHue(entry.row.tab)"
                      aria-hidden="true"
                    >{{ faviconLetter(entry.row.tab) }}</span>
                  </span>
                  <span class="pop-item-main">
                    <span class="pop-item-title">{{ entry.row.tab.title || t.noTitle }}</span>
                    <span v-if="entry.row.tab.url" class="pop-item-url">{{ prettyUrl(entry.row.tab.url, 64) }}</span>
                    <span class="pop-item-meta">
                      <span v-if="entry.row.session">{{ t.popupSession }}: {{ entry.row.session.name }}</span>
                      <span v-if="entry.row.group">{{ t.popupGroup }}: {{ entry.row.group.name }}</span>
                      <span v-if="entry.row.openInBrowser" class="pop-open">{{ t.popupOpenInBrowser }}</span>
                    </span>
                  </span>
                </button>
                <div v-else-if="entry.kind === 'section'" class="pop-section">
                  <span class="pop-section-label">{{ entry.label }}</span>
                  <span class="pop-section-count">{{ entry.count }}</span>
                </div>
                <button
                  v-else
                  type="button"
                  class="pop-group"
                  :class="{ 'is-collapsed': entry.collapsed }"
                  :aria-expanded="!entry.collapsed"
                  @click="toggleGroup(entry.key)"
                >
                  <span class="pop-group-chevron" aria-hidden="true">{{ entry.collapsed ? '▸' : '▾' }}</span>
                  <span class="pop-group-name">{{ entry.label }}</span>
                  <span class="pop-group-count">{{ entry.count }}</span>
                </button>
              </template>
            </template>
          </template>
        </div>
    </template>

    <AutoSaveMissingDialog />

    <div v-if="state.toasts.length > 0" class="toasts" aria-live="polite">
      <div
        v-for="item in state.toasts"
        :key="item.id"
        class="toast"
        :class="`toast-${item.kind}`"
        role="status"
      >
        <span class="toast-icon" aria-hidden="true">{{ toastIcon(item.kind) }}</span>
        <span class="toast-text">{{ item.text }}</span>
        <button
          type="button"
          class="toast-close"
          :title="t.close"
          :aria-label="t.close"
          @click="store.dismissToast(item.id)"
        >
          ×
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.popup {
  display: flex;
  flex-direction: column;
  width: var(--wt-popup-w);
  max-height: 580px;
  overflow: hidden;
  background: var(--wt-bg);
  color: var(--wt-text);
}

/* ---------- Шапка ---------- */

.pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wt-sp-4);
  flex: none;
  padding: var(--wt-sp-4) var(--wt-sp-5);
  background: var(--wt-surface);
  border-bottom: 1px solid var(--wt-border);
}

.pop-brand {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-3);
  flex: none;
  user-select: none;
}

.pop-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wt-brand-size);
  height: var(--wt-brand-size);
  border-radius: var(--wt-radius);
  background: var(--wt-accent);
  color: var(--wt-accent-text);
  font-size: var(--wt-font-size-sm);
  font-weight: 700;
  line-height: 1;
}

.pop-name {
  font-size: var(--wt-font-size-lg);
  font-weight: 700;
}

.pop-version {
  font-size: var(--wt-font-size-xs);
  font-weight: 500;
  color: var(--wt-muted);
}

.pop-session {
  flex: 0 1 190px;
  min-width: 0;
  max-width: 190px;
}

/* ---------- Загрузка ---------- */

.pop-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--wt-sp-4);
  padding: var(--wt-sp-7) var(--wt-sp-5);
  text-align: center;
  font-size: var(--wt-font-size-sm);
}

.pop-state-title {
  font-weight: 600;
  font-size: var(--wt-font-size);
}

/* ---------- Сводка ---------- */

.pop-summary {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
  flex: none;
  padding: var(--wt-sp-4) var(--wt-sp-5);
  font-size: var(--wt-font-size-sm);
}

.pop-summary-line strong {
  font-weight: 600;
}

.pop-warn {
  color: var(--wt-warn);
  font-weight: 500;
}

/* ---------- Действия ---------- */

.pop-actions {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  flex: none;
  padding: 0 var(--wt-sp-5) var(--wt-sp-4);
}

.pop-open-app {
  width: 100%;
}

.pop-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wt-sp-3);
}

.pop-row .wt-btn {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0 var(--wt-sp-4);
}

.pop-row .wt-btn > span:not(.btn-icon):not(.wt-badge) {
  overflow: hidden;
  text-overflow: ellipsis;
}

.btn-icon {
  display: inline-block;
  line-height: 1;
}

.pop-badge {
  margin-left: var(--wt-sp-1);
}

/* ---------- Поиск и список ---------- */

.pop-search {
  position: relative;
  display: flex;
  align-items: center;
  flex: none;
  padding: 0 var(--wt-sp-5) var(--wt-sp-4);
}

.pop-search-icon {
  position: absolute;
  left: calc(var(--wt-sp-5) + var(--wt-sp-4));
  font-size: var(--wt-font-size-sm);
  line-height: 1;
  pointer-events: none;
  opacity: 0.75;
}

.pop-search-input {
  width: 100%;
  padding-left: calc(var(--wt-sp-4) + var(--wt-icon) + var(--wt-sp-2));
}

.pop-list {
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-height: 0;
  max-height: 460px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 0 var(--wt-sp-3) var(--wt-sp-4);
  border-top: 1px solid var(--wt-border);
  background: var(--wt-surface);
}

.pop-item {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  flex: none;
  width: 100%;
  min-height: var(--wt-row-h);
  padding: var(--wt-sp-2) var(--wt-sp-4);
  border: 0;
  border-left: 3px solid transparent;
  border-bottom: 1px solid var(--wt-border);
  border-radius: 0;
  background: transparent;
  color: var(--wt-text);
  text-align: left;
  cursor: pointer;
}

.pop-item:last-of-type {
  border-bottom-color: transparent;
}

.pop-item:hover {
  background: var(--wt-hover);
  border-left-color: var(--wt-accent);
}

.pop-item.is-active {
  background: var(--wt-accent-soft);
  border-left-color: var(--wt-accent);
}

.pop-item:focus-visible,
.pop-group:focus-visible {
  outline: 2px solid var(--wt-accent);
  outline-offset: -2px;
}

.cell-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wt-row-icon-w);
  height: var(--wt-row-icon-w);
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

.pop-item-main {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex: 1 1 auto;
  min-width: 0;
  padding: var(--wt-sp-1) 0;
}

.pop-item-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pop-item-url {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
  line-height: 1.25;
}

.pop-item-meta {
  display: flex;
  flex-wrap: nowrap;
  gap: 0 var(--wt-sp-2);
  min-width: 0;
  font-size: var(--wt-font-size-xs);
  line-height: 1.3;
  color: var(--wt-muted);
}

.pop-item-meta > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pop-open {
  flex: none;
  color: var(--wt-read);
  font-weight: 500;
  white-space: nowrap;
}

.pop-section {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-2) var(--wt-sp-4);
  border-bottom: 1px solid var(--wt-border);
  background: var(--wt-surface-2);
  font-size: var(--wt-font-size-xs);
  font-weight: 600;
}

.pop-section-label {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pop-section-count {
  color: var(--wt-muted);
  font-weight: 500;
}

.pop-group {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-3);
  flex: none;
  width: 100%;
  min-height: var(--wt-row-h);
  padding: var(--wt-sp-2) var(--wt-sp-4);
  border: 0;
  border-bottom: 1px solid var(--wt-border);
  background: transparent;
  color: var(--wt-text);
  text-align: left;
  cursor: pointer;
}

.pop-group:hover {
  background: var(--wt-hover);
}

.pop-group.is-collapsed .pop-group-name {
  color: var(--wt-muted);
}

.pop-group-chevron {
  flex: none;
  width: var(--wt-row-action);
  color: var(--wt-muted);
}

.pop-group-name {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.pop-group-count {
  flex: none;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-xs);
}

.pop-empty {
  padding: var(--wt-sp-5) var(--wt-sp-4);
  text-align: center;
  font-size: var(--wt-font-size-sm);
}

/* ---------- Тосты ---------- */

.toasts {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
  flex: none;
  max-height: 160px;
  overflow-y: auto;
  padding: var(--wt-sp-3) var(--wt-sp-4) var(--wt-sp-4);
  background: var(--wt-surface);
  border-top: 1px solid var(--wt-border);
}

.toast {
  display: flex;
  align-items: flex-start;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-3) var(--wt-sp-4);
  background: var(--wt-bg);
  border: 1px solid var(--wt-border);
  border-left: 3px solid var(--wt-accent);
  border-radius: var(--wt-radius);
  font-size: var(--wt-font-size-xs);
}

.toast-success {
  border-left-color: var(--wt-read);
}

.toast-error {
  border-left-color: var(--wt-danger);
}

.toast-icon {
  flex: none;
  font-weight: 700;
  color: var(--wt-accent);
  line-height: 1.4;
}

.toast-success .toast-icon {
  color: var(--wt-read);
}

.toast-error .toast-icon {
  color: var(--wt-danger);
}

.toast-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.toast-close {
  flex: none;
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
  font-size: var(--wt-font-size-lg);
  line-height: 1;
  cursor: pointer;
}

.toast-close:hover {
  background: var(--wt-hover);
  color: var(--wt-text);
}

.spin {
  display: inline-block;
  animation: wt-spin 0.9s linear infinite;
}

@keyframes wt-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
