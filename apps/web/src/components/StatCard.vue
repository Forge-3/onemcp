<script setup lang="ts">
/** Summary tile. `tone` colours the hint (trend up/down); `accent` adds the brand's clipped corner. */
defineProps<{
  label: string;
  value: string;
  hint?: string;
  tone?: 'ok' | 'warn' | 'err' | 'muted';
  accent?: boolean;
}>();
const toneClass = { ok: 'text-ok', warn: 'text-warn', err: 'text-err', muted: 'text-muted' };
</script>

<template>
  <div class="relative overflow-hidden border border-line bg-panel px-5 py-4">
    <span
      v-if="accent"
      class="absolute top-0 right-0 h-full w-16 bg-cat-sky [clip-path:polygon(40%_0,100%_0,100%_100%,0_100%)]"
      aria-hidden="true"
    />
    <div class="relative text-[12.5px] text-muted">{{ label }}</div>
    <div class="relative mt-1 text-[30px] leading-tight font-light tracking-[-0.02em] tabular-nums">
      {{ value }}
    </div>
    <div v-if="hint" class="relative mt-1 text-[12.5px]" :class="toneClass[tone ?? 'muted']">
      {{ hint }}
    </div>
  </div>
</template>
