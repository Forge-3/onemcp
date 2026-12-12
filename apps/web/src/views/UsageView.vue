<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import BarChart from '../components/BarChart.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import SegControl from '../components/SegControl.vue';
import { get } from '../lib/api';

interface Usage {
  totals: { calls: number; errors: number; cost: string };
  daily: { day: string; calls: number; errors: number; cached: number; cost: string }[];
  byCapability: {
    capabilityId: string;
    provider: string;
    calls: number;
    errors: number;
    cost: string;
    p50Ms: number | null;
    p95Ms: number | null;
  }[];
}

const RANGES = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
];
const days = ref(30);
const usage = ref<Usage | null>(null);
const error = ref<string | null>(null);
async function load() {
  error.value = null;
  try {
    usage.value = await get<Usage>(`/v1/usage?days=${days.value}`);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
watch(days, load);

const kpis = computed(() => {
  const u = usage.value;
  const cached = u?.daily.reduce((a, d) => a + d.cached, 0) ?? 0;
  return [
    { label: 'Calls', value: u ? u.totals.calls.toLocaleString('en-US') : '…' },
    { label: 'Errors', value: u ? String(u.totals.errors) : '…' },
    { label: 'Cost', value: u?.totals.cost ?? '…' },
    {
      label: 'Cache hit rate',
      value: u ? `${u.totals.calls ? Math.round((cached / u.totals.calls) * 100) : 0}%` : '…',
    },
  ];
});

/** Calls per provider as a share of all calls; small providers fold into "other". */
const PALETTE = [
  'bg-cat-sky',
  'bg-cat-amber',
  'bg-cat-lilac',
  'bg-cat-pink',
  'bg-accent',
  'bg-[#e9a63f]',
  'bg-[#8f8ce6]',
];
const share = computed(() => {
  const by = new Map<string, number>();
  for (const c of usage.value?.byCapability ?? [])
    by.set(c.provider, (by.get(c.provider) ?? 0) + c.calls);
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  if (!total) return [];
  const rows = [...by.entries()].sort((a, b) => b[1] - a[1]);
  const head = rows.slice(0, PALETTE.length);
  const rest = rows.slice(PALETTE.length).reduce((a, [, n]) => a + n, 0);
  const pct = (n: number) => Math.round((n / total) * 1000) / 10;
  return [
    ...head.map(([name, n], i) => ({ name, pct: pct(n), color: PALETTE[i]! })),
    ...(rest ? [{ name: 'other', pct: pct(rest), color: 'bg-line2' }] : []),
  ];
});

const chart = computed(() => {
  const byDay = new Map((usage.value?.daily ?? []).map((d) => [d.day, d]));
  return Array.from({ length: days.value }, (_, k) => {
    const day = new Date(Date.now() - (days.value - 1 - k) * 86_400_000).toISOString().slice(0, 10);
    const d = byDay.get(day);
    return {
      label: day,
      value: d?.calls ?? 0,
      sub: d ? `errors ${d.errors} · cache ${d.cached} · ${d.cost}` : undefined,
    };
  });
});
</script>

<template>
  <PageHeader title="Usage" subtitle="Every agent call: cost, latency, cache and errors.">
    <SegControl v-model="days" label="Time window" :options="RANGES" />
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />

  <div class="grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-4">
    <div v-for="k in kpis" :key="k.label" class="bg-panel px-5 py-4">
      <div class="text-[12.5px] text-muted">{{ k.label }}</div>
      <div class="mt-1 text-[28px] font-light tabular-nums">{{ k.value }}</div>
    </div>
  </div>

  <div v-if="share.length" class="card mt-4 flex flex-col gap-3">
    <h2 class="card-title">Share of calls by provider</h2>
    <div class="flex h-7 gap-0.5" aria-hidden="true">
      <div v-for="p in share" :key="p.name" :class="p.color" :style="{ width: `${p.pct}%` }" />
    </div>
    <ul class="flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px]">
      <li v-for="p in share" :key="p.name" class="flex items-center gap-1.5">
        <span class="h-2.5 w-2.5" :class="p.color" />{{ p.name }}
        <span class="text-muted tabular-nums">{{ p.pct.toLocaleString('en-US') }}%</span>
      </li>
    </ul>
  </div>

  <div class="card mt-4">
    <h2 class="card-title mb-3">Calls per day</h2>
    <BarChart :data="chart" unit="calls" :height="200" />
  </div>

  <div class="card mt-4 overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">By capability</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Capability</th>
          <th>Provider</th>
          <th class="text-right">Calls</th>
          <th class="text-right">Errors</th>
          <th class="text-right">p50</th>
          <th class="text-right">p95</th>
          <th class="text-right">Cost</th>
        </tr>
      </thead>
      <tbody class="font-mono text-[12.5px]">
        <tr v-for="c in usage?.byCapability" :key="c.capabilityId">
          <td>{{ c.capabilityId }}</td>
          <td class="font-sans text-[13px] text-fg2">{{ c.provider }}</td>
          <td class="text-right tabular-nums">{{ c.calls }}</td>
          <td class="text-right tabular-nums" :class="c.errors ? 'text-err' : ''">
            {{ c.errors }}
          </td>
          <td class="text-right tabular-nums">{{ c.p50Ms ?? '-' }} ms</td>
          <td class="text-right tabular-nums">{{ c.p95Ms ?? '-' }} ms</td>
          <td class="text-right tabular-nums">{{ c.cost }}</td>
        </tr>
        <tr v-if="usage && !usage.byCapability.length">
          <td colspan="7" class="font-sans text-muted">No calls in this window.</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
