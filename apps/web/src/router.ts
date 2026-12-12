import { createRouter, createWebHistory } from 'vue-router';
import { restoreSession, session } from './lib/api';

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true, title: 'Sign in' },
    },
    {
      path: '/accept-invite',
      component: () => import('./views/AcceptInviteView.vue'),
      meta: { public: true, title: 'Invitation' },
    },
    { path: '/', component: () => import('./views/OverviewView.vue'), meta: { title: 'Overview' } },
    {
      path: '/security',
      component: () => import('./views/SecurityView.vue'),
      meta: { title: 'Account security' },
    },
    {
      path: '/connect',
      component: () => import('./views/ConnectView.vue'),
      meta: { title: 'Connect agent' },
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
      meta: { title: 'Source catalog' },
    },
    {
      path: '/keys',
      component: () => import('./views/KeysView.vue'),
      meta: { title: 'API keys' },
    },
    {
      path: '/credentials',
      component: () => import('./views/CredentialsView.vue'),
      meta: { title: 'Your keys (BYOK)' },
    },
    {
      path: '/billing',
      component: () => import('./views/BillingView.vue'),
      meta: { title: 'Balance & billing' },
    },
    {
      path: '/usage',
      component: () => import('./views/UsageView.vue'),
      meta: { title: 'Usage' },
    },
    {
      path: '/policies',
      component: () => import('./views/PoliciesView.vue'),
      meta: { title: 'Policies & limits' },
    },
    {
      path: '/audit',
      component: () => import('./views/AuditView.vue'),
      meta: { title: 'Audit log' },
    },
    {
      path: '/admin/studio',
      component: () => import('./views/StudioView.vue'),
      meta: { admin: true, title: 'Connector Studio' },
    },
    {
      path: '/admin/analytics',
      component: () => import('./views/AnalyticsView.vue'),
      meta: { admin: true, title: 'Analytics' },
    },
    {
      path: '/admin/console',
      component: () => import('./views/ConsoleView.vue'),
      props: { scope: 'admin' },
      meta: { admin: true, title: 'Agent console' },
    },
    {
      path: '/developer/console',
      component: () => import('./views/ConsoleView.vue'),
      props: { scope: 'developer' },
      meta: { title: 'API console' },
    },
    {
      path: '/admin/reports',
      component: () => import('./views/ReportsView.vue'),
      meta: { admin: true, title: 'Operator reports' },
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
