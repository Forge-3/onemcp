<script setup lang="ts">
import { computed, ref } from 'vue';
import CopyBlock from '../components/CopyBlock.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { GATEWAY_URL, post } from '../lib/api';

/** Shown in the config snippets until a real key is generated. */
const KEY_PLACEHOLDER = 'omcp_live_…';
const key = ref(KEY_PLACEHOLDER);
const hasKey = computed(() => key.value !== KEY_PLACEHOLDER);
const copied = ref<string | null>(null);
const error = ref<string | null>(null);
const mcpUrl = `${GATEWAY_URL}/mcp`;

async function copy(v: string) {
  try {
    await navigator.clipboard.writeText(v);
    copied.value = v;
    setTimeout(() => (copied.value = null), 1500);
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function createKey() {
  error.value = null;
  try {
    const r = await post<{ key: string }>('/v1/api-keys', {
      name: `Agent ${new Date().toLocaleDateString('en-US')}`,
    });
    key.value = r.key;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

const claudeCode = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        onemcp: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${key.value}` } },
      },
    },
    null,
    2,
  ),
);
const claudeCli = computed(
  () =>
    `claude mcp add --transport http onemcp ${mcpUrl} \\\n  --header "Authorization: Bearer ${key.value}"`,
);
const desktop = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        onemcp: {
          command: 'npx',
          args: ['-y', '@onemcp/cli'],
          env: { ONEMCP_API_KEY: key.value, ONEMCP_URL: mcpUrl },
        },
      },
    },
    null,
    2,
  ),
);
const cursor = computed(() =>
  JSON.stringify(
    { mcpServers: { onemcp: { url: mcpUrl, headers: { Authorization: `Bearer ${key.value}` } } } },
    null,
    2,
  ),
);
const dsh = computed(
  () =>
    `export ONEMCP_API_KEY=${key.value}\nexport ONEMCP_URL=${mcpUrl}\nnpx @deepseek-ai/dsh plugin --profile onemcp add @onemcp/dsh-plugin\nnpx @deepseek-ai/dsh web --profile onemcp`,
);

const tab = ref<'cc' | 'desktop' | 'cursor' | 'dsh'>('cc');
const clients = computed(() => [
  {
    id: 'cc' as const,
    label: 'Claude Code',
    hint: 'Add onemcp as an HTTP server with a command or a .mcp.json file in your repo (do not commit the key).',
    blocks: [
      { title: 'terminal', code: claudeCli.value },
      { title: '.mcp.json', code: claudeCode.value },
    ],
  },
  {
    id: 'desktop' as const,
    label: 'Claude Desktop',
    hint: 'Claude Desktop speaks stdio. The @onemcp/cli bridge translates it to HTTP.',
    blocks: [{ title: 'claude_desktop_config.json', code: desktop.value }],
  },
  {
    id: 'cursor' as const,
    label: 'Cursor',
    hint: 'Paste into ~/.cursor/mcp.json and restart the editor.',
    blocks: [{ title: '~/.cursor/mcp.json', code: cursor.value }],
  },
  {
    id: 'dsh' as const,
    label: 'DeepSeek Harness',
    hint: 'The plugin adds a chat, a skill and a profile. The logic stays in the gateway.',
    blocks: [{ title: 'terminal', code: dsh.value }],
  },
]);
const current = computed(() => clients.value.find((c) => c.id === tab.value) ?? clients.value[0]!);
const tools = [
  {
    name: 'onemcp_search',
    mark: 'bg-cat-sky',
    text: '"ETH price" → short cards: id, args, cost',
  },
  {
    name: 'onemcp_describe',
    mark: 'bg-cat-lilac',
    text: 'full schema, only when the args are unclear',
  },
  { name: 'onemcp_call', mark: 'bg-cat-amber', text: 'call with fields and max_tokens' },
  { name: 'onemcp_balance', mark: 'bg-cat-pink', text: 'organization balance and limits' },
];
</script>

<template>
  <PageHeader
    title="Connect agent"
    subtitle="One MCP server instead of dozens. The agent sees 4 tools (~550 tokens) instead of hundreds of schemas."
  />
  <ErrorNote :error="error" class="mb-4" />

  <div class="grid gap-4 lg:grid-cols-2">
    <div class="card flex flex-col gap-2 !py-4">
      <div class="eyebrow">Endpoint MCP · Streamable HTTP</div>
      <div class="flex items-center gap-2.5">
        <span class="min-w-0 flex-1 truncate font-mono text-[15px]">{{ mcpUrl }}</span>
        <button class="btn-soft" @click="copy(mcpUrl)">
          {{ copied === mcpUrl ? 'Copied' : 'Copy' }}
        </button>
      </div>
    </div>
    <div class="card flex flex-col gap-2 !py-4">
      <div class="eyebrow">API key</div>
      <div class="flex items-center gap-2.5">
        <span
          class="min-w-0 flex-1 truncate font-mono text-[15px]"
          :class="hasKey ? '' : 'text-muted'"
          >{{ hasKey ? key : 'not generated yet' }}</span
        >
        <button v-if="!hasKey" class="btn" @click="createKey">Generate key</button>
        <button v-else class="btn-soft" @click="copy(key)">
          {{ copied === key ? 'Copied' : 'Copy' }}
        </button>
      </div>
    </div>
  </div>
  <p v-if="!hasKey" class="mt-3 text-sm text-muted">
    Generate a key and it is filled into the config below. The key is shown only once. OAuth clients
    (e.g. Claude.ai, MCP Inspector) can also sign in without a key: the endpoint URL is enough.
  </p>
  <div v-else class="notice-ok mt-3">Key created. Copy it now, it will not be shown again.</div>

  <div class="mt-5 grid border border-line bg-panel xl:grid-cols-[minmax(0,1fr)_320px]">
    <div class="min-w-0">
      <div
        class="flex overflow-x-auto border-b border-line bg-panel2"
        role="tablist"
        aria-label="MCP client"
      >
        <button
          v-for="c in clients"
          :key="c.id"
          type="button"
          role="tab"
          class="-mb-px border-0 border-r border-b-2 border-r-line px-5 py-3.5 text-sm whitespace-nowrap"
          :class="
            tab === c.id
              ? 'border-b-accent bg-panel'
              : 'border-b-transparent bg-panel2 hover:bg-panel'
          "
          :aria-selected="tab === c.id"
          @click="tab = c.id"
        >
          {{ c.label }}
        </button>
      </div>
      <div class="flex flex-col gap-4 p-6">
        <p class="text-[15px] leading-normal text-fg2">{{ current.hint }}</p>
        <CopyBlock v-for="b in current.blocks" :key="b.title" :title="b.title" :code="b.code" />
      </div>
    </div>
    <aside
      class="flex flex-col gap-3.5 border-t border-line bg-panel2 p-6 xl:border-t-0 xl:border-l"
    >
      <div class="eyebrow">What the agent sees</div>
      <div v-for="t in tools" :key="t.name" class="flex flex-col gap-0.5">
        <span class="flex items-center gap-2 font-mono text-[13px]"
          ><span class="mark" :class="t.mark" />{{ t.name }}</span
        >
        <span class="pl-3.5 text-[12.5px] text-fg2">{{ t.text }}</span>
      </div>
      <p class="mt-auto border-t border-line pt-3.5 text-[13px] leading-normal text-fg2">
        An <span class="font-mono text-xs">onemcp_call</span> response is
        <span class="font-mono text-xs">{data, meta:{cost, cached}, untrusted:true}</span>. External
        data is always marked as untrusted.
      </p>
    </aside>
  </div>
</template>
