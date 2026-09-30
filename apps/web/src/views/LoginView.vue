<script setup lang="ts">
import type { MfaPending } from '@onemcp/shared';
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ErrorNote from '../components/ErrorNote.vue';
import { DEMO_MODE, post, setSession, type SessionInfo } from '../lib/api';

const route = useRoute();
const router = useRouter();
const mode = ref<'login' | 'signup'>('login');
const email = ref(DEMO_MODE ? 'demo@onemcp.dev' : '');
const password = ref('');
const orgName = ref('');
const error = ref<string | null>(null);
const busy = ref(false);
const mfaToken = ref('');
const code = ref('');
const recovery = ref(false);

async function submit() {
  error.value = null;
  busy.value = true;
  try {
    const r = mfaToken.value
      ? await post<SessionInfo>('/v1/auth/mfa/verify', {
          mfaToken: mfaToken.value,
          ...(recovery.value ? { recoveryCode: code.value } : { code: code.value }),
        })
      : await post<SessionInfo | MfaPending>(
          mode.value === 'login' ? '/v1/auth/login' : '/v1/auth/signup',
          mode.value === 'login'
            ? { email: email.value, password: password.value }
            : { email: email.value, password: password.value, orgName: orgName.value },
        );
    if ('mfaRequired' in r) {
      mfaToken.value = r.mfaToken;
      password.value = '';
      return;
    }
    code.value = '';
    mfaToken.value = '';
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
        <div v-if="!mfaToken" class="flex rounded-lg bg-ink p-1 text-sm">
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
        <div v-if="!mfaToken && mode === 'signup'">
          <label class="label">Nazwa organizacji</label>
          <input
            v-model="orgName"
            class="input"
            required
            minlength="2"
            placeholder="np. Bank Przykładowy S.A."
          />
        </div>
        <div v-if="!mfaToken">
          <label class="label">E-mail</label>
          <input v-model="email" class="input" type="email" required autocomplete="username" />
        </div>
        <div v-if="!mfaToken">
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
        <div v-if="mfaToken" class="space-y-3">
          <label class="label" for="mfa-code">{{
            recovery ? 'Kod odzyskiwania' : 'Kod z aplikacji uwierzytelniającej'
          }}</label>
          <input
            id="mfa-code"
            v-model="code"
            class="input"
            required
            :inputmode="recovery ? 'text' : 'numeric'"
            autocomplete="one-time-code"
            :maxlength="recovery ? 30 : 6"
          />
          <button
            type="button"
            class="btn-ghost"
            @click="
              recovery = !recovery;
              code = '';
            "
          >
            {{ recovery ? 'Użyj aplikacji' : 'Użyj kodu odzyskiwania' }}
          </button>
          <button
            type="button"
            class="btn-ghost"
            @click="
              mfaToken = '';
              code = '';
            "
          >
            Zacznij logowanie ponownie
          </button>
        </div>
        <ErrorNote :error="error" />
        <button class="btn w-full justify-center" :disabled="busy">
          {{ mfaToken ? 'Potwierdź kod' : mode === 'login' ? 'Zaloguj' : 'Utwórz konto' }}
        </button>
        <p v-if="mode === 'login' && DEMO_MODE" class="text-center text-xs text-muted">
          Demo: demo@onemcp.dev / demo1234 · operator: admin@onemcp.dev
        </p>
      </form>
    </div>
  </div>
</template>
