<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ErrorNote from '../components/ErrorNote.vue';
import { post, setSession, type OrgRef, session } from '../lib/api';

const route = useRoute();
const router = useRouter();
const mode = ref<'login' | 'signup'>('login');
const email = ref('demo@onemcp.dev');
const password = ref('');
const orgName = ref('');
const error = ref<string | null>(null);
const busy = ref(false);

async function submit() {
  error.value = null;
  busy.value = true;
  try {
    const r = await post<{ token: string; user: typeof session.user; org: OrgRef; orgs: OrgRef[] }>(
      mode.value === 'login' ? '/v1/auth/login' : '/v1/auth/signup',
      mode.value === 'login'
        ? { email: email.value, password: password.value }
        : { email: email.value, password: password.value, orgName: orgName.value },
    );
    setSession(r);
    await router.push((route.query.next as string) || (mode.value === 'signup' ? '/connect' : '/'));
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div
    class="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_top,#1d2352,#0b1020_60%)] px-4"
  >
    <div class="w-full max-w-md">
      <div class="mb-8 text-center">
        <img src="/favicon.svg" class="mx-auto mb-3 h-12 w-12" alt="" />
        <h1 class="text-3xl font-bold">onemcp</h1>
        <p class="mt-2 text-muted">Jeden endpoint MCP. Setki źródeł danych. Jedno saldo.</p>
      </div>
      <form class="card space-y-4" @submit.prevent="submit">
        <div class="flex rounded-lg bg-ink p-1 text-sm">
          <button
            type="button"
            class="flex-1 rounded-md py-1.5"
            :class="mode === 'login' ? 'bg-panel2 text-white' : 'text-muted'"
            @click="mode = 'login'"
          >
            Logowanie
          </button>
          <button
            type="button"
            class="flex-1 rounded-md py-1.5"
            :class="mode === 'signup' ? 'bg-panel2 text-white' : 'text-muted'"
            @click="mode = 'signup'"
          >
            Nowe konto
          </button>
        </div>
        <div v-if="mode === 'signup'">
          <label class="label">Nazwa organizacji</label>
          <input
            v-model="orgName"
            class="input"
            required
            minlength="2"
            placeholder="np. Bank Przykładowy S.A."
          />
        </div>
        <div>
          <label class="label">E-mail</label>
          <input v-model="email" class="input" type="email" required autocomplete="username" />
        </div>
        <div>
          <label class="label">Hasło</label>
          <input
            v-model="password"
            class="input"
            type="password"
            required
            :minlength="mode === 'signup' ? 8 : 1"
            autocomplete="current-password"
          />
        </div>
        <ErrorNote :error="error" />
        <button class="btn w-full justify-center" :disabled="busy">
          {{ mode === 'login' ? 'Zaloguj' : 'Utwórz konto' }}
        </button>
        <p v-if="mode === 'login'" class="text-center text-xs text-muted">
          Demo: demo@onemcp.dev / demo1234 · operator: admin@onemcp.dev
        </p>
      </form>
    </div>
  </div>
</template>
