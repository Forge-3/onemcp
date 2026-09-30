<script setup lang="ts" generic="T extends string">
/** Underlined tabs for switching the main panel of a view. */
defineProps<{ tabs: { id: T; label: string; count?: string | number }[]; label: string }>();
const model = defineModel<T>({ required: true });
</script>

<template>
  <div class="flex flex-wrap border-b border-line2" role="tablist" :aria-label="label">
    <button
      v-for="t in tabs"
      :key="t.id"
      type="button"
      role="tab"
      class="-mb-px flex items-center gap-2 border-0 border-b-2 bg-transparent px-4 py-2.5 text-sm"
      :class="
        model === t.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'
      "
      :aria-selected="model === t.id"
      @click="model = t.id"
    >
      {{ t.label }}
      <span
        v-if="t.count !== undefined"
        class="px-1.5 font-mono text-[11px]"
        :class="model === t.id ? 'bg-accent text-white' : 'bg-line text-fg2'"
        >{{ t.count }}</span
      >
    </button>
  </div>
</template>
