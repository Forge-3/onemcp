<script setup lang="ts">
import { onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, put } from '../lib/api';

interface Policy {
  allow: string[];
  deny: string[];
  dailyLimit: string | null;
  monthlyLimit: string | null;
  lowBalanceAlert: string | null;
}
const allow = ref('');
const deny = ref('');
const daily = ref('');
const monthly = ref('');
const lowBal = ref('');
const error = ref<string | null>(null);
const saved = ref(false);

/** API returns formatted USD amounts ("$1,000.00"); the inputs take plain numbers. */
const strip = (v: string | null) => (v ? v.replace('$', '').replace(/,/g, '') : '');
onMounted(async () => {
  const p = await get<Policy>('/v1/policies');
  allow.value = p.allow.join('\n');
  deny.value = p.deny.join('\n');
  daily.value = strip(p.dailyLimit);
  monthly.value = strip(p.monthlyLimit);
  lowBal.value = strip(p.lowBalanceAlert);
});

async function save() {
  error.value = null;
  saved.value = false;
  const list = (s: string) => s.split(/[\s,]+/).filter(Boolean);
  try {
    await put('/v1/policies', {
      allow: list(allow.value),
      deny: list(deny.value),
      dailyLimitUsd: daily.value || null,
      monthlyLimitUsd: monthly.value || null,
      lowBalanceAlertUsd: lowBal.value || null,
    });
    saved.value = true;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <PageHeader
    title="Policies & limits"
    subtitle="Controls for regulated institutions: which sources are allowed and how much an agent can spend. Changes reach the gateway within seconds."
  >
    <button class="btn" @click="save">Save</button>
  </PageHeader>
  <ErrorNote :error="error" class="mb-4" />
  <div v-if="saved" class="notice-ok mb-4" role="status">
    Saved. The gateway refreshed the policy (pub/sub).
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <div class="card">
      <h2 class="card-title mb-4 flex items-center gap-2">
        <span class="mark bg-cat-lilac" />Sources
      </h2>
      <label class="label">Capability allowlist (empty = all)</label>
      <textarea
        v-model="allow"
        rows="6"
        class="input mono"
        placeholder="nbp.*&#10;frankfurter.*&#10;gleif.lei.*"
      />
      <label class="label mt-4">Denylist (takes precedence)</label>
      <textarea v-model="deny" rows="6" class="input mono" placeholder="wikipedia.*" />
      <p class="mt-2 text-xs text-muted">
        Glob: <span class="mono">*</span> matches any string, e.g.
        <span class="mono">etherscan.account.*</span>. Denied sources disappear from onemcp_search
        results.
      </p>
    </div>
    <div class="card space-y-4">
      <h2 class="card-title flex items-center gap-2"><span class="mark bg-cat-pink" />Budget</h2>
      <div>
        <label class="label">Organization daily limit (USD)</label
        ><input v-model="daily" class="input" placeholder="none" />
      </div>
      <div>
        <label class="label">Organization monthly limit (USD)</label
        ><input v-model="monthly" class="input" placeholder="none" />
      </div>
      <div>
        <label class="label">Low balance alert (USD)</label
        ><input v-model="lowBal" class="input" placeholder="none" />
      </div>
      <p class="text-xs text-muted">
        Exceeding a limit → <span class="mono">BUDGET_EXCEEDED</span> error for the agent. Set
        per-key limits under "API keys".
      </p>
    </div>
  </div>
</template>
