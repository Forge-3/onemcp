<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import BarChart from '../components/BarChart.vue';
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
  { value: 7, label: '7 dni' },
  { value: 30, label: '30 dni' },
  { value: 90, label: '90 dni' },
];
const days = ref(30);
const usage = ref<Usage | null>(null);
async function load() {
  usage.value = await get<Usage>(`/v1/usage?days=${days.value}`);
}
onMounted(load);
watch(days, load);

const kpis = computed(() => {
  const u = usage.value;
  const cached = u?.daily.reduce((a, d) => a + d.cached, 0) ?? 0;
  return [
    { label: 'Wywołania', value: u ? u.totals.calls.toLocaleString('pl-PL') : '…' },
    { label: 'Błędy', value: u ? String(u.totals.errors) : '…' },
    { label: 'Koszt', value: u?.totals.cost ?? '…' },
    {
      label: 'Trafienia w cache',
      value: u ? `${u.totals.calls ? Math.round((cached / u.totals.calls) * 100) : 0}%` : '…',
    },
  ];
});

/** Calls per provider as a share of all calls; small providers fold into „pozostałe”. */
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
    ...(rest ? [{ name: 'pozostałe', pct: pct(rest), color: 'bg-line2' }] : []),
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
      sub: d ? `błędy ${d.errors} · cache ${d.cached} · ${d.cost}` : undefined,
    };
  });
});
</script>

<template>
  <PageHeader title="Zużycie" subtitle="Każde wywołanie agenta: koszt, latencja, cache, błędy.">
    <SegControl v-model="days" label="Okno czasu" :options="RANGES" />
  </PageHeader>

  <div class="grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-4">
    <div v-for="k in kpis" :key="k.label" class="bg-panel px-5 py-4">
      <div class="text-[12.5px] text-muted">{{ k.label }}</div>
      <div class="mt-1 text-[28px] font-light tabular-nums">{{ k.value }}</div>
    </div>
  </div>

  <div v-if="share.length" class="card mt-4 flex flex-col gap-3">
    <div class="flex flex-wrap justify-between gap-2">
      <h2 class="card-title">Udział dostawców w wywołaniach</h2>
    </div>
    <div class="flex h-7 gap-0.5" aria-hidden="true">
      <div v-for="p in share" :key="p.name" :class="p.color" :style="{ width: `${p.pct}%` }" />
    </div>
    <ul class="flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px]">
      <li v-for="p in share" :key="p.name" class="flex items-center gap-1.5">
        <span class="h-2.5 w-2.5" :class="p.color" />{{ p.name }}
        <span class="text-muted tabular-nums">{{ p.pct.toLocaleString('pl-PL') }}%</span>
      </li>
    </ul>
  </div>

  <div class="card mt-4">
    <h2 class="card-title mb-3">Wywołania dziennie</h2>
    <BarChart :data="chart" unit="wywołań" :height="200" />
  </div>

  <div class="card mt-4 overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">Według capability</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Capability</th>
          <th>Dostawca</th>
          <th class="text-right">Wywołania</th>
          <th class="text-right">Błędy</th>
          <th class="text-right">p50</th>
          <th class="text-right">p95</th>
          <th class="text-right">Koszt</th>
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
          <td colspan="7" class="font-sans text-muted">Brak wywołań w tym oknie.</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
