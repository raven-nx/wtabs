<script setup lang="ts">
import { t } from '../texts';

withDefaults(
  defineProps<{
    title: string;
    small?: boolean;
  }>(),
  { small: false },
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();

function onBackdrop(event: MouseEvent): void {
  if (event.target === event.currentTarget) emit('close');
}
</script>

<template>
  <div class="wt-backdrop" @mousedown="onBackdrop">
    <div
      class="wt-modal"
      :class="{ 'wt-modal-sm': small }"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
    >
      <header class="wt-modal-head">
        <h2 class="wt-modal-title">{{ title }}</h2>
        <button
          type="button"
          class="wt-icon-btn"
          :aria-label="t.close"
          :title="t.close"
          @click="emit('close')"
        >
          ×
        </button>
      </header>
      <div class="wt-modal-body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="wt-modal-foot">
        <slot name="footer" />
      </footer>
    </div>
  </div>
</template>
