<script setup lang="ts">
import { onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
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
    <button class="btn-ghost" @click="exportJsonl">Eksport JSONL (SIEM)</button>
  </PageHeader>
  <div v-if="error" class="card text-sm text-muted">{{ error }}</div>
  <div v-else class="card">
    <table class="tbl">
      <thead>
        <tr>
          <th>#</th>
          <th>Kiedy</th>
          <th>Kto</th>
          <th>Akcja</th>
          <th>Obiekt</th>
          <th>Hash</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="e in events" :key="e.seq">
          <td class="mono text-muted">{{ e.seq }}</td>
          <td class="text-muted">{{ fmtDate(e.at) }}</td>
          <td class="mono">{{ e.actor }}</td>
          <td>
            <span class="badge">{{ e.action }}</span>
          </td>
          <td class="mono">{{ e.target }}</td>
          <td class="mono text-muted">{{ e.hash.slice(0, 12) }}…</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
