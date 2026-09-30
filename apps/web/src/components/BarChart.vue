<script setup lang="ts">
import { computed, ref } from 'vue';

/** Single-series bar chart (calls per day). One series → no legend; hover tooltip; table view below by caller. */
const props = defineProps<{
  data: { label: string; value: number; sub?: string }[];
  height?: number;
  unit?: string;
  label?: string;
  /** Bar colour; defaults to the accent. */
  color?: string;
}>();
const fill = computed(() => props.color ?? '#1738c9');
const H = computed(() => props.height ?? 180);
const max = computed(() => Math.max(1, ...props.data.map((d) => d.value)));
const hover = ref<number | null>(null);
const W = 720;
const barW = computed(() => Math.max(4, Math.min(28, W / Math.max(1, props.data.length) - 4)));
const x = (i: number) => (i + 0.5) * (W / Math.max(1, props.data.length));
const y = (v: number) => H.value - 20 - (v / max.value) * (H.value - 40);
const ticks = computed(() => [0, Math.round(max.value / 2), max.value]);
</script>

<template>
  <div class="relative">
    <svg
      :viewBox="`0 0 ${W} ${H}`"
      class="w-full"
      role="img"
      :aria-label="label ?? 'Wywołania dziennie'"
    >
      <g v-for="t in ticks" :key="t">
        <line :x1="0" :x2="W" :y1="y(t)" :y2="y(t)" stroke="#d5d9df" stroke-width="1" />
        <text :x="2" :y="y(t) - 3" fill="#555a62" font-size="10">{{ t }}</text>
      </g>
      <g v-for="(d, i) in data" :key="d.label" @mouseenter="hover = i" @mouseleave="hover = null">
        <rect
          :x="x(i) - W / data.length / 2"
          y="0"
          :width="W / data.length"
          :height="H"
          fill="transparent"
        />
        <path
          v-if="d.value > 0"
          :d="`M${x(i) - barW / 2},${H - 20} V${y(d.value)} h${barW} V${H - 20} Z`"
          :fill="hover === i ? '#0f2690' : fill"
        />
        <text
          v-if="data.length <= 14 || i % Math.ceil(data.length / 10) === 0"
          :x="x(i)"
          :y="H - 5"
          text-anchor="middle"
          fill="#555a62"
          font-size="10"
        >
          {{ d.label.slice(5) }}
        </text>
      </g>
    </svg>
    <div
      v-if="hover !== null && data[hover]"
      class="pointer-events-none absolute top-0 border border-line bg-panel px-2 py-1 text-xs shadow-md"
      :style="{ left: `calc(${(x(hover) / W) * 100}% - 50px)` }"
    >
      <div class="font-medium">{{ data[hover]!.label }}</div>
      <div>{{ data[hover]!.value }} {{ unit ?? '' }}</div>
      <div v-if="data[hover]!.sub" class="text-muted">{{ data[hover]!.sub }}</div>
    </div>
  </div>
</template>
