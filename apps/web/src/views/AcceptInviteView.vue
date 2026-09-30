<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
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
  <div class="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4">
    <h1 class="mb-1 text-2xl font-bold">Zaproszenie do onemcp</h1>

    <div v-if="!loaded" class="text-sm text-muted">Sprawdzam zaproszenie…</div>

    <template v-else-if="done">
      <div class="card space-y-3">
        <p class="font-medium">
          {{
            done === 'created'
              ? 'Konto utworzone i zaproszenie przyjęte.'
              : 'Zaproszenie przyjęte, jesteś już w organizacji.'
          }}
        </p>
        <router-link
          class="btn justify-center"
          :to="{ path: '/login', query: { email: preview?.email } }"
        >
          Przejdź do logowania
        </router-link>
      </div>
    </template>

    <template v-else-if="preview">
      <p class="mb-4 text-sm text-muted">
        Dołączasz do organizacji <b class="text-slate-200">{{ preview.orgName }}</b> jako
        <b class="text-slate-200">{{ roleLabel[preview.role] ?? preview.role }}</b
        >, adres: <span class="mono">{{ preview.email }}</span
        >.
      </p>
      <form class="card space-y-4" @submit.prevent="submit">
        <template v-if="preview.needsPassword">
          <div>
            <label class="label" for="inv-name">Imię i nazwisko (opcjonalnie)</label>
            <input id="inv-name" v-model="name" class="input" autocomplete="name" />
          </div>
          <div>
            <label class="label" for="inv-pass">Hasło (min. 8 znaków)</label>
            <input
              id="inv-pass"
              v-model="password"
              class="input"
              type="password"
              required
              minlength="8"
              autocomplete="new-password"
            />
          </div>
        </template>
        <p v-else class="text-sm text-muted">
          Masz już konto na ten adres, więc wystarczy potwierdzić.
        </p>
        <ErrorNote :error="error" />
        <button class="btn w-full justify-center" :disabled="busy">
          {{ preview.needsPassword ? 'Utwórz konto i dołącz' : 'Dołącz do organizacji' }}
        </button>
      </form>
    </template>

    <template v-else>
      <div class="card space-y-3">
        <ErrorNote :error="error ?? 'To zaproszenie jest nieprawidłowe lub wygasło.'" />
        <p class="text-sm text-muted">
          Poproś administratora organizacji o nowe zaproszenie. Każdy link działa jednorazowo i
          wygasa po 7 dniach.
        </p>
        <router-link class="btn-ghost justify-center" to="/login">Przejdź do logowania</router-link>
      </div>
    </template>
  </div>
</template>
