import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const target = process.env.VITE_API_TARGET ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [vue()],
  // 相对路径：打包后资源按当前目录解析，控制台前缀可随时改（/_console、/x9f2...）
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/_console': { target, changeOrigin: true },
      '/health': { target, changeOrigin: true },
    },
  },
  build: {
    // Monaco 单 chunk 体积较大，放宽告警阈值（构建成功即可）
    chunkSizeWarningLimit: 4000,
  },
  worker: {
    format: 'es',
  },
});
