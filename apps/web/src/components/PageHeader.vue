<script setup lang="ts">
defineProps<{ title: string; subtitle?: string }>();
</script>

<template>
  <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div class="min-w-0 max-w-3xl">
      <h1 class="text-[30px] leading-tight font-normal tracking-[-0.03em]">{{ title }}</h1>
      <p v-if="subtitle" class="mt-1 text-sm leading-relaxed text-muted">{{ subtitle }}</p>
    </div>
    <div class="flex flex-wrap items-center gap-2"><slot /></div>
  </div>
</template>
