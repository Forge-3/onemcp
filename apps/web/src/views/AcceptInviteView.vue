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
  admin: 'administrator',
  member: 'członek',
  billing: 'rozliczenia',
};

const benefits = [
  {
    mark: 'bg-cat-sky',
    title: 'Wspólne saldo',
    text: 'Wywołania Twoich agentów obciążają saldo organizacji, nie Twoją kartę.',
  },
  {
    mark: 'bg-cat-lilac',
    title: 'Polityki organizacji',
    text: 'Dozwolone źródła i limity ustawia administrator. Działają dla każdego klucza.',
  },
  {
    mark: 'bg-cat-amber',
    title: 'Własne klucze API',
    text: 'Tworzysz klucze dla swoich agentów, z zakresem ograniczonym do potrzebnych capabilities.',
  },
  {
    mark: 'bg-cat-pink',
    title: 'Pełny audyt',
    text: 'Każda zmiana kluczy, polityk i płatności trafia do dziennika append-only.',
  },
];

async function submit() {
  if (!preview.value) return;
  if (preview.value.needsPassword && password.value.length < 8) {
    error.value = 'Hasło musi mieć co najmniej 8 znaków.';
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
      <div class="eyebrow">Zaproszenie do onemcp</div>
      <h1 class="mt-2.5 text-[44px] leading-[1.05] font-normal tracking-[-0.03em]">
        {{
          done
            ? 'Gotowe'
            : preview
              ? `Dołącz do ${preview.orgName}`
              : loaded
                ? 'Link nie działa'
                : 'Sprawdzam zaproszenie…'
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
              ? 'Konto utworzone i zaproszenie przyjęte.'
              : 'Zaproszenie przyjęte, jesteś już w organizacji.'
          }}
        </p>
      </div>
      <router-link
        class="btn h-[50px] justify-center text-[15.5px]"
        :to="{ path: '/login', query: { email: preview?.email } }"
      >
        Przejdź do logowania →
      </router-link>
    </template>

    <template v-else-if="preview">
      <dl class="grid grid-cols-1 border border-line bg-panel sm:grid-cols-3">
        <div class="border-b border-hair px-4 py-3.5 sm:border-r sm:border-b-0">
          <dt class="text-xs text-muted">Organizacja</dt>
          <dd class="mt-1 text-[14.5px] font-medium">{{ preview.orgName }}</dd>
        </div>
        <div class="border-b border-hair px-4 py-3.5 sm:border-r sm:border-b-0">
          <dt class="text-xs text-muted">Rola</dt>
          <dd class="mt-1 flex items-center gap-2 text-[14.5px] font-medium">
            <span class="mark bg-cat-lilac" />{{ roleLabel[preview.role] ?? preview.role }}
          </dd>
        </div>
        <div class="px-4 py-3.5">
          <dt class="text-xs text-muted">Adres</dt>
          <dd class="mt-1 truncate font-mono text-[13px]">{{ preview.email }}</dd>
        </div>
      </dl>
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <template v-if="preview.needsPassword">
          <div>
            <label class="mb-1.5 block text-[13px] font-medium" for="inv-name"
              >Imię i nazwisko <span class="font-normal text-muted">(opcjonalnie)</span></label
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
              >Hasło <span class="font-normal text-muted">(min. 8 znaków)</span></label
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
          Masz już konto na ten adres, więc wystarczy potwierdzić.
        </p>
        <ErrorNote :error="error" />
        <button class="btn h-[50px] w-full justify-center text-[15.5px]" :disabled="busy">
          {{ preview.needsPassword ? 'Utwórz konto i dołącz' : 'Dołącz do organizacji' }} →
        </button>
        <p class="text-[12.5px] text-muted">Link działa jednorazowo i wygasa po 7 dniach.</p>
      </form>
    </template>

    <template v-else>
      <ErrorNote :error="error ?? 'To zaproszenie jest nieprawidłowe lub wygasło.'" />
      <p class="text-sm text-fg2">
        Poproś administratora organizacji o nowe zaproszenie. Każdy link działa jednorazowo i wygasa
        po 7 dniach.
      </p>
      <router-link class="btn-ghost h-12 justify-center" to="/login"
        >Przejdź do logowania</router-link
      >
    </template>

    <template #panel>
      <div class="eyebrow !text-ink-muted">Co zobaczysz po dołączeniu</div>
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
        <span>link jednorazowy</span><span>ważny 7 dni</span
        ><span>rola nadana przez administratora</span>
      </div>
    </template>
  </AuthLayout>
</template>
