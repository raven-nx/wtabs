<script setup lang="ts">
import { computed } from 'vue';
import { state } from '../store';
import * as store from '../store';
import { t } from '../texts';
import Modal from './Modal.vue';

const dialog = computed(() => {
  const d = state.dialog;
  return d && d.kind === 'confirm' ? d : null;
});
</script>

<template>
  <Modal v-if="dialog" :title="dialog.title" small @close="store.closeDialog()">
    <p class="confirm-text">{{ dialog.message }}</p>
    <template #footer>
      <button type="button" class="wt-btn" @click="store.closeDialog()">{{ t.cancel }}</button>
      <button
        type="button"
        class="wt-btn"
        :class="dialog.danger ? 'wt-btn-danger' : 'wt-btn-primary'"
        @click="store.confirmDialog()"
      >
        {{ dialog.confirmLabel }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.confirm-text {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
