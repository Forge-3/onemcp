<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';
import { argsSkeleton, pretty } from '../lib/format';
import { callTool, listTools, tokens, type ToolResult } from '../lib/mcp';

interface Card {
  id: string;
  summary: string;
  args: string;
  cost: string;
  latency?: string;
  status?: string;
}
interface Described {
  id: string;
  summary: string;
  input_schema: {
    properties?: Record<string, { type?: string; description?: string; default?: unknown }>;
    required?: string[];
  };
  output_hint?: string;
  cost: string;
  example_args?: Record<string, unknown>;
}

const examples = [
  'What is the ETH price in USD?',
  'latest Ethereum block',
  'EUR exchange rate from NBP',
  'weather in Krakow',
  'company by KRS number',
  'company LEI lookup',
  'aave TVL',
  // Kept in Polish on purpose: shows that search works in any language.
  'cena złota',
];
const query = ref(examples[0]!);
const cards = ref<Card[]>([]);
const searchRes = ref<ToolResult | null>(null);
const selected = ref<Described | null>(null);
const argsText = ref('{}');
const fields = ref('');
const maxTokens = ref(800);
const cursor = ref<string | null>(null);
const result = ref<ToolResult | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
const balance = ref<string>('');
const ctx = ref<{ meta: number; classic: number; caps: number } | null>(null);

onMounted(async () => {
  try {
    const [tools, catalog] = await Promise.all([
      listTools(),
      get<{ capabilities: { id: string; summary: string; inputSchema: unknown }[] }[]>(
        '/v1/catalog',
      ),
    ]);
    const caps = catalog.flatMap((c) => c.capabilities);
    ctx.value = {
      meta: tokens(JSON.stringify(tools)),
      classic: tokens(
        JSON.stringify(
          caps.map((c) => ({ name: c.id, description: c.summary, inputSchema: c.inputSchema })),
        ),
      ),
      caps: caps.length,
    };
    await refreshBalance();
  } catch (e) {
    error.value = (e as Error).message;
  }
});

async function refreshBalance() {
  const b = await callTool('onemcp_balance', {});
  balance.value = (b.body as { balance?: string }).balance ?? '';
}

async function search(q = query.value) {
  query.value = q;
  error.value = null;
  busy.value = true;
  try {
    searchRes.value = await callTool('onemcp_search', { query: q, limit: 6 });
    cards.value = (searchRes.value.body as { results?: Card[] }).results ?? [];
    if (searchRes.value.isError) error.value = pretty(searchRes.value.body);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

async function pick(c: Card) {
  error.value = null;
  result.value = null;
  cursor.value = null;
  try {
    const r = await callTool('onemcp_describe', { ids: [c.id] });
    if (r.isError) {
      error.value = pretty(r.body);
      return;
    }
    selected.value = (r.body as { capabilities: Described[] }).capabilities[0] ?? null;
    if (selected.value)
      argsText.value = pretty(
        argsSkeleton(selected.value.input_schema, selected.value.example_args),
      );
    fields.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function call(next = false) {
  if (!selected.value) return;
  error.value = null;
  busy.value = true;
  try {
    const args = JSON.parse(argsText.value || '{}') as Record<string, unknown>;
    const f = fields.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    result.value = await callTool('onemcp_call', {
      id: selected.value.id,
      args,
      max_tokens: maxTokens.value,
      ...(f.length ? { fields: f } : {}),
      ...(next && cursor.value ? { cursor: cursor.value } : {}),
    });
    cursor.value =
      (result.value.body as { meta?: { next_cursor?: string | null } }).meta?.next_cursor ?? null;
    await refreshBalance();
  } catch (e) {
    error.value = e instanceof SyntaxError ? 'Args must be valid JSON.' : (e as Error).message;
  } finally {
    busy.value = false;
  }
}

/** Cost label → chip colour: free, bring-your-own-key, paid. */
const costChip = (cost: string) =>
  cost === 'free' ? 'chip-ok' : cost.startsWith('byok') ? 'chip-info' : 'chip-warn';

const meta = computed(
  () => (result.value?.body as { meta?: Record<string, unknown> } | undefined)?.meta ?? null,
);
const errBody = computed(() =>
  result.value?.isError
    ? (result.value.body as { error: { code: string; message: string } }).error
    : null,
);
</script>

<template>
  <PageHeader
    title="Playground"
    subtitle="Exactly what an agent sees: search → describe → call. Every call goes through the gateway, with your organization's billing and limits."
  >
    <div class="border border-line bg-panel px-3.5 py-2 text-sm">
      Balance: <b class="font-medium tabular-nums">{{ balance || '…' }}</b>
    </div>
  </PageHeader>

  <div
    v-if="ctx"
    class="mb-5 grid gap-5 bg-ink px-6 py-5 text-[#f2f3f5] md:grid-cols-[1fr_1fr_auto] md:items-end"
  >
    <div class="flex flex-col gap-2">
      <div class="flex justify-between text-[13px]">
        <span class="text-ink-muted">Agent context with onemcp (4 tools)</span>
        <b class="font-mono font-normal text-cat-sky">~{{ ctx.meta }} tok</b>
      </div>
      <div class="h-2.5 bg-ink-line">
        <div
          class="h-2.5 bg-cat-sky"
          :style="{ width: `${Math.max(1, (ctx.meta / ctx.classic) * 100)}%` }"
        />
      </div>
    </div>
    <div class="flex flex-col gap-2">
      <div class="flex justify-between text-[13px]">
        <span class="text-ink-muted">Without onemcp ({{ ctx.caps }} tools with full schemas)</span>
        <b class="font-mono font-normal text-cat-amber"
          >~{{ ctx.classic.toLocaleString('en-US') }} tok</b
        >
      </div>
      <div class="h-2.5 bg-cat-amber" />
    </div>
    <div class="text-right">
      <div class="text-[40px] leading-none font-light tracking-[-0.03em]">
        {{ Math.round((1 - ctx.meta / ctx.classic) * 100) }}%
      </div>
      <div class="mt-1 text-xs text-ink-muted">fewer tokens in context</div>
    </div>
  </div>

  <ErrorNote :error="error" class="mb-4" />

  <div class="grid gap-5 xl:grid-cols-5">
    <section class="card xl:col-span-2">
      <form class="flex gap-2" @submit.prevent="search()">
        <input
          v-model="query"
          class="input"
          placeholder="What does the agent need? (any language)"
        />
        <button class="btn" :disabled="busy">Search</button>
      </form>
      <div class="mt-2 flex flex-wrap gap-1.5">
        <button
          v-for="e in examples"
          :key="e"
          class="btn-soft !px-2.5 !py-1 !text-xs"
          @click="search(e)"
        >
          {{ e }}
        </button>
      </div>
      <div v-if="searchRes" class="mt-3 text-xs text-muted">
        onemcp_search · {{ searchRes.ms }} ms · response ~{{ tokens(searchRes.bytes) }} tokens
      </div>
      <div class="mt-2 space-y-2">
        <button
          v-for="c in cards"
          :key="c.id"
          class="block w-full border bg-panel p-3.5 text-left hover:border-accent"
          :class="
            selected?.id === c.id ? 'border-accent shadow-[inset_0_0_0_1px_#1738c9]' : 'border-line'
          "
          @click="pick(c)"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-[13px] text-fg">{{ c.id }}</span>
            <span :class="costChip(c.cost)">{{ c.cost }}</span>
          </div>
          <div class="mt-1 text-sm text-fg2">{{ c.summary }}</div>
          <div class="mt-1 text-xs text-muted">
            args: {{ c.args || '-' }}<span v-if="c.latency"> · {{ c.latency }}</span
            ><span v-if="c.status" class="text-warn"> · {{ c.status }}</span>
          </div>
        </button>
      </div>
    </section>

    <section class="card xl:col-span-3">
      <div v-if="!selected" class="grid h-full place-items-center py-16 text-sm text-muted">
        Pick a capability from the search results.
      </div>
      <template v-else>
        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="font-mono text-[15px]">{{ selected.id }}</div>
            <div class="mt-1 text-sm text-fg2">{{ selected.summary }}</div>
            <div v-if="selected.output_hint" class="mt-1 text-xs text-muted">
              returns: <span class="mono">{{ selected.output_hint }}</span>
            </div>
          </div>
          <span :class="costChip(selected.cost)">{{ selected.cost }}</span>
        </div>
        <div class="mt-4 grid gap-3 md:grid-cols-2">
          <div>
            <label class="label">args (JSON)</label>
            <textarea v-model="argsText" rows="7" class="input mono" spellcheck="false" />
            <div class="mt-1 space-y-0.5 text-xs text-muted">
              <div v-for="(p, k) in selected.input_schema.properties" :key="k">
                <span class="mono text-fg2"
                  >{{ k }}{{ selected.input_schema.required?.includes(String(k)) ? '' : '?' }}</span
                >
                - {{ p.description ?? p.type }}
              </div>
            </div>
          </div>
          <div class="space-y-3">
            <div>
              <label class="label">fields (projection, comma-separated)</label>
              <input
                v-model="fields"
                class="input mono"
                placeholder="e.g. ethereum.usd or [*].name"
              />
            </div>
            <div>
              <label class="label">max_tokens: {{ maxTokens }}</label>
              <input
                v-model.number="maxTokens"
                type="range"
                min="50"
                max="5000"
                step="50"
                class="w-full accent-[#1738c9]"
              />
            </div>
            <div class="flex gap-2">
              <button class="btn" :disabled="busy" @click="call(false)">Run onemcp_call</button>
              <button v-if="cursor" class="btn-ghost" :disabled="busy" @click="call(true)">
                Next page →
              </button>
            </div>
          </div>
        </div>

        <div v-if="result" class="mt-5">
          <div v-if="errBody" class="notice-err mb-2">
            <b class="mono">{{ errBody.code }}</b
            >: {{ errBody.message }}
          </div>
          <div v-if="meta" class="mb-2 flex flex-wrap gap-2 text-xs">
            <span class="badge">cost {{ meta.cost }}</span>
            <span class="badge">{{ meta.cached ? 'cached' : 'live' }}</span>
            <span class="badge">source {{ meta.source }}</span>
            <span class="badge">{{ meta.latency_ms }} ms</span>
            <span class="badge">~{{ tokens(result.bytes) }} tokens</span>
            <span v-if="meta.truncated" class="chip-warn">truncated to max_tokens</span>
            <span class="chip-warn">untrusted: external data</span>
          </div>
          <pre class="code-dark max-h-[480px] !text-xs">{{ pretty(result.body) }}</pre>
        </div>
      </template>
    </section>
  </div>
</template>
