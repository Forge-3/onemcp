<script setup lang="ts">
/** onemcp mark: two offset parallelograms (from the site redesign). Decorative. */
defineProps<{ size?: number; dark?: boolean }>();
</script>

<template>
  <svg :width="size ?? 26" :height="size ?? 26" viewBox="0 0 28 28" aria-hidden="true">
    <path d="M3 7 L13 3 V25 L3 21 Z" :fill="dark ? '#8acbf3' : '#1738c9'" />
    <path d="M15 10 L25 6 V22 L15 26 Z" :fill="dark ? '#f2f3f5' : '#1c1e21'" />
  </svg>
</template>
