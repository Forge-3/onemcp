<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { fmtDate, pretty } from '../lib/format';

interface Version {
  id: string;
  connector: string;
  provider: string;
  version: number;
  status: string;
  source: string;
  capabilities: number;
  createdAt: string;
  createdBy: string | null;
  isCurrent: boolean;
  reviewNotes: string | null;
}
interface Detail {
  id: string;
  status: string;
  manifest: {
    provider: { slug: string; name: string };
    capabilities: { id: string; summary: string; examples?: Record<string, unknown>[] }[];
    legal: { resale_approved: boolean; notes?: string };
    egress: { allow_hosts: string[] };
  };
  previous: { version: number; manifest: unknown } | null;
  checklist: { id: string; label: string }[];
}

const tab = ref<'review' | 'all'>('review');
const versions = ref<Version[]>([]);
const detail = ref<Detail | null>(null);
const checks = ref<Record<string, boolean>>({});
const notes = ref('');
const error = ref<string | null>(null);
const msg = ref<string | null>(null);

const kind = ref<'openapi' | 'har' | 'manifest' | 'mcp'>('openapi');
const provider = ref('');
const content = ref('');
const importResult = ref<unknown>(null);

const testCap = ref('');
const testArgs = ref('{}');
const testSecret = ref('');
const testResult = ref<unknown>(null);

async function load() {
  versions.value = await get<Version[]>(
    `/v1/admin/catalog/versions${tab.value === 'review' ? '?status=review' : ''}`,
  );
}
onMounted(load);

async function open(v: Version) {
  error.value = null;
  detail.value = await get<Detail>(`/v1/admin/catalog/versions/${v.id}`);
  checks.value = Object.fromEntries(detail.value.checklist.map((c) => [c.id, false]));
  testCap.value = detail.value.manifest.capabilities[0]?.id ?? '';
  testArgs.value = pretty(detail.value.manifest.capabilities[0]?.examples?.[0] ?? {});
  testResult.value = null;
}

async function doImport() {
  error.value = null;
  importResult.value = null;
  try {
    importResult.value = await post('/v1/admin/catalog/import', {
      kind: kind.value,
      content: content.value,
      ...(provider.value ? { provider: provider.value } : {}),
    });
    tab.value = 'review';
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function runTest() {
  if (!detail.value) return;
  testResult.value = await post(`/v1/admin/catalog/versions/${detail.value.id}/test`, {
    capabilityId: testCap.value,
    args: JSON.parse(testArgs.value || '{}'),
    ...(testSecret.value ? { secret: testSecret.value } : {}),
  });
}

async function approve() {
  if (!detail.value) return;
  error.value = null;
  try {
    await post(`/v1/admin/catalog/versions/${detail.value.id}/approve`, {
      checklist: checks.value,
      notes: notes.value || null,
    });
    msg.value = 'Opublikowano. Gateway przeładował katalog (catalog:changed).';
    detail.value = null;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function reject() {
  if (!detail.value || !notes.value) {
    error.value = 'Podaj powód odrzucenia w notatkach.';
    return;
  }
  await post(`/v1/admin/catalog/versions/${detail.value.id}/reject`, { notes: notes.value });
  detail.value = null;
  await load();
}

const allChecked = computed(() => Object.values(checks.value).every(Boolean));
const placeholder = computed(() =>
  kind.value === 'openapi'
    ? 'Wklej specyfikację OpenAPI 3.x (JSON lub YAML)…'
    : kind.value === 'har'
      ? 'Wklej nagranie HAR z DevTools (Network → Save all as HAR)…'
      : kind.value === 'mcp'
        ? 'URL serwera MCP (Streamable HTTP), np. https://mcp.deepwiki.com/mcp, definicje narzędzi zostaną przypięte (hash)'
        : 'Wklej manifest.yaml…',
);

/** Version status → chip colour. */
const statusChip = (status: string) =>
  status === 'published'
    ? 'chip-ok'
    : status === 'review'
      ? 'chip-warn'
      : status === 'rejected'
        ? 'chip-err'
        : 'badge';
</script>

<template>
  <PageHeader
    title="Connector Studio"
    subtitle="Nowe źródło w minuty: OpenAPI, nagranie HAR API bez dokumentacji albo ręczny manifest → review człowieka z checklistą prawną → publikacja."
  />
  <ErrorNote :error="error" class="mb-4" />
  <div v-if="msg" class="notice-ok mb-4" role="status">{{ msg }}</div>

  <div class="grid gap-4 xl:grid-cols-5">
    <div class="space-y-4 xl:col-span-2">
      <div class="card">
        <h2 class="card-title mb-3">Importuj źródło</h2>
        <div class="mb-3 flex gap-2">
          <button
            v-for="k in ['openapi', 'har', 'mcp', 'manifest'] as const"
            :key="k"
            class="btn-ghost"
            :class="kind === k ? '!bg-ink !text-white' : ''"
            @click="kind = k"
          >
            {{
              k === 'openapi'
                ? 'OpenAPI'
                : k === 'har'
                  ? 'HAR'
                  : k === 'mcp'
                    ? 'Serwer MCP'
                    : 'Manifest'
            }}
          </button>
        </div>
        <input
          v-if="kind !== 'manifest'"
          v-model="provider"
          class="input mb-2 mono"
          placeholder="slug dostawcy, np. acme_data"
        />
        <textarea v-model="content" rows="8" class="input mono" :placeholder="placeholder" />
        <button class="btn mt-2" :disabled="!content" @click="doImport">
          Utwórz wersję do review
        </button>
        <pre v-if="importResult" class="code-dark mt-3 max-h-64 !p-3 !text-xs">{{
          pretty(importResult)
        }}</pre>
      </div>
      <div class="card">
        <div class="mb-3 flex items-center gap-2">
          <button
            class="btn-ghost"
            :class="tab === 'review' ? '!bg-ink !text-white' : ''"
            @click="
              tab = 'review';
              load();
            "
          >
            Do review
          </button>
          <button
            class="btn-ghost"
            :class="tab === 'all' ? '!bg-ink !text-white' : ''"
            @click="
              tab = 'all';
              load();
            "
          >
            Wszystkie wersje
          </button>
        </div>
        <div v-if="!versions.length" class="text-sm text-muted">Pusto.</div>
        <button
          v-for="v in versions"
          :key="v.id"
          class="mb-2 block w-full border border-line bg-panel p-3 text-left hover:border-accent"
          @click="open(v)"
        >
          <div class="flex justify-between">
            <b class="font-medium">{{ v.provider }}</b
            ><span :class="statusChip(v.status)"
              >{{ v.status }}{{ v.isCurrent ? ' · current' : '' }}</span
            >
          </div>
          <div class="text-xs text-muted">
            v{{ v.version }} · {{ v.capabilities }} capabilities · {{ v.source }} ·
            {{ fmtDate(v.createdAt) }}
          </div>
        </button>
      </div>
    </div>

    <div class="card xl:col-span-3">
      <div v-if="!detail" class="py-16 text-center text-sm text-muted">
        Wybierz wersję, aby przejrzeć manifest, przetestować wywołanie i zatwierdzić.
      </div>
      <template v-else>
        <div class="flex items-center justify-between">
          <h2 class="text-xl font-normal tracking-[-0.01em]">
            {{ detail.manifest.provider.name }}
          </h2>
          <span :class="statusChip(detail.status)">{{ detail.status }}</span>
        </div>
        <div class="mt-1 text-xs text-muted">
          egress: {{ detail.manifest.egress.allow_hosts.join(', ') }} · resale_approved:
          {{ detail.manifest.legal.resale_approved }}
        </div>
        <div class="mt-4 grid gap-4 lg:grid-cols-2">
          <div>
            <div class="label">
              Manifest{{ detail.previous ? ` (poprzednio v${detail.previous.version})` : '' }}
            </div>
            <pre class="code-dark max-h-80 !p-3 !text-xs">{{ pretty(detail.manifest) }}</pre>
          </div>
          <div>
            <div class="label">Test w sandboxie (SSRF guard, 5 s, 256 KB)</div>
            <select v-model="testCap" class="input mb-2 mono">
              <option v-for="c in detail.manifest.capabilities" :key="c.id">{{ c.id }}</option>
            </select>
            <textarea v-model="testArgs" rows="4" class="input mono" />
            <input
              v-model="testSecret"
              class="input mt-2 mono"
              type="password"
              placeholder="klucz testowy (opcjonalnie)"
            />
            <button class="btn-ghost mt-2" @click="runTest">Wywołaj testowo</button>
            <pre v-if="testResult" class="code-dark mt-2 max-h-48 !p-3 !text-xs">{{
              pretty(testResult)
            }}</pre>
          </div>
        </div>
        <div v-if="detail.status === 'review'" class="mt-5 border-t border-line pt-4">
          <div class="label">Checklista prawna (wymagana)</div>
          <label
            v-for="c in detail.checklist"
            :key="c.id"
            class="flex items-center gap-2 py-1 text-sm"
            ><input v-model="checks[c.id]" type="checkbox" class="accent-[#1738c9]" />
            {{ c.label }}</label
          >
          <textarea v-model="notes" rows="2" class="input mt-3" placeholder="Notatki z review" />
          <div class="mt-3 flex gap-2">
            <button class="btn" :disabled="!allChecked" @click="approve">
              Zatwierdź i opublikuj
            </button>
            <button class="btn-danger" @click="reject">Odrzuć</button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
