<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import BarChart from '../components/BarChart.vue';
import PageHeader from '../components/PageHeader.vue';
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

const days = ref(30);
const usage = ref<Usage | null>(null);
async function load() {
  usage.value = await get<Usage>(`/v1/usage?days=${days.value}`);
}
onMounted(load);
watch(days, load);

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
    <select v-model.number="days" class="input !w-40">
      <option :value="7">7 dni</option>
      <option :value="30">30 dni</option>
      <option :value="90">90 dni</option>
    </select>
  </PageHeader>
  <div class="card">
    <div class="mb-2 flex gap-6 text-sm">
      <span
        >Wywołania: <b>{{ usage?.totals.calls }}</b></span
      ><span
        >Błędy: <b>{{ usage?.totals.errors }}</b></span
      ><span
        >Koszt: <b>{{ usage?.totals.cost }}</b></span
      >
    </div>
    <BarChart :data="chart" unit="wywołań" :height="200" />
  </div>
  <div class="card mt-5">
    <h2 class="mb-3 font-semibold">Według capability</h2>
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
      <tbody>
        <tr v-for="c in usage?.byCapability" :key="c.capabilityId">
          <td class="mono">{{ c.capabilityId }}</td>
          <td>{{ c.provider }}</td>
          <td class="text-right tabular-nums">{{ c.calls }}</td>
          <td class="text-right tabular-nums">{{ c.errors }}</td>
          <td class="text-right tabular-nums">{{ c.p50Ms ?? '-' }} ms</td>
          <td class="text-right tabular-nums">{{ c.p95Ms ?? '-' }} ms</td>
          <td class="text-right tabular-nums">{{ c.cost }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
