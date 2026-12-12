<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import BarChart from '../components/BarChart.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import SegControl from '../components/SegControl.vue';
import TabBar from '../components/TabBar.vue';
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
const TABS: { id: Tab; label: string }[] = [
  { id: 'api', label: 'API' },
  { id: 'searches', label: 'Searches' },
  { id: 'gaps', label: 'Search gaps' },
];
const RANGES = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
];
type GroupBy = 'provider' | 'capability' | 'tag';
const GROUPS: { value: GroupBy; label: string; column: string }[] = [
  { value: 'provider', label: 'Provider', column: 'Provider' },
  { value: 'capability', label: 'Capability', column: 'Capability' },
  { value: 'tag', label: 'Technology', column: 'Technology (tag)' },
];
const GAP_FILTERS = [
  { value: 'active' as const, label: 'Open and planned' },
  { value: 'all' as const, label: 'All statuses' },
];
const tab = ref<Tab>('api');
const days = ref(30);
const groupBy = ref<GroupBy>('provider');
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

const groupColumn = computed(() => GROUPS.find((g) => g.value === groupBy.value)?.column);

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
  const parsed = parseTaskRef(d.taskRef);
  if (!parsed.ok) {
    d.error = 'Task ID must look like OMCP-1234.';
    return;
  }
  d.error = null;
  try {
    await put(`/v1/admin/analytics/gaps/${encodeURIComponent(g.id)}`, {
      status: d.status,
      taskRef: parsed.value,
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
    title="Analytics"
    subtitle="API usage, demand by technology, and what agents search for that the catalog lacks."
  >
    <SegControl v-model="days" label="Time window" :options="RANGES" />
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />

  <div
    v-if="overview"
    class="mb-4 grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4 xl:grid-cols-7"
  >
    <div class="kpi">
      <div class="kpi-label">Calls</div>
      <div class="kpi-value">{{ overview.usage.calls.toLocaleString('en-US') }}</div>
      <div class="kpi-sub" :class="trendTone(overview.usage.callsTrendPct)">
        {{ fmtTrend(overview.usage.callsTrendPct) }}
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Active organizations</div>
      <div class="kpi-value">{{ overview.usage.activeOrgs }}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Errors</div>
      <div class="kpi-value">{{ overview.usage.errorRatePct }}%</div>
      <div class="kpi-sub text-muted">cache {{ overview.usage.cachedPct }}%</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">p95 latency</div>
      <div class="kpi-value">{{ overview.usage.p95Ms ?? '-' }} ms</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Cost</div>
      <div class="kpi-value">{{ overview.usage.cost }}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Searches</div>
      <div class="kpi-value">{{ overview.searches.total.toLocaleString('en-US') }}</div>
      <div class="kpi-sub" :class="trendTone(overview.searches.trendPct)">
        {{ fmtTrend(overview.searches.trendPct) }}
      </div>
    </div>
    <div class="kpi col-span-2 sm:col-span-2 xl:col-span-1">
      <div class="kpi-label">No good match</div>
      <div class="kpi-value">{{ overview.searches.missedPct }}%</div>
      <div class="kpi-sub text-muted">{{ overview.plannedGaps }} planned</div>
    </div>
  </div>

  <TabBar v-model="tab" class="mb-4" label="Analytics section" :tabs="TABS" />

  <!-- API -->
  <template v-if="tab === 'api'">
    <div class="card mb-4">
      <h2 class="card-title mb-2">Calls per day</h2>
      <BarChart :data="usageChart" label="Calls per day" />
    </div>
    <div class="card overflow-x-auto !p-0">
      <div class="card-head flex-wrap">
        <h2 class="card-title">Usage and demand</h2>
        <SegControl v-model="groupBy" small label="Group by" :options="GROUPS" />
      </div>
      <table class="tbl">
        <thead>
          <tr>
            <th>{{ groupColumn }}</th>
            <th class="text-right">Calls</th>
            <th class="text-right">Orgs</th>
            <th class="text-right">Errors</th>
            <th class="text-right">Cache</th>
            <th class="text-right">p50 / p95</th>
            <th class="text-right">Cost</th>
            <th class="text-right">Trend</th>
          </tr>
        </thead>
        <tbody class="font-mono text-[12.5px]">
          <tr v-for="r in apis" :key="r.key">
            <td>
              {{ r.key }}
              <span v-if="groupBy === 'capability'" class="font-sans text-muted"
                >· {{ r.provider }}</span
              >
            </td>
            <td class="text-right tabular-nums">{{ r.calls }}</td>
            <td class="text-right tabular-nums">{{ r.activeOrgs }}</td>
            <td class="text-right tabular-nums">{{ r.errorRatePct }}%</td>
            <td class="text-right tabular-nums">{{ r.cachedPct }}%</td>
            <td class="text-right whitespace-nowrap tabular-nums">
              {{ r.p50Ms ?? '-' }} / {{ r.p95Ms ?? '-' }} ms
            </td>
            <td class="text-right tabular-nums">{{ r.cost }}</td>
            <td class="text-right" :class="trendTone(r.trendPct)">{{ fmtTrend(r.trendPct) }}</td>
          </tr>
          <tr v-if="!apis.length">
            <td colspan="8" class="font-sans text-muted">No calls in this window.</td>
          </tr>
        </tbody>
      </table>
      <p class="px-5 py-3 text-xs text-muted">
        Trend: second half of the window compared with the first. "Technology" is the capability tag
        from the manifest.
      </p>
    </div>
  </template>

  <!-- Searches -->
  <template v-else-if="tab === 'searches'">
    <div class="card mb-4">
      <h2 class="card-title mb-2">Searches per day</h2>
      <BarChart :data="searchChart" label="Searches per day" color="#8acbf3" />
    </div>
    <div class="card overflow-x-auto !p-0">
      <div class="card-head"><h2 class="card-title">Top agent queries</h2></div>
      <table class="tbl">
        <thead>
          <tr>
            <th>Query (sanitized)</th>
            <th class="text-right">Count</th>
            <th class="text-right">Orgs</th>
            <th class="text-right">Avg. results</th>
            <th class="text-right">No good match</th>
            <th>Top result</th>
            <th>Last seen</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in searches" :key="s.id">
            <td>{{ s.query }}</td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ s.searches }}</td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ s.activeOrgs }}</td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">
              {{ s.avgResults ?? '-' }}
            </td>
            <td
              class="text-right font-mono text-[12.5px] tabular-nums"
              :class="s.missedPct >= 50 ? 'text-err' : ''"
            >
              {{ s.missedPct }}%
            </td>
            <td class="font-mono text-xs text-fg2">{{ s.topResult ?? '-' }}</td>
            <td class="whitespace-nowrap text-muted">{{ relTime(s.lastSeen) }}</td>
          </tr>
          <tr v-if="!searches.length">
            <td colspan="7" class="text-muted">No queries with text in this window.</td>
          </tr>
        </tbody>
      </table>
      <p class="px-5 py-3 text-xs text-muted">
        Query text is sanitized in the gateway (emails, addresses, tokens, long numbers), kept for
        90 days and visible to admins only.
        <template v-if="overview?.searches.withoutText"
          >{{ overview.searches.withoutText }} searches without text (organizations with analytics
          disabled).
        </template>
      </p>
    </div>
  </template>

  <!-- Search gaps -->
  <template v-else>
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <p class="max-w-3xl text-[13.5px] text-fg2">
        A ranking of what agents search for that the catalog cannot answer. Searches narrowed by
        filters or by an organization policy are excluded.
      </p>
      <SegControl v-model="gapFilter" small label="Status filter" :options="GAP_FILTERS" />
    </div>
    <p v-if="gaps?.truncated" class="notice-warn mb-4">
      This window has a very large number of searches: term analysis covered the latest 50,000.
    </p>

    <div
      v-for="section in [
        { title: 'Terms missing from the catalog', rows: gaps?.terms ?? [] },
        { title: 'Queries without a good match', rows: gaps?.queries ?? [] },
      ]"
      :key="section.title"
      class="card mb-4 overflow-x-auto !p-0"
    >
      <div class="card-head">
        <h2 class="card-title">{{ section.title }}</h2>
      </div>
      <table class="tbl">
        <thead>
          <tr>
            <th>Priority</th>
            <th>What</th>
            <th class="text-right">Count</th>
            <th class="text-right">Orgs</th>
            <th class="text-right">No results</th>
            <th class="text-right">Trend</th>
            <th>Last seen</th>
            <th>Status and task</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="g in section.rows" :key="g.id">
            <td class="whitespace-nowrap" :class="priorityTone(g.priority)">
              <b class="text-base font-medium">{{ g.priority }}</b>
              <span class="text-xs"> {{ priorityLevel(g.priority) }}</span>
            </td>
            <td>
              <span :class="g.kind === 'term' ? 'font-mono text-[13px]' : ''">{{ g.label }}</span>
              <div v-if="g.samples?.length" class="text-xs text-muted">
                e.g. {{ g.samples.join(' · ') }}
              </div>
              <div v-if="g.closestMatch" class="text-xs text-muted">
                closest: <span class="font-mono">{{ g.closestMatch }}</span>
              </div>
            </td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ g.searches }}</td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ g.activeOrgs }}</td>
            <td class="text-right font-mono text-[12.5px] tabular-nums">{{ g.emptyPct }}%</td>
            <td class="text-right font-mono text-[12.5px]" :class="trendTone(g.trendPct, true)">
              {{ fmtTrend(g.trendPct) }}
            </td>
            <td class="whitespace-nowrap text-muted">{{ relTime(g.lastSeen) }}</td>
            <td>
              <div class="flex items-center gap-1.5">
                <select
                  v-model="ed(g).status"
                  class="input !w-36 !py-1.5"
                  :aria-label="`Status of ${g.label}`"
                >
                  <option v-for="(label, s) in GAP_STATUS_LABEL" :key="s" :value="s">
                    {{ label }}
                  </option>
                </select>
                <input
                  v-model="ed(g).taskRef"
                  class="input !w-28 !py-1.5 font-mono !text-xs"
                  placeholder="OMCP-…"
                  :aria-label="`Task for ${g.label}`"
                />
                <button class="btn-ghost" @click="saveGap(g)">Save</button>
              </div>
              <div v-if="ed(g).error" class="mt-1 text-xs text-err">
                {{ ed(g).error }}
              </div>
            </td>
          </tr>
          <tr v-if="!section.rows.length">
            <td colspan="8" class="text-muted">No search gaps in this window and status.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>
