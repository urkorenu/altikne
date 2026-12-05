import { useState } from "react";
import { startCheckout, type EntitlementState } from "../lib/auth";

type Props = {
  entitlement: EntitlementState;
  billingConfigured: boolean;
  hasYearlyPlan: boolean;
  compact?: boolean;
};

export function PaywallCard({
  entitlement,
  billingConfigured,
  hasYearlyPlan,
  compact = false,
}: Props) {
  const [loadingPlan, setLoadingPlan] = useState<"monthly" | "yearly" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const handleSubscribe = async (plan: "monthly" | "yearly") => {
    setError(null);
    setLoadingPlan(plan);
    try {
      const url = await startCheckout(plan);
      window.location.href = url;
    } catch (err) {
      setError(
        err instanceof Error && err.message === "billing_not_configured"
          ? "מערכת התשלומים עדיין בהגדרה. נסה שוב בקרוב."
          : "לא ניתן לפתוח את דף התשלום כרגע. נסה שוב.",
      );
      setLoadingPlan(null);
    }
  };

  return (
    <div className={`card paywall-card ${compact ? "compact" : ""}`}>
      <div className="paywall-badge">מנוי אל תקנה</div>
      <h2 className="paywall-title">
        {entitlement.status === "expired"
          ? "תקופת הניסיון הסתיימה"
          : "שדרג למנוי קבוע"}
      </h2>
      <p className="sub">
        {entitlement.status === "expired"
          ? "כל הנתונים שלך שמורים בבטחה. כדי להמשיך לסרוק ולנהל את המזווה, הפעל מנוי חודשי."
          : "סריקת ברקודים ללא הגבלה, מעקב תפוגה ורשימת קניות מסונכרנת."}
      </p>

      <div className="price-hero">
        <span className="price-amount" dir="ltr">
          $1
        </span>
        <span className="price-period">לחודש בלבד · ביטול בכל עת</span>
      </div>

      <div className="paywall-actions">
        <button
          type="button"
          className="btn-solid btn-lg full-width"
          disabled={loadingPlan !== null || !billingConfigured}
          onClick={() => void handleSubscribe("monthly")}
        >
          {loadingPlan === "monthly" ? "מעביר לתשלום..." : "הפעל מנוי — $1/חודש"}
        </button>

        {hasYearlyPlan && (
          <button
            type="button"
            className="btn-outline full-width"
            disabled={loadingPlan !== null || !billingConfigured}
            onClick={() => void handleSubscribe("yearly")}
          >
            {loadingPlan === "yearly" ? "מעביר לתשלום..." : "מנוי שנתי (חוסך עמלות)"}
          </button>
        )}
      </div>

      {!billingConfigured && (
        <p className="sub center-copy">
          להפעלת תשלומים יש להגדיר את מפתחות Lemon Squeezy בסביבה.
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
