import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { VitePWA } from "vite-plugin-pwa";
import { catalogPlugin } from "./server/catalogPlugin";

// HTTPS is required for getUserMedia on non-localhost origins (e.g. phone → dev laptop).
export default defineConfig({
  plugins: [
    react(),
    basicSsl(),
    catalogPlugin(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "מזווה חכם — סורק מלאי ביתי",
        short_name: "מזווה",
        description: "סריקת ברקוד וניהול מלאי מזווה ביתי עם קטלוג מוצרים ישראלי",
        lang: "he",
        dir: "rtl",
        start_url: "/",
        display: "standalone",
        background_color: "#F6F4EF",
        theme_color: "#F6F4EF",
        icons: [
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: /^\/api\//,
            handler: "NetworkOnly",
          },
        ],
      },
    }),
  ],
  server: {
    host: true,
    port: 5173,
  },
});