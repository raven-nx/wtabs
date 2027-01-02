<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { LocalSettings } from '../../src/core/types';
import ApplyDialog from '../../src/ui/components/ApplyDialog.vue';
import AutoSaveMissingDialog from '../../src/ui/components/AutoSaveMissingDialog.vue';
import ApplyReportDialog from '../../src/ui/components/ApplyReportDialog.vue';
import ConfirmDialog from '../../src/ui/components/ConfirmDialog.vue';
import ImportDialog from '../../src/ui/components/ImportDialog.vue';
import SessionsSidebar from '../../src/ui/components/SessionsSidebar.vue';
import SettingsDrawer from '../../src/ui/components/SettingsDrawer.vue';
import SwitchDialog from '../../src/ui/components/SwitchDialog.vue';
import TabPane from '../../src/ui/components/TabPane.vue';
import TrashDrawer from '../../src/ui/components/TrashDrawer.vue';
import { APP_VERSION } from '../../src/shared/defaults';
import { state } from '../../src/ui/store';
import * as store from '../../src/ui/store';
import { THEME_LABELS, recordsCount, t, viewingInactiveNotice } from '../../src/ui/texts';

const searchInput = ref<HTMLInputElement | null>(null);

const sessions = computed(() => state.snapshot?.sessions ?? []);
const viewedId = computed(() => store.currentViewedId() ?? '');
const viewingActive = computed(() => store.isViewingActive());
const viewedName = computed(() => store.viewedSession()?.name ?? '');
const activeName = computed(() => store.activeSession()?.name ?? null);
const diffCount = computed(() => store.totalDiff());
const trashCount = computed(() => state.snapshot?.trashCount ?? 0);
const trashTitle = computed(() =>
  trashCount.value > 0 ? `${t.trash}: ${recordsCount(trashCount.value)}` : t.trash,
);
const theme = computed<LocalSettings['theme']>(() => state.snapshot?.settings.theme ?? 'system');

const themeIcon = computed(() => {
  if (theme.value === 'light') return '☀';
  if (theme.value === 'dark') return '☾';
  return '◐';
});
const themeTitle = computed(() => `${t.themeButton}: ${THEME_LABELS[theme.value]}`);

const captureLabel = computed(() => (state.busy === 'capture' ? t.capturing : t.capture));
const applyLabel = computed(() => {
  if (state.busy === 'apply') return t.applying;
  return diffCount.value > 0 ? t.apply : t.allMatch;
});
const applyDisabled = computed(
  () => state.busy !== null || diffCount.value === 0 || !state.snapshot?.activeSessionId,
);
const applyTitle = computed(() => (diffCount.value > 0 ? t.applyTitle : t.allMatchTitle));

const toastIcon = (kind: 'info' | 'success' | 'error'): string => {
  if (kind === 'success') return '✓';
  if (kind === 'error') return '!';
  return 'ℹ';
};

// ---------- Верхняя панель ----------

function onSessionSelect(event: Event): void {
  const select = event.target as HTMLSelectElement;
  const targetId = select.value;
  if (!targetId || targetId === viewedId.value) {
    select.value = viewedId.value;
    return;
  }
  // Селектор меняет только просматриваемую сессию; активная — явным действием.
  void store.viewSession(targetId);
}

function makeViewedActive(): void {
  const targetId = viewedId.value;
  if (!targetId) return;
  store.requestSwitchSession(targetId);
}

function focusSearch(): void {
  void nextTick(() => {
    searchInput.value?.focus();
    searchInput.value?.select();
  });
}

function clearSearch(): void {
  state.search = '';
  searchInput.value?.focus();
}

// ---------- Горячие клавиши ----------

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function overlayOpen(): boolean {
  return state.dialog !== null || state.settingsOpen || state.trashOpen;
}

function onKeydown(event: KeyboardEvent): void {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;

  if (key === 'Escape') {
    if (state.dialog !== null) {
      event.preventDefault();
      store.closeDialog();
      return;
    }
    if (state.settingsOpen) {
      event.preventDefault();
      state.settingsOpen = false;
      return;
    }
    if (state.trashOpen) {
      event.preventDefault();
      store.closeTrash();
      return;
    }
    if (state.editingTabId !== null || state.editingGroupId !== null) {
      store.cancelRename();
      return;
    }
    if (state.search) {
      event.preventDefault();
      state.search = '';
      if (isEditableTarget(event.target)) (event.target as HTMLElement).blur();
      return;
    }
    if (isEditableTarget(event.target)) return;
    if (state.selected.size > 0) {
      event.preventDefault();
      store.clearSelection();
    }
    return;
  }

  if (mod && lower === 'f') {
    event.preventDefault();
    if (!overlayOpen()) focusSearch();
    return;
  }

  if (isEditableTarget(event.target) || overlayOpen() || !state.snapshot) return;

  if (mod && lower === 'a') {
    event.preventDefault();
    store.selectAllVisible();
    return;
  }

  if (mod && lower === 'c') {
    if (state.selected.size === 0) return;
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (selection && selection.toString().length > 0) return;
    const ids = store.selectedInOrder().map((tab) => tab.id);
    if (ids.length === 0) return;
    event.preventDefault();
    void store.copyLinks(ids);
    return;
  }

  if ((key === 'Delete' || key === 'Backspace') && state.selected.size > 0) {
    event.preventDefault();
    const ids = store.selectedInOrder().map((tab) => tab.id);
    if (ids.length > 0) void store.deleteTabs(ids);
  }
}

// ---------- Адаптация к ширине окна ----------

let lastNarrow = false;
let autoCollapsed = false;

function onResize(): void {
  const narrow = window.innerWidth < 1000;
  if (narrow && !lastNarrow) {
    if (!state.sidebarCollapsed) {
      state.sidebarCollapsed = true;
      autoCollapsed = true;
    }
  } else if (!narrow && lastNarrow && autoCollapsed) {
    state.sidebarCollapsed = false;
    autoCollapsed = false;
  }
  lastNarrow = narrow;
}

onMounted(() => {
  void store.init();
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onResize);
  lastNarrow = false;
  onResize();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('resize', onResize);
});
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand" :title="t.brand">
        <span class="brand-mark" aria-hidden="true">W</span>
        <span class="brand-name">{{ t.brand }}</span>
        <span class="brand-version">v{{ APP_VERSION }}</span>
      </div>

      <select
        class="wt-select session-select"
        :value="viewedId"
        :aria-label="t.sessionSelectAria"
        :title="t.sessionSelectAria"
        :disabled="state.busy !== null || sessions.length === 0"
        @change="onSessionSelect"
      >
        <option v-if="sessions.length === 0" value="">{{ t.noSessions }}</option>
        <option v-for="session in sessions" :key="session.id" :value="session.id">
          {{ session.name }}
        </option>
      </select>

      <button
        type="button"
        class="wt-btn"
        :title="t.captureTitle"
        :disabled="state.busy !== null || !state.snapshot"
        @click="store.capture()"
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
        @click="store.requestApply()"
      >
        <span class="btn-icon" :class="{ spin: state.busy === 'apply' }" aria-hidden="true">✓</span>
        <span>{{ applyLabel }}</span>
        <span v-if="diffCount > 0" class="wt-badge apply-badge" aria-hidden="true">{{ diffCount }}</span>
      </button>

      <div class="wt-spacer"></div>

      <div class="search">
        <span class="search-icon" aria-hidden="true">🔍</span>
        <input
          ref="searchInput"
          v-model="state.search"
          class="wt-input search-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t.searchPlaceholder"
          :aria-label="t.searchAria"
          :disabled="!state.snapshot"
        />
        <button
          v-if="state.search"
          type="button"
          class="search-clear"
          :title="t.clearSearch"
          :aria-label="t.clearSearch"
          @click="clearSearch"
        >
          ×
        </button>
      </div>

      <button
        type="button"
        class="wt-icon-btn"
        :title="themeTitle"
        :aria-label="themeTitle"
        @click="store.cycleTheme()"
      >
        {{ themeIcon }}
      </button>

      <button
        type="button"
        class="wt-icon-btn wt-icon-wrap"
        :title="trashTitle"
        :aria-label="t.trash"
        @click="store.openTrash()"
      >
        <span aria-hidden="true">🗑</span>
        <span v-if="trashCount > 0" class="trash-dot" aria-hidden="true"></span>
      </button>

      <button
        type="button"
        class="wt-icon-btn"
        :title="t.settings"
        :aria-label="t.settings"
        @click="state.settingsOpen = true"
      >
        ⚙
      </button>
    </header>

    <div v-if="state.loadError && state.snapshot" class="conn-banner">
      <span class="conn-text">{{ t.connectionLost }} ({{ state.loadError }})</span>
      <button type="button" class="wt-btn wt-btn-sm" @click="store.retryConnect()">{{ t.retry }}</button>
    </div>

    <!-- Первичная загрузка или ошибка связи -->
    <div v-if="!state.snapshot" class="full-state">
      <template v-if="state.loadError">
        <div class="state-title">{{ t.loadErrorTitle }}</div>
        <div class="state-text wt-muted">{{ state.loadError }}</div>
        <div class="state-hint wt-muted">{{ t.loadErrorHint }}</div>
        <button type="button" class="wt-btn wt-btn-primary" @click="store.retryConnect()">
          {{ t.retry }}
        </button>
      </template>
      <template v-else>
        <span class="state-spinner" aria-hidden="true">↻</span>
        <div class="state-text wt-muted">{{ t.loading }}</div>
      </template>
    </div>

    <div v-else class="body">
      <SessionsSidebar />

      <main class="workspace">
        <div v-if="state.snapshot.activeSessionId && !viewingActive" class="view-banner">
          <span class="view-banner-text">{{ viewingInactiveNotice(viewedName, activeName) }}</span>
          <button
            type="button"
            class="wt-btn wt-btn-sm"
            :disabled="state.busy !== null"
            :title="t.makeActiveHint"
            @click="makeViewedActive"
          >
            {{ t.makeActive }}
          </button>
        </div>

        <div v-if="state.snapshot.activeSessionId" class="pane-wrap">
          <TabPane />
        </div>
        <div v-else class="placeholder">
          <div class="placeholder-title">{{ t.noActiveSession }}</div>
          <div class="placeholder-hint wt-muted">{{ t.noActiveSessionHint }}</div>
          <div class="placeholder-actions">
            <button
              type="button"
              class="wt-btn wt-btn-primary"
              :disabled="state.busy !== null"
              @click="store.createSession()"
            >
              {{ t.createSessionBtn }}
            </button>
            <button
              type="button"
              class="wt-btn"
              :disabled="state.busy !== null"
              @click="store.capture()"
            >
              <span class="btn-icon" :class="{ spin: state.busy === 'capture' }" aria-hidden="true">↻</span>
              <span>{{ captureLabel }}</span>
            </button>
          </div>
        </div>
      </main>
    </div>

    <TrashDrawer />
    <SettingsDrawer />

    <SwitchDialog />
    <ApplyDialog />
    <AutoSaveMissingDialog />
    <ApplyReportDialog />
    <ImportDialog />
    <ConfirmDialog />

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
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
  overflow: hidden;
  background: var(--wt-bg);
  color: var(--wt-text);
}

/* ---------- Верхняя панель ---------- */

.topbar {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  flex: none;
  height: var(--wt-topbar-h);
  padding: 0 var(--wt-sp-5);
  background: var(--wt-surface);
  border-bottom: 1px solid var(--wt-border);
}

.brand {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-3);
  flex: none;
  margin-right: var(--wt-sp-2);
  user-select: none;
}

.brand-mark {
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

.brand-name {
  font-size: var(--wt-font-size-lg);
  font-weight: 700;
  letter-spacing: 0.01em;
}

.brand-version {
  font-size: var(--wt-font-size-xs);
  font-weight: 500;
  color: var(--wt-muted);
}

.session-select {
  flex: 0 1 200px;
  min-width: 110px;
  max-width: 200px;
}

.btn-icon {
  display: inline-block;
  line-height: 1;
}

.apply-badge {
  margin-left: var(--wt-sp-1);
}

.trash-dot {
  position: absolute;
  top: var(--wt-sp-1);
  right: var(--wt-sp-1);
  width: var(--wt-trash-dot);
  height: var(--wt-trash-dot);
  border-radius: 50%;
  background: var(--wt-muted);
  pointer-events: none;
}

.search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 0 1 var(--wt-search-w);
  min-width: 140px;
}

.search-icon {
  position: absolute;
  left: var(--wt-sp-4);
  font-size: var(--wt-font-size-sm);
  line-height: 1;
  pointer-events: none;
  opacity: 0.75;
}

.search-input {
  width: 100%;
  padding-left: calc(var(--wt-sp-4) + var(--wt-icon) + var(--wt-sp-2));
  padding-right: calc(var(--wt-control-h) - var(--wt-sp-2));
}

.search-input::-webkit-search-cancel-button {
  display: none;
}

.search-clear {
  position: absolute;
  right: var(--wt-sp-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--wt-control-h) - 8px);
  height: calc(var(--wt-control-h) - 8px);
  padding: 0;
  border: 0;
  border-radius: var(--wt-radius-sm);
  background: transparent;
  color: var(--wt-muted);
  font-size: var(--wt-font-size-lg);
  line-height: 1;
  cursor: pointer;
}

.search-clear:hover {
  background: var(--wt-hover);
  color: var(--wt-text);
}

/* ---------- Баннер ошибки связи ---------- */

.conn-banner {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-5);
  flex: none;
  padding: var(--wt-sp-3) var(--wt-sp-5);
  background: var(--wt-danger-soft);
  color: var(--wt-danger);
  border-bottom: 1px solid var(--wt-border);
  font-size: var(--wt-font-size-sm);
}

.conn-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* ---------- Основная область ---------- */

.body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.workspace {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  background: var(--wt-bg);
}

.pane-wrap {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.pane-wrap > :deep(*) {
  flex: 1 1 auto;
  min-height: 0;
}

.view-banner {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
  flex: none;
  padding: var(--wt-sp-3) var(--wt-sp-5);
  background: var(--wt-accent-soft);
  border-bottom: 1px solid var(--wt-border);
  font-size: var(--wt-font-size-sm);
}

.view-banner-text {
  flex: 1 1 auto;
  min-width: 0;
}

/* ---------- Загрузка, ошибка, заглушки ---------- */

.full-state,
.placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wt-sp-4);
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--wt-sp-7);
  text-align: center;
}

.state-title,
.placeholder-title {
  font-size: var(--wt-font-size-lg);
  font-weight: 600;
}

.state-text,
.state-hint,
.placeholder-hint {
  max-width: var(--wt-drawer-w);
  font-size: var(--wt-font-size-sm);
  overflow-wrap: anywhere;
}

.state-spinner {
  display: inline-block;
  font-size: var(--wt-font-size-xl);
  color: var(--wt-accent);
  animation: wt-spin 1s linear infinite;
}

.placeholder-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--wt-sp-4);
  margin-top: var(--wt-sp-2);
}

/* ---------- Тосты ---------- */

.toasts {
  position: fixed;
  right: var(--wt-sp-6);
  bottom: var(--wt-sp-6);
  z-index: var(--wt-z-toast);
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  width: min(var(--wt-toast-w), calc(100vw - 2 * var(--wt-sp-6)));
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: flex-start;
  gap: var(--wt-sp-3);
  padding: var(--wt-sp-4) var(--wt-sp-5);
  background: var(--wt-surface);
  border: 1px solid var(--wt-border-strong);
  border-left: 3px solid var(--wt-accent);
  border-radius: var(--wt-radius);
  box-shadow: var(--wt-shadow-pop);
  font-size: var(--wt-font-size-sm);
  pointer-events: auto;
}

.toast-success {
  border-left-color: var(--wt-read);
}

.toast-error {
  border-left-color: var(--wt-danger);
}

.toast-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wt-icon);
  height: calc(var(--wt-font-size-sm) * 1.4);
  font-weight: 700;
  color: var(--wt-accent);
  line-height: 1;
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
  animation: wt-spin 0.9s linear infinite;
}

@keyframes wt-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ---------- Узкие окна ---------- */

@media (max-width: 860px) {
  .brand-name {
    display: none;
  }

  .topbar {
    gap: var(--wt-sp-3);
    padding: 0 var(--wt-sp-4);
  }

  .session-select {
    flex-basis: 150px;
    max-width: 150px;
  }
}

@media (max-width: 640px) {
  .search {
    min-width: 80px;
  }

  .session-select {
    flex-basis: 110px;
    max-width: 110px;
  }
}
</style>
