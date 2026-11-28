import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { catalogPlugin } from "./server/catalogPlugin";

// HTTPS is required for getUserMedia on non-localhost origins (e.g. phone → dev laptop).
export default defineConfig({
  plugins: [react(), basicSsl(), catalogPlugin()],
  server: {
    host: true,
    port: 5173,
  },
});