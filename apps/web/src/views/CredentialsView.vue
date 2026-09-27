<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, post } from '../lib/api';
import { fmtDate } from '../lib/format';

interface Cred {
  id: string;
  name: string;
  label: string | null;
  last4: string | null;
  createdAt: string;
}
interface Connector {
  slug: string;
  name: string;
  auth: { byok: string; credential: string | null; optional: boolean } | null;
  homepage: string | null;
}

const creds = ref<Cred[]>([]);
const connectors = ref<Connector[]>([]);
const name = ref('');
const secret = ref('');
const error = ref<string | null>(null);

async function load() {
  [creds.value, connectors.value] = await Promise.all([
    get<Cred[]>('/v1/credentials'),
    get<Connector[]>('/v1/catalog'),
  ]);
}
onMounted(load);

const byokConnectors = computed(() =>
  connectors.value.filter((c) => c.auth && c.auth.byok !== 'forbidden' && c.auth.credential),
);

async function save() {
  error.value = null;
  try {
    await post('/v1/credentials', { name: name.value, secret: secret.value });
    secret.value = '';
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function remove(c: Cred) {
  if (!confirm(`Usunąć klucz ${c.name}?`)) return;
  await del(`/v1/credentials/${c.id}`);
  await load();
}
</script>

<template>
  <PageHeader
    title="Własne klucze (BYOK)"
    subtitle="Masz własną umowę z dostawcą? Podepnij klucz — nie naliczamy kosztu upstream. Szyfrowanie kopertowe (DEK per sekret, KEK w KMS), sekret nigdy nie wraca do przeglądarki."
  />
  <div class="grid gap-5 lg:grid-cols-2">
    <div class="card">
      <h2 class="mb-3 font-semibold">Dodaj klucz</h2>
      <label class="label">Źródło</label>
      <select v-model="name" class="input">
        <option value="" disabled>wybierz…</option>
        <option v-for="c in byokConnectors" :key="c.slug" :value="c.auth!.credential!">
          {{ c.name }} ({{ c.auth!.credential
          }}{{ c.auth!.byok === 'required' ? ', wymagany' : ', opcjonalny' }})
        </option>
      </select>
      <label class="label mt-3">Klucz API dostawcy</label>
      <input
        v-model="secret"
        class="input mono"
        type="password"
        autocomplete="off"
        placeholder="wklej klucz"
      />
      <ErrorNote :error="error" class="mt-3" />
      <button class="btn mt-3" :disabled="!name || secret.length < 4" @click="save">
        Zapisz zaszyfrowany
      </button>
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Zapisane klucze</h2>
      <table class="tbl">
        <thead>
          <tr>
            <th>Credential</th>
            <th>Końcówka</th>
            <th>Dodany</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in creds" :key="c.id">
            <td class="mono">{{ c.name }}</td>
            <td class="mono">{{ c.last4 }}</td>
            <td class="text-muted">{{ fmtDate(c.createdAt) }}</td>
            <td class="text-right">
              <button class="btn-ghost !text-rose-300" @click="remove(c)">Usuń</button>
            </td>
          </tr>
          <tr v-if="!creds.length">
            <td colspan="4" class="text-muted">
              Brak. Źródła „BYOK wymagany” (np. Etherscan) zadziałają po dodaniu klucza.
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
