<script setup lang="ts">
import { computed } from 'vue';
import { state } from '../store';
import * as store from '../store';
import { applyReportHeadline, t } from '../texts';
import Modal from './Modal.vue';

const dialog = computed(() => {
  const d = state.dialog;
  return d && d.kind === 'apply-report' ? d : null;
});
</script>

<template>
  <Modal v-if="dialog" :title="dialog.title" @close="store.closeDialog()">
    <p class="report-headline">{{ applyReportHeadline(dialog.report) }}</p>
    <p v-if="dialog.note" class="wt-note">{{ dialog.note }}</p>

    <dl class="wt-kv">
      <dt>{{ t.reportOpened }}</dt>
      <dd>{{ dialog.report.opened }}</dd>
      <dt>{{ t.reportClosed }}</dt>
      <dd>{{ dialog.report.closed }}</dd>
      <dt>{{ t.reportGrouped }}</dt>
      <dd>{{ dialog.report.grouped }}</dd>
      <dt>{{ t.reportPinned }}</dt>
      <dd>{{ dialog.report.pinnedUpdated }}</dd>
      <template v-if="dialog.report.skipped.length > 0">
        <dt>{{ t.reportSkipped }}</dt>
        <dd>{{ dialog.report.skipped.length }}</dd>
      </template>
    </dl>

    <div v-if="dialog.report.skipped.length > 0" class="wt-note wt-note-warn">
      <div class="report-subtitle">{{ t.reportSkipped }}</div>
      <ul class="wt-list-plain report-list">
        <li v-for="item in dialog.report.skipped" :key="item.recordId">
          <span class="mono">{{ item.url || '—' }}</span> — {{ item.reason }}
        </li>
      </ul>
    </div>

    <div v-if="dialog.report.warnings.length > 0" class="wt-note wt-note-warn">
      <div class="report-subtitle">{{ t.reportWarnings }}</div>
      <ul class="wt-list-plain report-list">
        <li v-for="(warning, index) in dialog.report.warnings" :key="index">{{ warning }}</li>
      </ul>
    </div>

    <template #footer>
      <button type="button" class="wt-btn wt-btn-primary" @click="store.closeDialog()">{{ t.ok }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.report-headline {
  margin: 0;
  font-weight: 600;
}

.report-subtitle {
  font-weight: 600;
  margin-bottom: var(--wt-sp-2);
}

.report-list {
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-2);
  overflow-wrap: anywhere;
}

.mono {
  font-family: var(--wt-mono);
  font-size: var(--wt-font-size-xs);
}
</style>
