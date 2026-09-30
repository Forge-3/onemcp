<script setup lang="ts">
import { ref } from 'vue';

const props = defineProps<{ code: string; title?: string }>();
const copied = ref(false);
async function copy() {
  await navigator.clipboard.writeText(props.code);
  copied.value = true;
  setTimeout(() => (copied.value = false), 1500);
}
</script>

<template>
  <div class="overflow-hidden bg-ink">
    <div
      class="flex items-center justify-between border-b border-ink-line px-4 py-2 text-xs text-ink-muted"
    >
      <span class="font-mono">{{ title }}</span>
      <button class="text-ink-muted hover:text-white" @click="copy">
        {{ copied ? 'Skopiowano' : 'Kopiuj' }}
      </button>
    </div>
    <pre
      class="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed whitespace-pre text-ink-fg"
      >{{ code }}</pre>
  </div>
</template>
