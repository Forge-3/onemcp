<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import SegControl from '../components/SegControl.vue';
import { API_URL, get, SESSION_HEADERS } from '../lib/api';
import { fmtDate } from '../lib/format';

interface Ev {
  seq: string;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  payload: unknown;
  hash: string;
}
const events = ref<Ev[]>([]);
const error = ref<string | null>(null);
onMounted(async () => {
  try {
    events.value = await get<Ev[]>('/v1/audit?limit=200');
  } catch (e) {
    error.value = (e as Error).message;
  }
});

type Kind = 'access' | 'money' | 'catalog' | 'deny' | 'other';
/** Category of an audit action, from its prefix (color and filter only; the log itself is untouched). */
function kindOf(action: string): Kind {
  if (/denied|deny/.test(action)) return 'deny';
  if (action.startsWith('billing.')) return 'money';
  if (action.startsWith('catalog.')) return 'catalog';
  if (/^(api_key|credential|policy|org|user|kms)\./.test(action)) return 'access';
  return 'other';
}
const MARK: Record<Kind, string> = {
  access: 'bg-cat-lilac',
  money: 'bg-cat-pink',
  catalog: 'bg-cat-amber',
  deny: 'bg-err',
  other: 'bg-line2',
};
const FILTERS: { value: Kind | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'access', label: 'Access' },
  { value: 'money', label: 'Billing' },
  { value: 'catalog', label: 'Catalog' },
];
const filter = ref<Kind | 'all'>('all');
const shown = computed(() =>
  filter.value === 'all'
    ? events.value
    : events.value.filter((e) => kindOf(e.action) === filter.value),
);

const exportError = ref<string | null>(null);
async function exportJsonl() {
  exportError.value = null;
  try {
    const res = await fetch(`${API_URL}/v1/audit?format=jsonl&limit=100000`, {
      credentials: 'include',
      headers: SESSION_HEADERS,
    });
    if (!res.ok) throw new Error(`Export failed (HTTP ${res.status}).`);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = 'onemcp-audit.jsonl';
    a.click();
    // Defer revoking so the browser has started the download first.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch (e) {
    exportError.value = (e as Error).message;
  }
}
</script>

<template>
  <PageHeader
    title="Audit log"
    subtitle="Append-only, SHA-256 hash-chained log of every change to keys, policies, credentials and payments."
  >
    <button class="btn-soft !px-4 !py-2" @click="exportJsonl">Export JSONL (SIEM)</button>
  </PageHeader>
  <ErrorNote :error="exportError" class="mb-4" />
  <div v-if="error" class="card text-sm text-muted">{{ error }}</div>
  <template v-else>
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <SegControl v-model="filter" label="Event type" :options="FILTERS" />
      <span class="ml-auto text-[12.5px] text-muted"
        >{{ shown.length }} of {{ events.length }} entries</span
      >
    </div>
    <div class="card overflow-x-auto !p-0">
      <table class="tbl">
        <thead>
          <tr>
            <th>#</th>
            <th>When</th>
            <th>Event</th>
            <th>Actor</th>
            <th>Target</th>
            <th>Hash</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in shown" :key="e.seq">
            <td class="font-mono text-xs text-muted">{{ e.seq }}</td>
            <td class="whitespace-nowrap text-muted">{{ fmtDate(e.at) }}</td>
            <td>
              <span class="flex items-center gap-2 font-mono text-[12.5px]"
                ><span class="mark" :class="MARK[kindOf(e.action)]" />{{ e.action }}</span
              >
            </td>
            <td class="text-[12.5px]">{{ e.actor }}</td>
            <td class="font-mono text-xs text-fg2">{{ e.target }}</td>
            <td class="font-mono text-xs text-muted">{{ e.hash.slice(0, 12) }}…</td>
          </tr>
          <tr v-if="!shown.length">
            <td colspan="6" class="text-muted">No entries yet.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>
