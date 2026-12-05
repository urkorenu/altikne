import { useState } from "react";
import { devLogin, type InvitePreview } from "../lib/auth";
import type { LegalDoc } from "./LegalModal";

function IconGoogle() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden>
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
      />
    </svg>
  );
}

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  cancelled: "ההתחברות בוטלה. אפשר לנסות שוב בכל רגע.",
  access_denied: "ההתחברות עם Google בוטלה.",
  google_not_configured:
    "התחברות עם Google עדיין לא הוגדרה בשרת (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).",
  invalid_state: "פג תוקף בקשת ההתחברות. נסה שוב.",
  unverified_email: "יש להשתמש בחשבון Google עם כתובת מייל מאומתת.",
  oauth_failed: "אירעה שגיאה זמנית בהתחברות. נסה שוב בעוד רגע.",
};

type Props = {
  productCount: number;
  chainCount: number;
  googleAuthConfigured: boolean;
  billingEnabled: boolean;
  devAuthEnabled: boolean;
  authError: string | null;
  invitePreview: InvitePreview | null;
  onSignedIn: () => Promise<void>;
  onOpenLegal: (doc: LegalDoc) => void;
};

export function LandingPage({
  productCount,
  chainCount,
  googleAuthConfigured,
  billingEnabled,
  devAuthEnabled,
  authError,
  invitePreview,
  onSignedIn,
  onOpenLegal,
}: Props) {
  const [devLoading, setDevLoading] = useState(false);

  const handleDevLogin = async (expiredTrial = false) => {
    setDevLoading(true);
    try {
      await devLogin({ expiredTrial });
      await onSignedIn();
    } finally {
      setDevLoading(false);
    }
  };

  const errorText = authError
    ? AUTH_ERROR_MESSAGES[authError] ?? "לא ניתן להשלים את ההתחברות כרגע. נסה שוב."
    : null;

  const googleHref = invitePreview
    ? `/auth/google?redirect_to=${encodeURIComponent(`/?invite=${invitePreview.code}`)}`
    : "/auth/google";

  return (
    <div className="shell">
      <main className="app landing">
        <div className="landing-hero">
          <div className="brand-mark" aria-hidden>
            <img src="/icon.svg" alt="" width={56} height={56} />
          </div>
          <h1 className="landing-title">אל תקנה</h1>
          <p className="landing-subtitle">
            סורקים ברקוד במטבח, יודעים בדיוק מה כבר יש בבית ומפסיקים לקנות כפול.
          </p>
        </div>

        {invitePreview && (
          <div className="card notice-success" role="status">
            <strong>הוזמנת למזווה משותף!</strong>
            <p className="sub">
              {invitePreview.ownerName} מזמין אותך להצטרף ל״
              {invitePreview.householdName}״. התחבר עם Google כדי להצטרף.
            </p>
          </div>
        )}

        {errorText && (
          <div className="card notice-error" role="alert">
            <strong>שגיאת התחברות</strong>
            <p className="sub">{errorText}</p>
          </div>
        )}

        <div className="card landing-cta">
          <a
            href={googleHref}
            className={`btn-google ${!googleAuthConfigured ? "muted" : ""}`}
            aria-disabled={!googleAuthConfigured}
            onClick={(e) => {
              if (!googleAuthConfigured) {
                e.preventDefault();
              }
            }}
          >
            <IconGoogle />
            <span>התחבר עם Google</span>
          </a>

          {!googleAuthConfigured && (
            <p className="sub center-copy">
              להפעלת Google Sign-In יש להגדיר <code>GOOGLE_CLIENT_ID</code> ו-
              <code>GOOGLE_CLIENT_SECRET</code> בסביבה.
            </p>
          )}

          {billingEnabled ? (
            <div className="pricing-note">
              <strong>14 ימי ניסיון חינם</strong>
              <span>לאחר מכן $1 לחודש בלבד · ביטול בכל עת</span>
            </div>
          ) : (
            <div className="pricing-note">
              <strong>חינם לגמרי</strong>
              <span>התחברות מהירה עם Google · המזווה האישי שלך נשמר אוטומטית</span>
            </div>
          )}

          {devAuthEnabled && (
            <div className="dev-box">
              <span className="dev-label">מצב פיתוח מקומי</span>
              {billingEnabled ? (
                <div className="two-col">
                  <button
                    type="button"
                    className="btn-outline"
                    disabled={devLoading}
                    onClick={() => void handleDevLogin(false)}
                  >
                    כניסת הדגמה (ניסיון פעיל)
                  </button>
                  <button
                    type="button"
                    className="btn-outline"
                    disabled={devLoading}
                    onClick={() => void handleDevLogin(true)}
                  >
                    הדגמת פג תוקף
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-outline full-width"
                  disabled={devLoading}
                  onClick={() => void handleDevLogin(false)}
                >
                  כניסת הדגמה מקומית
                </button>
              )}
            </div>
          )}
        </div>

        <div className="list-group feature-list">
          <div className="list-row feature-row">
            <strong className="row-title">סריקה מהירה מהמצלמה</strong>
            <p className="row-meta">
              הוספה והוצאה בלחיצה אחת עם זיהוי מיידי של ברקודים ישראליים (729) ובינלאומיים.
            </p>
          </div>
          <div className="list-row feature-row">
            <strong className="row-title">קטלוג מוצרים ישראלי עדכני</strong>
            <p className="row-meta">
              {productCount > 0
                ? `${productCount.toLocaleString("he-IL")} מוצרים מ-${chainCount || "מיטב"} רשתות שיווק בישראל.`
                : "מחובר לקטלוג רשתות השיווק בישראל + השלמה אוטומטית."}
            </p>
          </div>
          <div className="list-row feature-row">
            <strong className="row-title">האזור האישי שלך, תמיד מסונכרן</strong>
            <p className="row-meta">
              המלאי, תאריכי התפוגה ורשימת הקניות נשמרים בחשבון האישי שלך בצורה פרטית ומאובטחת.
            </p>
          </div>
        </div>

        <footer className="legal-footer">
          <button
            type="button"
            className="text-action"
            onClick={() => onOpenLegal("privacy")}
          >
            מדיניות פרטיות
          </button>
          <span aria-hidden>·</span>
          <button
            type="button"
            className="text-action"
            onClick={() => onOpenLegal("terms")}
          >
            {billingEnabled ? "תנאי שימוש וביטול" : "תנאי שימוש"}
          </button>
        </footer>
      </main>
    </div>
  );
}
