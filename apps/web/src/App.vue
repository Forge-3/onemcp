<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { logout, post, session, setSession, type SessionInfo } from './lib/api';

const route = useRoute();
const router = useRouter();
const bare = computed(() => route.meta.public === true);

const nav = [
  { to: '/', label: 'Przegląd', icon: '◎' },
  { to: '/connect', label: 'Podłącz agenta', icon: '⚡' },
  { to: '/agent', label: 'Agent (demo)', icon: '✦' },
  { to: '/playground', label: 'Playground', icon: '▶' },
  { to: '/catalog', label: 'Katalog źródeł', icon: '☰' },
  { to: '/usage', label: 'Zużycie', icon: '▦' },
  { to: '/billing', label: 'Saldo i płatności', icon: '$' },
  { to: '/keys', label: 'Klucze API', icon: '⚿' },
  { to: '/credentials', label: 'Własne klucze (BYOK)', icon: '🔒' },
  { to: '/policies', label: 'Polityki i limity', icon: '⛨' },
  { to: '/security', label: 'Bezpieczeństwo konta', icon: '⛨' },
  { to: '/audit', label: 'Audyt', icon: '⎙' },
];
// API owners (org owner/admin) see how agents find their own capabilities.
const ownerNav = computed(() =>
  ['owner', 'admin'].includes(session.org?.role ?? '')
    ? [{ to: '/developer/console', label: 'Konsola API', icon: '◧' }]
    : [],
);
const adminNav = [
  { to: '/admin/studio', label: 'Connector Studio', icon: '✎' },
  { to: '/admin/analytics', label: 'Analityka', icon: '◔' },
  { to: '/admin/console', label: 'Konsola agentów', icon: '◧' },
  { to: '/admin/reports', label: 'Raporty operatora', icon: '∑' },
];

async function switchOrg(e: Event) {
  const orgId = (e.target as HTMLSelectElement).value;
  setSession(await post<SessionInfo>('/v1/auth/switch-org', { orgId }));
  location.reload();
}

async function signOut() {
  await logout();
  void router.push('/login');
}
</script>

<template>
  <router-view v-if="bare" />
  <div v-else class="flex min-h-screen">
    <aside
      class="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-line bg-panel px-3 py-4"
    >
      <div class="mb-6 flex items-center gap-2 px-2">
        <img src="/favicon.svg" class="h-7 w-7" alt="" />
        <div>
          <div class="text-lg leading-none font-bold">onemcp</div>
          <div class="text-[11px] text-muted">Google dla AI nad danymi</div>
        </div>
      </div>
      <nav class="flex flex-col gap-0.5">
        <router-link
          v-for="n in nav"
          :key="n.to"
          :to="n.to"
          class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-300 hover:bg-panel2"
          active-class="!bg-panel2 !text-white"
          exact-active-class="!bg-panel2 !text-white"
        >
          <span class="w-4 text-center text-muted">{{ n.icon }}</span
          >{{ n.label }}
        </router-link>
        <router-link
          v-for="n in ownerNav"
          :key="n.to"
          :to="n.to"
          class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-300 hover:bg-panel2"
          active-class="!bg-panel2 !text-white"
        >
          <span class="w-4 text-center text-muted">{{ n.icon }}</span
          >{{ n.label }}
        </router-link>
        <template v-if="session.user?.isPlatformAdmin">
          <div class="mt-4 mb-1 px-2.5 text-[11px] tracking-wider text-muted uppercase">
            Operator
          </div>
          <router-link
            v-for="n in adminNav"
            :key="n.to"
            :to="n.to"
            class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-300 hover:bg-panel2"
            active-class="!bg-panel2 !text-white"
          >
            <span class="w-4 text-center text-muted">{{ n.icon }}</span
            >{{ n.label }}
          </router-link>
        </template>
      </nav>
      <div class="mt-auto space-y-2 border-t border-line px-2 pt-3 text-xs">
        <select
          v-if="session.orgs.length > 1"
          class="input !py-1.5"
          :value="session.org?.id"
          @change="switchOrg"
        >
          <option v-for="o in session.orgs" :key="o.id" :value="o.id">{{ o.name }}</option>
        </select>
        <div v-else class="font-medium text-slate-200">{{ session.org?.name }}</div>
        <div class="text-muted">{{ session.user?.email }} · {{ session.org?.role }}</div>
        <button class="btn-ghost w-full justify-center" @click="signOut">Wyloguj</button>
      </div>
    </aside>
    <main class="min-w-0 flex-1 px-8 py-7">
      <router-view />
    </main>
  </div>
</template>
