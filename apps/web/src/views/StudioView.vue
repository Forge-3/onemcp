<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { fmtDate, pretty } from '../lib/format';

type ImportKind = 'openapi' | 'har' | 'mcp' | 'manifest';

/** Subset of the admin catalog responses that this view renders. */
interface Version {
  id: string;
  provider: string;
  version: number;
  status: string;
  source: string;
  capabilities: number;
  createdAt: string;
  isCurrent: boolean;
}
interface Detail {
  id: string;
  status: string;
  manifest: {
    provider: { slug: string; name: string };
    capabilities: { id: string; summary: string; examples?: Record<string, unknown>[] }[];
    legal: { resale_approved: boolean };
    egress: { allow_hosts: string[] };
  };
  previous: { version: number } | null;
  checklist: { id: string; label: string }[];
}

const tab = ref<'review' | 'all'>('review');
const versions = ref<Version[]>([]);
const detail = ref<Detail | null>(null);
const checks = ref<Record<string, boolean>>({});
const notes = ref('');
const error = ref<string | null>(null);
const msg = ref<string | null>(null);

const kind = ref<ImportKind>('openapi');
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

function showTab(t: 'review' | 'all') {
  tab.value = t;
  void load();
}

async function open(v: Version) {
  error.value = null;
  try {
    detail.value = await get<Detail>(`/v1/admin/catalog/versions/${v.id}`);
  } catch (e) {
    error.value = (e as Error).message;
    return;
  }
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
  error.value = null;
  let args: unknown;
  try {
    args = JSON.parse(testArgs.value || '{}');
  } catch {
    error.value = 'Test arguments must be valid JSON.';
    return;
  }
  try {
    testResult.value = await post(`/v1/admin/catalog/versions/${detail.value.id}/test`, {
      capabilityId: testCap.value,
      args,
      ...(testSecret.value ? { secret: testSecret.value } : {}),
    });
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function approve() {
  if (!detail.value) return;
  error.value = null;
  try {
    await post(`/v1/admin/catalog/versions/${detail.value.id}/approve`, {
      checklist: checks.value,
      notes: notes.value || null,
    });
    msg.value = 'Published. The gateway reloaded the catalog (catalog:changed).';
    detail.value = null;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function reject() {
  if (!detail.value || !notes.value) {
    error.value = 'Enter a rejection reason in the notes.';
    return;
  }
  error.value = null;
  try {
    await post(`/v1/admin/catalog/versions/${detail.value.id}/reject`, { notes: notes.value });
    detail.value = null;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

const allChecked = computed(() => Object.values(checks.value).every(Boolean));
const IMPORT_KINDS: { kind: ImportKind; label: string; placeholder: string }[] = [
  {
    kind: 'openapi',
    label: 'OpenAPI',
    placeholder: 'Paste an OpenAPI 3.x spec (JSON or YAML)…',
  },
  {
    kind: 'har',
    label: 'HAR',
    placeholder: 'Paste a HAR recording from DevTools (Network → Save all as HAR)…',
  },
  {
    kind: 'mcp',
    label: 'MCP server',
    placeholder:
      'MCP server URL (Streamable HTTP), e.g. https://mcp.deepwiki.com/mcp; tool definitions will be pinned (hash)',
  },
  { kind: 'manifest', label: 'Manifest', placeholder: 'Paste manifest.yaml…' },
];
const placeholder = computed(
  () => IMPORT_KINDS.find((k) => k.kind === kind.value)?.placeholder ?? '',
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
    subtitle="A new source in minutes: OpenAPI, a HAR recording of an undocumented API or a hand-written manifest → human review with a legal checklist → publish."
  />
  <ErrorNote :error="error" class="mb-4" />
  <div v-if="msg" class="notice-ok mb-4" role="status">{{ msg }}</div>

  <div class="grid gap-4 xl:grid-cols-5">
    <div class="space-y-4 xl:col-span-2">
      <div class="card">
        <h2 class="card-title mb-3">Import source</h2>
        <div class="mb-3 flex gap-2">
          <button
            v-for="k in IMPORT_KINDS"
            :key="k.kind"
            class="btn-ghost"
            :class="kind === k.kind ? '!bg-ink !text-white' : ''"
            @click="kind = k.kind"
          >
            {{ k.label }}
          </button>
        </div>
        <input
          v-if="kind !== 'manifest'"
          v-model="provider"
          class="input mb-2 mono"
          placeholder="provider slug, e.g. acme_data"
        />
        <textarea v-model="content" rows="8" class="input mono" :placeholder="placeholder" />
        <button class="btn mt-2" :disabled="!content" @click="doImport">
          Create version for review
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
            @click="showTab('review')"
          >
            For review
          </button>
          <button
            class="btn-ghost"
            :class="tab === 'all' ? '!bg-ink !text-white' : ''"
            @click="showTab('all')"
          >
            All versions
          </button>
        </div>
        <div v-if="!versions.length" class="text-sm text-muted">No versions.</div>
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
        Select a version to review its manifest, test a call and approve it.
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
              Manifest{{ detail.previous ? ` (previously v${detail.previous.version})` : '' }}
            </div>
            <pre class="code-dark max-h-80 !p-3 !text-xs">{{ pretty(detail.manifest) }}</pre>
          </div>
          <div>
            <div class="label">Sandbox test (SSRF guard, 5 s, 256 KB)</div>
            <select v-model="testCap" class="input mb-2 mono">
              <option v-for="c in detail.manifest.capabilities" :key="c.id">{{ c.id }}</option>
            </select>
            <textarea v-model="testArgs" rows="4" class="input mono" />
            <input
              v-model="testSecret"
              class="input mt-2 mono"
              type="password"
              placeholder="test key (optional)"
            />
            <button class="btn-ghost mt-2" @click="runTest">Run test call</button>
            <pre v-if="testResult" class="code-dark mt-2 max-h-48 !p-3 !text-xs">{{
              pretty(testResult)
            }}</pre>
          </div>
        </div>
        <div v-if="detail.status === 'review'" class="mt-5 border-t border-line pt-4">
          <div class="label">Legal checklist (required)</div>
          <label
            v-for="c in detail.checklist"
            :key="c.id"
            class="flex items-center gap-2 py-1 text-sm"
            ><input v-model="checks[c.id]" type="checkbox" class="accent-[#1738c9]" />
            {{ c.label }}</label
          >
          <textarea v-model="notes" rows="2" class="input mt-3" placeholder="Review notes" />
          <div class="mt-3 flex gap-2">
            <button class="btn" :disabled="!allChecked" @click="approve">
              Approve and publish
            </button>
            <button class="btn-danger" @click="reject">Reject</button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
