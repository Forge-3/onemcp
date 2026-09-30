<script setup lang="ts">
import { onMounted, ref } from 'vue';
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
onMounted(load);

async function create() {
  error.value = null;
  try {
    const r = await post<{ key: string }>('/v1/api-keys', {
      name: name.value || 'Nowy klucz',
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

async function rotate(k: Key) {
  const r = await post<{ key: string }>(`/v1/api-keys/${k.id}/rotate`);
  created.value = r.key;
  await load();
}

async function revoke(k: Key) {
  if (!confirm(`Unieważnić klucz „${k.name}”? Agenci używający go stracą dostęp natychmiast.`))
    return;
  await del(`/v1/api-keys/${k.id}`);
  await load();
}
</script>

<template>
  <PageHeader
    title="Klucze API"
    subtitle="Format omcp_live_…; przechowujemy tylko HMAC. Unieważnienie działa w gatewayu natychmiast (pub/sub)."
  />
  <div class="card mb-4">
    <h2 class="card-title mb-4">Nowy klucz</h2>
    <div class="grid gap-3 md:grid-cols-5">
      <div class="md:col-span-2">
        <label class="label">Nazwa</label
        ><input v-model="name" class="input" placeholder="np. Agent analityczny" />
      </div>
      <div>
        <label class="label">Scopes</label
        ><input v-model="scopes" class="input mono" placeholder="* lub search call:nbp.*" />
      </div>
      <div>
        <label class="label">Limit dzienny (USD)</label
        ><input v-model="daily" class="input" placeholder="brak" />
      </div>
      <div>
        <label class="label">Wygasa po (dni)</label
        ><input v-model.number="expires" type="number" min="1" class="input" placeholder="nigdy" />
      </div>
    </div>
    <div class="mt-3 flex items-center gap-3">
      <button class="btn" @click="create">Utwórz klucz</button>
      <span class="text-xs text-muted"
        >Scopes: <span class="mono">search</span>, <span class="mono">describe</span>,
        <span class="mono">call</span>, <span class="mono">call:&lt;glob&gt;</span>,
        <span class="mono">balance</span>, <span class="mono">*</span></span
      >
    </div>
    <ErrorNote :error="error" class="mt-3" />
    <div v-if="created" class="mt-4 space-y-2">
      <div class="notice-ok">Nowy klucz: skopiuj go teraz, nie pokażemy go ponownie.</div>
      <CopyBlock title="klucz API" :code="created" />
    </div>
  </div>
  <div class="card overflow-x-auto !p-0">
    <div class="card-head">
      <h2 class="card-title">Klucze organizacji</h2>
      <span class="text-xs text-muted">{{ keys.filter((k) => !k.revokedAt).length }} aktywne</span>
    </div>
    <table class="tbl">
      <thead>
        <tr>
          <th>Nazwa</th>
          <th>Prefiks</th>
          <th>Scopes</th>
          <th>Limit/dzień</th>
          <th>Ostatnio użyty</th>
          <th>Utworzony</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="k in keys" :key="k.id" :class="k.revokedAt ? 'text-muted' : ''">
          <td>
            <span class="flex items-center gap-2">
              <span class="mark" :class="k.revokedAt ? 'bg-line2' : 'bg-cat-lilac'" />{{ k.name }}
              <span v-if="k.revokedAt" class="badge">unieważniony</span>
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
              <button class="btn-soft mr-1.5" @click="rotate(k)">Rotuj</button>
              <button class="btn-danger" @click="revoke(k)">Unieważnij</button>
            </template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
