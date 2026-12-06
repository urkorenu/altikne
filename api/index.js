// Vercel Function entry. The real handler is bundled from server/vercelEntry.ts into
// server-dist/handler.js by `npm run build` (see package.json "build:api").
export { default } from "../server-dist/handler.js";
