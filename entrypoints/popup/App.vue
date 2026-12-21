<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import type { TabRecord } from '../../src/core/types';
import { buildPaneModel, faviconHue, faviconLetter, prettyUrl } from '../../src/ui/derive';
import { openAppPage } from '../../src/ui/navigation';
import { activeSession, errorText, state, toast } from '../../src/ui/store';
import * as store from '../../src/ui/store';
import { t } from '../../src/ui/texts';
import { APP_VERSION } from '../../src/shared/defaults';

const POPUP_MAX_RESULTS = 8;

const failedFavicons = reactive(new Set<string>());
const query = ref('');
const pendingSwitchId = ref<string | null>(null);

const snap = computed(() => state.snapshot);
const session = computed(() => activeSession());
const sessions = computed(() => state.snapshot?.sessions ?? []);
const activeId = computed(() => state.snapshot?.activeSessionId ?? '');
const liveCount = computed(() => state.snapshot?.live.length ?? 0);
const sessionCount = computed(() => session.value?.tabCount ?? state.snapshot?.tabs.length ?? 0);
const newLiveCount = computed(() => state.snapshot?.newLive.length ?? 0);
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
    !state.snapshot?.activeSessionId ||
    pendingSwitchId.value !== null,
);
const applyTitle = computed(() => (diffCount.value > 0 ? t.applyTitle : t.allMatchTitle));

const pendingTarget = computed(
  () => sessions.value.find((item) => item.id === pendingSwitchId.value) ?? null,
);

// В попапе закреплённые всегда показываются: это быстрый список всех вкладок,
// а не панель сессии со сворачиваемой секцией.
const model = computed(() => (snap.value ? buildPaneModel(snap.value, query.value) : null));
const tabsById = computed(
  () => new Map((state.snapshot?.tabs ?? []).map((tab) => [tab.id, tab] as const)),
);
const results = computed<TabRecord[]>(() => {
  const m = model.value;
  if (!m) return [];
  const out: TabRecord[] = [];
  for (const id of m.visibleIds) {
    const tab = tabsById.value.get(id);
    if (tab) out.push(tab);
    if (out.length >= POPUP_MAX_RESULTS) break;
  }
  return out;
});
const matchedCount = computed(() => model.value?.shown ?? 0);
const hasMore = computed(() => matchedCount.value > results.value.length);
const emptyText = computed(() => (query.value.trim() ? t.popupNothingFound : t.popupSessionEmpty));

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
  pendingSwitchId.value = null;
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
  pendingSwitchId.value = null;
  void store.runApply(false);
}

function onRecordClick(tab: TabRecord): void {
  void store.openRecord(tab.id);
}

// ---------- Переключение сессии ----------

function onSessionSelect(event: Event): void {
  const select = event.target as HTMLSelectElement;
  const targetId = select.value;
  const current = activeId.value;
  // Возвращаем визуальное значение: активная сессия сменится только после подтверждения.
  select.value = current;
  if (!targetId || targetId === current || busy.value) return;
  const mode = state.snapshot?.settings.sessionSwitchMode ?? 'ask';
  if (mode === 'ask') {
    pendingSwitchId.value = targetId;
    return;
  }
  void store.runSwitch(targetId, mode === 'save-and-switch');
}

function confirmPendingSwitch(save: boolean): void {
  const targetId = pendingSwitchId.value;
  if (!targetId) return;
  pendingSwitchId.value = null;
  void store.runSwitch(targetId, save);
}

onMounted(() => {
  void store.init();
});
</script>

<template>
  <div class="popup">
    <header class="pop-head">
      <div class="pop-brand">
        <span class="pop-mark" aria-hidden="true">W</span>
        <span class="pop-name">{{ t.brand }}</span>
        <span class="pop-version">v{{ APP_VERSION }}</span>
      </div>
      <select
        v-if="sessions.length > 0"
        class="wt-select pop-session"
        :value="activeId"
        :aria-label="t.sessionSelectAria"
        :title="t.sessionSelectAria"
        :disabled="busy"
        @change="onSessionSelect"
      >
        <option v-for="item in sessions" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    </header>

    <div v-if="!snap" class="pop-state">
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

      <div v-if="pendingTarget" class="pop-switch">
        <div class="pop-switch-title">{{ t.popupSwitchTo }} «{{ pendingTarget.name }}»?</div>
        <div class="pop-switch-actions">
          <button
            type="button"
            class="wt-btn wt-btn-sm wt-btn-primary"
            :disabled="busy"
            @click="confirmPendingSwitch(true)"
          >
            {{ t.popupSwitchSave }}
          </button>
          <button
            type="button"
            class="wt-btn wt-btn-sm wt-btn-danger-outline"
            :disabled="busy"
            @click="confirmPendingSwitch(false)"
          >
            {{ t.popupSwitchNoSave }}
          </button>
          <button type="button" class="wt-btn wt-btn-sm" @click="pendingSwitchId = null">
            {{ t.cancel }}
          </button>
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

      <div class="pop-list" role="list">
        <button
          v-for="tab in results"
          :key="tab.id"
          type="button"
          class="pop-item"
          role="listitem"
          :title="tab.url"
          @click="onRecordClick(tab)"
        >
          <span class="cell-icon">
            <img
              v-if="tab.faviconUrl && !failedFavicons.has(tab.id)"
              class="favicon"
              :src="tab.faviconUrl"
              alt=""
              draggable="false"
              @error="failedFavicons.add(tab.id)"
            />
            <span v-else class="favicon favicon-fallback" :data-hue="faviconHue(tab)" aria-hidden="true">
              {{ faviconLetter(tab) }}
            </span>
          </span>
          <span class="pop-item-main">
            <span class="pop-item-title">{{ tab.title || t.noTitle }}</span>
            <span v-if="tab.url" class="pop-item-url">{{ prettyUrl(tab.url, 64) }}</span>
          </span>
        </button>

        <div v-if="results.length === 0" class="pop-empty wt-muted">{{ emptyText }}</div>
        <div v-else-if="hasMore" class="pop-more wt-muted">{{ t.popupMoreRecords }}</div>
      </div>
    </template>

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

/* ---------- Переключение сессии ---------- */

.pop-switch {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  flex: none;
  margin: 0 var(--wt-sp-5) var(--wt-sp-4);
  padding: var(--wt-sp-4);
  background: var(--wt-warn-soft);
  border: 1px solid var(--wt-border);
  border-radius: var(--wt-radius);
  font-size: var(--wt-font-size-sm);
}

.pop-switch-title {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.pop-switch-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wt-sp-3);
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
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--wt-sp-3) var(--wt-sp-4);
  border-top: 1px solid var(--wt-border);
  background: var(--wt-surface);
}

.pop-item {
  display: flex;
  align-items: center;
  gap: var(--wt-sp-4);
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

.pop-empty,
.pop-more {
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
