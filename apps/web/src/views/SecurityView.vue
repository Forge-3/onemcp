<script setup lang="ts">
import type { MfaSetup, MfaStatus } from '@onemcp/shared';
import { onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import ErrorNote from '../components/ErrorNote.vue';
import { get, post, session, setSession, type SessionInfo } from '../lib/api';

const status = ref<MfaStatus | null>(null);
const setup = ref<MfaSetup | null>(null);
const codes = ref<string[]>([]);
const code = ref('');
const recovery = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const challenge = () => (recovery.value ? { recoveryCode: code.value } : { code: code.value });
async function run(action: () => Promise<void>) {
  busy.value = true;
  error.value = null;
  try {
    await action();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
    code.value = '';
  }
}
const refresh = async () => {
  status.value = await get<MfaStatus>('/v1/auth/mfa');
};
onMounted(() => run(refresh));
const start = () =>
  run(async () => {
    setup.value = await post<MfaSetup>('/v1/auth/mfa/setup');
  });
const enable = () =>
  run(async () => {
    const r = await post<SessionInfo & { recoveryCodes: string[] }>('/v1/auth/mfa/enable', {
      code: code.value,
    });
    setSession(r);
    codes.value = r.recoveryCodes;
    setup.value = null;
    await refresh();
  });
const regenerate = () =>
  run(async () => {
    codes.value = (
      await post<{ recoveryCodes: string[] }>('/v1/auth/mfa/recovery-codes', challenge())
    ).recoveryCodes;
    await refresh();
  });
const disable = () =>
  run(async () => {
    setSession(await post<SessionInfo>('/v1/auth/mfa/disable', challenge()));
    codes.value = [];
    await refresh();
  });
</script>

<template>
  <PageHeader title="Bezpieczeństwo konta" subtitle="Uwierzytelnianie dwuskładnikowe (TOTP)" />
  <div class="card max-w-xl space-y-4">
    <ErrorNote :error="error" />
    <p v-if="session.user?.mfaRequired">
      Administrator platformy musi potwierdzić drugi czynnik, aby korzystać z panelu operatora.
    </p>
    <p v-if="status">
      MFA: {{ status.enabled ? 'włączone' : 'wyłączone'
      }}<span v-if="status.enabled">
        · Pozostałe kody odzyskiwania: {{ status.recoveryCodesLeft }}</span
      >
    </p>
    <div v-if="codes.length" class="space-y-3" role="status">
      <p>
        Zapisz te kody w bezpiecznym miejscu. Po opuszczeniu strony nie zobaczysz ich ponownie.
        Każdy działa raz.
      </p>
      <pre class="rounded bg-ink p-3">{{ codes.join('\n') }}</pre>
      <button class="btn" @click="codes = []">Kody zapisane — ukryj</button>
    </div>
    <template v-else-if="status && !status.enabled">
      <button v-if="!setup" class="btn" :disabled="busy" @click="start">Skonfiguruj MFA</button>
      <form v-else class="space-y-4" @submit.prevent="enable">
        <p>
          Dodaj konto TOTP w aplikacji uwierzytelniającej, używając poniższego sekretu lub URI.
          Traktuj je jak hasło.
        </p>
        <label class="label" for="mfa-secret">Sekret</label>
        <input id="mfa-secret" class="input font-mono" readonly :value="setup.secret" />
        <label class="label" for="mfa-uri">URI aplikacji</label>
        <textarea id="mfa-uri" class="input font-mono" readonly :value="setup.otpauthUrl" />
        <label class="label" for="enable-code">Kod z aplikacji</label>
        <input
          id="enable-code"
          v-model="code"
          class="input"
          inputmode="numeric"
          autocomplete="one-time-code"
          required
          pattern="[0-9]{6}"
          maxlength="6"
        />
        <button class="btn" :disabled="busy">Włącz MFA</button>
      </form>
    </template>
    <form v-else-if="status?.enabled" class="space-y-4" @submit.prevent="regenerate">
      <p v-if="session.user?.mfaRequired && !session.user.mfa">
        MFA jest już włączone. Wyloguj się i zaloguj ponownie z drugim czynnikiem.
      </p>
      <label class="label" for="security-code">{{
        recovery ? 'Kod odzyskiwania' : 'Kod z aplikacji'
      }}</label>
      <input
        id="security-code"
        v-model="code"
        class="input"
        required
        autocomplete="one-time-code"
        :inputmode="recovery ? 'text' : 'numeric'"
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
      <div class="flex flex-wrap gap-3">
        <button class="btn" :disabled="busy">Wygeneruj nowe kody</button>
        <button type="button" class="btn-ghost" :disabled="busy || !code" @click="disable">
          Wyłącz MFA
        </button>
      </div>
      <p class="text-sm text-muted">
        Nowe kody unieważnią poprzednie. Wyłączenie MFA odbierze dostęp do panelu operatora, jeśli
        MFA jest wymagane.
      </p>
    </form>
  </div>
</template>
