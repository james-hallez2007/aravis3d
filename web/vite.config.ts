import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

// CesiumJS ships web workers, images and CSS that must be served as static files.
// They are copied to /cesium at build time; src/cesium-base.ts tells Cesium where they are.
const cesiumSource = "node_modules/cesium/Build/Cesium";

export default defineConfig({
  plugins: [
    viteStaticCopy({
      targets: [
        { src: `${cesiumSource}/ThirdParty`, dest: "cesium", rename: { stripBase: 4 } },
        { src: `${cesiumSource}/Workers`, dest: "cesium", rename: { stripBase: 4 } },
        { src: `${cesiumSource}/Assets`, dest: "cesium", rename: { stripBase: 4 } },
        { src: `${cesiumSource}/Widgets`, dest: "cesium", rename: { stripBase: 4 } },
      ],
    }),
  ],
  // The tile workers (src/tile.worker.ts) are ES modules, like the rest of the code.
  worker: { format: "es" },
  server: {
    port: 5173,
    // config/area.json lives one folder up, shared with the pipeline
    fs: { allow: [".."] },
    // Lets the viewer call the local API without CORS trouble: /api/... -> http://localhost:8000/...
    proxy: {
      "/api": { target: "http://localhost:8000", changeOrigin: true, rewrite: (p) => p.replace(/^\/api/, "") },
    },
  },
});
