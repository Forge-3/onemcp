<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, post } from '../lib/api';
import { chevronClip, fmtDate } from '../lib/format';

interface Cred {
  id: string;
  name: string;
  label: string | null;
  last4: string | null;
  createdAt: string;
}
/** Subset of the `/v1/catalog` response that this view needs. */
interface Connector {
  slug: string;
  name: string;
  auth: { byok: string; credential: string | null } | null;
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

/** Row shortcut: preselect the source in the form and move focus to the secret field. */
function pickSource(c: Connector) {
  name.value = c.auth!.credential!;
  document.getElementById('cred-secret')?.focus();
}
const saved = (c: Connector) => creds.value.find((x) => x.name === c.auth?.credential) ?? null;
const orphans = computed(() =>
  creds.value.filter((x) => !byokConnectors.value.some((c) => c.auth?.credential === x.name)),
);
const steps = [
  { title: 'Your key', text: 'pasted once, over TLS', cls: 'bg-cat-amber text-ink' },
  { title: 'DEK encryption', text: 'a random data key per secret', cls: 'bg-ink-line' },
  { title: 'DEK wrapped in KMS', text: 'master key kept outside the database', cls: 'bg-ink-line' },
  {
    title: 'Used in the gateway',
    text: 'decrypted only for the duration of a call',
    cls: 'bg-accent',
  },
];
const chevron = (i: number) => chevronClip(i, steps.length);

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
  if (!confirm(`Delete key ${c.name}?`)) return;
  await del(`/v1/credentials/${c.id}`);
  await load();
}
</script>

<template>
  <PageHeader
    title="Your keys (BYOK)"
    subtitle="Have your own contract with a provider? Add your key and we won't charge the upstream cost."
  />

  <div class="mb-4 flex flex-col gap-4 bg-ink2 px-6 py-5 text-[#f2f3f5]">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 class="text-[15px] font-medium">How we protect your key</h2>
      <span class="text-[12.5px] text-ink-muted"
        >the secret never goes back to the browser, the agent or the logs</span
      >
    </div>
    <ol class="grid gap-1 sm:grid-cols-2 xl:grid-cols-4">
      <li
        v-for="(st, i) in steps"
        :key="st.title"
        class="flex flex-col gap-1 py-4 pr-7"
        :class="[st.cls, i === 0 ? 'pl-4' : 'pl-7']"
        :style="{ clipPath: chevron(i) }"
      >
        <span class="font-mono text-[11px] opacity-80">0{{ i + 1 }}</span>
        <span class="text-[14.5px] font-medium">{{ st.title }}</span>
        <span class="text-xs opacity-80">{{ st.text }}</span>
      </li>
    </ol>
  </div>

  <div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
    <div class="card overflow-x-auto !p-0">
      <div class="card-head"><h2 class="card-title">Sources that accept your own key</h2></div>
      <table class="tbl">
        <thead>
          <tr>
            <th>Source</th>
            <th>Key</th>
            <th>Status</th>
            <th>Added</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in byokConnectors" :key="c.slug">
            <td>
              <span class="flex items-center gap-2.5">
                <span
                  class="mark"
                  :class="c.auth!.byok === 'required' ? 'bg-cat-lilac' : 'bg-cat-amber'"
                />
                <span>
                  <span class="block">{{ c.name }}</span>
                  <span class="block text-xs text-muted">{{
                    c.auth!.byok === 'required'
                      ? 'required'
                      : 'optional, platform key used otherwise'
                  }}</span>
                </span>
              </span>
            </td>
            <td class="font-mono text-xs">{{ c.auth!.credential }}</td>
            <td>
              <span v-if="saved(c)" class="chip-ok">active ••••{{ saved(c)!.last4 }}</span>
              <span v-else-if="c.auth!.byok === 'required'" class="chip-warn">no key</span>
              <span v-else class="badge">platform key</span>
            </td>
            <td class="whitespace-nowrap text-muted">
              {{ saved(c) ? fmtDate(saved(c)!.createdAt) : '' }}
            </td>
            <td class="text-right whitespace-nowrap">
              <button v-if="saved(c)" class="btn-danger" @click="remove(saved(c)!)">Delete</button>
              <button v-else class="btn-soft" @click="pickSource(c)">Add key</button>
            </td>
          </tr>
          <tr v-for="c in orphans" :key="c.id">
            <td class="text-muted">(source unavailable)</td>
            <td class="font-mono text-xs">{{ c.name }}</td>
            <td>
              <span class="chip-ok">••••{{ c.last4 }}</span>
            </td>
            <td class="text-muted">{{ fmtDate(c.createdAt) }}</td>
            <td class="text-right">
              <button class="btn-danger" @click="remove(c)">Delete</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <form class="card flex flex-col gap-3.5" @submit.prevent="save">
      <h2 class="card-title">Add key</h2>
      <div>
        <label class="label" for="cred-name">Source</label>
        <select id="cred-name" v-model="name" class="input">
          <option value="" disabled>choose…</option>
          <option v-for="c in byokConnectors" :key="c.slug" :value="c.auth!.credential!">
            {{ c.name }} ({{ c.auth!.credential }})
          </option>
        </select>
      </div>
      <div>
        <label class="label" for="cred-secret">Provider API key</label>
        <input
          id="cred-secret"
          v-model="secret"
          class="input font-mono"
          type="password"
          autocomplete="off"
          placeholder="paste the key"
        />
      </div>
      <ErrorNote :error="error" />
      <button class="btn mt-auto h-11 justify-center" :disabled="!name || secret.length < 4">
        Save encrypted
      </button>
    </form>
  </div>
</template>
