<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import StatCard from '../components/StatCard.vue';
import { get, post } from '../lib/api';
import { fmtDate } from '../lib/format';

interface Balance {
  balance: string;
  ledgerBalance: string;
  held: string;
  mode: string;
  creditLimit: string | null;
  today: string;
  month: string;
  topupMode: string;
}
interface Entry {
  id: string;
  at: string;
  kind: string;
  account: string;
  amount: string;
  capability: string | null;
}
interface Invoice {
  id: string;
  periodStart: string;
  amount: string;
  status: string;
}

const route = useRoute();
const bal = ref<Balance | null>(null);
const entries = ref<Entry[]>([]);
const invoices = ref<Invoice[]>([]);
const amount = ref('10');
const error = ref<string | null>(null);
const info = ref<string | null>(
  route.query.topup === 'success'
    ? 'Płatność przyjęta — saldo zaktualizuje się po potwierdzeniu przez Stripe.'
    : null,
);

async function load() {
  [bal.value, entries.value, invoices.value] = await Promise.all([
    get<Balance>('/v1/billing/balance'),
    get<Entry[]>('/v1/billing/ledger?limit=100'),
    get<Invoice[]>('/v1/billing/invoices'),
  ]);
}
onMounted(load);

async function topup() {
  error.value = null;
  try {
    const r = await post<{ mode: string; url?: string; credited?: string }>('/v1/billing/topups', {
      amountUsd: amount.value,
    });
    if (r.url) location.href = r.url;
    else {
      info.value = `Doładowano ${r.credited} (tryb demo, bez płatności).`;
      await load();
    }
  } catch (e) {
    error.value = (e as Error).message;
  }
}

const kindLabel: Record<string, string> = {
  topup: 'doładowanie',
  capture: 'wywołanie',
  refund: 'zwrot',
  dispute: 'spór',
  invoice_paid: 'faktura opłacona',
};
</script>

<template>
  <PageHeader
    title="Saldo i płatności"
    subtitle="Saldo to suma wpisów w ledgerze podwójnego zapisu (append-only, micro-units). Nic nie ginie i nic nie liczy się dwa razy."
  />
  <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
    <StatCard
      label="Dostępne saldo"
      :value="bal?.balance ?? '…'"
      :hint="`ledger ${bal?.ledgerBalance ?? '…'} · w trakcie ${bal?.held ?? '…'}`"
    />
    <StatCard
      label="Tryb"
      :value="bal?.mode === 'postpaid' ? 'Postpaid' : 'Prepaid'"
      :hint="bal?.creditLimit ? `limit kredytowy ${bal.creditLimit}` : 'doładowania przez Stripe'"
    />
    <StatCard label="Dziś" :value="bal?.today ?? '…'" />
    <StatCard label="Ten miesiąc" :value="bal?.month ?? '…'" />
  </div>

  <div class="mt-5 grid gap-5 lg:grid-cols-3">
    <div class="card">
      <h2 class="mb-3 font-semibold">Doładuj</h2>
      <div class="mb-3 flex gap-2">
        <button
          v-for="a in ['10', '25', '100']"
          :key="a"
          class="btn-ghost"
          :class="amount === a ? '!border-accent' : ''"
          @click="amount = a"
        >
          ${{ a }}
        </button>
      </div>
      <input v-model="amount" class="input" />
      <button
        class="btn mt-3 w-full justify-center"
        :disabled="bal?.topupMode === 'disabled'"
        @click="topup"
      >
        {{
          bal?.topupMode === 'stripe'
            ? 'Zapłać przez Stripe'
            : bal?.topupMode === 'demo'
              ? 'Doładuj (demo)'
              : 'Płatności wyłączone'
        }}
      </button>
      <p class="mt-2 text-xs text-muted">
        {{
          bal?.topupMode === 'demo'
            ? 'Tryb demo: środki dopisywane bez płatności (BILLING_DEMO_TOPUP).'
            : bal?.topupMode === 'disabled'
              ? 'Płatności online nie są włączone. Środki przyznaje operator platformy (np. w ramach pilotażu).'
              : 'Stripe Checkout; saldo po webhooku z weryfikacją podpisu.'
        }}
      </p>
      <ErrorNote :error="error" class="mt-3" />
      <div v-if="info" class="mt-3 text-sm text-emerald-300">{{ info }}</div>
    </div>
    <div class="card lg:col-span-2">
      <h2 class="mb-3 font-semibold">Ledger (ostatnie wpisy)</h2>
      <div class="max-h-96 overflow-auto">
        <table class="tbl">
          <thead>
            <tr>
              <th>Kiedy</th>
              <th>Typ</th>
              <th>Konto</th>
              <th>Capability</th>
              <th class="text-right">Kwota</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in entries" :key="e.id">
              <td class="text-muted">{{ fmtDate(e.at) }}</td>
              <td>{{ kindLabel[e.kind] ?? e.kind }}</td>
              <td class="mono">{{ e.account }}</td>
              <td class="mono">{{ e.capability ?? '' }}</td>
              <td
                class="text-right tabular-nums"
                :class="e.amount.startsWith('-') ? 'text-rose-300' : 'text-emerald-300'"
              >
                {{ e.amount }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
  <div v-if="invoices.length" class="card mt-5">
    <h2 class="mb-3 font-semibold">Faktury (postpaid)</h2>
    <table class="tbl">
      <thead>
        <tr>
          <th>Okres</th>
          <th>Kwota</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="i in invoices" :key="i.id">
          <td>{{ i.periodStart.slice(0, 7) }}</td>
          <td>{{ i.amount }}</td>
          <td>
            <span class="badge">{{ i.status }}</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
