<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import BarChart from '../components/BarChart.vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import { get, session } from '../lib/api';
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

const firstName = computed(() => {
  const local = session.user?.email.split('@')[0] ?? '';
  return local ? local[0]!.toUpperCase() + local.slice(1) : '';
});
const pct = (a: number, b: number) =>
  b ? (Math.round((a / b) * 1000) / 10).toLocaleString('pl-PL') : '0';
const cachePct = computed(() =>
  pct(usage.value?.daily.reduce((a, d) => a + d.cached, 0) ?? 0, usage.value?.totals.calls ?? 0),
);
const errorPct = computed(() =>
  pct(usage.value?.totals.errors ?? 0, usage.value?.totals.calls ?? 0),
);
const top = computed(() => {
  const rows = usage.value?.byCapability.slice(0, 6) ?? [];
  const max = Math.max(1, ...rows.map((r) => r.calls));
  return rows.map((r) => ({ ...r, w: Math.max(2, Math.round((r.calls / max) * 100)) }));
});
/** Visual share of the 4 meta-tools against the capabilities they stand in for (min. 2% to stay visible). */
const toolShare = computed(() =>
  catalogSize.value
    ? Math.max(2, Math.min(100, (4 / Math.max(4, catalogSize.value.capabilities)) * 100))
    : 0,
);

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
  <PageHeader
    :title="`Dzień dobry${firstName ? `, ${firstName}` : ''}`"
    :subtitle="`Ostatnie 14 dni · ${session.org?.name ?? ''}${balance ? ` · tryb ${balance.mode}` : ''}`"
  >
    <router-link to="/playground" class="btn-ghost !px-4 !py-2">Wypróbuj w Playground</router-link>
    <router-link to="/connect" class="btn">Podłącz agenta</router-link>
  </PageHeader>

  <div v-if="balance?.status === 'restricted'" class="notice-warn mb-5">
    Konto ograniczone do darmowych źródeł (ujemne saldo lub spór płatności).
  </div>

  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
    <StatCard
      accent
      label="Saldo"
      :value="balance?.balance ?? '…'"
      :hint="
        balance
          ? `${balance.mode}${balance.creditLimit ? ` · limit ${balance.creditLimit}` : ''} · w trakcie ${balance.held}`
          : ''
      "
    />
    <StatCard
      label="Wywołania"
      :value="usage ? usage.totals.calls.toLocaleString('pl-PL') : '…'"
      :hint="usage ? `cache ${cachePct} %` : ''"
    />
    <StatCard
      label="Wydatki"
      :value="usage?.totals.cost ?? '…'"
      :hint="balance ? `dziś ${balance.today} · ten miesiąc ${balance.month}` : ''"
    />
    <StatCard
      label="Błędy"
      :value="usage ? String(usage.totals.errors) : '…'"
      :hint="usage ? `${errorPct} % z ${usage.totals.calls.toLocaleString('pl-PL')}` : ''"
      :tone="usage && usage.totals.errors > 0 ? 'warn' : 'muted'"
    />
  </div>

  <div class="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
    <div class="card">
      <div class="mb-3 flex items-center gap-4">
        <h2 class="card-title flex-1">Wywołania dziennie</h2>
        <router-link to="/usage" class="text-[13px]">Szczegóły →</router-link>
      </div>
      <BarChart :data="chart" unit="wywołań" />
    </div>
    <div class="card flex flex-col gap-3.5">
      <h2 class="card-title">Najczęściej używane</h2>
      <div v-if="!usage?.byCapability.length" class="text-sm text-muted">
        Brak wywołań. Podłącz agenta albo użyj Playground.
      </div>
      <div v-for="c in top" :key="c.capabilityId" class="flex flex-col gap-1.5">
        <div class="flex justify-between gap-3 text-[12.5px]">
          <span class="truncate font-mono">{{ c.capabilityId }}</span>
          <span class="shrink-0 text-muted tabular-nums">{{ c.calls }} · {{ c.cost }}</span>
        </div>
        <div class="h-1.5 bg-hair">
          <div class="h-1.5 bg-cat-sky" :style="{ width: `${c.w}%` }" />
        </div>
      </div>
    </div>
  </div>

  <div class="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
    <div class="card overflow-x-auto !p-0">
      <div class="card-head">
        <h2 class="card-title">Ostatnie wywołania</h2>
        <router-link to="/usage" class="text-[13px]">Zużycie →</router-link>
      </div>
      <table class="tbl">
        <thead>
          <tr>
            <th>Kiedy</th>
            <th>Capability</th>
            <th>Status</th>
            <th class="text-right">Latencja</th>
            <th class="text-right">Koszt</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in usage?.recent.slice(0, 8)" :key="r.at + r.capabilityId">
            <td class="whitespace-nowrap text-muted">{{ relTime(r.at) }}</td>
            <td class="font-mono text-[12.5px]">{{ r.capabilityId }}</td>
            <td class="whitespace-nowrap">
              <span class="inline-flex items-center gap-1.5">
                <span
                  class="h-[7px] w-[7px] rounded-full"
                  :class="r.status !== 'ok' ? 'bg-err' : r.cached ? 'bg-accent' : 'bg-ok'"
                  aria-hidden="true"
                />{{ r.status === 'ok' ? (r.cached ? 'cache' : 'ok') : r.errorCode }}
              </span>
            </td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ r.latencyMs }} ms</td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ r.cost }}</td>
          </tr>
          <tr v-if="usage && !usage.recent.length">
            <td colspan="5" class="text-muted">Brak danych.</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="flex flex-col gap-3.5 bg-ink p-6 text-[#f2f3f5]">
      <div class="eyebrow !text-ink-muted">Kontekst Twojego agenta</div>
      <div class="flex items-baseline gap-2.5">
        <span class="text-[52px] leading-none font-light tracking-[-0.03em]">4</span>
        <span class="text-sm text-[#c9cdd3]">narzędzia widzi model</span>
      </div>
      <div v-if="catalogSize" class="flex flex-col gap-1.5">
        <div class="h-2.5 bg-ink-line">
          <div class="h-2.5 bg-cat-amber" :style="{ width: `${toolShare}%` }" />
        </div>
        <div class="flex justify-between text-xs text-ink-muted">
          <span>4 meta-narzędzia</span>
          <span
            >{{ catalogSize.capabilities }} capabilities od
            {{ catalogSize.providers }} dostawców</span
          >
        </div>
      </div>
      <p class="mt-auto text-[13px] leading-normal text-[#c9cdd3]">
        Reszta katalogu nie trafia do kontekstu modelu. Agent dociąga ją przez
        <span class="font-mono text-cat-sky">onemcp_search</span>.
      </p>
    </div>
  </div>
</template>
