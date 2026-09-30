<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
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
/** Category of an audit action, from its prefix (colour and filter only; the log itself is untouched). */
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
const FILTERS = [
  { value: 'all', label: 'Wszystko' },
  { value: 'access', label: 'Dostęp' },
  { value: 'money', label: 'Rozliczenia' },
  { value: 'catalog', label: 'Katalog' },
];
const filter = ref('all');
const shown = computed(() =>
  filter.value === 'all'
    ? events.value
    : events.value.filter((e) => kindOf(e.action) === filter.value),
);

async function exportJsonl() {
  const res = await fetch(`${API_URL}/v1/audit?format=jsonl&limit=100000`, {
    credentials: 'include',
    headers: SESSION_HEADERS,
  });
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'onemcp-audit.jsonl';
  a.click();
}
</script>

<template>
  <PageHeader
    title="Audyt"
    subtitle="Append-only log z łańcuchem hashy (SHA-256). Każda zmiana kluczy, polityk, credentiali i płatności."
  >
    <button class="btn-soft !px-4 !py-2" @click="exportJsonl">Eksport JSONL (SIEM)</button>
  </PageHeader>
  <div v-if="error" class="card text-sm text-muted">{{ error }}</div>
  <template v-else>
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <SegControl v-model="filter" label="Rodzaj zdarzeń" :options="FILTERS" />
      <span class="ml-auto text-[12.5px] text-muted"
        >{{ shown.length }} z {{ events.length }} wpisów</span
      >
    </div>
    <div class="card overflow-x-auto !p-0">
      <table class="tbl">
        <thead>
          <tr>
            <th>#</th>
            <th>Kiedy</th>
            <th>Zdarzenie</th>
            <th>Kto</th>
            <th>Obiekt</th>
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
            <td colspan="6" class="text-muted">Brak wpisów.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>
