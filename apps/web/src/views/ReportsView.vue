<script setup lang="ts">
import { onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { pretty } from '../lib/format';

interface Margin {
  provider: string;
  calls: number;
  billed: string;
  upstreamCost: string;
  margin: string;
  marginPct: number | null;
}
interface Org {
  id: string;
  name: string;
  slug: string;
  billingMode: string;
  status: string;
  members: number;
  keys: number;
}

const margin = ref<Margin[]>([]);
const orgs = ref<Org[]>([]);
const job = ref<unknown>(null);

onMounted(async () => {
  [margin.value, orgs.value] = await Promise.all([
    get<Margin[]>('/v1/admin/reports/margin?days=30'),
    get<Org[]>('/v1/admin/orgs'),
  ]);
});

async function run(path: string) {
  job.value = path.endsWith('verify') ? await get(path) : await post(path);
}
</script>

<template>
  <PageHeader
    title="Raporty operatora"
    subtitle="Marża per dostawca, organizacje, integralność ledgera i audytu."
  >
    <button class="btn-ghost" @click="run('/v1/admin/audit/verify')">
      Weryfikuj łańcuch audytu
    </button>
    <button class="btn-ghost" @click="run('/v1/admin/jobs/reconcile')">
      Rekoncyliacja Redis ↔ ledger
    </button>
  </PageHeader>
  <pre v-if="job" class="mono card mb-5">{{ pretty(job) }}</pre>
  <div class="card mb-5">
    <h2 class="mb-3 font-semibold">Marża (30 dni)</h2>
    <table class="tbl">
      <thead>
        <tr>
          <th>Dostawca</th>
          <th class="text-right">Wywołania</th>
          <th class="text-right">Zafakturowane</th>
          <th class="text-right">Koszt upstream</th>
          <th class="text-right">Marża</th>
          <th class="text-right">%</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="m in margin" :key="m.provider">
          <td>{{ m.provider }}</td>
          <td class="text-right">{{ m.calls }}</td>
          <td class="text-right">{{ m.billed }}</td>
          <td class="text-right">{{ m.upstreamCost }}</td>
          <td class="text-right">{{ m.margin }}</td>
          <td class="text-right">{{ m.marginPct ?? '—' }}</td>
        </tr>
        <tr v-if="!margin.length">
          <td colspan="6" class="text-muted">Brak płatnych wywołań.</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="card">
    <h2 class="mb-3 font-semibold">Organizacje</h2>
    <table class="tbl">
      <thead>
        <tr>
          <th>Nazwa</th>
          <th>Slug</th>
          <th>Tryb</th>
          <th>Status</th>
          <th>Członkowie</th>
          <th>Klucze</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="o in orgs" :key="o.id">
          <td>{{ o.name }}</td>
          <td class="mono">{{ o.slug }}</td>
          <td>{{ o.billingMode }}</td>
          <td>{{ o.status }}</td>
          <td>{{ o.members }}</td>
          <td>{{ o.keys }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
