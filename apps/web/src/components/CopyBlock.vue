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
  <div class="overflow-hidden rounded-lg border border-line bg-ink">
    <div
      class="flex items-center justify-between border-b border-line px-3 py-1.5 text-xs text-muted"
    >
      <span>{{ title }}</span>
      <button class="hover:text-white" @click="copy">
        {{ copied ? 'Skopiowano ✓' : 'Kopiuj' }}
      </button>
    </div>
    <pre class="mono overflow-x-auto p-3 whitespace-pre text-slate-200">{{ code }}</pre>
  </div>
</template>
