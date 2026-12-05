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

        // 管理：文件 / 统计 / 规则组（T04）
        { path: 'files', name: 'files', component: () => import('./views/FilesView.vue') },
        { path: 'stats', name: 'stats', component: () => import('./views/StatsManageView.vue') },
        { path: 'rule-groups', name: 'rule-groups', component: () => import('./views/RuleGroupsView.vue') },

        // 网关：站点 / 端口 / DNS 三个子页
        { path: 'gateway', name: 'gateway', component: () => import('./views/GatewayView.vue') },
        { path: 'gateway/ports', name: 'gateway-ports', component: () => import('./views/GatewayPortsView.vue') },
        { path: 'gateway/dns', name: 'gateway-dns', component: () => import('./views/DnsView.vue') },

        // 用户：会话 / IP 身份
        { path: 'users', redirect: '/users/sessions' },
        { path: 'users/sessions', name: 'users-sessions', component: () => import('./views/SessionsView.vue') },
        { path: 'users/identities', name: 'users-identities', component: () => import('./views/IpIdentitiesView.vue') },

        // 设置：常规安全 / 插件 / 日志 / 关于
        { path: 'settings', name: 'settings', component: () => import('./views/SettingsView.vue') },
        { path: 'settings/plugins', name: 'settings-plugins', component: () => import('./views/PluginsView.vue') },
        { path: 'settings/logs', name: 'settings-logs', component: () => import('./views/LogsView.vue') },
        { path: 'settings/about', name: 'settings-about', component: () => import('./views/AboutView.vue') },

        // 旧地址永久迁移，避免书签失效
        { path: 'dns', redirect: '/gateway/dns' },
        { path: 'sessions', redirect: '/users/sessions' },
        { path: 'ip-identities', redirect: '/users/identities' },
        { path: 'plugins', redirect: '/settings/plugins' },
        { path: 'about', redirect: '/settings/about' },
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
