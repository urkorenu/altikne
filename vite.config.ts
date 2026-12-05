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
      includeAssets: [
        "icon.svg",
        "icon-180.png",
        "icon-192.png",
        "icon-512.png",
      ],
      manifest: {
        name: "אל תקנה — ניהול מלאי מזווה ביתי",
        short_name: "אל תקנה",
        description: "סריקת ברקוד וניהול מלאי מזווה ביתי עם קטלוג מוצרים ישראלי — שלא תקנו כפול",
        lang: "he",
        dir: "rtl",
        start_url: "/",
        display: "standalone",
        background_color: "#F6F4EF",
        theme_color: "#F6F4EF",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/auth\//,
          /^\/oauth\//,
          /^\/\.well-known\//,
          /^\/mcp(\/|$)/,
          /^\/healthz$/,
        ],
        runtimeCaching: [
          {
            urlPattern: /^\/(api|auth|oauth|mcp|\.well-known)\b/,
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
