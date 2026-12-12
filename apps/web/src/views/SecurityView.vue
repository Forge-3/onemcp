<script setup lang="ts">
import type { MfaSetup, MfaStatus } from '@onemcp/shared';
import { computed, onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import ErrorNote from '../components/ErrorNote.vue';
import SegControl from '../components/SegControl.vue';
import { get, post, session, setSession, type SessionInfo } from '../lib/api';
import { chevronClip } from '../lib/format';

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
const steps = [
  { title: 'Off', text: 'password only' },
  { title: 'Secret in app', text: 'secret or otpauth URI' },
  { title: 'Recovery codes', text: 'shown once' },
  { title: 'On', text: 'password + code' },
];
const stage = computed(() =>
  codes.value.length ? 2 : status.value?.enabled ? 3 : setup.value ? 1 : 0,
);
const chevron = (i: number) => chevronClip(i, steps.length);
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
  <PageHeader
    title="Account security"
    :subtitle="`Two-factor authentication (TOTP) · ${session.user?.email ?? ''}`"
  >
    <span
      v-if="status"
      :class="status.enabled ? 'chip-ok' : 'chip-err'"
      class="!px-3 !py-1.5 !text-[13px]"
    >
      MFA {{ status.enabled ? 'on' : 'off' }}
    </span>
  </PageHeader>

  <div v-if="session.user?.mfaRequired" class="notice-warn mb-4">
    Platform operators must confirm a second factor to use the operator panel.
  </div>

  <ol class="mb-4 grid gap-1 sm:grid-cols-2 xl:grid-cols-4" aria-label="MFA setup steps">
    <li
      v-for="(st, i) in steps"
      :key="st.title"
      class="flex flex-col gap-0.5 py-3.5 pr-7"
      :class="[
        i === 0 ? 'pl-4' : 'pl-7',
        i === stage ? 'bg-accent text-white' : i < stage ? 'bg-ink text-white' : 'bg-panel text-fg',
      ]"
      :style="{ clipPath: chevron(i) }"
      :aria-current="i === stage ? 'step' : undefined"
    >
      <span class="font-mono text-[11px] opacity-75">0{{ i + 1 }}</span>
      <span class="text-[14.5px] font-medium">{{ st.title }}</span>
      <span class="text-xs opacity-75">{{ st.text }}</span>
    </li>
  </ol>

  <div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
    <section class="card flex flex-col gap-4 !px-7 !py-6">
      <ErrorNote :error="error" />

      <div v-if="codes.length" class="flex flex-col gap-4" role="status">
        <h2 class="text-xl font-normal tracking-[-0.01em]">Save your recovery codes</h2>
        <p class="text-sm text-fg2">
          You will not see them again after you leave this page. Each code works once.
        </p>
        <pre class="code-dark grid grid-cols-1 gap-x-8 gap-y-2 !text-[15px] sm:grid-cols-2">
<span v-for="(c, i) in codes" :key="c"><span class="text-ink-muted">{{ String(i + 1).padStart(2, '0') }}</span>  {{ c }}</span></pre>
        <div><button class="btn-dark" @click="codes = []">Codes saved, hide</button></div>
      </div>

      <template v-else-if="status && !status.enabled">
        <template v-if="!setup">
          <h2 class="text-xl font-normal tracking-[-0.01em]">MFA is off</h2>
          <p class="max-w-xl text-[14.5px] leading-relaxed text-fg2">
            Once enabled, signing in requires your password and a 6-digit code from an authenticator
            app. You also get 10 one-time recovery codes.
          </p>
          <div><button class="btn" :disabled="busy" @click="start">Set up MFA →</button></div>
        </template>
        <form v-else class="flex flex-col gap-4" @submit.prevent="enable">
          <h2 class="text-xl font-normal tracking-[-0.01em]">Add the account to your app</h2>
          <p class="text-sm text-fg2">
            Enter the secret or the URI below in your authenticator app. Treat them like a password.
          </p>
          <div>
            <label class="label" for="mfa-secret">Secret</label>
            <input
              id="mfa-secret"
              class="input bg-panel2 font-mono tracking-wider"
              readonly
              :value="setup.secret"
            />
          </div>
          <div>
            <label class="label" for="mfa-uri">App URI</label>
            <textarea
              id="mfa-uri"
              class="input h-16 resize-none bg-panel2 font-mono text-xs"
              readonly
              :value="setup.otpauthUrl"
            />
          </div>
          <div>
            <label class="label" for="enable-code">App code</label>
            <input
              id="enable-code"
              v-model="code"
              class="input h-12 !w-56 font-mono !text-xl tracking-[0.3em]"
              inputmode="numeric"
              autocomplete="one-time-code"
              required
              pattern="[0-9]{6}"
              maxlength="6"
            />
          </div>
          <div><button class="btn" :disabled="busy">Enable MFA</button></div>
        </form>
      </template>

      <form v-else-if="status?.enabled" class="flex flex-col gap-4" @submit.prevent="regenerate">
        <div class="flex flex-wrap items-baseline gap-3">
          <h2 class="flex-1 text-xl font-normal tracking-[-0.01em]">MFA is on</h2>
          <span class="text-[13px] text-muted"
            >recovery codes left:
            <b class="font-medium text-fg">{{ status.recoveryCodesLeft }}</b></span
          >
        </div>
        <p v-if="session.user?.mfaRequired && !session.user.mfa" class="notice-warn">
          MFA is already on. Sign out and sign in again with your second factor.
        </p>
        <div class="flex flex-col gap-1.5">
          <span class="eyebrow">Confirm to change settings</span>
          <SegControl
            :model-value="recovery ? 'rec' : 'app'"
            small
            label="Code type"
            :options="[
              { value: 'app', label: 'App code' },
              { value: 'rec', label: 'Recovery code' },
            ]"
            @update:model-value="
              (v: string) => {
                recovery = v === 'rec';
                code = '';
              }
            "
          />
        </div>
        <div>
          <label class="mb-1.5 block text-[13px] font-medium" for="security-code">{{
            recovery ? 'Recovery code' : 'App code'
          }}</label>
          <input
            id="security-code"
            v-model="code"
            class="input h-12 !w-80 font-mono !text-lg tracking-[0.12em]"
            required
            autocomplete="one-time-code"
            :inputmode="recovery ? 'text' : 'numeric'"
            :maxlength="recovery ? 30 : 6"
          />
        </div>
        <div class="flex flex-wrap gap-2.5">
          <button class="btn" :disabled="busy">Generate new codes</button>
          <button
            type="button"
            class="btn-danger !px-4 !py-2"
            :disabled="busy || !code"
            @click="disable"
          >
            Disable MFA
          </button>
        </div>
        <p class="border-t border-hair pt-3.5 text-[13px] leading-normal text-muted">
          New codes invalidate the previous ones. Disabling MFA removes access to the operator panel
          where MFA is required.
        </p>
      </form>
    </section>

    <aside class="flex flex-col gap-3 bg-ink p-6 text-[#f2f3f5]">
      <div class="eyebrow !text-ink-muted">How it works</div>
      <p class="text-sm leading-relaxed text-[#d5d8dd]">
        The TOTP secret is encrypted like BYOK keys: a data key wrapped by a KMS key. Recovery codes
        are stored only as SHA-256 hashes.
      </p>
      <dl class="mt-1 flex flex-col gap-2 border-t border-ink-line pt-3 text-[13px]">
        <div class="flex justify-between gap-3">
          <dt class="text-ink-muted">Algorithm</dt>
          <dd class="font-mono">TOTP · 30 s</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="text-ink-muted">Recovery codes</dt>
          <dd class="font-mono">10 · single use</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="text-ink-muted">Each TOTP code</dt>
          <dd>works once</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="text-ink-muted">Required for</dt>
          <dd>platform operators</dd>
        </div>
      </dl>
    </aside>
  </div>
</template>
