import { createRouter, createWebHistory } from 'vue-router';
import { restoreSession, session } from './lib/api';

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true, title: 'Logowanie' },
    },
    {
      path: '/accept-invite',
      component: () => import('./views/AcceptInviteView.vue'),
      meta: { public: true, title: 'Zaproszenie' },
    },
    { path: '/', component: () => import('./views/OverviewView.vue'), meta: { title: 'Przegląd' } },
    {
      path: '/security',
      component: () => import('./views/SecurityView.vue'),
      meta: { title: 'Bezpieczeństwo konta' },
    },
    {
      path: '/connect',
      component: () => import('./views/ConnectView.vue'),
      meta: { title: 'Podłącz agenta' },
    },
    {
      path: '/agent',
      component: () => import('./views/AgentView.vue'),
      meta: { title: 'Agent (demo)' },
    },
    {
      path: '/playground',
      component: () => import('./views/PlaygroundView.vue'),
      meta: { title: 'Playground' },
    },
    {
      path: '/catalog',
      component: () => import('./views/CatalogView.vue'),
      meta: { title: 'Katalog źródeł' },
    },
    {
      path: '/keys',
      component: () => import('./views/KeysView.vue'),
      meta: { title: 'Klucze API' },
    },
    {
      path: '/credentials',
      component: () => import('./views/CredentialsView.vue'),
      meta: { title: 'Własne klucze (BYOK)' },
    },
    {
      path: '/billing',
      component: () => import('./views/BillingView.vue'),
      meta: { title: 'Saldo i płatności' },
    },
    {
      path: '/usage',
      component: () => import('./views/UsageView.vue'),
      meta: { title: 'Zużycie' },
    },
    {
      path: '/policies',
      component: () => import('./views/PoliciesView.vue'),
      meta: { title: 'Polityki i limity' },
    },
    { path: '/audit', component: () => import('./views/AuditView.vue'), meta: { title: 'Audyt' } },
    {
      path: '/admin/studio',
      component: () => import('./views/StudioView.vue'),
      meta: { admin: true, title: 'Connector Studio' },
    },
    {
      path: '/admin/analytics',
      component: () => import('./views/AnalyticsView.vue'),
      meta: { admin: true, title: 'Analityka' },
    },
    {
      path: '/admin/console',
      component: () => import('./views/ConsoleView.vue'),
      props: { scope: 'admin' },
      meta: { admin: true, title: 'Konsola agentów' },
    },
    {
      path: '/developer/console',
      component: () => import('./views/ConsoleView.vue'),
      props: { scope: 'developer' },
      meta: { title: 'Konsola API' },
    },
    {
      path: '/admin/reports',
      component: () => import('./views/ReportsView.vue'),
      meta: { admin: true, title: 'Raporty operatora' },
    },
  ],
});

router.afterEach((to) => {
  document.title = to.meta.title ? `${String(to.meta.title)} · onemcp` : 'onemcp';
});

router.beforeEach(async (to) => {
  await restoreSession();
  if (!to.meta.public && !session.user) return { path: '/login', query: { next: to.fullPath } };
  if (to.meta.admin && !session.user?.isPlatformAdmin) return '/';
  if (to.meta.admin && session.user?.mfaRequired && !session.user.mfa) return '/security';
  return true;
});
