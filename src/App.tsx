import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatScanLabel,
  isValidEan13,
  TEST_BARCODE,
} from "./lib/barcodes";
import {
  fetchCatalogHealth,
  formatSourceLabel,
  logScanToServer,
  lookupProduct,
  saveProduct,
  type Product,
} from "./lib/products";
import { useZxingScanner } from "./scanners/useZxingScanner";

type LastScan = {
  code: string;
  sourceMode: "zxing" | "manual";
  format: string;
  ms: number;
  at: string;
  loading: boolean;
  product: Product | null;
  lookupMs?: number;
};

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [lastScan, setLastScan] = useState<LastScan | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [catalogCount, setCatalogCount] = useState<number | null>(null);
  const [manualCode, setManualCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newManufacturer, setNewManufacturer] = useState("");
  const [newQuantity, setNewQuantity] = useState("");
  const [savingProduct, setSavingProduct] = useState(false);

  const lastCodeRef = useRef("");
  const lastAtRef = useRef(0);
  const lookupSeqRef = useRef(0);

  useEffect(() => {
    void fetchCatalogHealth().then(setCatalogCount);
  }, []);

  const appendLog = (line: string) => {
    setLog((prev) => [line, ...prev].slice(0, 30));
  };

  const resolveBarcode = useCallback(
    async (
      code: string,
      format: string,
      ms: number,
      sourceMode: "zxing" | "manual",
    ) => {
      const seq = ++lookupSeqRef.current;
      const at = new Date().toLocaleTimeString("he-IL");
      setNewName("");
      setNewManufacturer("");
      setNewQuantity("");

      setLastScan({
        code,
        sourceMode,
        format,
        ms,
        at,
        loading: true,
        product: null,
      });

      const { product, lookupMs } = await lookupProduct(code);

      void logScanToServer({
        barcode: code,
        engine: sourceMode,
        format,
        ms,
        validEan13: isValidEan13(code),
        productName: product?.name ?? null,
        productSource: product?.source ?? null,
      });

      const productSummary = product
        ? `→ ${product.name} [${product.source}]`
        : "→ לא נמצא";
      appendLog(`[${sourceMode}] ${code} (${ms}ms) ${productSummary} @ ${at}`);

      if (seq !== lookupSeqRef.current) {
        return;
      }

      setLastScan({
        code,
        sourceMode,
        format,
        ms,
        at,
        loading: false,
        product,
        lookupMs,
      });
    },
    [],
  );

  const onHit = useCallback(
    (code: string, format: string, ms: number) => {
      const now = Date.now();
      if (code === lastCodeRef.current && now - lastAtRef.current < 2000) {
        return;
      }
      lastCodeRef.current = code;
      lastAtRef.current = now;
      void resolveBarcode(code, format, ms, "zxing");
    },
    [resolveBarcode],
  );

  const zxing = useZxingScanner(videoRef);

  const startScan = async () => {
    await zxing.start((h) => onHit(h.text, h.format, h.msSinceStart));
  };

  const stopScan = () => {
    zxing.stop();
  };

  const handleManualLookup = (codeToLookup: string) => {
    const cleaned = codeToLookup.trim();
    if (!cleaned) {
      return;
    }
    void resolveBarcode(cleaned, "MANUAL", 0, "manual");
  };

  const handleSaveManualProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lastScan || !newName.trim()) {
      return;
    }
    setSavingProduct(true);
    try {
      const saved = await saveProduct({
        barcode: lastScan.code,
        name: newName.trim(),
        manufacturer: newManufacturer.trim() || null,
        quantity: newQuantity.trim() || null,
        unit: null,
        source: "user",
      });
      setLastScan((prev) => (prev ? { ...prev, product: saved } : prev));
      void fetchCatalogHealth().then(setCatalogCount);
    } finally {
      setSavingProduct(false);
    }
  };

  const valid = lastScan ? isValidEan13(lastScan.code) : null;
  const packSize = lastScan?.product
    ? [lastScan.product.quantity, lastScan.product.unit]
        .filter(Boolean)
        .join(" ")
    : "";

  return (
    <main className="app">
      <h1>סריקת מוצרים — מזווה</h1>
      <p className="subtitle">
        סריקת ברקוד וזיהוי מוצרים (קטלוג ישראלי + Open Food Facts).
        {catalogCount !== null && (
          <span className="status-pill">
            קטלוג מקומי: {catalogCount.toLocaleString("he-IL")} מוצרים
          </span>
        )}
      </p>

      <div className="controls">
        {!zxing.active ? (
          <button type="button" className="primary" onClick={() => void startScan()}>
            הפעל מצלמה
          </button>
        ) : (
          <button type="button" onClick={stopScan}>
            עצור
          </button>
        )}
        {zxing.torchAvailable && zxing.active && (
          <button type="button" onClick={() => void zxing.toggleTorch()}>
            {zxing.torchOn ? "כבה פנס" : "הדלק פנס"}
          </button>
        )}
      </div>

      <div className="scanner-shell">
        <video ref={videoRef} playsInline muted autoPlay />
        <div className="reticle" aria-hidden />
      </div>

      {!zxing.torchAvailable && zxing.active && (
        <p className="torch-note">
          פנס: נתמך רק אם הדפדפן חושף torch ב-MediaTrack (לעיתים רק ב-Safari מותקן).
        </p>
      )}

      {zxing.error && (
        <div className="result-card error" role="alert">
          <strong>שגיאת מצלמה</strong>
          <p className="meta">{zxing.error}</p>
          <p className="meta">
            הרץ עם <code dir="ltr">npm run dev:host</code> ופתח ב-HTTPS מהטלפון
            (לא localhost).
          </p>
        </div>
      )}

      {lastScan && (
        <div
          className={`result-card ${lastScan.product ? "success" : valid ? "neutral" : ""}`}
          role="status"
        >
          <div className="result-header">
            <strong>
              {lastScan.loading
                ? "מחפש מוצר..."
                : lastScan.product
                  ? lastScan.product.name
                  : "מוצר לא נמצא בקטלוג"}
            </strong>
            {lastScan.product && (
              <span className="status-pill source">
                {formatSourceLabel(lastScan.product.source)}
              </span>
            )}
          </div>

          {lastScan.product && (lastScan.product.manufacturer || packSize) && (
            <p className="product-details">
              {[lastScan.product.manufacturer, packSize].filter(Boolean).join(" · ")}
            </p>
          )}

          <p className="barcode-display" dir="ltr">
            {lastScan.code}
          </p>
          <p className="meta">
            {formatScanLabel(lastScan.code)}
            {valid === false && " — ספרת ביקורת לא תקינה"}
            {" · "}
            {lastScan.format} · {lastScan.ms}ms
            {lastScan.lookupMs !== undefined && ` · חיפוש ${lastScan.lookupMs}ms`}
            {" · "}
            {lastScan.at}
          </p>

          {!lastScan.loading && !lastScan.product && (
            <form className="manual-add" onSubmit={(e) => void handleSaveManualProduct(e)}>
              <p className="meta">הוסף מוצר זה לקטלוג המקומי:</p>
              <input
                type="text"
                placeholder="שם המוצר (חובה)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
              />
              <div className="manual-row">
                <input
                  type="text"
                  placeholder="יצרן / מותג"
                  value={newManufacturer}
                  onChange={(e) => setNewManufacturer(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="כמות (למשל 500 גרם)"
                  value={newQuantity}
                  onChange={(e) => setNewQuantity(e.target.value)}
                />
              </div>
              <button type="submit" className="primary" disabled={savingProduct}>
                {savingProduct ? "שומר..." : "שמור לקטלוג"}
              </button>
            </form>
          )}
        </div>
      )}

      <div className="result-card">
        <strong>חיפוש ברקוד ידני</strong>
        <form
          className="manual-row"
          onSubmit={(e) => {
            e.preventDefault();
            handleManualLookup(manualCode);
          }}
        >
          <input
            type="text"
            inputMode="numeric"
            dir="ltr"
            placeholder={TEST_BARCODE}
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
          />
          <button type="submit">חפש</button>
          <button
            type="button"
            onClick={() => {
              setManualCode(TEST_BARCODE);
              handleManualLookup(TEST_BARCODE);
            }}
          >
            בדיקה
          </button>
        </form>
      </div>

      {log.length > 0 && (
        <div className="log" aria-label="יומן סריקות">
          {log.map((line, i) => (
            <div key={`${i}-${line}`}>{line}</div>
          ))}
        </div>
      )}
    </main>
  );
}