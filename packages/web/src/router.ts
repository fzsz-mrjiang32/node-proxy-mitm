import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from './stores/auth';
import { CONSOLE_BASE } from './base';

export const router = createRouter({
  // 控制台挂在自定义前缀下（默认 /_console），路由 base 必须跟着走
  history: createWebHistory(CONSOLE_BASE ? `${CONSOLE_BASE}/` : '/'),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/',
      component: () => import('./components/AppShell.vue'),
      children: [
        { path: '', name: 'overview', component: () => import('./views/DashboardView.vue') },
        { path: 'traffic', name: 'traffic', component: () => import('./views/TrafficView.vue') },
        { path: 'rules', name: 'rules', component: () => import('./views/RulesView.vue') },
        { path: 'gateway', name: 'gateway', component: () => import('./views/GatewayView.vue') },
        { path: 'ip-identities', name: 'ip-identities', component: () => import('./views/IpIdentitiesView.vue') },
        { path: 'dns', name: 'dns', component: () => import('./views/DnsView.vue') },
        { path: 'plugins', name: 'plugins', component: () => import('./views/PluginsView.vue') },
        { path: 'sessions', name: 'sessions', component: () => import('./views/SessionsView.vue') },
        { path: 'settings', name: 'settings', component: () => import('./views/SettingsView.vue') },
        { path: 'about', name: 'about', component: () => import('./views/AboutView.vue') },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (to.meta.public) return true;

  if (!auth.checked) await auth.check();
  if (!auth.authed) return { path: '/login', query: { next: to.fullPath } };
  return true;
});
