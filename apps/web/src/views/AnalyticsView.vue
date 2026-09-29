<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import BarChart from '../components/BarChart.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, put } from '../lib/api';
import {
  fillDays,
  fmtTrend,
  GAP_STATUS_LABEL,
  parseTaskRef,
  priorityLevel,
  priorityTone,
  trendTone,
  type GapStatus,
} from '../lib/analytics';
import { relTime } from '../lib/format';

interface Overview {
  usage: {
    calls: number;
    callsTrendPct: number | null;
    activeOrgs: number;
    errorRatePct: number;
    cachedPct: number;
    p95Ms: number | null;
    cost: string;
  };
  searches: {
    total: number;
    trendPct: number | null;
    activeOrgs: number;
    missedPct: number;
    filtered: number;
    withoutText: number;
  };
  plannedGaps: number;
  daily: {
    usage: { day: string; calls: number; errors: number }[];
    searches: { day: string; searches: number; gaps: number }[];
  };
}
interface ApiRow {
  key: string;
  provider: string | null;
  calls: number;
  activeOrgs: number;
  errorRatePct: number;
  cachedPct: number;
  p50Ms: number | null;
  p95Ms: number | null;
  cost: string;
  trendPct: number | null;
}
interface SearchRow {
  id: string;
  query: string | null;
  searches: number;
  activeOrgs: number;
  avgResults: number | null;
  missedPct: number;
  topResult: string | null;
  lastSeen: string;
}
interface Gap {
  id: string;
  kind: 'query' | 'term';
  label: string;
  searches: number;
  activeOrgs: number;
  emptyPct: number;
  trendPct: number | null;
  lastSeen: string;
  priority: number;
  status: GapStatus;
  taskRef: string | null;
  note: string | null;
  closestMatch?: string | null;
  samples?: string[];
}
interface Gaps {
  truncated: boolean;
  queries: Gap[];
  terms: Gap[];
}

type Tab = 'api' | 'searches' | 'gaps';
const tab = ref<Tab>('api');
const days = ref(30);
const groupBy = ref<'provider' | 'capability' | 'tag'>('provider');
const gapFilter = ref<'active' | 'all'>('active');

const overview = ref<Overview | null>(null);
const apis = ref<ApiRow[]>([]);
const searches = ref<SearchRow[]>([]);
const gaps = ref<Gaps | null>(null);
const error = ref<string | null>(null);

async function guard(fn: () => Promise<void>) {
  error.value = null;
  try {
    await fn();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

const loadOverview = () =>
  guard(async () => {
    overview.value = await get<Overview>(`/v1/admin/analytics/overview?days=${days.value}`);
  });
const loadApis = () =>
  guard(async () => {
    apis.value = (
      await get<{ rows: ApiRow[] }>(
        `/v1/admin/analytics/apis?days=${days.value}&groupBy=${groupBy.value}`,
      )
    ).rows;
  });
const loadSearches = () =>
  guard(async () => {
    searches.value = (
      await get<{ rows: SearchRow[] }>(`/v1/admin/analytics/searches?days=${days.value}&limit=100`)
    ).rows;
  });
const loadGaps = () =>
  guard(async () => {
    const status = gapFilter.value === 'all' ? 'open,planned,covered,ignored' : 'open,planned';
    const loaded = await get<Gaps>(
      `/v1/admin/analytics/gaps?days=${days.value}&status=${status}&limit=100`,
    );
    syncDrafts(loaded);
    gaps.value = loaded;
  });

function loadTab() {
  void loadOverview();
  if (tab.value === 'api') void loadApis();
  else if (tab.value === 'searches') void loadSearches();
  else void loadGaps();
}
onMounted(loadTab);
watch([tab, days, groupBy, gapFilter], loadTab);

const usageChart = computed(() =>
  fillDays(overview.value?.daily.usage ?? [], days.value, (r) => r?.calls ?? 0),
);
const searchChart = computed(() =>
  fillDays(overview.value?.daily.searches ?? [], days.value, (r) => r?.searches ?? 0),
);

const groupLabel = { provider: 'Dostawca', capability: 'Capability', tag: 'Technologia (tag)' };

/** Triage drafts per gap id, filled when the gaps load (never during render). */
const draft = reactive<
  Record<string, { status: GapStatus; taskRef: string; error: string | null }>
>({});
const noDraft = { status: 'open' as GapStatus, taskRef: '', error: null as string | null };
const ed = (g: Gap) => draft[g.id] ?? noDraft;
function syncDrafts(g: Gaps) {
  for (const x of [...g.queries, ...g.terms])
    draft[x.id] = { status: x.status, taskRef: x.taskRef ?? '', error: null };
}
async function saveGap(g: Gap) {
  const d = draft[g.id];
  if (!d) return;
  const ref = parseTaskRef(d.taskRef);
  if (!ref.ok) {
    d.error = 'Numer zadania w formacie OMCP-1234.';
    return;
  }
  d.error = null;
  try {
    await put(`/v1/admin/analytics/gaps/${encodeURIComponent(g.id)}`, {
      status: d.status,
      taskRef: ref.value,
      label: g.label,
    });
    await Promise.all([loadGaps(), loadOverview()]);
  } catch (e) {
    d.error = (e as Error).message;
  }
}
</script>

<template>
  <PageHeader
    title="Analityka"
    subtitle="Użycie API, popyt na technologie i to, czego agenci szukają, a katalog nie ma."
  >
    <select v-model.number="days" class="input !w-40" aria-label="Okno czasu">
      <option :value="7">7 dni</option>
      <option :value="30">30 dni</option>
      <option :value="90">90 dni</option>
    </select>
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />

  <div v-if="overview" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
    <div class="card">
      <div class="text-xs text-muted">Wywołania</div>
      <div class="text-xl font-bold">{{ overview.usage.calls }}</div>
      <div class="text-xs" :class="trendTone(overview.usage.callsTrendPct)">
        {{ fmtTrend(overview.usage.callsTrendPct) }}
      </div>
    </div>
    <div class="card">
      <div class="text-xs text-muted">Aktywne organizacje</div>
      <div class="text-xl font-bold">{{ overview.usage.activeOrgs }}</div>
    </div>
    <div class="card">
      <div class="text-xs text-muted">Błędy</div>
      <div class="text-xl font-bold">{{ overview.usage.errorRatePct }} %</div>
      <div class="text-xs text-muted">cache {{ overview.usage.cachedPct }} %</div>
    </div>
    <div class="card">
      <div class="text-xs text-muted">Latencja p95</div>
      <div class="text-xl font-bold">{{ overview.usage.p95Ms ?? '—' }} ms</div>
    </div>
    <div class="card">
      <div class="text-xs text-muted">Koszt</div>
      <div class="text-xl font-bold">{{ overview.usage.cost }}</div>
    </div>
    <div class="card">
      <div class="text-xs text-muted">Wyszukiwania</div>
      <div class="text-xl font-bold">{{ overview.searches.total }}</div>
      <div class="text-xs" :class="trendTone(overview.searches.trendPct)">
        {{ fmtTrend(overview.searches.trendPct) }}
      </div>
    </div>
    <div class="card">
      <div class="text-xs text-muted">Bez dobrej odpowiedzi</div>
      <div class="text-xl font-bold">{{ overview.searches.missedPct }} %</div>
      <div class="text-xs text-muted">{{ overview.plannedGaps }} zaplanowanych</div>
    </div>
  </div>

  <div class="mb-4 flex gap-2" role="tablist">
    <button
      v-for="t in [
        { id: 'api', label: 'API' },
        { id: 'searches', label: 'Wyszukiwania' },
        { id: 'gaps', label: 'Luki w katalogu' },
      ] as { id: Tab; label: string }[]"
      :key="t.id"
      role="tab"
      :aria-selected="tab === t.id"
      :class="tab === t.id ? 'btn' : 'btn-ghost'"
      @click="tab = t.id"
    >
      {{ t.label }}
    </button>
  </div>

  <!-- API -->
  <template v-if="tab === 'api'">
    <div class="card mb-5">
      <h2 class="mb-2 font-semibold">Wywołania dziennie</h2>
      <BarChart :data="usageChart" label="Wywołania dziennie" />
    </div>
    <div class="card">
      <div class="mb-3 flex items-center justify-between">
        <h2 class="font-semibold">Użycie i popyt</h2>
        <select v-model="groupBy" class="input !w-56" aria-label="Grupowanie">
          <option value="provider">Wg dostawcy</option>
          <option value="capability">Wg capability</option>
          <option value="tag">Wg technologii (tag)</option>
        </select>
      </div>
      <table class="tbl">
        <thead>
          <tr>
            <th>{{ groupLabel[groupBy] }}</th>
            <th class="text-right">Wywołania</th>
            <th class="text-right">Org</th>
            <th class="text-right">Błędy</th>
            <th class="text-right">Cache</th>
            <th class="text-right">p50 / p95</th>
            <th class="text-right">Koszt</th>
            <th class="text-right">Trend</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in apis" :key="r.key">
            <td class="mono">
              {{ r.key }}
              <span v-if="groupBy === 'capability'" class="text-muted">· {{ r.provider }}</span>
            </td>
            <td class="text-right">{{ r.calls }}</td>
            <td class="text-right">{{ r.activeOrgs }}</td>
            <td class="text-right">{{ r.errorRatePct }} %</td>
            <td class="text-right">{{ r.cachedPct }} %</td>
            <td class="text-right">{{ r.p50Ms ?? '—' }} / {{ r.p95Ms ?? '—' }} ms</td>
            <td class="text-right">{{ r.cost }}</td>
            <td class="text-right" :class="trendTone(r.trendPct)">{{ fmtTrend(r.trendPct) }}</td>
          </tr>
          <tr v-if="!apis.length">
            <td colspan="8" class="text-muted">Brak wywołań w tym oknie.</td>
          </tr>
        </tbody>
      </table>
      <p class="mt-2 text-xs text-muted">
        Trend: druga połowa okna względem pierwszej. „Technologia” to tag capability z manifestu.
      </p>
    </div>
  </template>

  <!-- Wyszukiwania -->
  <template v-else-if="tab === 'searches'">
    <div class="card mb-5">
      <h2 class="mb-2 font-semibold">Wyszukiwania dziennie</h2>
      <BarChart :data="searchChart" label="Wyszukiwania dziennie" />
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Najczęstsze zapytania agentów</h2>
      <table class="tbl">
        <thead>
          <tr>
            <th>Zapytanie (oczyszczone)</th>
            <th class="text-right">Razy</th>
            <th class="text-right">Org</th>
            <th class="text-right">Śr. wyników</th>
            <th class="text-right">Bez dobrej odpowiedzi</th>
            <th>Najlepszy wynik</th>
            <th>Ostatnio</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in searches" :key="s.id">
            <td>{{ s.query }}</td>
            <td class="text-right">{{ s.searches }}</td>
            <td class="text-right">{{ s.activeOrgs }}</td>
            <td class="text-right">{{ s.avgResults ?? '—' }}</td>
            <td class="text-right">{{ s.missedPct }} %</td>
            <td class="mono">{{ s.topResult ?? '—' }}</td>
            <td>{{ relTime(s.lastSeen) }}</td>
          </tr>
          <tr v-if="!searches.length">
            <td colspan="7" class="text-muted">Brak zapytań z tekstem w tym oknie.</td>
          </tr>
        </tbody>
      </table>
      <p class="mt-2 text-xs text-muted">
        Tekst jest oczyszczany w gateway (e-maile, adresy, tokeny, długie liczby), przechowywany 90
        dni i widoczny tylko dla administratorów.
        <template v-if="overview?.searches.withoutText"
          >{{ overview.searches.withoutText }} wyszukiwań bez tekstu (org z wyłączoną analityką).
        </template>
      </p>
    </div>
  </template>

  <!-- Luki -->
  <template v-else>
    <div class="mb-3 flex items-center justify-between">
      <p class="text-sm text-muted">
        Ranking tego, czego agenci szukają, a katalog nie umie odpowiedzieć. Wyszukiwania zawężone
        filtrami lub polityką organizacji są pominięte.
      </p>
      <select v-model="gapFilter" class="input !w-52" aria-label="Filtr statusu">
        <option value="active">Otwarte i zaplanowane</option>
        <option value="all">Wszystkie statusy</option>
      </select>
    </div>
    <p v-if="gaps?.truncated" class="mb-3 text-sm text-amber-300">
      Okno ma bardzo dużo wyszukiwań: analiza terminów objęła najnowsze 50 000.
    </p>

    <div
      v-for="section in [
        { title: 'Terminy, których brakuje w katalogu', rows: gaps?.terms ?? [] },
        { title: 'Zapytania bez dobrej odpowiedzi', rows: gaps?.queries ?? [] },
      ]"
      :key="section.title"
      class="card mb-5"
    >
      <h2 class="mb-3 font-semibold">{{ section.title }}</h2>
      <table class="tbl">
        <thead>
          <tr>
            <th>Priorytet</th>
            <th>Co</th>
            <th class="text-right">Razy</th>
            <th class="text-right">Org</th>
            <th class="text-right">Bez wyników</th>
            <th class="text-right">Trend</th>
            <th>Ostatnio</th>
            <th>Status i zadanie</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="g in section.rows" :key="g.id">
            <td :class="priorityTone(g.priority)">
              <b>{{ g.priority }}</b> <span class="text-xs">{{ priorityLevel(g.priority) }}</span>
            </td>
            <td>
              <span :class="g.kind === 'term' ? 'mono' : ''">{{ g.label }}</span>
              <div v-if="g.samples?.length" class="text-xs text-muted">
                np. {{ g.samples.join(' · ') }}
              </div>
              <div v-if="g.closestMatch" class="text-xs text-muted">
                najbliższe: <span class="mono">{{ g.closestMatch }}</span>
              </div>
            </td>
            <td class="text-right">{{ g.searches }}</td>
            <td class="text-right">{{ g.activeOrgs }}</td>
            <td class="text-right">{{ g.emptyPct }} %</td>
            <td class="text-right" :class="trendTone(g.trendPct, true)">
              {{ fmtTrend(g.trendPct) }}
            </td>
            <td>{{ relTime(g.lastSeen) }}</td>
            <td>
              <div class="flex items-center gap-2">
                <select
                  v-model="ed(g).status"
                  class="input !w-36"
                  :aria-label="`Status ${g.label}`"
                >
                  <option v-for="(label, s) in GAP_STATUS_LABEL" :key="s" :value="s">
                    {{ label }}
                  </option>
                </select>
                <input
                  v-model="ed(g).taskRef"
                  class="input !w-28"
                  placeholder="OMCP-…"
                  :aria-label="`Zadanie ${g.label}`"
                />
                <button class="btn-ghost" @click="saveGap(g)">Zapisz</button>
              </div>
              <div v-if="ed(g).error" class="mt-1 text-xs text-rose-300">
                {{ ed(g).error }}
              </div>
            </td>
          </tr>
          <tr v-if="!section.rows.length">
            <td colspan="8" class="text-muted">Brak luk w tym oknie i statusie.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>
