import { createRouter, createWebHistory } from 'vue-router';
import { session } from './lib/api';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', component: () => import('./views/OverviewView.vue') },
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
      path: '/admin/reports',
      component: () => import('./views/ReportsView.vue'),
      meta: { admin: true },
    },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !session.token) return { path: '/login', query: { next: to.fullPath } };
  if (to.meta.admin && !session.user?.isPlatformAdmin) return '/';
  return true;
});
