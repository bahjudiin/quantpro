import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev/preview proxy prefixes so the app can reach public exchange APIs
// server-side (avoids browser CORS/geo issues in some embedding contexts).
// Production builds call the exchanges directly from the browser, or via a
// user-configured proxy origin (More > Exchange & Data Health).
const px = (target: string, prefix: string) => ({
  target,
  changeOrigin: true,
  secure: true,
  rewrite: (path: string) => path.replace(new RegExp('^' + prefix), ''),
  headers: { 'User-Agent': 'QUANTPRO/0.1 research client' },
});
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0', port: 5173, allowedHosts: true,
    proxy: {
      '/x/binance': px('https://fapi.binance.com', '/x/binance'),
      '/x/btest': px('https://testnet.binancefuture.com', '/x/btest'),
      '/x/bybit': px('https://api.bybit.com', '/x/bybit'),
      '/x/okx': px('https://www.okx.com', '/x/okx'),
    },
  },
  preview: {
    host: '0.0.0.0', port: 4173, allowedHosts: true,
    proxy: {
      '/x/binance': px('https://fapi.binance.com', '/x/binance'),
      '/x/btest': px('https://testnet.binancefuture.com', '/x/btest'),
      '/x/bybit': px('https://api.bybit.com', '/x/bybit'),
      '/x/okx': px('https://www.okx.com', '/x/okx'),
    },
  },
});
