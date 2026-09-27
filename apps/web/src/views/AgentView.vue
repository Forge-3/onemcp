<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue';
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
  'Jaka jest cena ETH w USD i ostatni blok Ethereum?',
  'Ile kosztuje 1 EUR w złotówkach wg NBP i wg EBC? Porównaj.',
  'Sprawdź w rejestrze LEI firmę PKO Bank Polski i podaj jej jurysdykcję.',
  'Jaka będzie pogoda w Gdańsku przez najbliższe 3 dni?',
  'Jakie mam saldo i ile wydałem dziś?',
];

onMounted(async () => {
  status.value = await get('/v1/playground/agent');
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
      meta: `${r.model} · ${r.steps.length} wywołań narzędzi · narzędzia w kontekście ~${r.toolsInContextTokens} tok · model ${r.usage.input}/${r.usage.output} tok`,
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

const cost = (s: Step) => (s.output as { meta?: { cost?: string } })?.meta?.cost ?? null;
</script>

<template>
  <PageHeader
    title="Agent (demo)"
    subtitle="Model językowy z dostępem wyłącznie do 4 meta-narzędzi onemcp. Każde wywołanie idzie przez gateway z rozliczeniem Twojej organizacji — widać cały ślad."
  >
    <span v-if="status?.enabled" class="badge">{{ status.model }}</span>
  </PageHeader>
  <div v-if="status && !status.enabled" class="card text-sm text-slate-300">
    Agent demo wymaga klucza modelu: ustaw <span class="mono">ANTHROPIC_API_KEY</span> dla usługi
    api i zrestartuj ją. Bez klucza użyj
    <router-link to="/playground" class="text-accent">Playground</router-link> albo podłącz własnego
    agenta (<router-link to="/connect" class="text-accent">Podłącz agenta</router-link>).
  </div>
  <div v-else class="card flex h-[calc(100vh-190px)] flex-col !p-0">
    <div ref="box" class="flex-1 space-y-4 overflow-y-auto p-5">
      <div v-if="!turns.length" class="grid h-full place-items-center">
        <div class="max-w-xl text-center">
          <p class="mb-4 text-muted">
            Zadaj pytanie o dane — agent sam znajdzie źródło przez onemcp_search i wywoła je.
          </p>
          <div class="flex flex-wrap justify-center gap-2">
            <button v-for="e in examples" :key="e" class="badge hover:bg-line" @click="send(e)">
              {{ e }}
            </button>
          </div>
        </div>
      </div>
      <div v-for="(t, i) in turns" :key="i" :class="t.role === 'user' ? 'flex justify-end' : ''">
        <div
          :class="
            t.role === 'user'
              ? 'max-w-[70%] rounded-2xl rounded-br-sm bg-accent px-4 py-2 text-white'
              : 'max-w-[85%]'
          "
        >
          <template v-if="t.role === 'assistant'">
            <details
              v-if="t.steps?.length"
              class="mb-2 rounded-lg border border-line bg-ink text-xs"
            >
              <summary class="cursor-pointer px-3 py-2 text-muted">
                Ślad narzędzi ({{ t.steps.length }})
              </summary>
              <div v-for="(s, k) in t.steps" :key="k" class="border-t border-line px-3 py-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="mono" :class="s.isError ? 'text-rose-300' : 'text-accent2'">{{
                    s.tool
                  }}</span>
                  <span class="mono text-muted">{{ JSON.stringify(s.input) }}</span>
                  <span class="badge">{{ s.ms }} ms</span>
                  <span class="badge">~{{ s.tokens }} tok</span>
                  <span v-if="cost(s)" class="badge">{{ cost(s) }}</span>
                </div>
                <pre class="mono mt-1 max-h-40 overflow-auto text-slate-400">{{
                  pretty(s.output)
                }}</pre>
              </div>
            </details>
            <div class="whitespace-pre-wrap text-slate-100">{{ t.content }}</div>
            <div v-if="t.meta" class="mt-1 text-[11px] text-muted">{{ t.meta }}</div>
          </template>
          <template v-else>{{ t.content }}</template>
        </div>
      </div>
      <div v-if="busy" class="text-sm text-muted">Agent pracuje… (search → call)</div>
    </div>
    <div v-if="error" class="border-t border-line px-5 py-2 text-sm text-rose-300">{{ error }}</div>
    <form class="flex gap-2 border-t border-line p-4" @submit.prevent="send()">
      <input
        v-model="input"
        class="input"
        placeholder="Zapytaj o kurs, cenę, blok, firmę, pogodę…"
        :disabled="busy"
      />
      <button class="btn" :disabled="busy || !input.trim()">Wyślij</button>
    </form>
  </div>
</template>
