<script setup lang="ts">
import type { MfaPending } from '@onemcp/shared';
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AuthLayout from '../components/AuthLayout.vue';
import ErrorNote from '../components/ErrorNote.vue';
import SegControl from '../components/SegControl.vue';
import { DEMO_MODE, post, setSession, type SessionInfo } from '../lib/api';

const route = useRoute();
const router = useRouter();
const mode = ref<'login' | 'signup'>('login');
const queryParam = (k: string) => {
  const v = route.query[k];
  return typeof v === 'string' ? v : '';
};
// The invitation page links here with ?email= so the new member does not retype it.
const email = ref(queryParam('email') || (DEMO_MODE ? 'demo@onemcp.dev' : ''));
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
    await router.push(queryParam('next') || (mode.value === 'signup' ? '/connect' : '/'));
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <div>
      <div v-if="mfaToken" class="mb-2 font-mono text-xs text-muted">step 2 of 2 · {{ email }}</div>
      <h1 class="text-[44px] leading-[1.05] font-normal tracking-[-0.03em]">
        {{
          mfaToken
            ? 'Confirm your second factor'
            : mode === 'login'
              ? 'Sign in to the console'
              : 'Create an organization'
        }}
      </h1>
      <p class="mt-3.5 text-[15.5px] leading-normal text-fg2">
        {{
          mfaToken
            ? 'Enter the code from your authenticator app or one of your recovery codes.'
            : 'One MCP endpoint. Hundreds of data sources. One balance.'
        }}
      </p>
    </div>
    <SegControl
      v-if="!mfaToken"
      v-model="mode"
      class="flex [&>button]:flex-1"
      label="Mode"
      :options="[
        { value: 'login', label: 'Sign in' },
        { value: 'signup', label: 'New account' },
      ]"
    />
    <form class="flex flex-col gap-4" @submit.prevent="submit">
      <div v-if="!mfaToken && mode === 'signup'">
        <label class="auth-label" for="org-name">Organization name</label>
        <input
          id="org-name"
          v-model="orgName"
          class="input auth-input"
          required
          minlength="2"
          placeholder="e.g. Example Bank Inc."
        />
      </div>
      <div v-if="!mfaToken">
        <label class="auth-label" for="email">E-mail</label>
        <input
          id="email"
          v-model="email"
          class="input auth-input"
          type="email"
          required
          autocomplete="username"
        />
      </div>
      <div v-if="!mfaToken">
        <label class="auth-label" for="password">{{
          mode === 'signup' ? 'Password (min. 8 characters)' : 'Password'
        }}</label>
        <input
          id="password"
          v-model="password"
          class="input auth-input"
          type="password"
          required
          :minlength="mode === 'signup' ? 8 : 1"
          :autocomplete="mode === 'signup' ? 'new-password' : 'current-password'"
        />
      </div>
      <div v-if="mfaToken" class="flex flex-col gap-3">
        <label class="auth-label" for="mfa-code">{{
          recovery ? 'Recovery code' : 'Authenticator app code'
        }}</label>
        <input
          id="mfa-code"
          v-model="code"
          class="input auth-input font-mono !text-xl tracking-[0.2em]"
          required
          :inputmode="recovery ? 'text' : 'numeric'"
          autocomplete="one-time-code"
          :maxlength="recovery ? 30 : 6"
        />
      </div>
      <ErrorNote :error="error" />
      <button class="btn h-[50px] w-full justify-center text-[15.5px]" :disabled="busy">
        {{ mfaToken ? 'Confirm code' : mode === 'login' ? 'Sign in' : 'Create account' }} →
      </button>
      <div v-if="mfaToken" class="flex gap-2.5">
        <button
          type="button"
          class="btn-ghost h-11 flex-1 justify-center"
          @click="
            recovery = !recovery;
            code = '';
          "
        >
          {{ recovery ? 'Use authenticator app' : 'Use a recovery code' }}
        </button>
        <button
          type="button"
          class="btn-soft h-11 flex-1 justify-center"
          @click="
            mfaToken = '';
            code = '';
          "
        >
          Start over
        </button>
      </div>
      <p
        v-if="mode === 'login' && DEMO_MODE && !mfaToken"
        class="text-center font-mono text-xs text-muted"
      >
        Demo: demo@onemcp.dev / demo1234 · operator: admin@onemcp.dev
      </p>
    </form>
  </AuthLayout>
</template>

<style scoped>
@reference '../style.css';
.auth-label {
  @apply mb-1.5 block text-[13px] font-medium;
}
.auth-input {
  @apply h-12 text-[15px];
}
</style>
