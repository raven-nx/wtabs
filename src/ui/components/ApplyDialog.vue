<script setup lang="ts">
import { computed } from 'vue';
import { isRestorableUrl, unrestorableReason } from '../../core/plan';
import { state } from '../store';
import * as store from '../store';
import { t, tabsCount } from '../texts';
import Modal from './Modal.vue';

const dialog = computed(() => (state.dialog && state.dialog.kind === 'apply' ? state.dialog : null));
const snap = computed(() => state.snapshot);
const session = computed(() => store.activeSession());
const diff = computed(() => snap.value?.diff ?? null);
const newLive = computed(() => snap.value?.newLive ?? []);
const newLiveShown = computed(() => newLive.value.slice(0, 10));
const newLiveRest = computed(() => Math.max(0, newLive.value.length - 10));

const missingTabs = computed(() => {
  const s = snap.value;
  if (!s) return [];
  const ids = new Set(s.missingIds);
  return s.tabs.filter((tab) => ids.has(tab.id));
});
const restorableMissing = computed(() => missingTabs.value.filter((tab) => isRestorableUrl(tab.url)));
const skippedPreview = computed(() => missingTabs.value.filter((tab) => !isRestorableUrl(tab.url)));
const plannedGroups = computed(() => (snap.value?.groups ?? []).filter((g) => g.id).length);
const closeCount = computed(() => (state.applyAddNewLive ? 0 : newLive.value.length));

const title = computed(() => `${t.applyDialogPrefix} «${session.value?.name ?? ''}» ${t.applyDialogSuffix}`);
</script>

<template>
  <Modal v-if="dialog" :title="title" @close="store.closeDialog()">
    <dl v-if="diff" class="wt-kv apply-summary">
      <dt>{{ t.applyOpen }}</dt>
      <dd>{{ restorableMissing.length }}</dd>
      <dt>{{ t.applyClose }}</dt>
      <dd>
        {{ closeCount }}
        <span v-if="!state.applyAddNewLive && newLive.length > 0" class="wt-muted"> — {{ t.applyCloseNote }}</span>
      </dd>
      <dt>{{ t.applyUpdateUrl }}</dt>
      <dd>{{ diff.urlMismatchCount }}</dd>
      <dt>{{ t.applyPinned }}</dt>
      <dd>{{ diff.pinnedMismatchCount }}</dd>
      <dt>{{ t.applyGroups }}</dt>
      <dd>{{ plannedGroups }}</dd>
    </dl>

    <template v-if="newLive.length > 0">
      <div class="apply-block">
        <div class="apply-block-title">{{ t.applyAddNew }}:</div>
        <ul class="wt-list-plain live-list">
          <li v-for="tab in newLiveShown" :key="tab.nativeId" class="live-item">
            <span class="live-title">{{ tab.title || tab.url || t.noTitle }}</span>
            <span class="live-url wt-muted">{{ tab.url }}</span>
          </li>
          <li v-if="newLiveRest > 0" class="wt-muted">… {{ t.applyMore }} {{ newLiveRest }}</li>
        </ul>
        <label class="wt-check">
          <input v-model="state.applyAddNewLive" type="checkbox" />
          <span>{{ t.applyAddNew }}</span>
        </label>
        <div class="wt-muted apply-hint">{{ t.applyAddNewHint }}</div>
      </div>
    </template>

    <div v-if="skippedPreview.length > 0" class="wt-note wt-note-warn apply-block">
      <div class="apply-block-title">{{ t.applySkippedTitle }}</div>
      <ul class="wt-list-plain">
        <li v-for="tab in skippedPreview" :key="tab.id" class="skip-item">
          {{ tab.title || tab.url }} — <span class="mono">{{ tab.url }}</span>
          <span v-if="unrestorableReason(tab.url)"> ({{ unrestorableReason(tab.url) }})</span>
        </li>
      </ul>
    </div>

    <p class="wt-muted apply-total">
      {{ t.applyOpen }}: {{ restorableMissing.length }} · {{ t.applyClose }}: {{ closeCount }} ·
      {{ tabsCount(diff?.liveCount ?? 0) }} в браузере
    </p>

    <template #footer>
      <button type="button" class="wt-btn" :disabled="state.busy !== null" @click="store.closeDialog()">
        {{ t.cancel }}
      </button>
      <button
        type="button"
        class="wt-btn wt-btn-primary"
        :disabled="state.busy !== null"
        @click="store.runApply(state.applyAddNewLive)"
      >
        {{ state.busy === 'apply' ? t.applying : t.apply }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.apply-summary {
  grid-template-columns: max-content 1fr;
}

.apply-block {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
}

.apply-block-title {
  font-weight: 600;
  font-size: var(--wt-font-size-sm);
}

.apply-hint {
  font-size: var(--wt-font-size-xs);
}

.live-list {
  max-height: calc(var(--wt-row-h) * 5);
  overflow-y: auto;
  border: 1px solid var(--wt-border);
  border-radius: var(--wt-radius);
  padding: var(--wt-sp-2) var(--wt-sp-4);
  background: var(--wt-surface-2);
}

.live-item {
  display: flex;
  align-items: baseline;
  gap: var(--wt-sp-4);
  min-width: 0;
  padding: var(--wt-sp-1) 0;
}

.live-title {
  flex: 0 1 auto;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.live-url {
  flex: 1 1 0;
  min-width: 0;
  font-size: var(--wt-font-size-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.skip-item {
  overflow-wrap: anywhere;
}

.mono {
  font-family: var(--wt-mono);
  font-size: var(--wt-font-size-xs);
}

.apply-total {
  margin: 0;
  font-size: var(--wt-font-size-xs);
}
</style>
