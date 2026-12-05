export type EntitlementState = {
  hasAccess: boolean;
  status:
    | "free"
    | "active"
    | "trialing"
    | "cancelled_active"
    | "past_due"
    | "expired";
  trialDaysLeft: number;
  trialEndsAt: string;
  renewsAt: string | null;
  endsAt: string | null;
  canManageBilling: boolean;
};

export type UserProfile = {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  createdAt: string;
};

export type HouseholdProfile = {
  id: string;
  name: string;
  role: string;
};

export type AccountStats = {
  totalItems: number;
  inStockCount: number;
  lowStockCount: number;
};

export type SessionFlags = {
  googleAuthConfigured: boolean;
  billingEnabled: boolean;
  billingConfigured: boolean;
  hasYearlyPlan: boolean;
  receiptScannerConfigured: boolean;
  devAuthEnabled: boolean;
};

export type MeResponse =
  | ({
      authenticated: false;
    } & SessionFlags)
  | ({
      authenticated: true;
      user: UserProfile;
      household: HouseholdProfile;
      entitlement: EntitlementState;
      stats: AccountStats;
    } & SessionFlags);

export async function fetchMe(): Promise<MeResponse> {
  const res = await fetch("/api/me", { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(`Failed to fetch session (${res.status})`);
  }
  return (await res.json()) as MeResponse;
}

export async function logout(): Promise<void> {
  await fetch("/auth/logout", {
    method: "POST",
    credentials: "same-origin",
  });
}

export async function devLogin(options?: {
  email?: string;
  name?: string;
  expiredTrial?: boolean;
}): Promise<void> {
  const res = await fetch("/auth/dev-login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options ?? {}),
  });
  if (!res.ok) {
    throw new Error(`Dev login failed (${res.status})`);
  }
}

export async function updateHouseholdName(name: string): Promise<void> {
  const res = await fetch("/api/household", {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    throw new Error(`Failed to rename household (${res.status})`);
  }
}

export async function startCheckout(
  plan: "monthly" | "yearly" = "monthly",
): Promise<string> {
  const res = await fetch("/api/billing/checkout", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Checkout failed (${res.status})`);
  }
  const data = (await res.json()) as { url: string };
  return data.url;
}

export async function openBillingPortal(): Promise<string> {
  const res = await fetch("/api/billing/portal", {
    method: "POST",
    credentials: "same-origin",
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Portal failed (${res.status})`);
  }
  const data = (await res.json()) as { url: string };
  return data.url;
}

export async function deleteAccount(): Promise<void> {
  const res = await fetch("/api/account", {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!res.ok) {
    throw new Error(`Failed to delete account (${res.status})`);
  }
}

export function formatHeDate(iso: string | null | undefined): string {
  if (!iso) {
    return "";
  }
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return "";
  }
  return dt.toLocaleDateString("he-IL", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export type HouseholdMember = {
  userId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: string;
  joinedAt: string;
};

export type ActiveInvite = {
  code: string;
  url: string;
  expiresAt: string;
};

export type InvitePreview = {
  code: string;
  householdId: string;
  householdName: string;
  ownerName: string;
  memberCount: number;
  expiresAt: string;
};

export type ApiTokenInfo = {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  createdAt: string;
};

export type ConnectedOAuthApp = {
  clientId: string;
  clientName: string;
  connectedAt: string;
  expiresAt: string;
};

export async function fetchHouseholdMembers(): Promise<{
  members: HouseholdMember[];
  activeInvite: ActiveInvite | null;
}> {
  const res = await fetch("/api/household/members", {
    credentials: "same-origin",
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch members (${res.status})`);
  }
  return (await res.json()) as {
    members: HouseholdMember[];
    activeInvite: ActiveInvite | null;
  };
}

export async function createHouseholdInvite(): Promise<ActiveInvite> {
  const res = await fetch("/api/household/invite", {
    method: "POST",
    credentials: "same-origin",
  });
  if (!res.ok) {
    throw new Error(`Failed to create invite (${res.status})`);
  }
  const data = (await res.json()) as { invite: ActiveInvite };
  return data.invite;
}

export async function revokeHouseholdInvite(): Promise<void> {
  await fetch("/api/household/invite", {
    method: "DELETE",
    credentials: "same-origin",
  });
}

export async function fetchInvitePreview(
  code: string,
): Promise<InvitePreview | null> {
  try {
    const res = await fetch(
      `/api/household/invite/${encodeURIComponent(code)}`,
      { credentials: "same-origin" },
    );
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as { invite: InvitePreview };
    return data.invite;
  } catch {
    return null;
  }
}

export async function joinHousehold(
  code: string,
  mergeItems = true,
): Promise<{ householdName: string; mergedCount: number }> {
  const res = await fetch("/api/household/join", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, mergeItems }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Join failed (${res.status})`);
  }
  return (await res.json()) as { householdName: string; mergedCount: number };
}

export async function removeHouseholdMember(userId: string): Promise<void> {
  const res = await fetch(
    `/api/household/members/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
      credentials: "same-origin",
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to update membership (${res.status})`);
  }
}

export async function fetchApiTokens(): Promise<{
  tokens: ApiTokenInfo[];
  connectedApps: ConnectedOAuthApp[];
  mcpUrl: string;
}> {
  const res = await fetch("/api/tokens", { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(`Failed to fetch tokens (${res.status})`);
  }
  return (await res.json()) as {
    tokens: ApiTokenInfo[];
    connectedApps: ConnectedOAuthApp[];
    mcpUrl: string;
  };
}

export async function revokeConnectedApp(clientId: string): Promise<void> {
  const res = await fetch(
    `/api/mcp/connections/${encodeURIComponent(clientId)}`,
    {
      method: "DELETE",
      credentials: "same-origin",
    },
  );
  if (!res.ok) {
    throw new Error(`Revoke app failed (${res.status})`);
  }
}

export async function createApiToken(
  name: string,
): Promise<{ token: string; info: ApiTokenInfo }> {
  const res = await fetch("/api/tokens", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Create token failed (${res.status})`);
  }
  return (await res.json()) as { token: string; info: ApiTokenInfo };
}

export async function revokeApiToken(id: string): Promise<void> {
  const res = await fetch(`/api/tokens/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!res.ok) {
    throw new Error(`Revoke token failed (${res.status})`);
  }
}
