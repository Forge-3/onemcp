<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { pretty } from '../lib/format';

interface Step {
  tool: string;
  input: unknown;
  output: unknown;
  isError: boolean;
  ms: number;
  tokens: number;
}
interface Turn {
  role: 'user' | 'assistant';
  content: string;
  steps?: Step[];
  meta?: string;
}

const status = ref<{ enabled: boolean; model: string } | null>(null);
const turns = ref<Turn[]>([]);
const input = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const box = ref<HTMLElement | null>(null);
const examples = [
  'What is the ETH price in USD and the latest Ethereum block?',
  'How much is 1 EUR in PLN according to the NBP and the ECB? Compare them.',
  'Look up PKO Bank Polski in the LEI registry and give its jurisdiction.',
  'What will the weather be in Gdansk over the next 3 days?',
  'What is my balance and how much have I spent today?',
];

onMounted(async () => {
  try {
    status.value = await get<{ enabled: boolean; model: string }>('/v1/playground/agent');
  } catch (e) {
    error.value = (e as Error).message;
  }
});

async function send(q = input.value) {
  if (!q.trim() || busy.value) return;
  error.value = null;
  const history = turns.value.map((t) => ({ role: t.role, content: t.content }));
  turns.value.push({ role: 'user', content: q });
  input.value = '';
  busy.value = true;
  await nextTick(() => box.value?.scrollTo({ top: box.value.scrollHeight, behavior: 'smooth' }));
  try {
    const r = await post<{
      answer: string;
      steps: Step[];
      model: string;
      usage: { input: number; output: number };
      toolsInContextTokens: number;
    }>('/v1/playground/agent', { question: q, history });
    turns.value.push({
      role: 'assistant',
      content: r.answer,
      steps: r.steps,
      meta: `${r.model} · ${r.steps.length} tool calls · tools in context ~${r.toolsInContextTokens} tok · model ${r.usage.input}/${r.usage.output} tok`,
    });
  } catch (e) {
    error.value = (e as Error).message;
    turns.value.pop();
    input.value = q;
  } finally {
    busy.value = false;
    await nextTick(() => box.value?.scrollTo({ top: box.value.scrollHeight, behavior: 'smooth' }));
  }
}

const lastSteps = computed(
  () => [...turns.value].reverse().find((t) => t.role === 'assistant')?.steps ?? [],
);
const toolMark = (tool: string) =>
  ({
    onemcp_search: 'bg-cat-sky',
    onemcp_describe: 'bg-cat-lilac',
    onemcp_call: 'bg-cat-amber',
    onemcp_balance: 'bg-cat-pink',
  })[tool] ?? 'bg-line2';
/** Short, human argument of a step: the query for search, the capability id for call/describe. */
const stepArg = (st: Step) => {
  const i = (st.input ?? {}) as { query?: string; id?: string; ids?: string[] };
  return i.query ? `"${i.query}"` : (i.id ?? i.ids?.join(', ') ?? JSON.stringify(st.input));
};
const cost = (s: Step) => (s.output as { meta?: { cost?: string } })?.meta?.cost ?? null;
</script>

<template>
  <PageHeader
    title="Agent (demo)"
    subtitle="A model with access to only the 4 onemcp meta-tools. Every call goes through the gateway and is billed to your organization."
  >
    <span
      v-if="status?.enabled"
      class="border border-line bg-panel px-2.5 py-1.5 font-mono text-xs"
      >{{ status.model }}</span
    >
    <button v-if="turns.length" class="btn-ghost" :disabled="busy" @click="turns = []">
      New chat
    </button>
  </PageHeader>
  <div v-if="status && !status.enabled" class="card text-sm text-fg2">
    The demo agent needs a model key: set <span class="mono">ANTHROPIC_API_KEY</span> for the api
    service and restart it. Without a key, use the
    <router-link to="/playground">Playground</router-link> or connect your own agent (<router-link
      to="/connect"
      >Connect agent</router-link
    >).
  </div>
  <div
    v-else
    class="grid border border-line bg-panel xl:h-[calc(100vh-210px)] xl:min-h-[520px] xl:grid-cols-[minmax(0,1fr)_340px]"
  >
    <section class="flex min-h-[520px] min-w-0 flex-col">
      <div ref="box" class="flex-1 space-y-5 overflow-y-auto p-6" aria-live="polite">
        <div v-if="!turns.length" class="grid h-full place-items-center">
          <div class="max-w-xl text-center">
            <p class="mb-4 text-fg2">
              Ask a question about data. The agent finds a source with onemcp_search and calls it.
            </p>
          </div>
        </div>
        <div v-for="(t, i) in turns" :key="i" :class="t.role === 'user' ? 'flex justify-end' : ''">
          <div
            v-if="t.role === 'user'"
            class="max-w-[75%] bg-ink px-4 py-3 text-[15px] leading-normal text-[#f2f3f5]"
          >
            {{ t.content }}
          </div>
          <div v-else class="flex max-w-[760px] gap-3">
            <span
              class="h-[30px] w-[30px] shrink-0 bg-accent [clip-path:polygon(0_18%,100%_0,100%_82%,0_100%)]"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-1 flex-col gap-2.5">
              <details v-for="(st, k) in t.steps" :key="k" class="border border-line bg-panel">
                <summary class="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-[13px]">
                  <span class="mark" :class="st.isError ? 'bg-err' : toolMark(st.tool)" />
                  <span class="font-mono text-[12.5px]">{{ st.tool }}</span>
                  <span class="min-w-0 flex-1 truncate font-mono text-xs text-muted">{{
                    stepArg(st)
                  }}</span>
                  <span class="shrink-0 font-mono text-xs text-muted">{{
                    cost(st) ?? `${st.ms} ms`
                  }}</span>
                </summary>
                <pre class="code-dark max-h-48 !text-xs">{{ pretty(st.output) }}</pre>
              </details>
              <div class="border border-line bg-panel px-4 py-3.5 text-[15px] leading-relaxed">
                <div class="whitespace-pre-wrap">{{ t.content }}</div>
                <div
                  v-if="t.meta"
                  class="mt-3 border-t border-hair pt-2.5 text-[12.5px] text-muted"
                >
                  {{ t.meta }}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div v-if="busy" class="text-sm text-muted">Agent is working… (search → call)</div>
      </div>
      <div v-if="error" class="border-t border-line px-6 py-2 text-sm text-err" role="alert">
        {{ error }}
      </div>
      <div class="border-t border-line p-4">
        <form class="flex gap-2.5 border border-line2 bg-panel p-2" @submit.prevent="send()">
          <label for="agent-q" class="sr-only">Message to the agent</label>
          <input
            id="agent-q"
            v-model="input"
            class="min-w-0 flex-1 border-0 bg-transparent px-2 text-[15px] outline-none"
            placeholder="Ask about an exchange rate, a price, a block, a company, the weather…"
            :disabled="busy"
          />
          <button class="btn !px-5" :disabled="busy || !input.trim()">Send</button>
        </form>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <button
            v-for="e in examples"
            :key="e"
            class="btn-soft !text-[13px]"
            :disabled="busy"
            @click="send(e)"
          >
            {{ e }}
          </button>
        </div>
      </div>
    </section>

    <aside class="flex flex-col gap-4 border-t border-line bg-panel2 p-6 xl:border-t-0 xl:border-l">
      <div class="eyebrow">Tool trace</div>
      <div v-if="!lastSteps.length" class="text-sm text-muted">
        The calls behind the latest answer show up here: searches, describes and source calls.
      </div>
      <ol class="flex flex-col">
        <li v-for="(st, k) in lastSteps" :key="k" class="flex gap-3">
          <div class="flex flex-col items-center">
            <span class="mt-1 h-2.5 w-2.5" :class="st.isError ? 'bg-err' : toolMark(st.tool)" />
            <span class="w-px flex-1 bg-line2" />
          </div>
          <div class="min-w-0 flex-1 pb-4">
            <div class="flex justify-between gap-2 text-[13.5px] font-medium">
              <span>{{ st.tool.replace('onemcp_', '') }}</span>
              <span class="font-mono text-xs font-normal text-muted">{{ st.ms }} ms</span>
            </div>
            <div class="mt-0.5 truncate font-mono text-[11.5px] text-fg2">{{ stepArg(st) }}</div>
            <div class="font-mono text-[11.5px] text-muted">
              ~{{ st.tokens }} tok{{ cost(st) ? ` · ${cost(st)}` : '' }}
            </div>
          </div>
        </li>
      </ol>
      <div
        v-if="lastSteps.length"
        class="mt-auto flex flex-col gap-2 border border-line bg-panel p-4 text-[13px]"
      >
        <div class="flex justify-between">
          <span class="text-muted">Tool calls</span
          ><span class="font-mono">{{ lastSteps.length }}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted">Data tokens</span
          ><span class="font-mono">~{{ lastSteps.reduce((a, x) => a + x.tokens, 0) }}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted">Tools in context</span><span class="font-mono">4</span>
        </div>
      </div>
    </aside>
  </div>
</template>
