import { useRef, useState } from "react";
import { ApiError, LOCATIONS, playScanBeep } from "../lib/products";
import {
  compressReceiptImage,
  importReceiptItems,
  parseReceiptPhoto,
  type ParsedReceiptItem,
} from "../lib/receipts";

type EditableReceiptItem = ParsedReceiptItem & {
  id: string;
  selected: boolean;
};

type Props = {
  configured: boolean;
  onClose: () => void;
  onImported: (count: number) => Promise<void>;
};

const ERROR_COPY: Record<string, string> = {
  receipt_ai_not_configured:
    "סריקת קבלות עדיין לא מופעלת בשרת — יש להגדיר GEMINI_API_KEY.",
  rate_limited: "הגעת למגבלת סריקות הקבלות לשעה. נסה שוב מאוחר יותר.",
  unsupported_image_type: "סוג הקובץ לא נתמך. נסה תמונת JPG, PNG או WEBP.",
  payload_too_large: "התמונה גדולה מדי. נסה תמונה אחרת.",
};

export function ReceiptScanner({ configured, onClose, onImported }: Props) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<"pick" | "analyzing" | "review">("pick");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [storeName, setStoreName] = useState<string | null>(null);
  const [items, setItems] = useState<EditableReceiptItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    setError(null);
    setStep("analyzing");
    try {
      const compressed = await compressReceiptImage(file);
      setPreviewUrl(compressed.previewUrl);

      const parsed = await parseReceiptPhoto({
        imageBase64: compressed.imageBase64,
        mimeType: compressed.mimeType,
      });

      setStoreName(parsed.storeName);
      if (parsed.items.length === 0) {
        setError(
          "לא זוהו מוצרי מזון בקבלה. נסה לצלם שוב בתאורה טובה וברורה יותר.",
        );
        setStep("pick");
        return;
      }

      setItems(
        parsed.items.map((item, idx) => ({
          ...item,
          id: `${idx}-${item.barcode ?? item.name}`,
          selected: true,
        })),
      );
      playScanBeep(true);
      setStep("review");
    } catch (err) {
      const code = err instanceof ApiError ? err.message : "";
      setError(
        ERROR_COPY[code] ??
          "לא הצלחנו לפענח את הקבלה כרגע. נסה שוב או צלם תמונה חדה יותר.",
      );
      setStep("pick");
    } finally {
      if (cameraInputRef.current) cameraInputRef.current.value = "";
      if (galleryInputRef.current) galleryInputRef.current.value = "";
    }
  };

  const toggleItem = (id: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, selected: !it.selected } : it)),
    );
  };

  const updateItemName = (id: string, name: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, name } : it)),
    );
  };

  const stepItemQty = (id: string, delta: number) => {
    setItems((prev) =>
      prev.map((it) =>
        it.id === id
          ? { ...it, quantity: Math.max(1, Math.min(99, it.quantity + delta)) }
          : it,
      ),
    );
  };

  const cycleLocation = (id: string) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const idx = LOCATIONS.indexOf(it.location as (typeof LOCATIONS)[number]);
        const next = LOCATIONS[(idx + 1) % LOCATIONS.length];
        return { ...it, location: next };
      }),
    );
  };

  const selectedItems = items.filter((i) => i.selected && i.name.trim());

  const handleConfirmImport = async () => {
    if (selectedItems.length === 0) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await importReceiptItems(
        selectedItems.map((i) => ({
          name: i.name.trim(),
          barcode: i.barcode,
          quantity: i.quantity,
          unit: i.unit,
          location: i.location,
        })),
      );
      playScanBeep(true);
      await onImported(res.importedCount);
      onClose();
    } catch {
      setError("שמירת המוצרים נכשלה. בדוק חיבור לאינטרנט ונסה שוב.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-title"
      onClick={saving ? undefined : onClose}
    >
      <div
        className="modal-sheet receipt-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 id="receipt-title">
            {step === "review"
              ? storeName
                ? `קבלה · ${storeName}`
                : "אישור מוצרים מהקבלה"
              : "סריקת קבלה מהסופר"}
          </h2>
          <button
            type="button"
            className="text-action"
            disabled={saving}
            onClick={onClose}
          >
            סגור
          </button>
        </div>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => void handleFileSelected(e.target.files?.[0])}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => void handleFileSelected(e.target.files?.[0])}
        />

        <div className="modal-body stack">
          {error && (
            <div className="card notice-error" role="alert">
              <p className="sub">{error}</p>
            </div>
          )}

          {step === "pick" && (
            <div className="stack">
              <p className="sub">
                צלם קבלה מהסופר או בחר צילום מסך של קבלה דיגיטלית — נזהה את כל
                המוצרים ונוסיף אותם למזווה בבת אחת.
              </p>

              <button
                type="button"
                className="btn-solid btn-lg full-width"
                disabled={!configured}
                onClick={() => cameraInputRef.current?.click()}
              >
                צלם קבלה במצלמה
              </button>

              <button
                type="button"
                className="btn-outline full-width"
                disabled={!configured}
                onClick={() => galleryInputRef.current?.click()}
              >
                בחר תמונה / צילום מסך מהגלריה
              </button>

              {!configured && (
                <p className="sub center-copy">
                  להפעלת סריקת קבלות יש להגדיר <code>GEMINI_API_KEY</code> בשרת.
                </p>
              )}

              <p className="sub center-copy">
                שקיות, פיקדון, הנחות וסה״כ מסוננים אוטומטית.
              </p>
            </div>
          )}

          {step === "analyzing" && (
            <div className="receipt-analyzing">
              {previewUrl && (
                <img
                  src={previewUrl}
                  alt="תצוגה מקדימה של הקבלה"
                  className="receipt-thumb"
                />
              )}
              <strong>מפענח את הקבלה...</strong>
              <p className="sub">
                מזהה מוצרים, כמויות ומיקום אחסון (מקרר / מקפיא / מזווה)
              </p>
            </div>
          )}

          {step === "review" && (
            <>
              <div className="receipt-review-head">
                <span className="sub">
                  נבחרו {selectedItems.length} מתוך {items.length} מוצרים · לחץ
                  על המיקום כדי לשנות
                </span>
                <button
                  type="button"
                  className="text-action"
                  onClick={() => setStep("pick")}
                >
                  צלם שוב
                </button>
              </div>

              <div className="receipt-list">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className={`receipt-row ${item.selected ? "" : "dimmed"}`}
                  >
                    <input
                      type="checkbox"
                      checked={item.selected}
                      aria-label={`בחר ${item.name}`}
                      onChange={() => toggleItem(item.id)}
                    />
                    <div className="receipt-row-mid">
                      <input
                        type="text"
                        className="receipt-name-input"
                        value={item.name}
                        onChange={(e) =>
                          updateItemName(item.id, e.target.value)
                        }
                      />
                      <div className="receipt-row-tags">
                        <button
                          type="button"
                          className="pill sm"
                          onClick={() => cycleLocation(item.id)}
                        >
                          {item.location}
                        </button>
                        {item.unit && (
                          <span className="mini-tag">{item.unit}</span>
                        )}
                        {item.matchedCatalog && (
                          <span className="mini-tag ok">קטלוג ✓</span>
                        )}
                      </div>
                    </div>
                    <div className="stepper">
                      <button
                        type="button"
                        className="step-btn"
                        aria-label="הפחת כמות"
                        onClick={() => stepItemQty(item.id, -1)}
                      >
                        −
                      </button>
                      <span className="step-val">{item.quantity}</span>
                      <button
                        type="button"
                        className="step-btn"
                        aria-label="הוסף כמות"
                        onClick={() => stepItemQty(item.id, 1)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {step === "review" && (
          <div className="modal-foot">
            <button
              type="button"
              className="btn-solid btn-lg full-width"
              disabled={saving || selectedItems.length === 0}
              onClick={() => void handleConfirmImport()}
            >
              {saving
                ? "שומר למזווה..."
                : `הוסף ${selectedItems.length} מוצרים למזווה`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
