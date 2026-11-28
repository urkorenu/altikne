import { useCallback, useRef, useState } from "react";
import {
  formatScanLabel,
  isValidEan13,
  TEST_BARCODE,
} from "./lib/barcodes";
import { useZxingScanner } from "./scanners/useZxingScanner";
import { useHtml5QrcodeScanner } from "./scanners/useHtml5QrcodeScanner";

type Engine = "zxing" | "html5-qrcode";

type LastScan = {
  code: string;
  engine: Engine;
  format: string;
  ms: number;
  at: string;
};

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [engine, setEngine] = useState<Engine>("zxing");
  const [lastScan, setLastScan] = useState<LastScan | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const lastCodeRef = useRef("");
  const lastAtRef = useRef(0);

  const appendLog = (line: string) => {
    setLog((prev) => [line, ...prev].slice(0, 30));
  };

  const onHit = useCallback(
    (code: string, format: string, ms: number, eng: Engine) => {
      const now = Date.now();
      if (code === lastCodeRef.current && now - lastAtRef.current < 2000) {
        return;
      }
      lastCodeRef.current = code;
      lastAtRef.current = now;
      const entry: LastScan = {
        code,
        engine: eng,
        format,
        ms,
        at: new Date().toLocaleTimeString("he-IL"),
      };
      setLastScan(entry);
      appendLog(
        `[${eng}] ${code} (${format}) ${ms}ms @ ${entry.at}`,
      );
    },
    [],
  );

  const zxing = useZxingScanner(videoRef);
  const html5 = useHtml5QrcodeScanner();

  const scanning = engine === "zxing" ? zxing.active : html5.active;
  const scanError = engine === "zxing" ? zxing.error : html5.error;

  const startScan = async () => {
    if (engine === "zxing") {
      await zxing.start((h) => onHit(h.text, h.format, h.msSinceStart, "zxing"));
    } else {
      await html5.start((h) => onHit(h.text, h.format, h.msSinceStart, "html5-qrcode"));
    }
  };

  const stopScan = async () => {
    if (engine === "zxing") {
      zxing.stop();
    } else {
      await html5.stop();
    }
  };

  const switchEngine = async (next: Engine) => {
    await stopScan();
    setEngine(next);
    setLastScan(null);
  };

  const valid = lastScan ? isValidEan13(lastScan.code) : null;

  return (
    <main className="app">
      <h1>סריקת ברקוד — שלב 0</h1>
      <p className="subtitle">
        בדיקת ZXing מול html5-qrcode על iPhone (Safari). מטרה: קריאת EAN-13 תוך
        ~2 שניות.
      </p>

      <div className="controls">
        <select
          value={engine}
          disabled={scanning}
          onChange={(e) => void switchEngine(e.target.value as Engine)}
          aria-label="מנוע סריקה"
        >
          <option value="zxing">ZXing (@zxing/browser)</option>
          <option value="html5-qrcode">html5-qrcode</option>
        </select>
        {!scanning ? (
          <button type="button" className="primary" onClick={() => void startScan()}>
            הפעל מצלמה
          </button>
        ) : (
          <button type="button" onClick={() => void stopScan()}>
            עצור
          </button>
        )}
        {engine === "zxing" && zxing.torchAvailable && scanning && (
          <button type="button" onClick={() => void zxing.toggleTorch()}>
            {zxing.torchOn ? "כבה פנס" : "הדלק פנס"}
          </button>
        )}
      </div>

      <div className="scanner-shell">
        {engine === "zxing" ? (
          <>
            <video ref={videoRef} playsInline muted autoPlay />
            <div className="reticle" aria-hidden />
          </>
        ) : (
          <div id={html5.elementId} style={{ width: "100%", height: "100%" }} />
        )}
      </div>

      {engine === "zxing" && !zxing.torchAvailable && scanning && (
        <p className="torch-note">
          פנס: נתמך רק אם הדפדפן חושף torch ב-MediaTrack (לעיתים רק ב-Safari מותקן).
        </p>
      )}

      {scanError && (
        <div className="result-card error" role="alert">
          <strong>שגיאת מצלמה</strong>
          <p className="meta">{scanError}</p>
          <p className="meta">
            הרץ עם <code dir="ltr">npm run dev:host</code> ופתח ב-HTTPS מהטלפון
            (לא localhost).
          </p>
        </div>
      )}

      {lastScan && (
        <div
          className={`result-card ${valid ? "success" : ""}`}
          role="status"
        >
          <strong>
            ברקוד אחרון
            <span className="status-pill">{lastScan.engine}</span>
          </strong>
          <p className="barcode-display" dir="ltr">
            {lastScan.code}
          </p>
          <p className="meta">
            {formatScanLabel(lastScan.code)}
            {valid === false && " — ספרת ביקורת לא תקינה"}
            {" · "}
            {lastScan.format} · {lastScan.ms}ms · {lastScan.at}
          </p>
        </div>
      )}

      <div className="result-card">
        <strong>ברקוד בדיקה (ידני)</strong>
        <p className="barcode-display">{TEST_BARCODE}</p>
        <p className="meta">
          לא נמצא ב-Open Food Facts — מתאים לבדיקת הזנה ידנית בשלב 2.
        </p>
      </div>

      {log.length > 0 && (
        <div className="log" aria-label="יומן סריקות">
          {log.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
    </main>
  );
}