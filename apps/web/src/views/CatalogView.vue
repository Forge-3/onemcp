<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';

interface Cap {
  id: string;
  title: string;
  summary: string;
  tags: string[];
  cost: string;
  cacheTtlS: number;
  outputHint: string | null;
}
interface Connector {
  slug: string;
  name: string;
  homepage: string | null;
  trustTier: string;
  adapter: string;
  version: number;
  description: string | null;
  auth: { type: string; byok: string; credential: string | null; optional: boolean } | null;
  legal: { resale_approved: boolean; notes?: string; tos_url?: string } | null;
  capabilities: Cap[];
}

const connectors = ref<Connector[]>([]);
const q = ref('');
const onlyFree = ref(false);

onMounted(async () => {
  connectors.value = await get<Connector[]>('/v1/catalog');
});

const filtered = computed(() => {
  const s = q.value.toLowerCase();
  return connectors.value
    .map((c) => ({
      ...c,
      capabilities: c.capabilities.filter(
        (cap) =>
          (!onlyFree.value || cap.cost === 'free') &&
          (!s ||
            `${c.name} ${cap.id} ${cap.summary} ${cap.tags.join(' ')}`.toLowerCase().includes(s)),
      ),
    }))
    .filter((c) => c.capabilities.length > 0);
});
const total = computed(() => connectors.value.reduce((a, c) => a + c.capabilities.length, 0));
</script>

<template>
  <PageHeader
    title="Katalog źródeł"
    :subtitle="`${connectors.length} dostawców, ${total} capabilities. Agent znajduje je przez onemcp_search — nie musi znać ich z góry.`"
  >
    <label class="flex items-center gap-2 text-sm text-muted"
      ><input v-model="onlyFree" type="checkbox" /> tylko darmowe</label
    >
    <input v-model="q" class="input !w-72" placeholder="Filtruj: kurs, blok, firma…" />
  </PageHeader>
  <div class="grid gap-4 xl:grid-cols-2">
    <div v-for="c in filtered" :key="c.slug" class="card">
      <div class="flex items-start justify-between gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h3 class="text-lg font-semibold">{{ c.name }}</h3>
            <span class="badge">{{ c.trustTier }}</span>
            <span class="badge">v{{ c.version }}</span>
          </div>
          <p class="mt-1 text-sm text-muted">{{ c.description }}</p>
        </div>
        <a
          v-if="c.homepage"
          :href="c.homepage"
          target="_blank"
          rel="noopener"
          class="text-xs text-muted hover:text-white"
          >www ↗</a
        >
      </div>
      <div class="mt-2 flex flex-wrap gap-2 text-xs">
        <span class="badge"
          >auth:
          {{
            c.auth?.type === 'none' ? 'bez klucza' : `${c.auth?.type} · BYOK ${c.auth?.byok}`
          }}</span
        >
        <span
          class="badge"
          :class="c.legal?.resale_approved ? '!text-emerald-300' : '!text-slate-400'"
          >resale {{ c.legal?.resale_approved ? 'zatwierdzony' : 'nie' }}</span
        >
        <router-link
          v-if="c.auth?.byok === 'required'"
          to="/credentials"
          class="badge !text-amber-300"
          >wymaga Twojego klucza →</router-link
        >
      </div>
      <table class="tbl mt-3">
        <tbody>
          <tr v-for="cap in c.capabilities" :key="cap.id">
            <td class="w-1/3">
              <span class="mono text-accent2">{{ cap.id }}</span>
            </td>
            <td class="text-slate-300">{{ cap.summary }}</td>
            <td class="text-right whitespace-nowrap">
              <span class="badge" :class="cap.cost === 'free' ? '!text-emerald-300' : ''">{{
                cap.cost
              }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
