<script setup lang="ts">
import { onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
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

/** Operator credit grant (OMCP-1107). One idempotency key per opened form: double clicks never credit twice. */
const grantOrg = ref<Org | null>(null);
const grantAmount = ref('');
const grantReason = ref('');
const grantKey = ref('');
const grantError = ref<string | null>(null);
const grantBusy = ref(false);

function openGrant(o: Org) {
  grantOrg.value = o;
  grantAmount.value = '';
  grantReason.value = '';
  grantError.value = null;
  grantKey.value = `ui-${crypto.randomUUID()}`;
}

async function submitGrant() {
  if (!grantOrg.value) return;
  grantBusy.value = true;
  grantError.value = null;
  try {
    job.value = await post(`/v1/admin/orgs/${grantOrg.value.id}/credits`, {
      amountUsd: grantAmount.value.trim(),
      reason: grantReason.value.trim(),
      idempotencyKey: grantKey.value,
    });
    grantOrg.value = null;
  } catch (e) {
    grantError.value = (e as Error).message;
  } finally {
    grantBusy.value = false;
  }
}
</script>

<template>
  <PageHeader
    title="Raporty operatora"
    subtitle="Marża per dostawca, organizacje, integralność ledgera i audytu."
  >
    <button class="btn-soft !px-4 !py-2" @click="run('/v1/admin/audit/verify')">
      Weryfikuj łańcuch audytu
    </button>
    <button class="btn-soft !px-4 !py-2" @click="run('/v1/admin/jobs/reconcile')">
      Rekoncyliacja Redis ↔ ledger
    </button>
  </PageHeader>
  <pre v-if="job" class="code-dark mb-4 !text-xs">{{ pretty(job) }}</pre>
  <div class="card mb-4 overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">Marża (30 dni)</h2></div>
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
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ m.calls }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ m.billed }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ m.upstreamCost }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ m.margin }}</td>
          <td class="text-right font-mono text-[12.5px] tabular-nums">{{ m.marginPct ?? '-' }}</td>
        </tr>
        <tr v-if="!margin.length">
          <td colspan="6" class="text-muted">Brak płatnych wywołań.</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="card overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">Organizacje</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Nazwa</th>
          <th>Slug</th>
          <th>Tryb</th>
          <th>Status</th>
          <th>Członkowie</th>
          <th>Klucze</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="o in orgs" :key="o.id">
          <td>{{ o.name }}</td>
          <td class="font-mono text-xs">{{ o.slug }}</td>
          <td>{{ o.billingMode }}</td>
          <td>
            <span
              :class="
                o.status === 'active'
                  ? 'chip-ok'
                  : o.status === 'suspended'
                    ? 'chip-err'
                    : 'chip-warn'
              "
              >{{ o.status }}</span
            >
          </td>
          <td>{{ o.members }}</td>
          <td>{{ o.keys }}</td>
          <td class="text-right">
            <button class="btn-soft" @click="openGrant(o)">Przyznaj środki</button>
          </td>
        </tr>
      </tbody>
    </table>
    <form
      v-if="grantOrg"
      class="grid gap-3 border-t border-line bg-panel2 p-5 md:grid-cols-4"
      @submit.prevent="submitGrant"
    >
      <div class="card-title md:col-span-4">Przyznaj środki: {{ grantOrg.name }}</div>
      <input
        v-model="grantAmount"
        class="input"
        placeholder="Kwota USD, np. 50"
        inputmode="decimal"
        required
      />
      <input
        v-model="grantReason"
        class="input md:col-span-2"
        placeholder="Powód (widoczny w audycie), np. Pilotaż Q4"
        required
        minlength="3"
      />
      <div class="flex gap-2">
        <button class="btn" :disabled="grantBusy">Przyznaj</button>
        <button type="button" class="btn-ghost" @click="grantOrg = null">Anuluj</button>
      </div>
      <ErrorNote class="md:col-span-4" :error="grantError" />
    </form>
  </div>
</template>
