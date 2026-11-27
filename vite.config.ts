import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
// @ts-expect-error process is a nodejs global
const measureBuild = process.env.VITE_SPACE_DEV_TOOLS === "1";

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],

  // Measurement builds (scripts/build-measure.cmd): React's profiling build, so the
  // Space help panel can show React render times (React calls <Profiler> callbacks only
  // in development and profiling builds). Normal builds are unchanged.
  resolve: measureBuild ? { alias: { "react-dom/client": "react-dom/profiling" } } : undefined,

  build: {
    rollupOptions: {
      // Two documents, two entries. The floating widget runs in its own OS
      // window and may stay open all day, so it gets its own bundle rather
      // than paying for the dashboard, vault, and wallpaper code it
      // will never render — it is a few kilobytes of plain DOM and does not
      // pull React in at all.
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        widget: fileURLToPath(new URL("./widget.html", import.meta.url)),
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
