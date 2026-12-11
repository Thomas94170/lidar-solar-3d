import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.GITHUB_PAGES === 'true' ? '/lidar-solar-3d/' : '/',
  worker: {
    format: 'es',
  },
});
