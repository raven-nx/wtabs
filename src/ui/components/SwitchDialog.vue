<script setup lang="ts">
import { computed, ref } from 'vue';
import { state } from '../store';
import * as store from '../store';
import { diffParts, recordsCount, t, tabsCount } from '../texts';
import Modal from './Modal.vue';

const remember = ref(false);

const dialog = computed(() => {
  const d = state.dialog;
  return d && d.kind === 'switch' ? d : null;
});
const target = computed(() => {
  const id = dialog.value?.targetId;
  if (!id) return null;
  return state.snapshot?.sessions.find((s) => s.id === id) ?? null;
});
const current = computed(() => store.activeSession());
const diff = computed(() => state.snapshot?.diff ?? null);
const parts = computed(() => (diff.value ? diffParts(diff.value) : []));

const title = computed(() => `${t.switchTitlePrefix} «${target.value?.name ?? ''}»?`);
const saveLabel = computed(
  () => `${t.switchSavePrefix} «${current.value?.name ?? ''}» ${t.switchSaveSuffix}`,
);
const currentLine = computed(() => {
  const c = current.value;
  const d = diff.value;
  if (!c || !d) return '';
  return `Сейчас активна «${c.name}»: в браузере ${tabsCount(d.liveCount)}, в сессии ${recordsCount(d.dbCount)}.`;
});
const targetLine = computed(() => {
  const targetSession = target.value;
  if (!targetSession) return '';
  return `${t.switchTargetPrefix} «${targetSession.name}» — ${recordsCount(targetSession.tabCount)}. Вкладки браузера будут заменены вкладками этой сессии.`;
});

function saveAndSwitch(): void {
  const d = dialog.value;
  if (!d) return;
  void store.runSwitch(d.targetId, true, remember.value ? 'save-and-switch' : undefined);
}

function switchWithoutSaving(): void {
  const d = dialog.value;
  if (!d) return;
  void store.runSwitch(d.targetId, false, remember.value ? 'switch-without-saving' : undefined);
}
</script>

<template>
  <Modal v-if="dialog && target" :title="title" @close="store.closeDialog()">
    <p class="dlg-text">{{ currentLine }}</p>
    <p v-if="parts.length > 0" class="dlg-text">Несохранённые изменения: {{ parts.join('; ') }}.</p>
    <p v-else class="dlg-text wt-muted">{{ t.switchNoChanges }}</p>
    <p class="dlg-text">{{ targetLine }}</p>
    <div class="wt-note wt-note-warn">{{ t.switchWithoutSavingWarning }}</div>
    <label class="wt-check">
      <input v-model="remember" type="checkbox" />
      <span>{{ t.switchRemember }}</span>
    </label>
    <template #footer>
      <button type="button" class="wt-btn" @click="store.closeDialog()">{{ t.cancel }}</button>
      <button type="button" class="wt-btn wt-btn-danger-outline" @click="switchWithoutSaving">
        {{ t.switchWithoutSaving }}
      </button>
      <button
        type="button"
        class="wt-btn wt-btn-primary"
        :disabled="current === null"
        @click="saveAndSwitch"
      >
        {{ saveLabel }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.dlg-text {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
