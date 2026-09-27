<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import BarChart from '../components/BarChart.vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import { get } from '../lib/api';
import { relTime } from '../lib/format';

interface Balance {
  balance: string;
  mode: string;
  today: string;
  month: string;
  held: string;
  creditLimit: string | null;
  status: string;
}
interface Usage {
  totals: { calls: number; errors: number; cost: string };
  daily: { day: string; calls: number; cost: string; cached: number }[];
  byCapability: { capabilityId: string; calls: number; cost: string; p50Ms: number | null }[];
  recent: {
    at: string;
    capabilityId: string;
    status: string;
    errorCode: string | null;
    latencyMs: number;
    cost: string;
    cached: boolean;
  }[];
}

const balance = ref<Balance | null>(null);
const usage = ref<Usage | null>(null);
const catalogSize = ref<{ providers: number; capabilities: number } | null>(null);

onMounted(async () => {
  const [b, u, c] = await Promise.all([
    get<Balance>('/v1/billing/balance'),
    get<Usage>('/v1/usage?days=14'),
    get<{ capabilities: unknown[] }[]>('/v1/catalog'),
  ]);
  balance.value = b;
  usage.value = u;
  catalogSize.value = {
    providers: c.length,
    capabilities: c.reduce((a, x) => a + x.capabilities.length, 0),
  };
});

const chart = computed(() => {
  const days: { label: string; value: number; sub?: string }[] = [];
  const byDay = new Map((usage.value?.daily ?? []).map((d) => [d.day, d]));
  for (let i = 13; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const d = byDay.get(day);
    days.push({
      label: day,
      value: d?.calls ?? 0,
      sub: d ? `koszt ${d.cost} · cache ${d.cached}` : undefined,
    });
  }
  return days;
});
</script>

<template>
  <PageHeader title="Przegląd" subtitle="Stan konta, zużycie i ostatnie wywołania agentów.">
    <router-link to="/playground" class="btn">▶ Wypróbuj w playground</router-link>
  </PageHeader>

  <div
    v-if="balance?.status === 'restricted'"
    class="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-200"
  >
    Konto ograniczone do darmowych źródeł (ujemne saldo lub spór płatności).
  </div>

  <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
    <StatCard
      label="Saldo"
      :value="balance?.balance ?? '…'"
      :hint="
        balance
          ? `${balance.mode}${balance.creditLimit ? ` · limit ${balance.creditLimit}` : ''} · w trakcie ${balance.held}`
          : ''
      "
    />
    <StatCard
      label="Wydane dziś"
      :value="balance?.today ?? '…'"
      :hint="`w tym miesiącu ${balance?.month ?? '…'}`"
    />
    <StatCard
      label="Wywołania (14 dni)"
      :value="String(usage?.totals.calls ?? '…')"
      :hint="usage ? `błędy ${usage.totals.errors} · koszt ${usage.totals.cost}` : ''"
    />
    <StatCard
      label="Katalog"
      :value="catalogSize ? `${catalogSize.capabilities}` : '…'"
      :hint="catalogSize ? `capabilities od ${catalogSize.providers} dostawców` : ''"
    />
  </div>

  <div class="mt-6 grid gap-4 lg:grid-cols-3">
    <div class="card lg:col-span-2">
      <div class="mb-3 flex items-center justify-between">
        <h2 class="font-semibold">Wywołania dziennie</h2>
        <router-link to="/usage" class="text-xs text-muted hover:text-white"
          >Szczegóły →</router-link
        >
      </div>
      <BarChart :data="chart" unit="wywołań" />
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Najczęściej używane</h2>
      <div v-if="!usage?.byCapability.length" class="text-sm text-muted">
        Brak wywołań. Podłącz agenta albo użyj playground.
      </div>
      <div
        v-for="c in usage?.byCapability.slice(0, 6)"
        :key="c.capabilityId"
        class="flex items-center justify-between border-b border-line/60 py-2 text-sm last:border-0"
      >
        <span class="mono truncate">{{ c.capabilityId }}</span>
        <span class="text-muted tabular-nums">{{ c.calls }} · {{ c.cost }}</span>
      </div>
    </div>
  </div>

  <div class="card mt-6">
    <h2 class="mb-3 font-semibold">Ostatnie wywołania</h2>
    <table class="tbl">
      <thead>
        <tr>
          <th>Kiedy</th>
          <th>Capability</th>
          <th>Status</th>
          <th>Latencja</th>
          <th>Koszt</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in usage?.recent.slice(0, 10)" :key="r.at + r.capabilityId">
          <td class="text-muted">{{ relTime(r.at) }}</td>
          <td class="mono">{{ r.capabilityId }}</td>
          <td>
            <span
              class="badge"
              :class="r.status === 'ok' ? '!text-emerald-300' : '!text-rose-300'"
              >{{ r.status === 'ok' ? (r.cached ? 'ok · cache' : 'ok') : r.errorCode }}</span
            >
          </td>
          <td class="tabular-nums">{{ r.latencyMs }} ms</td>
          <td class="tabular-nums">{{ r.cost }}</td>
        </tr>
        <tr v-if="!usage?.recent.length">
          <td colspan="5" class="text-muted">Brak danych.</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
