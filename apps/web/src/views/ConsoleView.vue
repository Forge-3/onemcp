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
  { id: 'queries', label: 'Queries' },
];
const RANGES = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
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
  props.scope === 'admin' ? 'Agent console (whole catalog)' : 'API console (your capabilities)',
);
const subtitle = computed(() =>
  props.scope === 'admin'
    ? 'How agents find capabilities: impressions, clicks, position and trends across the whole catalog.'
    : 'How agents find your API: which queries lead to it, at what position, and how often they call it.',
);
</script>

<template>
  <PageHeader :title="title" :subtitle="subtitle">
    <SegControl v-model="days" label="Time window" :options="RANGES" />
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />

  <div
    v-if="summary"
    class="mb-4 grid grid-cols-2 gap-px border border-line bg-line md:grid-cols-4"
  >
    <div class="kpi">
      <div class="kpi-label">Impressions</div>
      <div class="kpi-value !text-3xl">{{ summary.impressions }}</div>
      <div class="kpi-sub" :class="trendTone(summary.impressionsTrendPct)">
        {{ fmtTrend(summary.impressionsTrendPct) }}
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Clicks (calls)</div>
      <div class="kpi-value !text-3xl">{{ summary.clicks }}</div>
      <div class="kpi-sub" :class="trendTone(summary.clicksTrendPct)">
        {{ fmtTrend(summary.clicksTrendPct) }}
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">CTR</div>
      <div class="kpi-value !text-3xl">{{ fmtPct(summary.ctrPct) }}</div>
      <div class="kpi-sub text-muted">clicks / impressions</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Avg. position</div>
      <div class="kpi-value !text-3xl">{{ fmtPosition(summary.avgPosition) }}</div>
      <div class="kpi-sub text-muted">
        <template v-if="summary.capabilities !== null"
          >{{ summary.capabilities }} capabilities</template
        >
        <template v-else>1 = top result</template>
      </div>
    </div>
  </div>

  <div v-if="loaded && summary && summary.impressions === 0" class="card mb-4 text-sm text-muted">
    <template v-if="scope === 'developer' && summary.capabilities === 0">
      Your organization has no connectors yet. Once you publish your own API, you will see here how
      agents find it.
    </template>
    <template v-else>No impressions in this window.</template>
  </div>

  <div v-if="summary && summary.impressions > 0" class="mb-4 grid gap-4 lg:grid-cols-2">
    <div class="card">
      <h2 class="card-title mb-2 flex items-center gap-2">
        <span class="h-2.5 w-2.5 bg-cat-sky" />Daily impressions
      </h2>
      <BarChart :data="chart" label="Daily impressions" color="#8acbf3" />
    </div>
    <div class="card">
      <h2 class="card-title mb-2 flex items-center gap-2">
        <span class="h-2.5 w-2.5 bg-accent" />Daily clicks
      </h2>
      <BarChart :data="clickChart" label="Daily clicks" />
    </div>
  </div>

  <div class="mb-4 flex flex-wrap items-end gap-3">
    <TabBar v-model="tab" class="flex-1" label="Console view" :tabs="TABS" />
    <span v-if="capability" class="chip-info flex items-center gap-2 !py-1">
      Filter: <span class="font-mono">{{ capability }}</span>
      <button class="text-info hover:text-fg" aria-label="Clear filter" @click="capability = null">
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
    <div class="card-head"><h2 class="card-title">Capabilities in search results</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Capability</th>
          <th class="text-right">Impressions</th>
          <th class="text-right">Clicks</th>
          <th class="text-right">CTR</th>
          <th class="text-right">Avg. position</th>
          <th class="text-right">Click position</th>
          <th class="text-right">Orgs</th>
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
          <td colspan="8" class="text-muted">No data in this window.</td>
        </tr>
      </tbody>
    </table>
    <p class="px-5 py-3 text-xs text-muted">
      Impression = the capability was returned in search results. Click = a call within 10 minutes
      of the search that returned it (same key). Position 1 is the top result.
    </p>
  </div>

  <div v-else class="card overflow-x-auto !p-0">
    <div class="card-head">
      <h2 class="card-title">Agent queries that lead to results</h2>
      <label class="flex items-center gap-2 text-[13px] text-fg2">
        <input v-model="onlyTrending" type="checkbox" class="accent-[#1738c9]" /> Trending only
      </label>
    </div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Query (sanitized)</th>
          <th class="text-right">Impressions</th>
          <th class="text-right">Clicks</th>
          <th class="text-right">CTR</th>
          <th class="text-right">Avg. position</th>
          <th class="text-right">Orgs</th>
          <th class="text-right">Trend</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="q in queries?.rows ?? []" :key="q.id">
          <td>
            {{ q.query }}
            <span v-if="q.isNew" class="chip-ok ml-1.5">new</span>
            <span v-else-if="q.trending" class="chip-warn ml-1.5">trending</span>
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
              onlyTrending ? 'No trending queries in this window.' : 'No queries in this window.'
            }}
          </td>
        </tr>
      </tbody>
    </table>
    <p
      v-if="queries?.other && queries.other.queries > 0"
      class="border-t border-hair px-5 pt-3 text-sm text-fg2"
    >
      Other queries: {{ queries.other.queries }} ({{ queries.other.impressions }} impressions,
      {{ queries.other.clicks }} clicks). Query text is shown only once at least
      {{ queries.minOrgsForText }} different organizations have asked it, so no single customer is
      exposed.
    </p>
    <p class="px-5 py-3 text-xs text-muted">
      Trending: at least 5 impressions and growth of 50% or more (second half of the window vs. the
      first). Text is scrubbed of personal data and kept for 90 days.
    </p>
  </div>
</template>
