import type { Plugin } from "vite";
import { handleApiRequest } from "./apiHandler.ts";

export function catalogPlugin(): Plugin {
  return {
    name: "pantry-catalog-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const handled = await handleApiRequest(req, res);
          if (!handled) {
            next();
          }
        } catch (err) {
          next(err);
        }
      });
    },
  };
}
