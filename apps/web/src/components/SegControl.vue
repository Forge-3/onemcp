<script setup lang="ts" generic="T extends string | number">
/** Segmented control (range pickers, small tab sets): one choice, dark fill on the selected one. */
defineProps<{ options: { value: T; label: string }[]; label: string; small?: boolean }>();
const model = defineModel<T>({ required: true });
</script>

<template>
  <div class="inline-flex border border-fg bg-panel" role="group" :aria-label="label">
    <button
      v-for="o in options"
      :key="String(o.value)"
      type="button"
      class="border-0 px-4 whitespace-nowrap"
      :class="[
        small ? 'py-1.5 text-[12.5px]' : 'py-2 text-[13px]',
        model === o.value ? 'bg-ink text-white' : 'bg-panel text-fg hover:bg-panel2',
      ]"
      :aria-pressed="model === o.value"
      @click="model = o.value"
    >
      {{ o.label }}
    </button>
  </div>
</template>
