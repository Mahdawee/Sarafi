import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
// @ts-expect-error افزونهٔ ESM بدون تایپ
import i18n from "./scripts/i18n-plugin.mjs";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig({
  plugins: [i18n(), react()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  clearScreen: false,
  server: {
    host: "0.0.0.0",
    port: 1420,
    strictPort: true,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
    allowedHosts: true,
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: ["es2021", "chrome105", "safari13"],
    minify: "esbuild",
    sourcemap: false,
    chunkSizeWarningLimit: 3000,
  },
  // runner های CI (به‌ویژه ویندوز) کندتر از دستگاه توسعه‌اند. تست‌هایی که محلی زیر ۷ ثانیه
  // طول می‌کشند، با پیش‌فرض ۵ ثانیه‌ای Vitest روی CI شکست می‌خوردند (timeout، نه خطای منطقی).
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
