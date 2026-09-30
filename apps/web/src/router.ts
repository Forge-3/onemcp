import { createRouter, createWebHistory } from 'vue-router';
import { restoreSession, session } from './lib/api';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    {
      path: '/accept-invite',
      component: () => import('./views/AcceptInviteView.vue'),
      meta: { public: true },
    },
    { path: '/', component: () => import('./views/OverviewView.vue') },
    { path: '/security', component: () => import('./views/SecurityView.vue') },
    { path: '/connect', component: () => import('./views/ConnectView.vue') },
    { path: '/agent', component: () => import('./views/AgentView.vue') },
    { path: '/playground', component: () => import('./views/PlaygroundView.vue') },
    { path: '/catalog', component: () => import('./views/CatalogView.vue') },
    { path: '/keys', component: () => import('./views/KeysView.vue') },
    { path: '/credentials', component: () => import('./views/CredentialsView.vue') },
    { path: '/billing', component: () => import('./views/BillingView.vue') },
    { path: '/usage', component: () => import('./views/UsageView.vue') },
    { path: '/policies', component: () => import('./views/PoliciesView.vue') },
    { path: '/audit', component: () => import('./views/AuditView.vue') },
    {
      path: '/admin/studio',
      component: () => import('./views/StudioView.vue'),
      meta: { admin: true },
    },
    {
      path: '/admin/analytics',
      component: () => import('./views/AnalyticsView.vue'),
      meta: { admin: true },
    },
    {
      path: '/admin/console',
      component: () => import('./views/ConsoleView.vue'),
      props: { scope: 'admin' },
      meta: { admin: true },
    },
    {
      path: '/developer/console',
      component: () => import('./views/ConsoleView.vue'),
      props: { scope: 'developer' },
    },
    {
      path: '/admin/reports',
      component: () => import('./views/ReportsView.vue'),
      meta: { admin: true },
    },
  ],
});

router.beforeEach(async (to) => {
  await restoreSession();
  if (!to.meta.public && !session.user) return { path: '/login', query: { next: to.fullPath } };
  if (to.meta.admin && !session.user?.isPlatformAdmin) return '/';
  if (to.meta.admin && session.user?.mfaRequired && !session.user.mfa) return '/security';
  return true;
});
