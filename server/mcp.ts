import type { IncomingMessage, ServerResponse } from "node:http";
import {
  applyMcpCors,
  resolveMcpBearerAuth,
  type McpAuthContext,
} from "./mcpAuth.ts";
import {
  addManualPantryItem,
  adjustHouseholdInventory,
  getExpiringItems,
  listHouseholdInventory,
  listShoppingItems,
  searchHouseholdInventory,
  type InventoryJoinedRow,
} from "./pantry.ts";
import {
  HttpError,
  applySecurityHeaders,
  checkRateLimit,
  clampString,
  getClientIp,
  getRequestOrigin,
  logEvent,
  readJsonBody,
  sendJson,
} from "./security.ts";

const SERVER_INFO = {
  name: "altikne-pantry",
  version: "1.0.0",
};

const SUPPORTED_PROTOCOL_VERSION = "2025-03-26";

const MCP_TOOLS = [
  {
    name: "get_pantry",
    description:
      "Get the user's complete home pantry inventory grouped by location (מזווה, מקרר, מקפיא), including quantities, pack sizes, expiry dates, and items expiring within 7 days. Call this single tool before suggesting recipes or checking what is at home.",
    inputSchema: {
      type: "object",
      properties: {
        location: {
          type: "string",
          description:
            "Optional storage location filter: 'מזווה', 'מקרר', 'מקפיא', or 'אחר'.",
        },
        include_out_of_stock: {
          type: "boolean",
          description: "Include items with quantity 0 (default false).",
        },
      },
    },
  },
  {
    name: "search_pantry",
    description:
      "Search the user's home pantry by product name, brand, barcode, or location to check if they already have an item before buying it.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Hebrew or English keyword (e.g. 'חלב', 'טחינה', 'פסטה').",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_expiring_soon",
    description:
      "List pantry items that are expired or expiring soon so you can suggest recipes that use them before they go to waste.",
    inputSchema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "Lookahead window in days (default 7).",
        },
      },
    },
  },
  {
    name: "get_shopping_list",
    description:
      "Get the user's automatic shopping list (items that are out of stock or at/below minimum quantity).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "add_pantry_item",
    description:
      "Add a new item (including non-barcode items like fresh vegetables, fruits, eggs, herbs) or increment its quantity in the user's pantry.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Item name in Hebrew or English (e.g. 'עגבניות', 'ביצים').",
        },
        quantity: {
          type: "number",
          description: "Quantity to add (default 1).",
        },
        location: {
          type: "string",
          description:
            "Storage location ('מזווה', 'מקרר', 'מקפיא', 'אחר', or 'auto' to infer from name).",
        },
        expiry_date: {
          type: "string",
          description: "Optional expiry date in YYYY-MM-DD format.",
        },
        min_quantity: {
          type: "number",
          description: "Optional minimum stock threshold for shopping list alerts.",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "adjust_inventory",
    description:
      "Adjust quantity of an existing pantry item by barcode or name (use negative delta after cooking a recipe, or positive delta after shopping).",
    inputSchema: {
      type: "object",
      properties: {
        barcode: {
          type: "string",
          description: "Item barcode (if known from get_pantry or search_pantry).",
        },
        name: {
          type: "string",
          description: "Item name to match if barcode is not supplied.",
        },
        delta: {
          type: "number",
          description: "Quantity change, e.g. -1 to consume one unit or +2 to add two.",
        },
        location: {
          type: "string",
          description: "Optional new storage location.",
        },
      },
      required: ["delta"],
    },
  },
  {
    name: "bulk_adjust_inventory",
    description:
      "Adjust multiple pantry items in a single call (ideal after cooking a recipe or returning from shopping).",
    inputSchema: {
      type: "object",
      properties: {
        updates: {
          type: "array",
          description: "List of inventory adjustments to apply.",
          items: {
            type: "object",
            properties: {
              barcode: { type: "string" },
              name: { type: "string" },
              delta: { type: "number" },
              location: { type: "string" },
            },
            required: ["delta"],
          },
        },
      },
      required: ["updates"],
    },
  },
  {
    name: "add_to_shopping_list",
    description:
      "Add a missing ingredient to the user's shopping list (creates item at quantity 0 with min_quantity 1 if not in pantry, or raises min_quantity above current stock).",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Missing item name to buy (e.g. 'שמנת מתוקה', 'פרמזן').",
        },
      },
      required: ["name"],
    },
  },
];

const MCP_PROMPTS = [
  {
    name: "suggest_recipes",
    description:
      "Suggest 3 practical Israeli-kitchen recipes based on what is currently in the user's pantry and what is expiring soon.",
    arguments: [
      {
        name: "meal_type",
        description: "Optional meal type (e.g. 'ארוחת ערב', 'צהריים', 'קינוח').",
        required: false,
      },
    ],
  },
  {
    name: "before_shopping_check",
    description:
      "Review current pantry stock and shopping list before going to the supermarket so the user avoids buying duplicates.",
    arguments: [],
  },
];

const MCP_RESOURCES = [
  {
    uri: "pantry://inventory",
    name: "Home Pantry Inventory",
    description: "Current items stored in the user's household pantry, fridge, and freezer.",
    mimeType: "application/json",
  },
  {
    uri: "pantry://shopping-list",
    name: "Shopping List",
    description: "Items that are out of stock or running low.",
    mimeType: "application/json",
  },
];

function formatItemSummary(item: InventoryJoinedRow) {
  return {
    barcode: item.barcode,
    name: item.name || item.barcode,
    manufacturer: item.manufacturer,
    pack: [item.pack_quantity, item.pack_unit].filter(Boolean).join(" ") || null,
    quantity: item.quantity,
    min_quantity: item.min_quantity,
    location: item.location,
    expiry_date: item.expiry_date,
    notes: item.notes,
  };
}

async function executeTool(
  auth: McpAuthContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ text: string; data: unknown; isError?: boolean }> {
  const hhId = auth.household.id;

  if (toolName === "get_pantry") {
    const locationFilter = clampString(args.location, 40);
    const includeOut = Boolean(args.include_out_of_stock);
    let items = await listHouseholdInventory(hhId);
    if (!includeOut) {
      items = items.filter((i) => i.quantity > 0);
    }
    if (locationFilter) {
      items = items.filter((i) => i.location === locationFilter);
    }
    const grouped: Record<string, ReturnType<typeof formatItemSummary>[]> = {};
    for (const item of items) {
      const loc = item.location || "מזווה";
      grouped[loc] ??= [];
      grouped[loc].push(formatItemSummary(item));
    }
    const expiringSoon = (await getExpiringItems(hhId, 7)).map((i) => ({
      ...formatItemSummary(i),
      days_until_expiry: i.days_until_expiry,
    }));
    const shoppingListCount = (await listShoppingItems(hhId)).length;
    const data = {
      household: auth.household.name,
      totalItems: items.length,
      shoppingListCount,
      expiringSoon,
      byLocation: grouped,
    };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "search_pantry") {
    const query = clampString(args.query, 100) ?? "";
    const matches = (await searchHouseholdInventory(hhId, query)).map(formatItemSummary);
    const data = { query, count: matches.length, matches };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "get_expiring_soon") {
    const days =
      args.days !== undefined && Number.isFinite(Number(args.days))
        ? Math.min(90, Math.max(1, Math.round(Number(args.days))))
        : 7;
    const items = (await getExpiringItems(hhId, days)).map((i) => ({
      ...formatItemSummary(i),
      days_until_expiry: i.days_until_expiry,
    }));
    const data = { withinDays: days, count: items.length, items };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "get_shopping_list") {
    const items = (await listShoppingItems(hhId)).map(formatItemSummary);
    const data = { count: items.length, items };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "add_pantry_item") {
    const name = clampString(args.name, 160);
    if (!name) {
      return {
        text: "Error: 'name' is required.",
        data: { error: "name_required" },
        isError: true,
      };
    }
    const qty =
      args.quantity !== undefined && Number.isFinite(Number(args.quantity))
        ? Math.min(999, Math.max(0, Number(args.quantity)))
        : 1;
    const item = await addManualPantryItem(hhId, auth.user.id, {
      name,
      quantity: qty,
      location: clampString(args.location, 40) ?? "auto",
      expiryDate:
        args.expiry_date !== undefined
          ? clampString(args.expiry_date, 20)
          : undefined,
      minQuantity:
        args.min_quantity !== undefined &&
        Number.isFinite(Number(args.min_quantity))
          ? Number(args.min_quantity)
          : undefined,
      engine: "mcp",
    });
    const data = { item: formatItemSummary(item) };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "adjust_inventory") {
    const delta = Number(args.delta);
    if (!Number.isFinite(delta) || Math.abs(delta) > 1000) {
      return {
        text: "Error: valid numeric 'delta' is required.",
        data: { error: "invalid_delta" },
        isError: true,
      };
    }
    let barcode = clampString(args.barcode, 64);
    const nameQuery = clampString(args.name, 160);
    if (!barcode && nameQuery) {
      const matches = await searchHouseholdInventory(hhId, nameQuery);
      if (matches.length === 0) {
        return {
          text: `No pantry item matching '${nameQuery}' was found.`,
          data: { error: "not_found", query: nameQuery },
          isError: true,
        };
      }
      barcode = matches[0].barcode;
    }
    if (!barcode) {
      return {
        text: "Error: either 'barcode' or 'name' is required.",
        data: { error: "barcode_or_name_required" },
        isError: true,
      };
    }
    const item = await adjustHouseholdInventory(hhId, auth.user.id, {
      barcode,
      delta,
      location: clampString(args.location, 40) ?? undefined,
      engine: "mcp",
    });
    const data = { item: formatItemSummary(item) };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "bulk_adjust_inventory") {
    const rawUpdates = Array.isArray(args.updates) ? args.updates : [];
    if (rawUpdates.length === 0 || rawUpdates.length > 50) {
      return {
        text: "Error: 'updates' must be a non-empty array of up to 50 adjustments.",
        data: { error: "invalid_updates" },
        isError: true,
      };
    }

    const updated: ReturnType<typeof formatItemSummary>[] = [];
    const notFound: string[] = [];

    for (const entry of rawUpdates) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const delta = Number(obj.delta);
      if (!Number.isFinite(delta) || Math.abs(delta) > 1000) continue;

      let barcode = clampString(obj.barcode, 64);
      const nameQuery = clampString(obj.name, 160);
      if (!barcode && nameQuery) {
        const matches = await searchHouseholdInventory(hhId, nameQuery);
        if (matches.length === 0) {
          notFound.push(nameQuery);
          continue;
        }
        barcode = matches[0].barcode;
      }
      if (!barcode) continue;

      const item = await adjustHouseholdInventory(hhId, auth.user.id, {
        barcode,
        delta,
        location: clampString(obj.location, 40) ?? undefined,
        engine: "mcp",
      });
      updated.push(formatItemSummary(item));
    }

    const data = { updatedCount: updated.length, updated, notFound };
    return { text: JSON.stringify(data, null, 2), data };
  }

  if (toolName === "add_to_shopping_list") {
    const name = clampString(args.name, 160);
    if (!name) {
      return {
        text: "Error: 'name' is required.",
        data: { error: "name_required" },
        isError: true,
      };
    }
    const existing = (await searchHouseholdInventory(hhId, name)).find(
      (i) => (i.name || "").trim().toLowerCase() === name.toLowerCase(),
    );
    let item: InventoryJoinedRow;
    if (existing) {
      const nextMin = Math.max(existing.min_quantity, existing.quantity);
      item = (await adjustHouseholdInventory(hhId, auth.user.id, {
        barcode: existing.barcode,
        delta: 0,
        minQuantity: Math.max(1, nextMin),
        engine: "mcp",
      }));
    } else {
      item = (await addManualPantryItem(hhId, auth.user.id, {
        name,
        quantity: 0,
        minQuantity: 1,
        location: "auto",
        engine: "mcp",
      }));
    }
    const data = { item: formatItemSummary(item) };
    return { text: JSON.stringify(data, null, 2), data };
  }

  return {
    text: `Unknown tool: ${toolName}`,
    data: { error: "unknown_tool" },
    isError: true,
  };
}

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

function jsonRpcResult(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function handleJsonRpcMessage(
  auth: McpAuthContext,
  msg: JsonRpcRequest,
): Promise<unknown | null> {
  const method = msg.method ?? "";
  const id = msg.id;
  const params = msg.params ?? {};

  // JSON-RPC notifications (no id) require no response payload
  if (method.startsWith("notifications/")) {
    return null;
  }

  if (method === "initialize") {
    const requestedVersion =
      typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : SUPPORTED_PROTOCOL_VERSION;
    return jsonRpcResult(id, {
      protocolVersion: requestedVersion,
      capabilities: {
        tools: { listChanged: false },
        prompts: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: SERVER_INFO,
      instructions:
        "Connected to the user's אל תקנה (altikne.com) home pantry. Use get_pantry and get_expiring_soon to see what ingredients are at home before suggesting recipes or shopping items. Reply in the user's language (usually Hebrew).",
    });
  }

  if (method === "ping") {
    return jsonRpcResult(id, {});
  }

  if (method === "tools/list") {
    return jsonRpcResult(id, { tools: MCP_TOOLS });
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const args =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    const outcome = await executeTool(auth, toolName, args);
    return jsonRpcResult(id, {
      content: [{ type: "text", text: outcome.text }],
      structuredContent: outcome.data,
      isError: Boolean(outcome.isError),
    });
  }

  if (method === "prompts/list") {
    return jsonRpcResult(id, { prompts: MCP_PROMPTS });
  }

  if (method === "prompts/get") {
    const promptName = typeof params.name === "string" ? params.name : "";
    const args =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (promptName === "suggest_recipes") {
      const meal =
        typeof args.meal_type === "string" && args.meal_type.trim()
          ? ` עבור ${args.meal_type.trim()}`
          : "";
      return jsonRpcResult(id, {
        description: "Suggest recipes from home pantry inventory",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `בדוק את המזווה שלי באמצעות get_pantry ו-get_expiring_soon, והצע 3 מתכונים פרקטיים${meal} שמתבססים על מה שכבר יש לי בבית (תעדף מוצרים שעומדים לפוג). לכל מתכון ציין אילו מצרכים כבר יש לי ואם חסר משהו קטן שאפשר להוסיף לרשימת הקניות.`,
            },
          },
        ],
      });
    }

    if (promptName === "before_shopping_check") {
      return jsonRpcResult(id, {
        description: "Review pantry & shopping list before shopping",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: "בדוק את המלאי שלי (get_pantry) ואת רשימת הקניות (get_shopping_list), סכם לי מה באמת צריך לקנות היום ומה כבר יש בשפע בבית שלא אקנה כפול.",
            },
          },
        ],
      });
    }

    return jsonRpcError(id, -32602, `Unknown prompt: ${promptName}`);
  }

  if (method === "resources/list") {
    return jsonRpcResult(id, { resources: MCP_RESOURCES });
  }

  if (method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    if (uri === "pantry://inventory") {
      const items = (await listHouseholdInventory(auth.household.id)).map(
        formatItemSummary,
      );
      return jsonRpcResult(id, {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              { household: auth.household.name, items },
              null,
              2,
            ),
          },
        ],
      });
    }
    if (uri === "pantry://shopping-list") {
      const items = (await listShoppingItems(auth.household.id)).map(formatItemSummary);
      return jsonRpcResult(id, {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify({ items }, null, 2),
          },
        ],
      });
    }
    return jsonRpcError(id, -32602, `Unknown resource: ${uri}`);
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}

export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const urlStr = req.url ?? "";
  const url = new URL(urlStr, "http://localhost");
  if (url.pathname !== "/mcp") {
    return false;
  }

  applySecurityHeaders(req, res);
  applyMcpCors(res);

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }

  const origin = getRequestOrigin(req);
  const auth = await resolveMcpBearerAuth(req);
  if (!auth) {
    sendJson(
      res,
      401,
      { error: "unauthorized", message: "Valid Bearer token required" },
      {
        "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    );
    return true;
  }

  if (!auth.hasAccess) {
    sendJson(res, 402, { error: "subscription_required" });
    return true;
  }

  const ip = getClientIp(req);
  const rl = checkRateLimit(`mcp:${auth.user.id}:${ip}`, 120, 60_000);
  if (!rl.allowed) {
    sendJson(
      res,
      429,
      { error: "rate_limited" },
      { "Retry-After": String(rl.retryAfterSec) },
    );
    return true;
  }

  if (req.method === "DELETE") {
    res.statusCode = 204;
    res.end();
    return true;
  }

  if (req.method === "GET") {
    // Stateless Streamable HTTP server: return 405 for unsolicited SSE stream
    res.statusCode = 405;
    res.setHeader("Allow", "POST, DELETE, OPTIONS");
    res.end();
    return true;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Allow", "POST, DELETE, OPTIONS");
    res.end();
    return true;
  }

  try {
    const body = (await readJsonBody(req, 128 * 1024)) as JsonRpcRequest;
    const response = await handleJsonRpcMessage(auth, body);
    if (response === null) {
      res.statusCode = 202;
      res.end();
      return true;
    }
    sendJson(res, 200, response);
    return true;
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.status, jsonRpcError(null, -32700, err.code));
      return true;
    }
    logEvent("error", "mcp_unhandled_error", {
      userId: auth.user.id,
      message: err instanceof Error ? err.message : String(err),
    });
    sendJson(res, 500, jsonRpcError(null, -32603, "Internal error"));
    return true;
  }
}
