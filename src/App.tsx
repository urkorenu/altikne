import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatScanLabel,
  isValidEan13,
  TEST_BARCODE,
} from "./lib/barcodes";
import {
  adjustInventory,
  deleteInventoryItem,
  fetchCatalogHealth,
  fetchInventory,
  formatSourceLabel,
  LOCATIONS,
  logScanToServer,
  lookupProduct,
  playScanBeep,
  saveProduct,
  unlockScanAudio,
  updateInventoryItem,
  type CatalogHealth,
  type InventoryItem,
  type Product,
} from "./lib/products";
import { useZxingScanner } from "./scanners/useZxingScanner";

type Tab = "scan" | "pantry" | "shopping";
type ScanMode = "in" | "out" | "check";

type LastScan = {
  code: string;
  sourceMode: "zxing" | "manual";
  scanMode: ScanMode;
  appliedDelta: number;
  format: string;
  ms: number;
  at: string;
  loading: boolean;
  product: Product | null;
  inventory: InventoryItem | null;
  lookupMs?: number;
};

function getExpiryStatus(expiryDate: string | null): "expired" | "soon" | "ok" | null {
  if (!expiryDate) {
    return null;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(`${expiryDate}T00:00:00`);
  if (Number.isNaN(exp.getTime())) {
    return null;
  }
  const diffDays = Math.ceil((exp.getTime() - today.getTime()) / 86400000);
  if (diffDays < 0) {
    return "expired";
  }
  if (diffDays <= 5) {
    return "soon";
  }
  return "ok";
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [tab, setTab] = useState<Tab>("scan");
  const [scanMode, setScanMode] = useState<ScanMode>("in");
  const [scanLocation, setScanLocation] = useState<string>("מזווה");
  const [health, setHealth] = useState<CatalogHealth | null>(null);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [lastScan, setLastScan] = useState<LastScan | null>(null);

  // Manual barcode lookup & unknown product creation
  const [manualCode, setManualCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newManufacturer, setNewManufacturer] = useState("");
  const [newQuantity, setNewQuantity] = useState("");
  const [savingProduct, setSavingProduct] = useState(false);

  // Pantry filters & inline edit
  const [search, setSearch] = useState("");
  const [locationFilter, setLocationFilter] = useState<string>("הכל");
  const [editingBarcode, setEditingBarcode] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const lastCodeRef = useRef("");
  const lastAtRef = useRef(0);
  const lookupSeqRef = useRef(0);
  const scanModeRef = useRef<ScanMode>(scanMode);
  const scanLocationRef = useRef<string>(scanLocation);

  useEffect(() => {
    scanModeRef.current = scanMode;
  }, [scanMode]);

  useEffect(() => {
    scanLocationRef.current = scanLocation;
  }, [scanLocation]);

  const refreshData = useCallback(async () => {
    const [h, items] = await Promise.all([
      fetchCatalogHealth(),
      fetchInventory().catch(() => [] as InventoryItem[]),
    ]);
    if (h) {
      setHealth(h);
    }
    setInventory(items);
  }, []);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  // Keep iOS Safari Web Audio unlocked on any user touch/click or returning from background.
  useEffect(() => {
    const onGesture = () => unlockScanAudio();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        unlockScanAudio();
      }
    };
    window.addEventListener("touchstart", onGesture, { passive: true });
    window.addEventListener("pointerdown", onGesture, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("touchstart", onGesture);
      window.removeEventListener("pointerdown", onGesture);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const zxing = useZxingScanner(videoRef);

  // Stop camera automatically when leaving Scan tab.
  useEffect(() => {
    if (tab !== "scan" && zxing.active) {
      zxing.stop();
    }
  }, [tab, zxing]);

  const resolveBarcode = useCallback(
    async (
      code: string,
      format: string,
      ms: number,
      sourceMode: "zxing" | "manual",
    ) => {
      const seq = ++lookupSeqRef.current;
      const mode = scanModeRef.current;
      const location = scanLocationRef.current;
      const at = new Date().toLocaleTimeString("he-IL");

      setNewName("");
      setNewManufacturer("");
      setNewQuantity("");

      setLastScan({
        code,
        sourceMode,
        scanMode: mode,
        appliedDelta: 0,
        format,
        ms,
        at,
        loading: true,
        product: null,
        inventory: null,
      });

      const { product, inventory: existingInv, lookupMs } = await lookupProduct(code);

      let updatedInv = existingInv;
      let appliedDelta = 0;

      // Auto-adjust inventory when product is known and mode is scan-in or scan-out.
      if (product && mode !== "check") {
        appliedDelta = mode === "in" ? 1 : -1;
        try {
          updatedInv = await adjustInventory({
            barcode: code,
            delta: appliedDelta,
            location: mode === "in" ? location : undefined,
            engine: sourceMode,
            ms,
          });
          void refreshData();
        } catch {
          appliedDelta = 0;
        }
      }

      playScanBeep(Boolean(product));

      void logScanToServer({
        barcode: code,
        engine: sourceMode,
        format,
        ms,
        validEan13: isValidEan13(code),
        productName: product?.name ?? null,
        productSource: product?.source ?? null,
      });

      if (seq !== lookupSeqRef.current) {
        return;
      }

      setLastScan({
        code,
        sourceMode,
        scanMode: mode,
        appliedDelta,
        format,
        ms,
        at,
        loading: false,
        product,
        inventory: updatedInv,
        lookupMs,
      });
    },
    [refreshData],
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

  const handleManualLookup = (codeToLookup: string) => {
    const cleaned = codeToLookup.trim();
    if (!cleaned) {
      return;
    }
    void resolveBarcode(cleaned, "MANUAL", 0, "manual");
  };

  const handleQuickAdjust = async (barcode: string, delta: number, location?: string) => {
    const item = await adjustInventory({ barcode, delta, location, engine: "ui" });
    setLastScan((prev) =>
      prev && prev.code === barcode
        ? { ...prev, inventory: item, appliedDelta: 0 }
        : prev,
    );
    await refreshData();
  };

  const handleUpdateItem = async (
    barcode: string,
    patch: Parameters<typeof updateInventoryItem>[1],
  ) => {
    const item = await updateInventoryItem(barcode, patch);
    setLastScan((prev) =>
      prev && prev.code === barcode ? { ...prev, inventory: item } : prev,
    );
    await refreshData();
  };

  const handleDeleteItem = async (barcode: string) => {
    await deleteInventoryItem(barcode);
    if (editingBarcode === barcode) {
      setEditingBarcode(null);
    }
    setLastScan((prev) =>
      prev && prev.code === barcode ? { ...prev, inventory: null } : prev,
    );
    await refreshData();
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
      let inv = lastScan.inventory;
      let appliedDelta = 0;
      if (lastScan.scanMode === "in") {
        inv = await adjustInventory({
          barcode: lastScan.code,
          delta: 1,
          location: scanLocation,
          engine: "manual",
        });
        appliedDelta = 1;
      }
      setLastScan((prev) =>
        prev
          ? { ...prev, product: saved, inventory: inv, appliedDelta }
          : prev,
      );
      await refreshData();
    } finally {
      setSavingProduct(false);
    }
  };

  const filteredInventory = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inventory.filter((item) => {
      if (locationFilter !== "הכל" && item.location !== locationFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      const haystack = [item.name, item.manufacturer, item.barcode, item.location]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [inventory, search, locationFilter]);

  const shoppingItems = useMemo(
    () =>
      inventory
        .filter((i) => i.quantity <= i.min_quantity)
        .sort((a, b) => Number(a.quantity > 0) - Number(b.quantity > 0)),
    [inventory],
  );

  const inStockCount = useMemo(
    () => inventory.filter((i) => i.quantity > 0).length,
    [inventory],
  );

  const handleCopyShoppingList = async () => {
    const lines = shoppingItems.map((item) => {
      const needed = Math.max(1, Math.ceil(item.min_quantity - item.quantity + (item.quantity === 0 ? 0 : 1)));
      const label = item.name || item.barcode;
      const pack = [item.pack_quantity, item.pack_unit].filter(Boolean).join(" ");
      return `• ${label}${pack ? ` (${pack})` : ""} × ${needed}`;
    });
    const text = `רשימת קניות:\n${lines.join("\n")}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNotice(true);
      window.setTimeout(() => setCopiedNotice(false), 2000);
    } catch {
      // clipboard blocked
    }
  };

  const valid = lastScan ? isValidEan13(lastScan.code) : null;
  const packSize = lastScan?.product
    ? [lastScan.product.quantity, lastScan.product.unit]
        .filter(Boolean)
        .join(" ")
    : "";

  return (
    <div className="shell">
      <main className="app">
        <header className="topbar">
          <div>
            <h1>מזווה חכם</h1>
            {health && (
              <p className="subtitle">
                {health.productCount.toLocaleString("he-IL")} מוצרים מ-
                {health.chainCount} רשתות בישראל
              </p>
            )}
          </div>
        </header>

        {tab === "scan" && (
          <section className="tab-panel">
            <div className="segmented" role="group" aria-label="מצב סריקה">
              <button
                type="button"
                className={scanMode === "in" ? "active in" : ""}
                onClick={() => setScanMode("in")}
              >
                + הכנסה למלאי
              </button>
              <button
                type="button"
                className={scanMode === "out" ? "active out" : ""}
                onClick={() => setScanMode("out")}
              >
                − הוצאה משימוש
              </button>
              <button
                type="button"
                className={scanMode === "check" ? "active" : ""}
                onClick={() => setScanMode("check")}
              >
                בדיקה בלבד
              </button>
            </div>

            {scanMode === "in" && (
              <div className="chips" aria-label="מיקום אחסון">
                {LOCATIONS.map((loc) => (
                  <button
                    key={loc}
                    type="button"
                    className={`chip ${scanLocation === loc ? "active" : ""}`}
                    onClick={() => setScanLocation(loc)}
                  >
                    {loc}
                  </button>
                ))}
              </div>
            )}

            <div className="controls">
              {!zxing.active ? (
                <button
                  type="button"
                  className="primary grow"
                  onClick={() => {
                    unlockScanAudio();
                    void zxing
                      .start((h) => onHit(h.text, h.format, h.msSinceStart))
                      .then(() => unlockScanAudio());
                  }}
                >
                  הפעל מצלמה
                </button>
              ) : (
                <button type="button" className="grow" onClick={() => zxing.stop()}>
                  עצור מצלמה
                </button>
              )}
              {zxing.torchAvailable && zxing.active && (
                <button type="button" onClick={() => void zxing.toggleTorch()}>
                  {zxing.torchOn ? "כבה פנס" : "פנס"}
                </button>
              )}
            </div>

            <div className="scanner-shell">
              <video ref={videoRef} playsInline muted autoPlay />
              <div className="reticle" aria-hidden />
            </div>

            {zxing.error && (
              <div className="result-card error" role="alert">
                <strong>שגיאת מצלמה</strong>
                <p className="meta">{zxing.error}</p>
              </div>
            )}

            {lastScan && (
              <div
                className={`result-card ${lastScan.product ? "success" : ""}`}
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
                      {formatSourceLabel(
                        lastScan.product.source,
                        lastScan.product.source_name_he,
                        health?.chains,
                      )}
                    </span>
                  )}
                </div>

                {lastScan.product && (lastScan.product.manufacturer || packSize) && (
                  <p className="product-details">
                    {[lastScan.product.manufacturer, packSize]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}

                {lastScan.product && !lastScan.loading && (
                  <div className="scan-inventory-bar">
                    <div className="qty-summary">
                      <span className="qty-pill">
                        במלאי: {lastScan.inventory?.quantity ?? 0}
                      </span>
                      {lastScan.inventory?.location && (
                        <span className="status-pill">
                          {lastScan.inventory.location}
                        </span>
                      )}
                      {lastScan.appliedDelta !== 0 && (
                        <span className="delta-badge">
                          {lastScan.appliedDelta > 0 ? "+1 נוסף" : "−1 הוסר"}
                        </span>
                      )}
                    </div>
                    <div className="qty-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() =>
                          void handleQuickAdjust(
                            lastScan.code,
                            1,
                            lastScan.inventory?.location ?? scanLocation,
                          )
                        }
                      >
                        +1
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void handleQuickAdjust(lastScan.code, -1)}
                      >
                        −1
                      </button>
                      {lastScan.appliedDelta !== 0 && (
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() =>
                            void handleQuickAdjust(
                              lastScan.code,
                              -lastScan.appliedDelta,
                            )
                          }
                        >
                          בטל
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <p className="barcode-display" dir="ltr">
                  {lastScan.code}
                </p>
                <p className="meta">
                  {formatScanLabel(lastScan.code)}
                  {valid === false && " — ספרת ביקורת לא תקינה"}
                  {" · "}
                  {lastScan.format}
                  {lastScan.ms > 0 && ` · ${lastScan.ms}ms`}
                  {lastScan.lookupMs !== undefined &&
                    ` · חיפוש ${lastScan.lookupMs}ms`}
                </p>

                {!lastScan.loading && !lastScan.product && (
                  <form
                    className="manual-add"
                    onSubmit={(e) => void handleSaveManualProduct(e)}
                  >
                    <p className="meta">הוסף מוצר חדש לקטלוג:</p>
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
                    <button
                      type="submit"
                      className="primary"
                      disabled={savingProduct}
                    >
                      {savingProduct
                        ? "שומר..."
                        : scanMode === "in"
                          ? "שמור והוסף למזווה (+1)"
                          : "שמור לקטלוג"}
                    </button>
                  </form>
                )}
              </div>
            )}

            <div className="result-card">
              <strong>חיפוש / הזנת ברקוד ידנית</strong>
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
              </form>
            </div>
          </section>
        )}

        {tab === "pantry" && (
          <section className="tab-panel">
            <input
              type="search"
              className="search-input"
              placeholder="חפש מוצר לפי שם, מותג או ברקוד..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <div className="chips">
              {["הכל", ...LOCATIONS].map((loc) => (
                <button
                  key={loc}
                  type="button"
                  className={`chip ${locationFilter === loc ? "active" : ""}`}
                  onClick={() => setLocationFilter(loc)}
                >
                  {loc}
                </button>
              ))}
            </div>

            {filteredInventory.length === 0 ? (
              <div className="empty-state">
                <p>אין עדיין מוצרים במזווה.</p>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setTab("scan")}
                >
                  עבור לסריקה
                </button>
              </div>
            ) : (
              <div className="item-list">
                {filteredInventory.map((item) => {
                  const pack = [item.pack_quantity, item.pack_unit]
                    .filter(Boolean)
                    .join(" ");
                  const expStatus = getExpiryStatus(item.expiry_date);
                  const isLow = item.quantity <= item.min_quantity;
                  const isEditing = editingBarcode === item.barcode;

                  return (
                    <article
                      key={item.gtin14}
                      className={`item-card ${item.quantity === 0 ? "out-of-stock" : ""}`}
                    >
                      <div className="item-main">
                        <div className="item-info">
                          <strong>{item.name || item.barcode}</strong>
                          {(item.manufacturer || pack) && (
                            <p className="meta">
                              {[item.manufacturer, pack]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                          )}
                          <div className="badges">
                            <span className="status-pill">{item.location}</span>
                            {isLow && (
                              <span className="status-pill warn">
                                {item.quantity === 0 ? "אזל" : "מלאי נמוך"}
                              </span>
                            )}
                            {item.expiry_date && (
                              <span
                                className={`status-pill ${expStatus === "expired" ? "danger" : expStatus === "soon" ? "warn" : ""}`}
                              >
                                תוקף: {item.expiry_date}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="stepper">
                          <button
                            type="button"
                            className="step-btn"
                            aria-label="הפחת יחידה"
                            onClick={() =>
                              void handleQuickAdjust(item.barcode, -1)
                            }
                          >
                            −
                          </button>
                          <span className="step-val">{item.quantity}</span>
                          <button
                            type="button"
                            className="step-btn"
                            aria-label="הוסף יחידה"
                            onClick={() =>
                              void handleQuickAdjust(item.barcode, 1)
                            }
                          >
                            +
                          </button>
                        </div>
                      </div>

                      <div className="item-footer">
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() =>
                            setEditingBarcode(isEditing ? null : item.barcode)
                          }
                        >
                          {isEditing ? "סגור עריכה" : "ערוך מיקום / תוקף / מינימום"}
                        </button>
                      </div>

                      {isEditing && (
                        <div className="edit-drawer">
                          <label>
                            מיקום
                            <select
                              value={item.location}
                              onChange={(e) =>
                                void handleUpdateItem(item.barcode, {
                                  location: e.target.value,
                                })
                              }
                            >
                              {LOCATIONS.map((loc) => (
                                <option key={loc} value={loc}>
                                  {loc}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            מינימום לרשימת קניות
                            <input
                              type="number"
                              min={0}
                              step={1}
                              value={item.min_quantity}
                              onChange={(e) =>
                                void handleUpdateItem(item.barcode, {
                                  min_quantity: Math.max(0, Number(e.target.value)),
                                })
                              }
                            />
                          </label>
                          <label>
                            תאריך תפוגה
                            <input
                              type="date"
                              value={item.expiry_date ?? ""}
                              onChange={(e) =>
                                void handleUpdateItem(item.barcode, {
                                  expiry_date: e.target.value || null,
                                })
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className="danger-btn"
                            onClick={() => void handleDeleteItem(item.barcode)}
                          >
                            מחק מהמזווה
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === "shopping" && (
          <section className="tab-panel">
            <div className="shopping-header">
              <div>
                <strong>רשימת קניות אוטומטית</strong>
                <p className="meta">
                  מוצרים שהגיעו לכמות המינימום או אזלו מהמלאי
                </p>
              </div>
              {shoppingItems.length > 0 && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => void handleCopyShoppingList()}
                >
                  {copiedNotice ? "הועתק!" : "העתק רשימה"}
                </button>
              )}
            </div>

            {shoppingItems.length === 0 ? (
              <div className="empty-state">
                <p>המזווה מלא! אין כרגע מוצרים חסרים.</p>
              </div>
            ) : (
              <div className="item-list">
                {shoppingItems.map((item) => {
                  const pack = [item.pack_quantity, item.pack_unit]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <article key={item.gtin14} className="item-card">
                      <div className="item-main">
                        <div className="item-info">
                          <strong>{item.name || item.barcode}</strong>
                          <p className="meta">
                            {[
                              item.manufacturer,
                              pack,
                              `במלאי: ${item.quantity} (מינימום ${item.min_quantity})`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="primary"
                          onClick={() =>
                            void handleQuickAdjust(item.barcode, 1)
                          }
                        >
                          נקנה (+1)
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>

      <nav className="bottom-nav" aria-label="ניווט ראשי">
        <button
          type="button"
          className={tab === "scan" ? "active" : ""}
          onClick={() => setTab("scan")}
        >
          <span>סריקה</span>
        </button>
        <button
          type="button"
          className={tab === "pantry" ? "active" : ""}
          onClick={() => {
            setTab("pantry");
            void refreshData();
          }}
        >
          <span>מזווה</span>
          {inStockCount > 0 && <span className="nav-badge">{inStockCount}</span>}
        </button>
        <button
          type="button"
          className={tab === "shopping" ? "active" : ""}
          onClick={() => {
            setTab("shopping");
            void refreshData();
          }}
        >
          <span>קניות</span>
          {shoppingItems.length > 0 && (
            <span className="nav-badge warn">{shoppingItems.length}</span>
          )}
        </button>
      </nav>
    </div>
  );
}
