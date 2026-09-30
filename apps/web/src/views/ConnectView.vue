<script setup lang="ts">
import { computed, ref } from 'vue';
import CopyBlock from '../components/CopyBlock.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { GATEWAY_URL, post } from '../lib/api';

const key = ref('omcp_live_…');
const hasKey = computed(() => !key.value.startsWith('omcp_live_…'));
const copied = ref<string | null>(null);
async function copy(v: string) {
  await navigator.clipboard.writeText(v);
  copied.value = v;
  setTimeout(() => (copied.value = null), 1500);
}
const error = ref<string | null>(null);
const mcpUrl = `${GATEWAY_URL}/mcp`;

async function createKey() {
  error.value = null;
  try {
    const r = await post<{ key: string }>('/v1/api-keys', {
      name: `Agent ${new Date().toLocaleDateString('pl-PL')}`,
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
    hint: 'Dodaj onemcp jako serwer HTTP poleceniem albo plikiem .mcp.json w repo (nie commituj klucza).',
    blocks: [
      { title: 'terminal', code: claudeCli.value },
      { title: '.mcp.json', code: claudeCode.value },
    ],
  },
  {
    id: 'desktop' as const,
    label: 'Claude Desktop',
    hint: 'Claude Desktop mówi stdio. Most @onemcp/cli tłumaczy to na HTTP.',
    blocks: [{ title: 'claude_desktop_config.json', code: desktop.value }],
  },
  {
    id: 'cursor' as const,
    label: 'Cursor',
    hint: 'Wklej do ~/.cursor/mcp.json i zrestartuj edytor.',
    blocks: [{ title: '~/.cursor/mcp.json', code: cursor.value }],
  },
  {
    id: 'dsh' as const,
    label: 'DeepSeek Harness',
    hint: 'Plugin dokłada czat, skill i profil. Logika zostaje w gateway.',
    blocks: [{ title: 'terminal', code: dsh.value }],
  },
]);
const current = computed(() => clients.value.find((c) => c.id === tab.value) ?? clients.value[0]!);
const tools = [
  {
    name: 'onemcp_search',
    mark: 'bg-cat-sky',
    text: '„cena ETH” → krótkie karty: id, argumenty, koszt',
  },
  {
    name: 'onemcp_describe',
    mark: 'bg-cat-lilac',
    text: 'pełny schemat, tylko gdy argumenty są niejasne',
  },
  { name: 'onemcp_call', mark: 'bg-cat-amber', text: 'wywołanie z fields i max_tokens' },
  { name: 'onemcp_balance', mark: 'bg-cat-pink', text: 'saldo i limity organizacji' },
];
</script>

<template>
  <PageHeader
    title="Podłącz agenta"
    subtitle="Jeden serwer MCP zamiast dziesiątek. Agent widzi 4 narzędzia (~550 tokenów) zamiast setek schematów."
  />
  <ErrorNote :error="error" class="mb-4" />

  <div class="grid gap-4 lg:grid-cols-2">
    <div class="card flex flex-col gap-2 !py-4">
      <div class="eyebrow">Endpoint MCP · Streamable HTTP</div>
      <div class="flex items-center gap-2.5">
        <span class="min-w-0 flex-1 truncate font-mono text-[15px]">{{ mcpUrl }}</span>
        <button class="btn-soft" @click="copy(mcpUrl)">
          {{ copied === mcpUrl ? 'Skopiowano' : 'Kopiuj' }}
        </button>
      </div>
    </div>
    <div class="card flex flex-col gap-2 !py-4">
      <div class="eyebrow">Klucz API</div>
      <div class="flex items-center gap-2.5">
        <span
          class="min-w-0 flex-1 truncate font-mono text-[15px]"
          :class="hasKey ? '' : 'text-muted'"
          >{{ hasKey ? key : 'jeszcze nie wygenerowany' }}</span
        >
        <button v-if="!hasKey" class="btn" @click="createKey">Wygeneruj klucz</button>
        <button v-else class="btn-soft" @click="copy(key)">
          {{ copied === key ? 'Skopiowano' : 'Kopiuj' }}
        </button>
      </div>
    </div>
  </div>
  <p v-if="!hasKey" class="mt-3 text-sm text-muted">
    Wygeneruj klucz, a wklei się do konfiguracji poniżej. Klucz pokazujemy tylko raz. Klienci z
    OAuth (np. Claude.ai, MCP Inspector) mogą też zalogować się bez klucza: wystarczy URL endpointu.
  </p>
  <div v-else class="notice-ok mt-3">
    Klucz utworzony. Skopiuj go teraz, nie pokażemy go ponownie.
  </div>

  <div class="mt-5 grid border border-line bg-panel xl:grid-cols-[minmax(0,1fr)_320px]">
    <div class="min-w-0">
      <div
        class="flex overflow-x-auto border-b border-line bg-panel2"
        role="tablist"
        aria-label="Klient MCP"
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
      <div class="eyebrow">Agent zobaczy</div>
      <div v-for="t in tools" :key="t.name" class="flex flex-col gap-0.5">
        <span class="flex items-center gap-2 font-mono text-[13px]"
          ><span class="mark" :class="t.mark" />{{ t.name }}</span
        >
        <span class="pl-3.5 text-[12.5px] text-fg2">{{ t.text }}</span>
      </div>
      <p class="mt-auto border-t border-line pt-3.5 text-[13px] leading-normal text-fg2">
        Odpowiedź <span class="font-mono text-xs">onemcp_call</span> to
        <span class="font-mono text-xs">{data, meta:{cost, cached}, untrusted:true}</span>. Dane z
        zewnątrz są zawsze oznaczone jako niezaufane.
      </p>
    </aside>
  </div>
</template>
