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
const error = ref<string | null>(null);

onMounted(async () => {
  try {
    [margin.value, orgs.value] = await Promise.all([
      get<Margin[]>('/v1/admin/reports/margin?days=30'),
      get<Org[]>('/v1/admin/orgs'),
    ]);
  } catch (e) {
    error.value = (e as Error).message;
  }
});

/** Runs an operator job and shows its raw result; the audit verification is a read (GET). */
async function run(path: string) {
  error.value = null;
  try {
    job.value = path.endsWith('verify') ? await get(path) : await post(path);
  } catch (e) {
    error.value = (e as Error).message;
  }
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
    title="Operator reports"
    subtitle="Margin by provider, organizations, and ledger and audit log integrity."
  >
    <button class="btn-soft !px-4 !py-2" @click="run('/v1/admin/audit/verify')">
      Verify audit chain
    </button>
    <button class="btn-soft !px-4 !py-2" @click="run('/v1/admin/jobs/reconcile')">
      Reconcile Redis ↔ ledger
    </button>
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />
  <pre v-if="job" class="code-dark mb-4 !text-xs">{{ pretty(job) }}</pre>
  <div class="card mb-4 overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">Margin (30 days)</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Provider</th>
          <th class="text-right">Calls</th>
          <th class="text-right">Billed</th>
          <th class="text-right">Upstream cost</th>
          <th class="text-right">Margin</th>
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
          <td colspan="6" class="text-muted">No paid calls yet.</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="card overflow-x-auto !p-0">
    <div class="card-head"><h2 class="card-title">Organizations</h2></div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Name</th>
          <th>Slug</th>
          <th>Mode</th>
          <th>Status</th>
          <th>Members</th>
          <th>Keys</th>
          <th><span class="sr-only">Actions</span></th>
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
            <button class="btn-soft" @click="openGrant(o)">Grant credits</button>
          </td>
        </tr>
      </tbody>
    </table>
    <form
      v-if="grantOrg"
      class="grid gap-3 border-t border-line bg-panel2 p-5 md:grid-cols-4"
      @submit.prevent="submitGrant"
    >
      <div class="card-title md:col-span-4">Grant credits: {{ grantOrg.name }}</div>
      <input
        v-model="grantAmount"
        class="input"
        placeholder="Amount in USD, e.g. 50"
        aria-label="Amount in USD"
        inputmode="decimal"
        required
      />
      <input
        v-model="grantReason"
        class="input md:col-span-2"
        placeholder="Reason (shown in the audit log), e.g. Q4 pilot"
        aria-label="Reason"
        required
        minlength="3"
      />
      <div class="flex gap-2">
        <button class="btn" :disabled="grantBusy">Grant</button>
        <button type="button" class="btn-ghost" @click="grantOrg = null">Cancel</button>
      </div>
      <ErrorNote class="md:col-span-4" :error="grantError" />
    </form>
  </div>
</template>
