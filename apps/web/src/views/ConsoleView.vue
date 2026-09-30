<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import BarChart from '../components/BarChart.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import SegControl from '../components/SegControl.vue';
import TabBar from '../components/TabBar.vue';
import { get } from '../lib/api';
import { consoleBase, fillDays, fmtPct, fmtPosition, fmtTrend, trendTone } from '../lib/analytics';

/**
 * Search console for agents (OMCP-1308): how agents find capabilities. One view, two scopes:
 * `admin` = the whole catalog (platform admin), `developer` = only the capabilities of connectors the
 * signed-in org owns. The scope is decided by the server from the session; the route only picks the door.
 */
const props = defineProps<{ scope: 'admin' | 'developer' }>();

interface Summary {
  capabilities: number | null;
  impressions: number;
  impressionsTrendPct: number | null;
  clicks: number;
  clicksTrendPct: number | null;
  ctrPct: number;
  avgPosition: number | null;
  daily: { day: string; impressions: number; clicks: number }[];
}
interface CapRow {
  capability: string;
  impressions: number;
  clicks: number;
  ctrPct: number;
  avgPosition: number | null;
  avgClickPosition: number | null;
  activeOrgs: number;
  trendPct: number | null;
}
interface QueryRow {
  id: string;
  query: string | null;
  impressions: number;
  clicks: number;
  ctrPct: number;
  avgPosition: number | null;
  activeOrgs: number;
  trendPct: number | null;
  isNew: boolean;
  trending: boolean;
}
interface Queries {
  rows: QueryRow[];
  other: { queries: number; impressions: number; clicks: number } | null;
  minOrgsForText: number | null;
}

type Tab = 'capabilities' | 'queries';
const TABS: { id: Tab; label: string }[] = [
  { id: 'capabilities', label: 'Capabilities' },
  { id: 'queries', label: 'Zapytania' },
];
const RANGES = [
  { value: 7, label: '7 dni' },
  { value: 30, label: '30 dni' },
  { value: 90, label: '90 dni' },
];
const tab = ref<Tab>('capabilities');
const days = ref(30);
const capability = ref<string | null>(null);
const onlyTrending = ref(false);

const summary = ref<Summary | null>(null);
const caps = ref<CapRow[]>([]);
const queries = ref<Queries | null>(null);
const error = ref<string | null>(null);
const loaded = ref(false);

const base = computed(() => consoleBase(props.scope));

async function guard(fn: () => Promise<void>) {
  error.value = null;
  try {
    await fn();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

const loadSummary = () =>
  guard(async () => {
    summary.value = await get<Summary>(`${base.value}/summary?days=${days.value}`);
  });
const loadCaps = () =>
  guard(async () => {
    caps.value = (
      await get<{ rows: CapRow[] }>(`${base.value}/capabilities?days=${days.value}`)
    ).rows;
  });
const loadQueries = () =>
  guard(async () => {
    const q = new URLSearchParams({ days: String(days.value), limit: '100' });
    if (capability.value) q.set('capability', capability.value);
    if (onlyTrending.value) q.set('trending', '1');
    queries.value = await get<Queries>(`${base.value}/queries?${q}`);
  });

async function load() {
  await loadSummary();
  if (tab.value === 'capabilities') await loadCaps();
  else await loadQueries();
  loaded.value = true;
}
onMounted(load);
watch([tab, days, capability, onlyTrending], load);

function drill(cap: string) {
  capability.value = cap;
  tab.value = 'queries';
}

const chart = computed(() =>
  fillDays(summary.value?.daily ?? [], days.value, (r) => r?.impressions ?? 0),
);
const clickChart = computed(() =>
  fillDays(summary.value?.daily ?? [], days.value, (r) => r?.clicks ?? 0),
);

const title = computed(() =>
  props.scope === 'admin' ? 'Konsola agentów (cały katalog)' : 'Konsola API (Twoje capabilities)',
);
const subtitle = computed(() =>
  props.scope === 'admin'
    ? 'Jak agenci znajdują capabilities: wyświetlenia, kliknięcia, pozycja i trendy w całym katalogu.'
    : 'Jak agenci znajdują Twoje API: jakie zapytania do nich prowadzą, na której pozycji i ile razy wywołali.',
);
</script>

<template>
  <PageHeader :title="title" :subtitle="subtitle">
    <SegControl v-model="days" label="Okno czasu" :options="RANGES" />
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />

  <div
    v-if="summary"
    class="mb-4 grid grid-cols-2 gap-px border border-line bg-line md:grid-cols-4"
  >
    <div class="kpi">
      <div class="kpi-label">Wyświetlenia</div>
      <div class="kpi-value !text-3xl">{{ summary.impressions }}</div>
      <div class="kpi-sub" :class="trendTone(summary.impressionsTrendPct)">
        {{ fmtTrend(summary.impressionsTrendPct) }}
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Kliknięcia (wywołania)</div>
      <div class="kpi-value !text-3xl">{{ summary.clicks }}</div>
      <div class="kpi-sub" :class="trendTone(summary.clicksTrendPct)">
        {{ fmtTrend(summary.clicksTrendPct) }}
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">CTR</div>
      <div class="kpi-value !text-3xl">{{ fmtPct(summary.ctrPct) }}</div>
      <div class="kpi-sub text-muted">kliknięcia / wyświetlenia</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Średnia pozycja</div>
      <div class="kpi-value !text-3xl">{{ fmtPosition(summary.avgPosition) }}</div>
      <div class="kpi-sub text-muted">
        <template v-if="summary.capabilities !== null"
          >{{ summary.capabilities }} capabilities</template
        >
        <template v-else>1 = pierwszy wynik</template>
      </div>
    </div>
  </div>

  <div v-if="loaded && summary && summary.impressions === 0" class="card mb-4 text-sm text-muted">
    <template v-if="scope === 'developer' && summary.capabilities === 0">
      Twoja organizacja nie ma jeszcze konektorów. Gdy opublikujesz własne API, zobaczysz tu, jak
      agenci je znajdują.
    </template>
    <template v-else>Brak wyświetleń w tym oknie.</template>
  </div>

  <div v-if="summary && summary.impressions > 0" class="mb-4 grid gap-4 lg:grid-cols-2">
    <div class="card">
      <h2 class="card-title mb-2 flex items-center gap-2">
        <span class="h-2.5 w-2.5 bg-cat-sky" />Wyświetlenia dziennie
      </h2>
      <BarChart :data="chart" label="Wyświetlenia dziennie" color="#8acbf3" />
    </div>
    <div class="card">
      <h2 class="card-title mb-2 flex items-center gap-2">
        <span class="h-2.5 w-2.5 bg-accent" />Kliknięcia dziennie
      </h2>
      <BarChart :data="clickChart" label="Kliknięcia dziennie" />
    </div>
  </div>

  <div class="mb-4 flex flex-wrap items-end gap-3">
    <TabBar v-model="tab" class="flex-1" label="Widok konsoli" :tabs="TABS" />
    <span v-if="capability" class="chip-info flex items-center gap-2 !py-1">
      Filtr: <span class="font-mono">{{ capability }}</span>
      <button class="text-info hover:text-fg" aria-label="Wyczyść filtr" @click="capability = null">
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          aria-hidden="true"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </span>
  </div>

  <div v-if="tab === 'capabilities'" class="card overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">Capabilities w wynikach wyszukiwania</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Capability</th>
          <th class="text-right">Wyświetlenia</th>
          <th class="text-right">Kliknięcia</th>
          <th class="text-right">CTR</th>
          <th class="text-right">Śr. pozycja</th>
          <th class="text-right">Pozycja kliknięć</th>
          <th class="text-right">Org</th>
          <th class="text-right">Trend</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="c in caps" :key="c.capability">
          <td>
            <button
              class="text-left font-mono text-[12.5px] text-accent underline decoration-dotted underline-offset-3"
              @click="drill(c.capability)"
            >
              {{ c.capability }}
            </button>
          </td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ c.impressions }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ c.clicks }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ fmtPct(c.ctrPct) }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">
            {{ fmtPosition(c.avgPosition) }}
          </td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">
            {{ fmtPosition(c.avgClickPosition) }}
          </td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ c.activeOrgs }}</td>
          <td class="text-right font-mono text-[12.5px]" :class="trendTone(c.trendPct)">
            {{ fmtTrend(c.trendPct) }}
          </td>
        </tr>
        <tr v-if="!caps.length">
          <td colspan="8" class="text-muted">Brak danych w tym oknie.</td>
        </tr>
      </tbody>
    </table>
    <p class="px-5 py-3 text-xs text-muted">
      Wyświetlenie = capability zwrócona w wynikach wyszukiwania. Kliknięcie = wywołanie w ciągu 10
      minut od wyszukiwania, które ją zwróciło (ten sam klucz). Pozycja 1 to pierwszy wynik.
    </p>
  </div>

  <div v-else class="card overflow-x-auto !p-0">
    <div class="card-head">
      <h2 class="card-title">Zapytania agentów prowadzące do wyników</h2>
      <label class="flex items-center gap-2 text-[13px] text-fg2">
        <input v-model="onlyTrending" type="checkbox" class="accent-[#1738c9]" /> Tylko trendujące
      </label>
    </div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Zapytanie (oczyszczone)</th>
          <th class="text-right">Wyświetlenia</th>
          <th class="text-right">Kliknięcia</th>
          <th class="text-right">CTR</th>
          <th class="text-right">Śr. pozycja</th>
          <th class="text-right">Org</th>
          <th class="text-right">Trend</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="q in queries?.rows ?? []" :key="q.id">
          <td>
            {{ q.query }}
            <span v-if="q.isNew" class="chip-ok ml-1.5">nowe</span>
            <span v-else-if="q.trending" class="chip-warn ml-1.5">trendujące</span>
          </td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ q.impressions }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ q.clicks }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ fmtPct(q.ctrPct) }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">
            {{ fmtPosition(q.avgPosition) }}
          </td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ q.activeOrgs }}</td>
          <td class="text-right font-mono text-[12.5px]" :class="trendTone(q.trendPct)">
            {{ fmtTrend(q.trendPct) }}
          </td>
        </tr>
        <tr v-if="!(queries?.rows ?? []).length">
          <td colspan="7" class="text-muted">
            {{
              onlyTrending ? 'Brak trendujących zapytań w tym oknie.' : 'Brak zapytań w tym oknie.'
            }}
          </td>
        </tr>
      </tbody>
    </table>
    <p
      v-if="queries?.other && queries.other.queries > 0"
      class="border-t border-hair px-5 pt-3 text-sm text-fg2"
    >
      Inne zapytania: {{ queries.other.queries }} ({{ queries.other.impressions }} wyświetleń,
      {{ queries.other.clicks }} kliknięć). Tekst zapytania pokazujemy dopiero, gdy zadały je co
      najmniej {{ queries.minOrgsForText }} różne organizacje, żeby nie ujawniać pojedynczych
      klientów.
    </p>
    <p class="px-5 py-3 text-xs text-muted">
      Trendujące: co najmniej 5 wyświetleń i wzrost o 50% lub więcej (druga połowa okna względem
      pierwszej). Tekst jest oczyszczany z danych osobowych i przechowywany 90 dni.
    </p>
  </div>
</template>
