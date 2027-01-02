<script setup lang="ts">
import { computed, ref } from 'vue';
import { state } from '../store';
import * as store from '../store';
import { t } from '../texts';
import Modal from './Modal.vue';

const dialog = computed(() => {
  const d = state.dialog;
  return d && d.kind === 'autosave-missing' ? d : null;
});
const remember = ref(false);
</script>

<template>
  <Modal v-if="dialog" :title="`${dialog.missing.length} ${t.autoSaveMissingTitle}`" @close="store.closeDialog()">
    <ul class="list">
      <li v-for="m in dialog.missing" :key="m.recordId" class="item">
        <div class="title">{{ m.title }}</div>
        <div class="url wt-muted">{{ m.url }}</div>
      </li>
    </ul>
    <label class="wt-check remember">
      <input type="checkbox" v-model="remember" />
      <span>Запомнить выбор</span>
    </label>
    <template #footer>
      <button type="button" class="wt-btn" @click="store.resolveAutoSaveMissing('keep', remember)">Оставить как не открытые</button>
      <button type="button" class="wt-btn wt-btn-primary" @click="store.resolveAutoSaveMissing('trash', remember)">В корзину</button>
    </template>
  </Modal>
</template>

<style scoped>
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--wt-sp-3);
  max-height: 240px;
  overflow-y: auto;
}
.item {
  padding: var(--wt-sp-3);
  border: 1px solid var(--wt-border);
  border-radius: var(--wt-radius);
  background: var(--wt-surface);
}
.title {
  font-weight: 600;
}
.url {
  font-size: var(--wt-font-size-xs);
  overflow-wrap: anywhere;
}
.remember {
  margin-top: var(--wt-sp-4);
}
</style>