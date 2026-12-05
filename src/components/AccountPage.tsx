import { useCallback, useEffect, useState } from "react";
import {
  createApiToken,
  createHouseholdInvite,
  deleteAccount,
  fetchApiTokens,
  fetchHouseholdMembers,
  formatHeDate,
  logout,
  openBillingPortal,
  removeHouseholdMember,
  revokeApiToken,
  revokeConnectedApp,
  revokeHouseholdInvite,
  startCheckout,
  updateHouseholdName,
  type AccountStats,
  type ActiveInvite,
  type ApiTokenInfo,
  type ConnectedOAuthApp,
  type EntitlementState,
  type HouseholdMember,
  type HouseholdProfile,
  type UserProfile,
} from "../lib/auth";
import type { LegalDoc } from "./LegalModal";

type Props = {
  user: UserProfile;
  household: HouseholdProfile;
  entitlement: EntitlementState;
  stats: AccountStats;
  billingEnabled: boolean;
  billingConfigured: boolean;
  hasYearlyPlan: boolean;
  onRefreshSession: () => Promise<void>;
  onOpenLegal: (doc: LegalDoc) => void;
};

export function AccountPage({
  user,
  household,
  entitlement,
  stats,
  billingEnabled,
  billingConfigured,
  hasYearlyPlan,
  onRefreshSession,
  onOpenLegal,
}: Props) {
  const [householdInput, setHouseholdInput] = useState(household.name);
  const [savingHousehold, setSavingHousehold] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Family sharing state
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [activeInvite, setActiveInvite] = useState<ActiveInvite | null>(null);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);

  // MCP / AI Connector state
  const [aiAppTab, setAiAppTab] = useState<"chatgpt" | "claude" | "gemini">(
    "chatgpt",
  );
  const [mcpUrl, setMcpUrl] = useState(`${window.location.origin}/mcp`);
  const [connectedApps, setConnectedApps] = useState<ConnectedOAuthApp[]>([]);
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [newTokenName, setNewTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [mcpExpanded, setMcpExpanded] = useState(false);

  // Billing state
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);

  // Danger zone state
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setHouseholdInput(household.name);
  }, [household.name]);

  const loadAccountExtras = useCallback(async () => {
    try {
      const [hhData, tokData] = await Promise.all([
        fetchHouseholdMembers(),
        fetchApiTokens(),
      ]);
      setMembers(hhData.members);
      setActiveInvite(hhData.activeInvite);
      setTokens(tokData.tokens);
      setConnectedApps(tokData.connectedApps ?? []);
      setMcpUrl(tokData.mcpUrl);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadAccountExtras();
  }, [loadAccountExtras, household.id]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // clipboard blocked
    }
  };

  const initials = (user.name || user.email || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase();

  const handleRenameHousehold = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = householdInput.trim();
    if (!cleaned || cleaned === household.name) {
      return;
    }
    setSavingHousehold(true);
    try {
      await updateHouseholdName(cleaned);
      await onRefreshSession();
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2000);
    } finally {
      setSavingHousehold(false);
    }
  };

  const handleCreateAndShareInvite = async () => {
    setInviteLoading(true);
    try {
      const inv = await createHouseholdInvite();
      setActiveInvite(inv);
      if (navigator.share) {
        try {
          await navigator.share({
            title: `הצטרף למזווה «${household.name}» באל תקנה`,
            text: `הזמנתי אותך לנהל יחד את «${household.name}» באפליקציית אל תקנה:`,
            url: inv.url,
          });
          return;
        } catch {
          // user cancelled native share sheet; fall through to copy
        }
      }
      await navigator.clipboard.writeText(inv.url).catch(() => {});
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 2500);
    } finally {
      setInviteLoading(false);
    }
  };

  const handleRevokeInvite = async () => {
    await revokeHouseholdInvite();
    setActiveInvite(null);
  };

  const handleRemoveOrLeave = async (targetUserId: string) => {
    setMemberBusyId(targetUserId);
    try {
      await removeHouseholdMember(targetUserId);
      await onRefreshSession();
      await loadAccountExtras();
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingToken(true);
    try {
      const label = newTokenName.trim() || "Gemini / MCP";
      const res = await createApiToken(label);
      setCreatedToken(res.token);
      setNewTokenName("");
      setTokens((prev) => [res.info, ...prev]);
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string) => {
    await revokeApiToken(id);
    setTokens((prev) => prev.filter((t) => t.id !== id));
  };

  const handleRevokeConnectedApp = async (clientId: string) => {
    await revokeConnectedApp(clientId);
    setConnectedApps((prev) => prev.filter((a) => a.clientId !== clientId));
  };

  const handleGuidedConnect = async (
    targetUrl: string,
    key: string,
  ) => {
    await copyText(mcpUrl, key);
    window.open(targetUrl, "_blank", "noopener,noreferrer");
  };

  const handleSubscribe = async (plan: "monthly" | "yearly" = "monthly") => {
    setBillingError(null);
    setBillingLoading(true);
    try {
      const url = await startCheckout(plan);
      window.location.href = url;
    } catch (err) {
      setBillingError(
        err instanceof Error && err.message === "billing_not_configured"
          ? "מערכת התשלומים עדיין לא מוגדרת בשרת."
          : "לא ניתן לפתוח דף תשלום כרגע. נסה שוב.",
      );
      setBillingLoading(false);
    }
  };

  const handlePortal = async () => {
    setBillingError(null);
    setBillingLoading(true);
    try {
      const url = await openBillingPortal();
      window.location.href = url;
    } catch {
      setBillingError("לא ניתן לפתוח את פורטל ניהול המנוי כרגע.");
      setBillingLoading(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      await onRefreshSession();
    } finally {
      setLoggingOut(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    try {
      await deleteAccount();
      await onRefreshSession();
    } finally {
      setDeleting(false);
    }
  };

  const statusBadge = (() => {
    switch (entitlement.status) {
      case "active":
        return { label: "מנוי פעיל", tone: "ok" };
      case "trialing":
        return {
          label: `ניסיון חינם · ${entitlement.trialDaysLeft} ימים`,
          tone: entitlement.trialDaysLeft <= 3 ? "warn" : "ok",
        };
      case "cancelled_active":
        return { label: "בוטל (פעיל עד סוף התקופה)", tone: "warn" };
      case "past_due":
        return { label: "בעיה בתשלום", tone: "danger" };
      default:
        return { label: "הניסיון הסתיים", tone: "danger" };
    }
  })();

  const mcpSnippet = createdToken
    ? JSON.stringify(
        {
          mcpServers: {
            altikne: {
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${createdToken}`,
              },
            },
          },
        },
        null,
        2,
      )
    : "";

  return (
    <section className="stack">
      <div className="card profile-card">
        <div className="profile-head">
          {user.avatarUrl ? (
            <img
              className="avatar"
              src={user.avatarUrl}
              alt={user.name}
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="avatar avatar-fallback" aria-hidden>
              {initials}
            </div>
          )}
          <div className="profile-meta">
            <strong className="product-title">{user.name}</strong>
            <p className="sub" dir="ltr" style={{ textAlign: "right" }}>
              {user.email}
            </p>
          </div>
        </div>

        <div className="stats-grid">
          <div className="stat-box">
            <span className="stat-val">{stats.inStockCount}</span>
            <span className="stat-label">במלאי</span>
          </div>
          <div className="stat-box">
            <span className="stat-val">{stats.lowStockCount}</span>
            <span className="stat-label">לקנייה</span>
          </div>
          <div className="stat-box">
            <span className="stat-val">{stats.totalItems}</span>
            <span className="stat-label">סה״כ מוצרים</span>
          </div>
        </div>
      </div>

      {/* Family / Household Sharing */}
      <div className="card stack-sm">
        <div className="sub-card-head">
          <div>
            <strong className="product-title">שיתוף מזווה משפחתי</strong>
            <p className="sub">
              הזמן בן/בת זוג או שותפים לדירה לנהל יחד את אותו המזווה ורשימת הקניות
            </p>
          </div>
          <span className="mini-tag">{members.length || 1} חברים</span>
        </div>

        {members.length > 0 && (
          <div className="member-list">
            {members.map((m) => {
              const isMe = m.userId === user.id;
              const canRemove =
                (!isMe && household.role === "owner") ||
                (isMe && members.length > 1);
              return (
                <div key={m.userId} className="member-row">
                  {m.avatarUrl ? (
                    <img
                      src={m.avatarUrl}
                      alt=""
                      className="member-avatar"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="member-avatar avatar-fallback">
                      {(m.name || "?")[0]}
                    </div>
                  )}
                  <div className="member-info">
                    <strong>
                      {m.name} {isMe ? "(אני)" : ""}
                    </strong>
                    <span className="sub">
                      {m.role === "owner" ? "מנהל/ת המזווה" : "חבר/ה"}
                    </span>
                  </div>
                  {canRemove && (
                    <button
                      type="button"
                      className="text-action"
                      disabled={memberBusyId === m.userId}
                      onClick={() => void handleRemoveOrLeave(m.userId)}
                    >
                      {isMe ? "עזוב" : "הסר"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="btn-solid full-width"
          disabled={inviteLoading}
          onClick={() => void handleCreateAndShareInvite()}
        >
          {inviteLoading
            ? "יוצר קישור..."
            : inviteCopied
              ? "קישור ההזמנה הועתק ✓"
              : "הזמן שותף/ה למזווה"}
        </button>

        {activeInvite && (
          <div className="invite-box">
            <div className="code-row" dir="ltr">
              <code className="code-pill">{activeInvite.url}</code>
              <button
                type="button"
                className="text-action accent"
                onClick={() => void copyText(activeInvite.url, "invite")}
              >
                {copiedKey === "invite" ? "הועתק ✓" : "העתק"}
              </button>
            </div>
            <div className="invite-foot">
              <span className="sub">
                תקף עד {formatHeDate(activeInvite.expiresAt)}
              </span>
              <button
                type="button"
                className="text-action"
                onClick={() => void handleRevokeInvite()}
              >
                בטל קישור
              </button>
            </div>
          </div>
        )}
      </div>

      {/* AI / MCP Connection Card */}
      <div className="card stack-sm">
        <div className="sub-card-head">
          <div>
            <strong className="product-title">חיבור ל-AI (מתכונים ועזרה)</strong>
            <p className="sub">
              חבר את המזווה שלך ל-ChatGPT, Claude או Gemini בלחיצה — כדי לשאול מה לבשל ולעדכן מלאי בשיחה
            </p>
          </div>
          <span className="mini-tag ok">
            {connectedApps.length > 0
              ? `${connectedApps.length} מחובר`
              : "MCP"}
          </span>
        </div>

        {connectedApps.length > 0 && (
          <div className="member-list">
            {connectedApps.map((app) => (
              <div key={app.clientId} className="token-row">
                <div>
                  <strong>{app.clientName}</strong>
                  <p className="sub">
                    מחובר ✓ · מאז {formatHeDate(app.connectedAt)}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-delete"
                  onClick={() => void handleRevokeConnectedApp(app.clientId)}
                >
                  נתק
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="segmented" role="tablist" aria-label="בחר עוזר AI">
          <button
            type="button"
            className={aiAppTab === "chatgpt" ? "active" : ""}
            onClick={() => setAiAppTab("chatgpt")}
          >
            ChatGPT
          </button>
          <button
            type="button"
            className={aiAppTab === "claude" ? "active" : ""}
            onClick={() => setAiAppTab("claude")}
          >
            Claude
          </button>
          <button
            type="button"
            className={aiAppTab === "gemini" ? "active" : ""}
            onClick={() => setAiAppTab("gemini")}
          >
            Gemini
          </button>
        </div>

        <div className="guide-box">
          {aiAppTab === "chatgpt" && (
            <>
              <button
                type="button"
                className="btn-solid full-width"
                onClick={() =>
                  void handleGuidedConnect(
                    "https://chatgpt.com/#settings/Connectors",
                    "open-chatgpt",
                  )
                }
              >
                {copiedKey === "open-chatgpt"
                  ? "הכתובת הועתקה — פותח ChatGPT ✓"
                  : "העתק כתובת ופתח ChatGPT"}
              </button>
              <ol className="guide-steps">
                <li>הכפתור מעתיק את כתובת המזווה ופותח את הגדרות ה-Connectors</li>
                <li>לחץ <strong>Create / הוסף</strong>, הדבק את הכתובת ובחר OAuth</li>
                <li>אשר את החיבור עם חשבון ה-Google שלך — וזהו!</li>
              </ol>
            </>
          )}

          {aiAppTab === "claude" && (
            <>
              <button
                type="button"
                className="btn-solid full-width"
                onClick={() =>
                  void handleGuidedConnect(
                    "https://claude.ai/settings/connectors",
                    "open-claude",
                  )
                }
              >
                {copiedKey === "open-claude"
                  ? "הכתובת הועתקה — פותח Claude ✓"
                  : "העתק כתובת ופתח Claude"}
              </button>
              <ol className="guide-steps">
                <li>הכפתור מעתיק את הכתובת ופותח את מסך ה-Connectors ב-Claude</li>
                <li>לחץ <strong>Add custom connector</strong> והדבק את הכתובת</li>
                <li>לחץ <strong>Connect</strong> ואשר עם Google — מחובר אוטומטית!</li>
              </ol>
            </>
          )}

          {aiAppTab === "gemini" && (
            <>
              <button
                type="button"
                className="btn-solid full-width"
                onClick={() =>
                  void handleGuidedConnect(
                    "https://gemini.google.com",
                    "open-gemini",
                  )
                }
              >
                {copiedKey === "open-gemini"
                  ? "הכתובת הועתקה — פותח Gemini ✓"
                  : "העתק כתובת ופתח Gemini"}
              </button>
              <ol className="guide-steps">
                <li>הכפתור מעתיק את כתובת ה-MCP של המזווה שלך</li>
                <li>הוסף חיבור MCP מותאם אישית עם הכתובת ואשר עם Google</li>
                <li>ל-Gemini CLI / Antigravity אפשר גם ליצור מפתח אישי למטה</li>
              </ol>
            </>
          )}

          <div className="code-row" dir="ltr">
            <code className="code-pill">{mcpUrl}</code>
            <button
              type="button"
              className="text-action accent"
              onClick={() => void copyText(mcpUrl, "mcp-url")}
            >
              {copiedKey === "mcp-url" ? "הועתק ✓" : "העתק"}
            </button>
          </div>
        </div>

        <div className="prompt-chips">
          <button
            type="button"
            className="chip-btn"
            onClick={() =>
              void copyText(
                "בדוק במזווה שלי באל תקנה מה יש בבית (תעדף דברים שעומדים לפוג) והצע לי 3 מתכונים קלים לארוחת ערב",
                "prompt-1",
              )
            }
          >
            {copiedKey === "prompt-1"
              ? "פרומפט הועתק ✓"
              : "העתק פרומפט: מה לבשל הערב?"}
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() =>
              void copyText(
                "אני בסופר — בדוק במזווה וברשימת הקניות שלי באל תקנה מה חסר לי ומה כבר יש בשפע שלא אקנה כפול",
                "prompt-2",
              )
            }
          >
            {copiedKey === "prompt-2"
              ? "פרומפט הועתק ✓"
              : "העתק פרומפט: בדיקה לפני קניות"}
          </button>
        </div>

        <button
          type="button"
          className="btn-outline full-width"
          onClick={() => setMcpExpanded((v) => !v)}
        >
          {mcpExpanded
            ? "הסתר הגדרות מתקדמות"
            : `מתקדם: קישור אישי / Cursor / API (${tokens.length})`}
        </button>

        {mcpExpanded && (
          <div className="mcp-drawer stack-sm">
            <form
              className="inline-search"
              onSubmit={(e) => void handleCreateToken(e)}
            >
              <input
                type="text"
                maxLength={50}
                placeholder="שם מפתח (למשל Cursor או Gemini CLI)"
                value={newTokenName}
                onChange={(e) => setNewTokenName(e.target.value)}
              />
              <button
                type="submit"
                className="btn-solid"
                disabled={creatingToken}
              >
                {creatingToken ? "..." : "צור מפתח"}
              </button>
            </form>

            {createdToken && (
              <div className="token-reveal">
                <strong>קישור אישי מוכן להדבקה (יוצג פעם אחת):</strong>
                <div className="code-row" dir="ltr">
                  <code className="code-pill">{`${mcpUrl}?key=${createdToken}`}</code>
                  <button
                    type="button"
                    className="text-action accent"
                    onClick={() =>
                      void copyText(
                        `${mcpUrl}?key=${createdToken}`,
                        "secret-url",
                      )
                    }
                  >
                    {copiedKey === "secret-url" ? "הועתק ✓" : "העתק קישור"}
                  </button>
                </div>
                <pre className="mcp-json" dir="ltr">
                  {mcpSnippet}
                </pre>
                <button
                  type="button"
                  className="btn-outline full-width"
                  onClick={() => void copyText(mcpSnippet, "mcp-json")}
                >
                  {copiedKey === "mcp-json"
                    ? "הגדרת JSON הועתקה ✓"
                    : "העתק הגדרת MCP JSON"}
                </button>
              </div>
            )}

            {tokens.length > 0 && (
              <div className="token-list">
                {tokens.map((t) => (
                  <div key={t.id} className="token-row">
                    <div>
                      <strong>{t.name}</strong>
                      <p className="sub" dir="ltr" style={{ textAlign: "right" }}>
                        {t.prefix}…
                        {t.lastUsedAt
                          ? ` · שימוש אחרון ${formatHeDate(t.lastUsedAt)}`
                          : " · טרם היה בשימוש"}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-delete"
                      onClick={() => void handleRevokeToken(t.id)}
                    >
                      בטל
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {billingEnabled && (
        <div className="card subscription-card">
          <div className="sub-card-head">
            <div>
              <strong className="product-title">מנוי וחיוב</strong>
              <p className="sub">אל תקנה · $1 לחודש</p>
            </div>
            <span className={`mini-tag ${statusBadge.tone}`}>
              {statusBadge.label}
            </span>
          </div>

          <p className="sub">
            {entitlement.status === "active" && entitlement.renewsAt
              ? `המנוי מתחדש אוטומטית ב-${formatHeDate(entitlement.renewsAt)}.`
              : entitlement.status === "trialing"
                ? `תקופת הניסיון החינמית מסתיימת ב-${formatHeDate(entitlement.trialEndsAt)}.`
                : entitlement.status === "cancelled_active" && entitlement.endsAt
                  ? `הגישה שלך תישאר פעילה עד ${formatHeDate(entitlement.endsAt)}.`
                  : entitlement.status === "past_due"
                    ? "החיוב האחרון נכשל — עדכן אמצעי תשלום כדי למנוע הפסקת שירות."
                    : "הפעל מנוי כדי להמשיך לסרוק ולעדכן את המזווה שלך."}
          </p>

          <div className="sub-actions">
            {entitlement.status !== "active" && (
              <button
                type="button"
                className="btn-solid full-width"
                disabled={billingLoading || !billingConfigured}
                onClick={() => void handleSubscribe("monthly")}
              >
                {billingLoading ? "מעביר..." : "הפעל מנוי — $1 לחודש"}
              </button>
            )}
            {entitlement.status !== "active" && hasYearlyPlan && (
              <button
                type="button"
                className="btn-outline full-width"
                disabled={billingLoading || !billingConfigured}
                onClick={() => void handleSubscribe("yearly")}
              >
                עבור למנוי שנתי
              </button>
            )}
            {entitlement.canManageBilling && (
              <button
                type="button"
                className="btn-outline full-width"
                disabled={billingLoading}
                onClick={() => void handlePortal()}
              >
                {billingLoading ? "פותח פורטל..." : "ניהול מנוי / חשבוניות / ביטול"}
              </button>
            )}
          </div>

          {!billingConfigured && entitlement.status !== "active" && (
            <p className="sub">
              התשלומים יופעלו ברגע שיוגדרו מפתחות Lemon Squeezy בשרת.
            </p>
          )}
          {billingError && (
            <p className="inline-error" role="alert">
              {billingError}
            </p>
          )}
        </div>
      )}

      <form
        className="card stack-sm"
        onSubmit={(e) => void handleRenameHousehold(e)}
      >
        <label className="drawer-field">
          <span>שם המזווה</span>
          <div className="inline-search">
            <input
              type="text"
              maxLength={60}
              value={householdInput}
              onChange={(e) => setHouseholdInput(e.target.value)}
            />
            <button
              type="submit"
              className="btn-solid"
              disabled={
                savingHousehold ||
                !householdInput.trim() ||
                householdInput.trim() === household.name
              }
            >
              {savedNotice ? "נשמר ✓" : savingHousehold ? "..." : "שמור"}
            </button>
          </div>
        </label>
      </form>

      <div className="list-group">
        <a
          href="/api/account/export"
          download="altikne-export.json"
          className="list-row action-row"
        >
          <span>ייצוא נתוני המזווה (JSON)</span>
          <span className="row-meta">הורדה</span>
        </a>
        <button
          type="button"
          className="list-row action-row"
          onClick={() => onOpenLegal("privacy")}
        >
          <span>מדיניות פרטיות</span>
          <span className="row-meta">צפייה</span>
        </button>
        <button
          type="button"
          className="list-row action-row"
          onClick={() => onOpenLegal("terms")}
        >
          <span>{billingEnabled ? "תנאי שימוש וביטול" : "תנאי שימוש"}</span>
          <span className="row-meta">צפייה</span>
        </button>
        <button
          type="button"
          className="list-row action-row"
          disabled={loggingOut}
          onClick={() => void handleLogout()}
        >
          <span>{loggingOut ? "מתנתק..." : "התנתק מהחשבון"}</span>
        </button>
      </div>

      <div className="card danger-zone">
        {!confirmDelete ? (
          <button
            type="button"
            className="btn-delete"
            onClick={() => setConfirmDelete(true)}
          >
            מחיקת חשבון וכל הנתונים לצמיתות
          </button>
        ) : (
          <div className="stack-sm">
            <strong className="danger-title">למחוק את החשבון לצמיתות?</strong>
            <p className="sub">
              פעולה זו תמחק את כל רשימת המלאי והמוצרים האישיים שלך ולא ניתנת לביטול.
              {billingEnabled
                ? " אם יש לך מנוי פעיל, בטל אותו תחילה דרך ניהול המנוי."
                : ""}
            </p>
            <div className="two-col">
              <button
                type="button"
                className="btn-outline"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
              >
                ביטול
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={deleting}
                onClick={() => void handleDeleteAccount()}
              >
                {deleting ? "מוחק..." : "כן, מחק הכל"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
