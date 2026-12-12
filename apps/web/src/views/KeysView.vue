<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import CopyBlock from '../components/CopyBlock.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, post } from '../lib/api';
import { fmtDate, relTime } from '../lib/format';

interface Key {
  id: string;
  name: string;
  env: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  dailyLimit: string | null;
}

const keys = ref<Key[]>([]);
const name = ref('');
const scopes = ref('*');
const daily = ref('');
const expires = ref<number | null>(null);
const created = ref<string | null>(null);
const error = ref<string | null>(null);

async function load() {
  keys.value = await get<Key[]>('/v1/api-keys');
}

/** Runs a user action and shows its failure in the error note instead of dropping it. */
async function attempt(action: () => Promise<void>) {
  error.value = null;
  try {
    await action();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(() => attempt(load));

async function create() {
  error.value = null;
  try {
    const r = await post<{ key: string }>('/v1/api-keys', {
      name: name.value || 'New key',
      scopes: scopes.value.split(/[\s,]+/).filter(Boolean),
      ...(daily.value ? { dailyLimitUsd: daily.value } : {}),
      ...(expires.value ? { expiresInDays: expires.value } : {}),
    });
    created.value = r.key;
    name.value = '';
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

function rotate(k: Key) {
  return attempt(async () => {
    const r = await post<{ key: string }>(`/v1/api-keys/${k.id}/rotate`);
    created.value = r.key;
    await load();
  });
}

const activeCount = computed(() => keys.value.filter((k) => !k.revokedAt).length);

async function revoke(k: Key) {
  if (!confirm(`Revoke key "${k.name}"? Agents using it lose access immediately.`)) return;
  await attempt(async () => {
    await del(`/v1/api-keys/${k.id}`);
    await load();
  });
}
</script>

<template>
  <PageHeader
    title="API keys"
    subtitle="Format omcp_live_…; we store only an HMAC. Revocation takes effect in the gateway immediately (pub/sub)."
  />
  <div class="card mb-4">
    <h2 class="card-title mb-4">New key</h2>
    <div class="grid gap-3 md:grid-cols-5">
      <div class="md:col-span-2">
        <label class="label">Name</label
        ><input v-model="name" class="input" placeholder="e.g. Analytics agent" />
      </div>
      <div>
        <label class="label">Scopes</label
        ><input v-model="scopes" class="input mono" placeholder="* or search call:nbp.*" />
      </div>
      <div>
        <label class="label">Daily limit (USD)</label
        ><input v-model="daily" class="input" placeholder="none" />
      </div>
      <div>
        <label class="label">Expires after (days)</label
        ><input v-model.number="expires" type="number" min="1" class="input" placeholder="never" />
      </div>
    </div>
    <div class="mt-3 flex items-center gap-3">
      <button class="btn" @click="create">Create key</button>
      <span class="text-xs text-muted"
        >Scopes: <span class="mono">search</span>, <span class="mono">describe</span>,
        <span class="mono">call</span>, <span class="mono">call:&lt;glob&gt;</span>,
        <span class="mono">balance</span>, <span class="mono">*</span></span
      >
    </div>
    <ErrorNote :error="error" class="mt-3" />
    <div v-if="created" class="mt-4 space-y-2">
      <div class="notice-ok">New key: copy it now, it will not be shown again.</div>
      <CopyBlock title="API key" :code="created" />
    </div>
  </div>
  <div class="card overflow-x-auto !p-0">
    <div class="card-head">
      <h2 class="card-title">Organization keys</h2>
      <span class="text-xs text-muted">{{ activeCount }} active</span>
    </div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Name</th>
          <th>Prefix</th>
          <th>Scopes</th>
          <th>Daily limit</th>
          <th>Last used</th>
          <th>Created</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="k in keys" :key="k.id" :class="k.revokedAt ? 'text-muted' : ''">
          <td>
            <span class="flex items-center gap-2">
              <span class="mark" :class="k.revokedAt ? 'bg-line2' : 'bg-cat-lilac'" />{{ k.name }}
              <span v-if="k.revokedAt" class="badge">revoked</span>
              <span v-else-if="k.env === 'test'" class="chip-info">test</span>
            </span>
          </td>
          <td class="font-mono text-xs">{{ k.prefix }}</td>
          <td class="font-mono text-xs">{{ k.scopes.join(' ') }}</td>
          <td>{{ k.dailyLimit ?? '-' }}</td>
          <td class="text-muted">{{ relTime(k.lastUsedAt) }}</td>
          <td class="text-muted">{{ fmtDate(k.createdAt) }}</td>
          <td class="text-right whitespace-nowrap">
            <template v-if="!k.revokedAt">
              <button class="btn-soft mr-1.5" @click="rotate(k)">Rotate</button>
              <button class="btn-danger" @click="revoke(k)">Revoke</button>
            </template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
