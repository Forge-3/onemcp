<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AuthLayout from '../components/AuthLayout.vue';
import ErrorNote from '../components/ErrorNote.vue';
import { get, post } from '../lib/api';

/**
 * Landing page of the link in the invitation e-mail (OMCP-809). The token in the URL is the credential; it is
 * single use. A person without an account sets a password here, a person with one just joins.
 */
interface Preview {
  orgName: string;
  email: string;
  role: string;
  needsPassword: boolean;
}

const route = useRoute();
const token = computed(() => String(route.query.token ?? ''));
const preview = ref<Preview | null>(null);
const error = ref<string | null>(null);
const done = ref<'created' | 'joined' | null>(null);
const name = ref('');
const password = ref('');
const busy = ref(false);
const loaded = ref(false);

onMounted(async () => {
  try {
    preview.value = await get<Preview>(
      `/v1/invitations/preview?token=${encodeURIComponent(token.value)}`,
    );
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loaded.value = true;
  }
});

const roleLabel: Record<string, string> = {
  admin: 'Admin',
  member: 'Member',
  billing: 'Billing',
};

const benefits = [
  {
    mark: 'bg-cat-sky',
    title: 'Shared balance',
    text: "Your agents' calls are charged to the organization's balance, not your card.",
  },
  {
    mark: 'bg-cat-lilac',
    title: 'Organization policies',
    text: 'An admin sets the allowed sources and limits. They apply to every key.',
  },
  {
    mark: 'bg-cat-amber',
    title: 'Your own API keys',
    text: 'Create keys for your agents, scoped to just the capabilities they need.',
  },
  {
    mark: 'bg-cat-pink',
    title: 'Full audit log',
    text: 'Every change to keys, policies and payments lands in an append-only log.',
  },
];

async function submit() {
  if (!preview.value) return;
  if (preview.value.needsPassword && password.value.length < 8) {
    error.value = 'Password must be at least 8 characters.';
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ status: 'created' | 'joined' }>('/v1/invitations/accept', {
      token: token.value,
      ...(preview.value.needsPassword ? { password: password.value } : {}),
      ...(preview.value.needsPassword && name.value.trim() ? { name: name.value.trim() } : {}),
    });
    done.value = r.status;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout panel="dark">
    <div>
      <div class="eyebrow">Invitation to onemcp</div>
      <h1 class="mt-2.5 text-[44px] leading-[1.05] font-normal tracking-[-0.03em]">
        {{
          done
            ? 'All set'
            : preview
              ? `Join ${preview.orgName}`
              : loaded
                ? 'This link does not work'
                : 'Checking invitation…'
        }}
      </h1>
    </div>

    <template v-if="!loaded" />

    <template v-else-if="done">
      <div class="flex items-start gap-3.5 border border-line bg-panel p-5">
        <span
          class="flex h-8 w-8 shrink-0 items-center justify-center bg-ok-bg text-ok-fg"
          aria-hidden="true"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
          >
            <path d="M5 12l5 5 9-10" />
          </svg>
        </span>
        <p class="text-[15px] leading-normal">
          {{
            done === 'created'
              ? 'Account created and invitation accepted.'
              : 'Invitation accepted. You are now a member of the organization.'
          }}
        </p>
      </div>
      <router-link
        class="btn h-[50px] justify-center text-[15.5px]"
        :to="{ path: '/login', query: { email: preview?.email } }"
      >
        Go to sign in →
      </router-link>
    </template>

    <template v-else-if="preview">
      <dl class="grid grid-cols-1 border border-line bg-panel sm:grid-cols-3">
        <div class="border-b border-hair px-4 py-3.5 sm:border-r sm:border-b-0">
          <dt class="text-xs text-muted">Organization</dt>
          <dd class="mt-1 text-[14.5px] font-medium">{{ preview.orgName }}</dd>
        </div>
        <div class="border-b border-hair px-4 py-3.5 sm:border-r sm:border-b-0">
          <dt class="text-xs text-muted">Role</dt>
          <dd class="mt-1 flex items-center gap-2 text-[14.5px] font-medium">
            <span class="mark bg-cat-lilac" />{{ roleLabel[preview.role] ?? preview.role }}
          </dd>
        </div>
        <div class="px-4 py-3.5">
          <dt class="text-xs text-muted">Email</dt>
          <dd class="mt-1 truncate font-mono text-[13px]">{{ preview.email }}</dd>
        </div>
      </dl>
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <template v-if="preview.needsPassword">
          <div>
            <label class="mb-1.5 block text-[13px] font-medium" for="inv-name"
              >Full name <span class="font-normal text-muted">(optional)</span></label
            >
            <input
              id="inv-name"
              v-model="name"
              class="input h-12 text-[15px]"
              autocomplete="name"
            />
          </div>
          <div>
            <label class="mb-1.5 block text-[13px] font-medium" for="inv-pass"
              >Password <span class="font-normal text-muted">(min. 8 characters)</span></label
            >
            <input
              id="inv-pass"
              v-model="password"
              class="input h-12 text-[15px]"
              type="password"
              required
              minlength="8"
              autocomplete="new-password"
            />
          </div>
        </template>
        <p v-else class="border border-line bg-panel2 px-4 py-3.5 text-sm text-fg2">
          You already have an account with this email, so just confirm.
        </p>
        <ErrorNote :error="error" />
        <button class="btn h-[50px] w-full justify-center text-[15.5px]" :disabled="busy">
          {{ preview.needsPassword ? 'Create account and join' : 'Join organization' }} →
        </button>
        <p class="text-[12.5px] text-muted">This link works once and expires after 7 days.</p>
      </form>
    </template>

    <template v-else>
      <ErrorNote :error="error ?? 'This invitation is invalid or has expired.'" />
      <p class="text-sm text-fg2">
        Ask an organization admin for a new invitation. Each link works once and expires after 7
        days.
      </p>
      <router-link class="btn-ghost h-12 justify-center" to="/login">Go to sign in</router-link>
    </template>

    <template #panel>
      <div class="eyebrow !text-ink-muted">What you get after joining</div>
      <div class="grid grid-cols-2 gap-1">
        <div
          v-for="b in benefits"
          :key="b.title"
          class="flex min-h-[170px] flex-col gap-2.5 bg-ink2 p-6"
        >
          <span class="mark !h-3.5 !w-2" :class="b.mark" />
          <span class="text-lg">{{ b.title }}</span>
          <span class="text-[13.5px] leading-normal text-[#c9cdd3]">{{ b.text }}</span>
        </div>
      </div>
      <div class="mt-auto flex gap-8 border-t border-ink-line pt-4 text-[13.5px] text-ink-muted">
        <span>one-time link</span><span>valid for 7 days</span
        ><span>role assigned by an admin</span>
      </div>
    </template>
  </AuthLayout>
</template>
