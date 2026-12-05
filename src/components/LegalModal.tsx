export type LegalDoc = "privacy" | "terms";

type Props = {
  doc: LegalDoc;
  billingEnabled?: boolean;
  onClose: () => void;
};

export function LegalModal({ doc, billingEnabled = false, onClose }: Props) {
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-title"
      onClick={onClose}
    >
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="legal-title">
            {doc === "privacy"
              ? "מדיניות פרטיות"
              : billingEnabled
                ? "תנאי שימוש ומדיניות ביטול"
                : "תנאי שימוש"}
          </h2>
          <button type="button" className="text-action" onClick={onClose}>
            סגור
          </button>
        </div>

        <div className="modal-body">
          {doc === "privacy" ? (
            <>
              <p>
                אפליקציית <strong>אל תקנה (altikne.com)</strong> מכבדת את פרטיותך ושומרת אך ורק
                את המידע הדרוש להפעלת השירות עבורך.
              </p>
              <h3>איזה מידע אנו שומרים</h3>
              <ul>
                <li>
                  <strong>פרטי חשבון Google:</strong> שם מלא, כתובת אימייל, מזהה
                  Google ותמונת פרופיל (באמצעות התחברות Google OAuth בלבד — איננו
                  מקבלים או שומרים סיסמאות).
                </li>
                <li>
                  <strong>נתוני המזווה שלך:</strong> פריטים שסרקת, כמויות, מיקומי
                  אחסון, תאריכי תפוגה ומוצרים מותאמים אישית שהוספת.
                </li>
                {billingEnabled && (
                  <li>
                    <strong>נתוני מנוי:</strong> סטטוס מנוי ותאריכי חיוב. פרטי
                    כרטיס האשראי מעובדים ונשמרים ישירות אצל ספק התשלומים (Lemon
                    Squeezy) ואינם עוברים דרך השרתים שלנו.
                  </li>
                )}
              </ul>
              <h3>שימוש במצלמה</h3>
              <p>
                המצלמה משמשת לסריקת ברקודים בזמן אמת בדפדפן שלך בלבד. תמונות או
                וידאו מהמצלמה אינם נשלחים ואינם נשמרים בשרת.
              </p>
              <h3>שליטה ומחיקת מידע</h3>
              <p>
                בכל עת ניתן לייצא את כל נתוני המזווה שלך או למחוק את חשבונך וכל
                הנתונים המשויכים אליו לצמיתות דרך העמוד האישי באפליקציה.
              </p>
            </>
          ) : (
            <>
              <p>
                השימוש באפליקציית <strong>אל תקנה (altikne.com)</strong> כפוף לתנאים הבאים:
              </p>
              {billingEnabled && (
                <>
                  <h3>תקופת ניסיון ומנוי</h3>
                  <ul>
                    <li>
                      משתמשים חדשים מקבלים 14 ימי ניסיון חינם ללא התחייבות וללא
                      צורך בכרטיס אשראי.
                    </li>
                    <li>
                      לאחר תקופת הניסיון, עלות המנוי היא{" "}
                      <strong>$1 לחודש</strong> (כולל מסים בהתאם לדין המקומי דרך
                      Merchant of Record — Lemon Squeezy).
                    </li>
                    <li>
                      המנוי מתחדש מדי חודש עד לביטולו. ניתן לבטל בכל עת בלחיצת
                      כפתור דרך העמוד האישי («ניהול מנוי / ביטול»).
                    </li>
                    <li>
                      לאחר ביטול, הגישה נמשכת עד תום תקופת החיוב שכבר שולמה ולא
                      יבוצעו חיובים נוספים.
                    </li>
                  </ul>
                </>
              )}
              <h3>דיוק מידע וקטלוג מוצרים</h3>
              <p>
                מידע המוצרים מבוסס על קבצי השקיפות הציבוריים של רשתות השיווק בישראל
                ועל מאגר Open Food Facts. השירות מסופק כפי שהוא (As-Is) ואינו מהווה
                תחליף לבדיקת תווית המוצר, אלרגנים או תוקף בפועל.
              </p>
              <h3>שימוש הוגן</h3>
              <p>
                השירות מיועד לשימוש ביתי ואישי. אין לבצע גישה אוטומטית חריגה או
                ניסיונות פגיעה באבטחת המערכת.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
