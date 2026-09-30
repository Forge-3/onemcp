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
/** Provider marker colour: BYOK-required lilac, any paid capability amber, otherwise sky. */
const providerMark = (c: Connector) =>
  c.auth?.byok === 'required'
    ? 'bg-cat-lilac'
    : c.capabilities.some((x) => x.cost !== 'free')
      ? 'bg-cat-amber'
      : 'bg-cat-sky';
const total = computed(() => connectors.value.reduce((a, c) => a + c.capabilities.length, 0));
</script>

<template>
  <PageHeader
    title="Katalog źródeł"
    :subtitle="`${connectors.length} dostawców · ${total} capabilities. Agent znajduje je przez onemcp_search, nie musi znać ich z góry.`"
  >
    <label class="flex items-center gap-2 text-[13px] text-fg2"
      ><input v-model="onlyFree" type="checkbox" class="accent-[#1738c9]" /> tylko darmowe</label
    >
    <label class="flex h-10 w-72 items-center gap-2 border border-line2 bg-panel px-3 text-muted">
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-4-4" />
      </svg>
      <input
        v-model="q"
        class="min-w-0 flex-1 border-0 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-muted"
        placeholder="Filtruj: kurs, blok, firma…"
        aria-label="Filtruj katalog"
      />
    </label>
  </PageHeader>
  <div v-if="connectors.length && !filtered.length" class="card text-sm text-muted">
    Nic nie pasuje do filtra.
  </div>
  <div class="grid gap-4 xl:grid-cols-2">
    <article v-for="c in filtered" :key="c.slug" class="card flex flex-col !p-0">
      <div class="flex items-start gap-3 px-5 pt-4 pb-3">
        <span
          class="mt-0.5 h-6 w-6 shrink-0 [clip-path:polygon(0_20%,100%_0,100%_80%,0_100%)]"
          :class="providerMark(c)"
          aria-hidden="true"
        />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-base font-medium">{{ c.name }}</h2>
            <span class="badge">{{ c.trustTier }}</span>
            <span class="badge font-mono">v{{ c.version }}</span>
          </div>
          <p class="mt-1 text-[13px] text-muted">{{ c.description }}</p>
        </div>
        <a
          v-if="c.homepage"
          :href="c.homepage"
          target="_blank"
          rel="noopener"
          class="shrink-0 text-xs"
          >www ↗</a
        >
      </div>
      <div class="flex flex-wrap gap-2 px-5 pb-3 text-xs">
        <span class="badge"
          >auth:
          {{
            c.auth?.type === 'none' ? 'bez klucza' : `${c.auth?.type} · BYOK ${c.auth?.byok}`
          }}</span
        >
        <span :class="c.legal?.resale_approved ? 'chip-ok' : 'badge'"
          >resale {{ c.legal?.resale_approved ? 'zatwierdzony' : 'nie' }}</span
        >
        <router-link
          v-if="c.auth?.byok === 'required'"
          to="/credentials"
          class="chip-info no-underline"
          >wymaga Twojego klucza →</router-link
        >
      </div>
      <table class="tbl">
        <tbody>
          <tr v-for="cap in c.capabilities" :key="cap.id">
            <td class="w-2/5">
              <span class="font-mono text-[12.5px]">{{ cap.id }}</span>
            </td>
            <td class="text-[13px] text-fg2">{{ cap.summary }}</td>
            <td class="text-right whitespace-nowrap">
              <span
                :class="
                  cap.cost === 'free'
                    ? 'chip-ok'
                    : cap.cost.startsWith('byok')
                      ? 'chip-info'
                      : 'chip-warn'
                "
                >{{ cap.cost }}</span
              >
            </td>
          </tr>
        </tbody>
      </table>
    </article>
  </div>
</template>
