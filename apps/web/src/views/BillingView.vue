<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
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
    ? 'Płatność przyjęta, saldo zaktualizuje się po potwierdzeniu przez Stripe.'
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

const PRESETS = [
  { value: '10', sub: 'na próbę' },
  { value: '25', sub: 'na start' },
  { value: '100', sub: 'zespół' },
];
const custom = computed(() => !PRESETS.some((p) => p.value === amount.value));
const kindChip: Record<string, string> = {
  topup: 'chip-ok',
  capture: 'chip-warn',
  refund: 'chip-ok',
  dispute: 'chip-err',
  invoice_paid: 'chip-info',
};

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
  <div v-if="info" class="notice-ok mb-4" role="status">{{ info }}</div>

  <div class="grid gap-4 xl:grid-cols-[440px_minmax(0,1fr)]">
    <div
      class="relative flex min-h-[240px] flex-col overflow-hidden bg-accent px-6 py-5 text-white"
    >
      <svg
        width="200"
        height="260"
        viewBox="0 0 200 260"
        class="absolute top-0 right-0"
        aria-hidden="true"
      >
        <polygon points="80,60 200,14 200,260 80,260" fill="#2a4bdb" />
        <polygon points="140,110 200,88 200,260 140,260" fill="#3d5de6" />
      </svg>
      <div class="relative text-[13px] text-accent-soft">
        Dostępne saldo · {{ bal?.mode === 'postpaid' ? 'postpaid' : 'prepaid' }}
      </div>
      <div
        class="relative mt-1.5 text-[56px] leading-none font-light tracking-[-0.03em] tabular-nums"
      >
        {{ bal?.balance ?? '…' }}
      </div>
      <div class="relative mt-2 text-[13px] text-accent-soft">
        w trakcie {{ bal?.held ?? '…' }} · ledger {{ bal?.ledgerBalance ?? '…' }}
      </div>
      <div
        class="relative mt-auto flex flex-wrap gap-x-6 gap-y-1 border-t border-white/30 pt-3 text-[13px]"
      >
        <span
          >Dziś <b class="font-medium">{{ bal?.today ?? '…' }}</b></span
        >
        <span
          >Ten miesiąc <b class="font-medium">{{ bal?.month ?? '…' }}</b></span
        >
        <span v-if="bal?.creditLimit"
          >Limit kredytowy <b class="font-medium">{{ bal.creditLimit }}</b></span
        >
        <router-link to="/policies" class="ml-auto text-cat-amber hover:text-white"
          >Limity</router-link
        >
      </div>
    </div>

    <div class="card flex flex-col gap-3.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="card-title">Doładuj</h2>
        <span class="text-[12.5px] text-muted">{{
          bal?.topupMode === 'demo'
            ? 'Tryb demo: środki bez płatności (BILLING_DEMO_TOPUP)'
            : bal?.topupMode === 'disabled'
              ? 'Płatności online wyłączone'
              : 'Płatność przez Stripe Checkout'
        }}</span>
      </div>
      <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <button
          v-for="a in PRESETS"
          :key="a.value"
          type="button"
          class="flex h-[72px] flex-col items-center justify-center gap-0.5 bg-panel text-fg"
          :class="
            amount === a.value ? 'border-2 border-accent' : 'border border-line2 hover:border-fg'
          "
          :aria-pressed="amount === a.value"
          @click="amount = a.value"
        >
          <span class="text-[22px]">${{ a.value }}</span>
          <span class="text-[11.5px] text-muted">{{ a.sub }}</span>
        </button>
        <label
          class="flex h-[72px] flex-col items-center justify-center gap-0.5 bg-panel px-3"
          :class="custom ? 'border-2 border-accent' : 'border border-line2'"
        >
          <span class="text-[11.5px] text-muted">inna kwota (USD)</span>
          <input
            v-model="amount"
            class="w-full border-0 bg-transparent text-center text-[20px] outline-none"
            inputmode="decimal"
            aria-label="Kwota doładowania w USD"
          />
        </label>
      </div>
      <ErrorNote :error="error" />
      <div class="mt-auto flex flex-wrap items-center gap-3">
        <button
          class="btn-dark !px-5 !py-3 !text-[14.5px]"
          :disabled="bal?.topupMode === 'disabled'"
          @click="topup"
        >
          {{
            bal?.topupMode === 'stripe'
              ? `Zapłać $${amount} przez Stripe →`
              : bal?.topupMode === 'demo'
                ? `Doładuj $${amount} (demo)`
                : 'Płatności wyłączone'
          }}
        </button>
        <span class="text-[12.5px] leading-snug text-fg2">{{
          bal?.topupMode === 'disabled'
            ? 'Środki przyznaje operator platformy (np. w ramach pilotażu).'
            : 'Saldo rośnie po webhooku Stripe z weryfikacją podpisu.'
        }}</span>
      </div>
    </div>
  </div>

  <div class="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
    <div class="card !p-0">
      <div class="card-head">
        <h2 class="card-title">Ledger · ostatnie wpisy</h2>
        <span class="text-xs text-muted">append-only · podwójny zapis</span>
      </div>
      <div class="max-h-[440px] overflow-auto">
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
              <td class="whitespace-nowrap text-muted">{{ fmtDate(e.at) }}</td>
              <td>
                <span :class="kindChip[e.kind] ?? 'badge'">{{ kindLabel[e.kind] ?? e.kind }}</span>
              </td>
              <td class="font-mono text-xs">{{ e.account }}</td>
              <td class="font-mono text-xs">{{ e.capability ?? '' }}</td>
              <td
                class="text-right font-mono text-[12.5px] tabular-nums"
                :class="e.amount.startsWith('-') ? 'text-fg' : 'text-ok-fg'"
              >
                {{ e.amount }}
              </td>
            </tr>
            <tr v-if="!entries.length">
              <td colspan="5" class="text-muted">Brak wpisów.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <div class="card flex flex-col !p-0">
      <div class="card-head"><h2 class="card-title">Faktury (postpaid)</h2></div>
      <table v-if="invoices.length" class="tbl">
        <thead>
          <tr>
            <th>Okres</th>
            <th class="text-right">Kwota</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="i in invoices" :key="i.id">
            <td>{{ i.periodStart.slice(0, 7) }}</td>
            <td class="text-right font-mono text-[12.5px]">{{ i.amount }}</td>
            <td>
              <span :class="i.status === 'paid' ? 'chip-ok' : 'badge'">{{ i.status }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div
        v-else
        class="m-5 mt-0 flex flex-1 flex-col items-center justify-center gap-2.5 border border-dashed border-line2 p-5 text-center"
      >
        <svg
          width="36"
          height="36"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#555a62"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path d="M6 3h9l3 3v15H6z M9 10h6 M9 14h6 M9 18h4" />
        </svg>
        <div class="text-sm">Brak faktur</div>
        <div class="text-[12.5px] leading-normal text-muted">
          Faktury pojawiają się w trybie postpaid z limitem kredytowym.
        </div>
      </div>
    </div>
  </div>
</template>
