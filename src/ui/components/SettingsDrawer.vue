<script setup lang="ts">
import { computed, ref } from 'vue';
import { UI_KITS, isUiKit } from '../../core/types';
import type { LocalSettings } from '../../core/types';
import { APP_VERSION } from '../../shared/defaults';
import { isGzipSupported } from '../export-bytes';
import { state } from '../store';
import * as store from '../store';
import {
  AUTO_SAVE_MISSING_POLICY_LABELS,
  DISPLAY_LABELS,
  EXPORT_FORMAT_LABELS,
  KIT_HINTS,
  KIT_LABELS,
  SWITCH_MODE_LABELS,
  THEME_LABELS,
  t,
} from '../texts';
import { AUTO_SAVE_MISSING_POLICIES } from '../../shared/defaults';
import type { ExportFormat } from '../texts';

const settings = computed<LocalSettings | null>(() => state.snapshot?.settings ?? null);
const fileInput = ref<HTMLInputElement | null>(null);
const gzipSupported = isGzipSupported();

const THEMES: ReadonlyArray<LocalSettings['theme']> = ['system', 'light', 'dark'];
const KITS = UI_KITS;
const SWITCH_MODES = Object.keys(SWITCH_MODE_LABELS) as Array<LocalSettings['sessionSwitchMode']>;
const AUTO_SAVE_POLICIES = AUTO_SAVE_MISSING_POLICIES;
const EXPORT_FORMATS: ReadonlyArray<ExportFormat> = ['pretty', 'compact'];
const exportFormat = computed<ExportFormat>(() =>
  settings.value?.prettyExport === false ? 'compact' : 'pretty',
);

function setTheme(theme: LocalSettings['theme']): void {
  void store.updateSettings({ theme });
}

function onKitChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (isUiKit(value)) void store.updateSettings({ uiKit: value });
}

function onSwitchModeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  const mode = SWITCH_MODES.find((m) => m === value);
  if (mode) void store.updateSettings({ sessionSwitchMode: mode });
}

function onDisplayChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (value === 'list' || value === 'tabs') void store.updateSettings({ sessionDisplay: value });
}

function onConfirmApplyChange(event: Event): void {
  void store.updateSettings({ confirmApply: (event.target as HTMLInputElement).checked });
}

function onAutoSaveChange(event: Event): void {
  void store.updateSettings({ autoSave: (event.target as HTMLInputElement).checked });
}

function onAutoSavePolicyChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  const policy = AUTO_SAVE_POLICIES.find((p) => p === value);
  if (policy) void store.updateSettings({ autoSaveMissingPolicy: policy });
}

function onIncludeTrashChange(event: Event): void {
  void store.updateSettings({ includeTrashInExport: (event.target as HTMLInputElement).checked });
}

function onCompressExportChange(event: Event): void {
  if (!gzipSupported) return;
  void store.updateSettings({ compressExport: (event.target as HTMLInputElement).checked });
}

function setExportFormat(format: ExportFormat): void {
  void store.updateSettings({ prettyExport: format === 'pretty' });
}

function pickImportFile(): void {
  fileInput.value?.click();
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  await store.prepareImportFromFile(file);
}
</script>

<template>
  <template v-if="state.settingsOpen && settings">
    <div class="drawer-backdrop" @mousedown="state.settingsOpen = false"></div>
    <aside class="drawer" role="dialog" aria-modal="true" :aria-label="t.settingsTitle">
      <header class="drawer-head">
        <h2 class="drawer-title">{{ t.settingsTitle }}</h2>
        <button
          type="button"
          class="wt-icon-btn"
          :title="t.close"
          :aria-label="t.close"
          @click="state.settingsOpen = false"
        >
          ×
        </button>
      </header>

      <div class="drawer-body">
        <section class="section">
          <h3 class="section-title">{{ t.sectionAppearance }}</h3>
          <div class="row">
            <span class="row-label">{{ t.themeLabel }}</span>
            <div class="wt-seg" role="group" :aria-label="t.themeLabel">
              <button
                v-for="theme in THEMES"
                :key="theme"
                type="button"
                :class="{ 'is-active': settings.theme === theme }"
                :aria-pressed="settings.theme === theme"
                @click="setTheme(theme)"
              >
                {{ THEME_LABELS[theme] }}
              </button>
            </div>
          </div>
          <label class="field">
            <span class="row-label">{{ t.kitLabel }}</span>
            <select class="wt-select" :value="settings.uiKit" @change="onKitChange">
              <option v-for="kit in KITS" :key="kit" :value="kit">
                {{ KIT_LABELS[kit] }}
              </option>
            </select>
          </label>
          <div class="hint wt-muted">{{ KIT_HINTS[settings.uiKit] }}</div>
        </section>

        <section class="section">
          <h3 class="section-title">{{ t.sectionSessions }}</h3>
          <label class="field">
            <span class="row-label">{{ t.switchModeLabel }}</span>
            <select class="wt-select" :value="settings.sessionSwitchMode" @change="onSwitchModeChange">
              <option v-for="mode in SWITCH_MODES" :key="mode" :value="mode">
                {{ SWITCH_MODE_LABELS[mode] }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="row-label">{{ t.sessionDisplayLabel }}</span>
            <select class="wt-select" :value="settings.sessionDisplay" @change="onDisplayChange">
              <option value="list">{{ DISPLAY_LABELS.list }}</option>
              <option value="tabs">{{ DISPLAY_LABELS.tabs }}</option>
            </select>
          </label>
        </section>

        <section class="section">
          <h3 class="section-title">{{ t.sectionApply }}</h3>
          <label class="wt-check">
            <input
              type="checkbox"
              :checked="settings.confirmApply"
              @change="onConfirmApplyChange"
            />
            <span>{{ t.confirmApplyLabel }}</span>
          </label>
          <div class="hint wt-muted">{{ t.confirmApplyHint }}</div>
        </section>

        <section class="section">
          <h3 class="section-title">{{ t.sectionAutoSave }}</h3>
          <label class="wt-check">
            <input
              type="checkbox"
              :checked="settings.autoSave"
              @change="onAutoSaveChange"
            />
            <span>{{ t.autoSaveLabel }}</span>
          </label>
          <label class="field">
            <span class="row-label">{{ t.autoSavePolicyLabel }}</span>
            <select class="wt-select" :value="settings.autoSaveMissingPolicy" @change="onAutoSavePolicyChange">
              <option v-for="policy in AUTO_SAVE_POLICIES" :key="policy" :value="policy">
                {{ AUTO_SAVE_MISSING_POLICY_LABELS[policy] }}
              </option>
            </select>
          </label>
        </section>

        <section class="section">
          <h3 class="section-title">{{ t.sectionData }}</h3>
          <div class="data-actions">
            <button type="button" class="wt-btn" :disabled="state.busy !== null" @click="store.exportData()">
              {{ t.exportLabel }}
            </button>
            <button type="button" class="wt-btn" :disabled="state.busy !== null" @click="pickImportFile">
              {{ t.importLabel }}
            </button>
            <input
              ref="fileInput"
              class="file-input"
              type="file"
              accept=".json,.gz,.json.gz,application/json,application/gzip"
              tabindex="-1"
              aria-hidden="true"
              @change="onFileChange"
            />
          </div>
          <label class="wt-check">
            <input
              type="checkbox"
              :checked="settings.includeTrashInExport"
              @change="onIncludeTrashChange"
            />
            <span>{{ t.includeTrashInExportLabel }}</span>
          </label>
          <label class="wt-check" :class="{ 'is-disabled': !gzipSupported }">
            <input
              type="checkbox"
              :checked="gzipSupported && settings.compressExport"
              :disabled="!gzipSupported"
              @change="onCompressExportChange"
            />
            <span>{{ t.compressExportLabel }}</span>
          </label>
          <div v-if="!gzipSupported" class="hint wt-muted">{{ t.compressExportUnsupported }}</div>
          <div class="row">
            <span class="row-label">{{ t.exportFormatLabel }}</span>
            <div class="wt-seg" role="group" :aria-label="t.exportFormatLabel">
              <button
                v-for="format in EXPORT_FORMATS"
                :key="format"
                type="button"
                :class="{ 'is-active': exportFormat === format }"
                :aria-pressed="exportFormat === format"
                @click="setExportFormat(format)"
              >
                {{ EXPORT_FORMAT_LABELS[format] }}
              </button>
            </div>
          </div>
          <div class="hint wt-muted">{{ t.exportFormatHint }}</div>
          <div class="hint wt-muted">{{ t.exportHint }}</div>
          <div class="hint wt-muted">{{ t.importHint }}</div>
        </section>

        <section class="section about">
          <div class="about-version">v{{ APP_VERSION }}</div>
          <div class="hint wt-muted">{{ t.storageNote }}</div>
        </section>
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
  width: min(var(--wt-settings-w), 100vw);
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

.section {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-4);
  padding: var(--wt-sp-5);
  background: var(--wt-surface);
  border: 1px solid var(--wt-border);
  border-radius: var(--wt-radius);
}

.section-title {
  margin: 0;
  font-size: var(--wt-font-size);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--wt-muted);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wt-sp-5);
  flex-wrap: wrap;
}

.row-label {
  font-weight: 500;
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
}

.field .wt-select {
  width: 100%;
  height: auto;
  min-height: var(--wt-control-h);
  padding-top: var(--wt-sp-2);
  padding-bottom: var(--wt-sp-2);
}

.hint {
  font-size: var(--wt-font-size-xs);
}

.data-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wt-sp-4);
}

.wt-check.is-disabled {
  cursor: not-allowed;
  color: var(--wt-muted);
}

.file-input {
  display: none;
}

.about {
  align-items: flex-start;
  gap: var(--wt-sp-2);
}

.about-version {
  font-size: var(--wt-font-size-xs);
  font-weight: 500;
  color: var(--wt-muted);
}
</style>
