<script setup lang="ts">
defineProps<{ label: string; value: string; hint?: string }>();
</script>

<template>
  <div class="card">
    <div class="text-xs tracking-wide text-muted uppercase">{{ label }}</div>
    <div class="mt-2 text-2xl font-bold tabular-nums">{{ value }}</div>
    <div v-if="hint" class="mt-1 text-xs text-muted">{{ hint }}</div>
  </div>
</template>
