import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // 仅本机可访问：既有的 docker-compose 与 README 都按 localhost 口径运行，
    // 绑定全网卡 + allowedHosts: true 会让 dev server 的路径穿越类漏洞对同网段可达。
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // Vite 8（Rolldown 内核）不再支持对象形式的 manualChunks，只能用函数按模块路径分包。
        // 图表库不做手动分包：recharts 只被懒加载的 MetricsPage 引用，
        // 强制拆成 charts chunk 反而会被入口 modulepreload，首屏白下 377 KB。
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return 'react';
          return undefined;
        },
      },
    },
  },
});
