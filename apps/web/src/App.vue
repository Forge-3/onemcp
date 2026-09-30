<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import BrandMark from './components/BrandMark.vue';
import { DEMO_MODE, get, logout, post, session, setSession, type SessionInfo } from './lib/api';

const route = useRoute();
const router = useRouter();
const bare = computed(() => route.meta.public === true);
const drawer = ref(false);

interface NavItem {
  to: string;
  label: string;
}
interface NavGroup {
  label: string;
  /** Category colour of the group marker (see style.css). */
  mark: string;
  items: NavItem[];
}

// API owners (org owner/admin) see how agents find their own capabilities.
const isOwner = computed(() => ['owner', 'admin'].includes(session.org?.role ?? ''));
const groups = computed<NavGroup[]>(() => {
  const g: NavGroup[] = [
    {
      label: 'Start',
      mark: 'bg-cat-sky',
      items: [
        { to: '/', label: 'Przegląd' },
        { to: '/connect', label: 'Podłącz agenta' },
        { to: '/agent', label: 'Agent (demo)' },
        { to: '/playground', label: 'Playground' },
      ],
    },
    {
      label: 'Dane',
      mark: 'bg-cat-amber',
      items: [
        { to: '/catalog', label: 'Katalog źródeł' },
        { to: '/usage', label: 'Zużycie' },
        ...(isOwner.value ? [{ to: '/developer/console', label: 'Konsola API' }] : []),
      ],
    },
    {
      label: 'Rozliczenia',
      mark: 'bg-cat-pink',
      items: [{ to: '/billing', label: 'Saldo i płatności' }],
    },
    {
      label: 'Dostęp i kontrola',
      mark: 'bg-cat-lilac',
      items: [
        { to: '/keys', label: 'Klucze API' },
        { to: '/credentials', label: 'Własne klucze (BYOK)' },
        { to: '/policies', label: 'Polityki i limity' },
        { to: '/security', label: 'Bezpieczeństwo konta' },
        { to: '/audit', label: 'Audyt' },
      ],
    },
  ];
  if (session.user?.isPlatformAdmin)
    g.push({
      label: 'Operator',
      mark: 'bg-ink-fg',
      items: [
        { to: '/admin/studio', label: 'Connector Studio' },
        { to: '/admin/analytics', label: 'Analityka' },
        { to: '/admin/console', label: 'Konsola agentów' },
        { to: '/admin/reports', label: 'Raporty operatora' },
      ],
    });
  return g;
});
const isActive = (to: string) => (to === '/' ? route.path === '/' : route.path.startsWith(to));

const roleLabel: Record<string, string> = {
  owner: 'Właściciel',
  admin: 'Administrator',
  member: 'Członek',
  billing: 'Rozliczenia',
};
const initials = (s: string | undefined) =>
  (s ?? '?')
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

interface Balance {
  balance: string;
  mode: string;
  today: string;
  status: string;
}
const balance = ref<Balance | null>(null);
async function loadBalance() {
  try {
    balance.value = await get<Balance>('/v1/billing/balance');
  } catch {
    balance.value = null;
  }
}
// Once per signed-in org; the billing view refreshes it after a top-up via navigation.
watch(
  () => [session.org?.id, bare.value, route.path === '/billing'] as const,
  ([org, isBare]) => {
    if (org && !isBare) void loadBalance();
  },
  { immediate: true },
);
watch(
  () => route.fullPath,
  () => (drawer.value = false),
);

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
    <div
      v-if="drawer"
      class="fixed inset-0 z-30 bg-ink/40 lg:hidden"
      aria-hidden="true"
      @click="drawer = false"
    />
    <aside
      id="app-nav"
      class="fixed inset-y-0 left-0 z-40 flex h-screen w-64 shrink-0 flex-col overflow-y-auto bg-ink px-3.5 pt-5 pb-4 text-ink-fg transition-transform lg:sticky lg:top-0 lg:translate-x-0"
      :class="drawer ? 'translate-x-0' : '-translate-x-full'"
      aria-label="Nawigacja konsoli"
    >
      <router-link
        to="/"
        class="flex items-center gap-2.5 px-2.5 text-[#f2f3f5] no-underline hover:text-white"
      >
        <BrandMark :size="24" dark />
        <span class="text-[19px] font-medium tracking-[-0.02em]">onemcp</span>
        <span
          v-if="DEMO_MODE"
          class="ml-auto border border-ink-line px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
          >DEMO</span
        >
      </router-link>

      <div
        class="relative mt-4 flex items-center gap-2.5 border border-ink-line bg-ink2 px-3 py-2 text-[13.5px]"
      >
        <span
          class="flex h-[26px] w-[26px] shrink-0 items-center justify-center bg-cat-lilac text-xs font-semibold text-ink"
          aria-hidden="true"
          >{{ initials(session.org?.name) }}</span
        >
        <span class="min-w-0 flex-1">
          <span class="block truncate">{{ session.org?.name }}</span>
          <span class="block text-[11.5px] text-ink-muted"
            >{{ roleLabel[session.org?.role ?? ''] ?? session.org?.role
            }}{{ balance ? ` · ${balance.mode}` : '' }}</span
          >
        </span>
        <template v-if="session.orgs.length > 1">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            class="text-ink-muted"
            aria-hidden="true"
          >
            <path d="M7 10l5-5 5 5M7 14l5 5 5-5" />
          </svg>
          <select
            class="absolute inset-0 cursor-pointer opacity-0"
            aria-label="Przełącz organizację"
            :value="session.org?.id"
            @change="switchOrg"
          >
            <option v-for="o in session.orgs" :key="o.id" :value="o.id">{{ o.name }}</option>
          </select>
        </template>
      </div>

      <nav class="mt-3.5 flex flex-1 flex-col gap-2.5">
        <div v-for="g in groups" :key="g.label" class="flex flex-col gap-px">
          <div class="px-2.5 pb-1 text-[11px] tracking-[0.08em] text-[#9097a0] uppercase">
            {{ g.label }}
          </div>
          <router-link
            v-for="n in g.items"
            :key="n.to"
            :to="n.to"
            class="flex items-center gap-2.5 rounded-[2px] px-2.5 py-[5px] text-[13.5px] no-underline"
            :class="
              isActive(n.to)
                ? 'bg-[#f2f3f5] text-ink hover:text-ink'
                : 'text-[#d5d8dd] hover:bg-ink2 hover:text-white'
            "
            :aria-current="isActive(n.to) ? 'page' : undefined"
          >
            <span class="mark" :class="isActive(n.to) ? 'bg-accent' : g.mark" />
            {{ n.label }}
          </router-link>
        </div>
      </nav>

      <div v-if="balance" class="mt-3 flex flex-col gap-1.5 border border-ink-line px-3.5 py-2.5">
        <div class="flex items-baseline justify-between">
          <span class="text-xs text-ink-muted">Saldo</span>
          <span class="text-[19px] tracking-[-0.01em] tabular-nums">{{ balance.balance }}</span>
        </div>
        <div class="flex justify-between text-[11.5px] text-ink-muted">
          <span>dziś {{ balance.today }}</span>
          <router-link to="/billing" class="text-cat-amber hover:text-white">Doładuj</router-link>
        </div>
        <div v-if="balance.status === 'restricted'" class="text-[11.5px] text-cat-amber">
          Tylko darmowe źródła
        </div>
      </div>

      <div class="mt-3 flex items-center gap-2.5 px-1">
        <span
          class="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full text-xs font-semibold text-ink"
          :class="session.user?.isPlatformAdmin ? 'bg-cat-amber' : 'bg-cat-sky'"
          aria-hidden="true"
          >{{ initials(session.user?.email) }}</span
        >
        <span class="min-w-0 flex-1 text-[13px] leading-tight">
          <span class="block truncate">{{ session.user?.email }}</span>
          <span class="block text-[11.5px] text-ink-muted">{{
            session.user?.isPlatformAdmin
              ? 'Operator platformy'
              : (roleLabel[session.org?.role ?? ''] ?? '')
          }}</span>
        </span>
        <button
          class="flex p-1.5 text-ink-muted hover:text-white"
          aria-label="Wyloguj"
          title="Wyloguj"
          @click="signOut"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" />
          </svg>
        </button>
      </div>
    </aside>

    <div class="flex min-w-0 flex-1 flex-col">
      <header
        class="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-bg/95 px-4 backdrop-blur sm:px-6 lg:h-[64px] lg:px-10"
      >
        <button
          class="-ml-1 flex h-10 w-10 items-center justify-center border border-line bg-panel lg:hidden"
          aria-label="Menu"
          aria-controls="app-nav"
          :aria-expanded="drawer"
          @click="drawer = !drawer"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
        <div class="min-w-0 flex-1 truncate text-[12.5px] tracking-[0.08em] text-muted uppercase">
          <span class="hidden sm:inline">{{ session.org?.name }}</span>
          <span class="hidden px-2 sm:inline" aria-hidden="true">→</span>
          <span class="text-fg">{{ route.meta.title }}</span>
        </div>
        <span v-if="session.user?.mfa" class="chip-ok hidden sm:inline-block">MFA</span>
      </header>
      <main class="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <router-view />
      </main>
    </div>
  </div>
</template>
