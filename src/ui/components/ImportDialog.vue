<script setup lang="ts">
import { computed } from 'vue';
import { state } from '../store';
import * as store from '../store';
import { t } from '../texts';
import Modal from './Modal.vue';

const dialog = computed(() => {
  const d = state.dialog;
  return d && d.kind === 'import' ? d : null;
});

const counts = computed(() => {
  const data = dialog.value?.file.data;
  if (!data) return null;
  return {
    sessions: Array.isArray(data.sessions) ? data.sessions.length : 0,
    groups: Array.isArray(data.groups) ? data.groups.length : 0,
    tabs: Array.isArray(data.tabs) ? data.tabs.length : 0,
    fields: Array.isArray(data.fields) ? data.fields.length : 0,
    trash: Array.isArray(data.trash) ? data.trash.length : 0,
  };
});

const exportedAt = computed(() => {
  const ts = dialog.value?.file.exportedAt;
  if (typeof ts !== 'number') return '—';
  try {
    return new Date(ts).toLocaleString('ru-RU');
  } catch {
    return String(ts);
  }
});
</script>

<template>
  <Modal v-if="dialog && counts" :title="t.importTitle" @close="store.closeDialog()">
    <p class="import-file">
      <span class="wt-muted">Файл:</span> <strong>{{ dialog.fileName }}</strong>
    </p>
    <dl class="wt-kv">
      <dt>Сессий</dt>
      <dd>{{ counts.sessions }}</dd>
      <dt>Записей</dt>
      <dd>{{ counts.tabs }}</dd>
      <dt>Групп</dt>
      <dd>{{ counts.groups }}</dd>
      <dt>Полей</dt>
      <dd>{{ counts.fields }}</dd>
      <dt>Пакетов корзины</dt>
      <dd>{{ counts.trash }}</dd>
      <dt>Дата экспорта</dt>
      <dd>{{ exportedAt }}</dd>
      <dt v-if="dialog.file.appVersion">Версия WTabs</dt>
      <dd v-if="dialog.file.appVersion">{{ dialog.file.appVersion }}</dd>
    </dl>
    <div class="wt-note wt-note-danger">{{ t.importWarning }}</div>
    <template #footer>
      <button type="button" class="wt-btn" :disabled="state.busy !== null" @click="store.closeDialog()">
        {{ t.cancel }}
      </button>
      <button
        type="button"
        class="wt-btn wt-btn-danger"
        :disabled="state.busy !== null"
        @click="store.confirmImport()"
      >
        {{ t.importReplace }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.import-file {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
