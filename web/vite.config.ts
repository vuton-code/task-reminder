import { defineConfig, loadEnv } from 'vite';
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const base = process.env.BASE_PATH ?? env.BASE_PATH ?? '/';
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base)) throw new Error('Invalid BASE_PATH');
  return { base, build: { target: 'es2022' }, server: { port: 5173, strictPort: true } };
});
