<script setup lang="ts">
import { computed, ref } from 'vue';
import CopyBlock from '../components/CopyBlock.vue';
import ErrorNote from '../components/ErrorNote.vue';
import PageHeader from '../components/PageHeader.vue';
import { GATEWAY_URL, post } from '../lib/api';

const key = ref('omcp_live_…');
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
</script>

<template>
  <PageHeader
    title="Podłącz agenta"
    subtitle="Jeden serwer MCP zamiast dziesiątek. Agent widzi 4 narzędzia (~550 tokenów) zamiast setek schematów."
  >
    <button class="btn" @click="createKey">Wygeneruj klucz API</button>
  </PageHeader>
  <ErrorNote :error="error" />
  <p v-if="key.startsWith('omcp_live_…')" class="mb-4 text-sm text-muted">
    Wygeneruj klucz — wklei się do konfiguracji poniżej. Klucz pokazujemy tylko raz. Klienci z OAuth
    (np. Claude.ai, MCP Inspector) mogą też zalogować się bez klucza: wystarczy URL
    <code class="mono">{{ mcpUrl }}</code
    >.
  </p>
  <div
    v-else
    class="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200"
  >
    Klucz utworzony. Skopiuj go teraz — nie pokażemy go ponownie.
  </div>
  <div class="grid gap-4 xl:grid-cols-2">
    <div class="space-y-2">
      <h3 class="font-semibold">Claude Code</h3>
      <CopyBlock title="terminal" :code="claudeCli" />
      <CopyBlock title=".mcp.json (w repo — nie commituj klucza)" :code="claudeCode" />
    </div>
    <div class="space-y-2">
      <h3 class="font-semibold">Claude Desktop (most stdio: @onemcp/cli)</h3>
      <CopyBlock title="claude_desktop_config.json" :code="desktop" />
    </div>
    <div class="space-y-2">
      <h3 class="font-semibold">Cursor</h3>
      <CopyBlock title="~/.cursor/mcp.json" :code="cursor" />
    </div>
    <div class="space-y-2">
      <h3 class="font-semibold">Czat: DeepSeek Harness</h3>
      <CopyBlock title="terminal" :code="dsh" />
    </div>
  </div>
  <div class="card mt-6 text-sm text-slate-300">
    <h3 class="mb-2 font-semibold text-white">Jak agent korzysta z onemcp</h3>
    <ol class="list-decimal space-y-1 pl-5">
      <li><b>onemcp_search</b> „cena ETH” → krótkie karty (id, argumenty, koszt).</li>
      <li><b>onemcp_describe</b> — tylko gdy argumenty są niejasne.</li>
      <li>
        <b>onemcp_call</b> z <code>fields</code> i <code>max_tokens</code> →
        <code>{'{'}data, meta:{'{'}cost, cached{'}'}, untrusted:true{'}'}</code>.
      </li>
      <li><b>onemcp_balance</b> — saldo i limity.</li>
    </ol>
  </div>
</template>
