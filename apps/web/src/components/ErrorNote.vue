<script setup lang="ts">
defineProps<{ error: string | null }>();
</script>

<template>
  <div
    v-if="error"
    class="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
  >
    {{ error }}
  </div>
</template>
