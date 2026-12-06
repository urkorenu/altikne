import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRequest, notFound } from "../server/handler.ts";

// Single Vercel Function for all server routes (see rewrites in vercel.json).
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const handled = await handleRequest(req, res);
  if (!handled) {
    notFound(req, res);
  }
}
