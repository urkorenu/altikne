import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountPage } from "./components/AccountPage";
import { LandingPage } from "./components/LandingPage";
import { LegalModal, type LegalDoc } from "./components/LegalModal";
import { PaywallCard } from "./components/PaywallCard";
import { ReceiptScanner } from "./components/ReceiptScanner";
import {
  fetchInvitePreview,
  fetchMe,
  joinHousehold,
  type InvitePreview,
  type MeResponse,
} from "./lib/auth";
import { isValidEan13 } from "./lib/barcodes";
import {
  ApiError,
  addManualItem,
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

type Tab = "scan" | "pantry" | "shopping" | "account";
type ScanMode = "in" | "out" | "check";

type LastScan = {
  code: string;
  sourceMode: "zxing" | "manual";
  scanMode: ScanMode;
  appliedDelta: number;
  loading: boolean;
  product: Product | null;
  inventory: InventoryItem | null;
};

function getExpiryStatus(
  expiryDate: string | null,
): "expired" | "soon" | "ok" | null {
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

function formatExpiryLabel(expiryDate: string): string {
  const parts = expiryDate.split("-");
  if (parts.length !== 3) {
    return expiryDate;
  }
  return `${parts[2]}/${parts[1]}`;
}

/* Minimal crisp stroke icons */
function IconScan() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7V5a2 2 0 0 1 2-2h2" />
      <path d="M16 3h2a2 2 0 0 1 2 2v2" />
      <path d="M20 17v2a2 2 0 0 1-2 2h-2" />
      <path d="M8 21H6a2 2 0 0 1-2-2v-2" />
      <path d="M7 12h10" />
    </svg>
  );
}

function IconPantry() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="3" width="16" height="18" rx="3" />
      <path d="M4 11h16" />
      <path d="M9 7h6" />
      <path d="M9 15h6" />
    </svg>
  );
}

function IconCart() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 7h12l-1 13H7L6 7Z" />
      <path d="M9 7V6a3 3 0 0 1 6 0v1" />
    </svg>
  );
}

function IconUser() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c1.5-3.6 4.5-5.5 8-5.5s6.5 1.9 8 5.5" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function IconCamera() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.5 4h-5L7.5 6.5H5A2.5 2.5 0 0 0 2.5 9v9A2.5 2.5 0 0 0 5 20.5h14a2.5 2.5 0 0 0 2.5-2.5V9A2.5 2.5 0 0 0 19 6.5h-2.5L14.5 4Z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}

function IconTorch({ on }: { on: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2 3 14h8l-1 8 10-12h-8l1-8Z" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function IconChevron({ open }: { open: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{
        transform: open ? "rotate(180deg)" : "rotate(0deg)",
        transition: "transform 180ms ease",
      }}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function detectInitialLegalDoc(): LegalDoc | null {
  const p = window.location.pathname.toLowerCase();
  if (p === "/privacy") return "privacy";
  if (p === "/terms") return "terms";
  return null;
}

const QUICK_FRESH_ITEMS = [
  "ביצים",
  "עגבניות",
  "מלפפונים",
  "בצל",
  "שום",
  "תפוחי אדמה",
  "גזר",
  "פלפל",
  "חסה",
  "לימון",
  "פטרוזיליה",
  "כוסברה",
  "אבוקדו",
  "בננות",
  "תפוחים",
] as const;

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);

  // Auth, billing, invite & legal state
  const [me, setMe] = useState<MeResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [billingSuccessNotice, setBillingSuccessNotice] = useState(false);
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [mergeOnJoin, setMergeOnJoin] = useState(true);
  const [joiningInvite, setJoiningInvite] = useState(false);
  const [legalDoc, setLegalDoc] = useState<LegalDoc | null>(() =>
    detectInitialLegalDoc(),
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("scan");
  const [scanMode, setScanMode] = useState<ScanMode>("in");
  const [scanLocation, setScanLocation] = useState<string>("אוטומטי");
  const [health, setHealth] = useState<CatalogHealth | null>(null);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [lastScan, setLastScan] = useState<LastScan | null>(null);

  // Manual barcode sheet & unknown product creation
  const [showManualInput, setShowManualInput] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newManufacturer, setNewManufacturer] = useState("");
  const [newQuantity, setNewQuantity] = useState("");
  const [savingProduct, setSavingProduct] = useState(false);

  // Non-barcode item quick-add sheet & receipt photo scanner
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickItemName, setQuickItemName] = useState("");
  const [quickItemQty, setQuickItemQty] = useState("1");
  const [quickItemLocation, setQuickItemLocation] = useState("אוטומטי");
  const [addingQuickItem, setAddingQuickItem] = useState(false);
  const [showReceiptScanner, setShowReceiptScanner] = useState(false);
  const [receiptImportNotice, setReceiptImportNotice] = useState<number | null>(
    null,
  );

  // Pantry filters & inline edit
  const [search, setSearch] = useState("");
  const [locationFilter, setLocationFilter] = useState<string>("הכל");
  const [expandedBarcode, setExpandedBarcode] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [recipePromptCopied, setRecipePromptCopied] = useState(false);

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

  const refreshSession = useCallback(async () => {
    try {
      const [session, h] = await Promise.all([
        fetchMe(),
        fetchCatalogHealth(),
      ]);
      setMe(session);
      if (h) {
        setHealth(h);
      }
      if (session.authenticated && session.entitlement.hasAccess) {
        const items = await fetchInventory().catch(() => [] as InventoryItem[]);
        setInventory(items);
      } else {
        setInventory([]);
        setLastScan(null);
      }
    } catch {
      setActionError("שגיאה בחיבור לשרת. נסה לרענן.");
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const refreshData = useCallback(async () => {
    if (!me?.authenticated || !me.entitlement.hasAccess) {
      return;
    }
    try {
      const [h, items] = await Promise.all([
        fetchCatalogHealth(),
        fetchInventory(),
      ]);
      if (h) {
        setHealth(h);
      }
      setInventory(items);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 402)) {
        void refreshSession();
      }
    }
  }, [me, refreshSession]);

  // Bootstrap session + inspect query params (?auth_error=..., ?billing=success, ?invite=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errParam = params.get("auth_error");
    const billingParam = params.get("billing");
    const inviteParam = params.get("invite");
    if (errParam) {
      setAuthError(errParam);
    }
    if (billingParam === "success") {
      setBillingSuccessNotice(true);
      setTab("account");
    }
    if (inviteParam) {
      void fetchInvitePreview(inviteParam).then((preview) => {
        if (preview) {
          setInvitePreview(preview);
        }
      });
    }
    if (errParam || billingParam || inviteParam) {
      const cleanUrl = window.location.pathname || "/";
      window.history.replaceState({}, "", cleanUrl);
    }
    void refreshSession();
  }, [refreshSession]);

  // If returning from checkout, poll briefly so Lemon Squeezy webhook updates reflect live
  useEffect(() => {
    if (!billingSuccessNotice) {
      return;
    }
    if (me?.authenticated && me.entitlement.status === "active") {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshSession();
    }, 2500);
    const stop = window.setTimeout(() => window.clearInterval(timer), 15000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [billingSuccessNotice, me, refreshSession]);

  // Keep iOS Safari Web Audio unlocked on any touch/click or returning from background.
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

  const hasAccess = Boolean(me?.authenticated && me.entitlement.hasAccess);

  useEffect(() => {
    if ((tab !== "scan" || !hasAccess) && zxing.active) {
      zxing.stop();
    }
  }, [tab, hasAccess, zxing]);

  const handleApiFailure = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 402)) {
        void refreshSession();
        return;
      }
      setActionError("הפעולה נכשלה. בדוק חיבור לאינטרנט ונסה שוב.");
      window.setTimeout(() => setActionError(null), 3500);
    },
    [refreshSession],
  );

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

      setNewName("");
      setNewManufacturer("");
      setNewQuantity("");

      setLastScan({
        code,
        sourceMode,
        scanMode: mode,
        appliedDelta: 0,
        loading: true,
        product: null,
        inventory: null,
      });

      try {
        const { product, inventory: existingInv } = await lookupProduct(code);

        let updatedInv = existingInv;
        let appliedDelta = 0;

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
          } catch (err) {
            appliedDelta = 0;
            handleApiFailure(err);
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
          loading: false,
          product,
          inventory: updatedInv,
        });
      } catch (err) {
        if (seq === lookupSeqRef.current) {
          setLastScan(null);
        }
        handleApiFailure(err);
      }
    },
    [refreshData, handleApiFailure],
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

  const handleStartCamera = () => {
    unlockScanAudio();
    void zxing
      .start((h) => onHit(h.text, h.format, h.msSinceStart))
      .then(() => unlockScanAudio());
  };

  const handleManualLookup = (codeToLookup: string) => {
    const cleaned = codeToLookup.trim();
    if (!cleaned) {
      return;
    }
    unlockScanAudio();
    void resolveBarcode(cleaned, "MANUAL", 0, "manual");
    setManualCode("");
    setShowManualInput(false);
  };

  const handleQuickAdjust = async (
    barcode: string,
    delta: number,
    location?: string,
  ) => {
    try {
      const item = await adjustInventory({ barcode, delta, location, engine: "ui" });
      setLastScan((prev) =>
        prev && prev.code === barcode
          ? { ...prev, inventory: item, appliedDelta: 0 }
          : prev,
      );
      await refreshData();
    } catch (err) {
      handleApiFailure(err);
    }
  };

  const handleUpdateItem = async (
    barcode: string,
    patch: Parameters<typeof updateInventoryItem>[1],
  ) => {
    try {
      const item = await updateInventoryItem(barcode, patch);
      setLastScan((prev) =>
        prev && prev.code === barcode ? { ...prev, inventory: item } : prev,
      );
      await refreshData();
    } catch (err) {
      handleApiFailure(err);
    }
  };

  const handleDeleteItem = async (barcode: string) => {
    try {
      await deleteInventoryItem(barcode);
      if (expandedBarcode === barcode) {
        setExpandedBarcode(null);
      }
      setLastScan((prev) =>
        prev && prev.code === barcode ? { ...prev, inventory: null } : prev,
      );
      await refreshData();
    } catch (err) {
      handleApiFailure(err);
    }
  };

  const handleAddQuickItem = async (
    nameToAdd: string,
    qtyNum?: number,
    loc?: string,
  ) => {
    const cleaned = nameToAdd.trim();
    if (!cleaned) {
      return;
    }
    setAddingQuickItem(true);
    try {
      await addManualItem({
        name: cleaned,
        quantity: qtyNum ?? Math.max(1, Number(quickItemQty) || 1),
        location: loc ?? quickItemLocation,
      });
      setQuickItemName("");
      setQuickItemQty("1");
      await refreshData();
    } catch (err) {
      handleApiFailure(err);
    } finally {
      setAddingQuickItem(false);
    }
  };

  const handleJoinInvite = async () => {
    if (!invitePreview) {
      return;
    }
    setJoiningInvite(true);
    try {
      await joinHousehold(invitePreview.code, mergeOnJoin);
      setInvitePreview(null);
      await refreshSession();
      setTab("pantry");
    } catch (err) {
      handleApiFailure(err);
    } finally {
      setJoiningInvite(false);
    }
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
    } catch (err) {
      handleApiFailure(err);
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

  const buildRecipePrompt = useCallback(
    (maxItems = 80) => {
      const inStock = inventory.filter((i) => i.quantity > 0);
      const expiring = inStock.filter((i) => {
        const st = getExpiryStatus(i.expiry_date);
        return st === "expired" || st === "soon";
      });
      const byLoc = new Map<string, string[]>();
      for (const item of inStock.slice(0, maxItems)) {
        const loc = item.location || "מזווה";
        const label = `${item.name || item.barcode}${item.quantity > 1 ? ` (×${item.quantity})` : ""}`;
        const list = byLoc.get(loc) ?? [];
        list.push(label);
        byLoc.set(loc, list);
      }
      const sections: string[] = [];
      if (expiring.length > 0) {
        sections.push(
          `עומד לפוג בקרוב: ${expiring.map((i) => i.name || i.barcode).join(", ")}`,
        );
      }
      for (const [loc, list] of byLoc) {
        sections.push(`${loc}: ${list.join(", ")}`);
      }
      return `אלו המצרכים שיש לי עכשיו בבית (מאפליקציית אל תקנה):\n${sections.join("\n")}\n\nהצע לי 3 מתכונים פרקטיים לארוחת ערב ממה שכבר יש בבית (תעדף דברים שעומדים לפוג). לכל מתכון ציין אם חסר משהו קטן לקנייה.`;
    },
    [inventory],
  );

  const handleOpenAiRecipes = (target: "chatgpt" | "claude") => {
    const prompt = buildRecipePrompt(45);
    const url =
      target === "chatgpt"
        ? `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`
        : `https://claude.ai/new?q=${encodeURIComponent(prompt)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleCopyRecipePrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildRecipePrompt(120));
      setRecipePromptCopied(true);
      window.setTimeout(() => setRecipePromptCopied(false), 2200);
    } catch {
      // clipboard blocked
    }
  };

  const handleCopyShoppingList = async () => {
    const lines = shoppingItems.map((item) => {
      const needed = Math.max(
        1,
        Math.ceil(item.min_quantity - item.quantity + (item.quantity === 0 ? 0 : 1)),
      );
      const label = item.name || item.barcode;
      const pack = [item.pack_quantity, item.pack_unit].filter(Boolean).join(" ");
      return `• ${label}${pack ? ` (${pack})` : ""}${needed > 1 ? ` × ${needed}` : ""}`;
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

  const handleCloseLegal = () => {
    setLegalDoc(null);
    if (
      window.location.pathname === "/privacy" ||
      window.location.pathname === "/terms"
    ) {
      window.history.replaceState({}, "", "/");
    }
  };

  if (authLoading) {
    return (
      <div className="shell">
        <main className="app boot-screen">
          <img src="/icon.svg" alt="מזווה" width={52} height={52} />
          <p className="sub">טוען את המזווה שלך...</p>
        </main>
      </div>
    );
  }

  if (!me?.authenticated) {
    return (
      <>
        <LandingPage
          productCount={health?.productCount ?? 0}
          chainCount={health?.chainCount ?? 0}
          googleAuthConfigured={me?.googleAuthConfigured ?? false}
          billingEnabled={me?.billingEnabled ?? false}
          devAuthEnabled={me?.devAuthEnabled ?? false}
          authError={authError}
          invitePreview={invitePreview}
          onSignedIn={async () => {
            setAuthError(null);
            await refreshSession();
          }}
          onOpenLegal={setLegalDoc}
        />
        {legalDoc && (
          <LegalModal
            doc={legalDoc}
            billingEnabled={me?.billingEnabled ?? false}
            onClose={handleCloseLegal}
          />
        )}
      </>
    );
  }

  const packSize = lastScan?.product
    ? [lastScan.product.quantity, lastScan.product.unit]
      .filter(Boolean)
      .join(" ")
    : "";

  const headerTitle =
    tab === "scan"
      ? "סריקה"
      : tab === "pantry"
        ? me.household.name || "המזווה שלי"
        : tab === "shopping"
          ? "רשימת קניות"
          : "אזור אישי";

  const showTrialBanner =
    me.billingEnabled &&
    tab !== "account" &&
    ((me.entitlement.status === "trialing" && me.entitlement.trialDaysLeft <= 4) ||
      me.entitlement.status === "past_due");

  const accountNeedsAttention =
    me.billingEnabled &&
    (me.entitlement.status === "expired" ||
      me.entitlement.status === "past_due" ||
      (me.entitlement.status === "trialing" && me.entitlement.trialDaysLeft <= 3));

  return (
    <div className="shell">
      <main className="app">
        <header className="topbar">
          <h1>{headerTitle}</h1>
          {tab === "scan" && hasAccess && (
            <div className="topbar-actions">
              <button
                type="button"
                className="text-action accent"
                onClick={() => setShowReceiptScanner(true)}
              >
                סרוק קבלה
              </button>
              <button
                type="button"
                className="text-action"
                onClick={() => setShowManualInput((v) => !v)}
              >
                {showManualInput ? "סגור" : "הקלד ברקוד"}
              </button>
            </div>
          )}
          {tab === "pantry" && hasAccess && (
            <div className="topbar-actions">
              <button
                type="button"
                className="text-action"
                onClick={() => setShowReceiptScanner(true)}
              >
                קבלה
              </button>
              <button
                type="button"
                className="text-action accent"
                onClick={() => setShowQuickAdd((v) => !v)}
              >
                {showQuickAdd ? "סגור" : "+ הוסף פריט"}
              </button>
            </div>
          )}
          {tab === "shopping" && hasAccess && shoppingItems.length > 0 && (
            <button
              type="button"
              className="text-action accent"
              onClick={() => void handleCopyShoppingList()}
            >
              {copiedNotice ? "הועתק ✓" : "העתק רשימה"}
            </button>
          )}
        </header>

        {billingSuccessNotice && (
          <div className="card notice-success" role="status">
            <div className="notice-row">
              <div>
                <strong>
                  {me.entitlement.status === "active"
                    ? "המנוי שלך פעיל!"
                    : "התשלום התקבל, מעדכן מנוי..."}
                </strong>
                <p className="sub">תודה שהצטרפת לאל תקנה.</p>
              </div>
              <button
                type="button"
                className="text-action"
                onClick={() => setBillingSuccessNotice(false)}
              >
                סגור
              </button>
            </div>
          </div>
        )}

        {receiptImportNotice !== null && (
          <div className="card notice-success" role="status">
            <div className="notice-row">
              <strong>נוספו {receiptImportNotice} מוצרים מהקבלה למזווה ✓</strong>
              <button
                type="button"
                className="text-action"
                onClick={() => setReceiptImportNotice(null)}
              >
                סגור
              </button>
            </div>
          </div>
        )}

        {actionError && (
          <div className="card notice-error" role="alert">
            <p className="sub">{actionError}</p>
          </div>
        )}

        {showTrialBanner && (
          <button
            type="button"
            className={`trial-banner ${me.entitlement.status === "past_due" ? "danger" : ""}`}
            onClick={() => setTab("account")}
          >
            <span>
              {me.entitlement.status === "past_due"
                ? "יש בעיה בחיוב המנוי — לחץ לעדכון אמצעי תשלום"
                : `נותרו ${me.entitlement.trialDaysLeft} ימים לניסיון החינם · $1/חודש להמשך`}
            </span>
            <strong>ניהול</strong>
          </button>
        )}

        {!hasAccess && tab !== "account" && (
          <section className="stack">
            <PaywallCard
              entitlement={me.entitlement}
              billingConfigured={me.billingConfigured}
              hasYearlyPlan={me.hasYearlyPlan}
            />
          </section>
        )}

        {hasAccess && tab === "scan" && (
          <section className="stack">
            <div className="segmented" role="group" aria-label="מצב סריקה">
              <button
                type="button"
                className={scanMode === "in" ? "active in" : ""}
                onClick={() => setScanMode("in")}
              >
                הוספה
              </button>
              <button
                type="button"
                className={scanMode === "out" ? "active out" : ""}
                onClick={() => setScanMode("out")}
              >
                הוצאה
              </button>
              <button
                type="button"
                className={scanMode === "check" ? "active" : ""}
                onClick={() => setScanMode("check")}
              >
                בדיקה
              </button>
            </div>

            {showManualInput && (
              <form
                className="inline-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleManualLookup(manualCode);
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  autoFocus
                  placeholder="הקלד מספר ברקוד..."
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                />
                <button type="submit" className="btn-solid">
                  חפש
                </button>
              </form>
            )}

            <div className={`viewfinder ${zxing.active ? "live" : ""}`}>
              <video ref={videoRef} playsInline muted autoPlay />

              {zxing.active ? (
                <>
                  <div className="scan-frame" aria-hidden>
                    <span className="corner tl" />
                    <span className="corner tr" />
                    <span className="corner bl" />
                    <span className="corner br" />
                  </div>
                  <div className="viewfinder-bar">
                    <button
                      type="button"
                      className="glass-btn"
                      onClick={() => zxing.stop()}
                    >
                      עצור
                    </button>
                    {zxing.torchAvailable && (
                      <button
                        type="button"
                        className={`glass-btn icon-only ${zxing.torchOn ? "lit" : ""}`}
                        aria-label={zxing.torchOn ? "כבה פנס" : "הדלק פנס"}
                        onClick={() => void zxing.toggleTorch()}
                      >
                        <IconTorch on={zxing.torchOn} />
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <div className="viewfinder-idle">
                  <div className="idle-icon">
                    <IconCamera />
                  </div>
                  <p className="idle-copy">
                    {scanMode === "in"
                      ? "סרוק מוצר כדי להוסיף למלאי"
                      : scanMode === "out"
                        ? "סרוק מוצר שנגמר או יצא משימוש"
                        : "סרוק מוצר כדי לבדוק פרטים ומלאי"}
                  </p>
                  <button
                    type="button"
                    className="btn-solid btn-lg"
                    onClick={handleStartCamera}
                  >
                    הפעל מצלמה
                  </button>
                </div>
              )}
            </div>

            {scanMode === "in" && (
              <div className="location-strip" aria-label="מיקום אחסון">
                <span className="strip-label">אחסון ב:</span>
                <div className="pill-row scroll">
                  {["אוטומטי", ...LOCATIONS].map((loc) => (
                    <button
                      key={loc}
                      type="button"
                      className={`pill ${scanLocation === loc ? "active" : ""}`}
                      onClick={() => setScanLocation(loc)}
                    >
                      {loc}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {zxing.error && (
              <div className="card notice-error" role="alert">
                <strong>לא ניתן להפעיל את המצלמה</strong>
                <p className="sub">{zxing.error}</p>
              </div>
            )}

            {lastScan && (
              <div className="card scan-result" role="status">
                {lastScan.loading ? (
                  <p className="loading-line">מחפש מוצר...</p>
                ) : lastScan.product ? (
                  <>
                    <div className="scan-result-top">
                      <div className="scan-result-text">
                        <strong className="product-title">
                          {lastScan.product.name}
                        </strong>
                        <p className="sub">
                          {[
                            lastScan.product.manufacturer,
                            packSize,
                            formatSourceLabel(
                              lastScan.product.source,
                              lastScan.product.source_name_he,
                              health?.chains,
                            ),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <div className="stepper">
                        <button
                          type="button"
                          className="step-btn"
                          aria-label="הפחת יחידה"
                          onClick={() =>
                            void handleQuickAdjust(lastScan.code, -1)
                          }
                        >
                          −
                        </button>
                        <span className="step-val">
                          {lastScan.inventory?.quantity ?? 0}
                        </span>
                        <button
                          type="button"
                          className="step-btn"
                          aria-label="הוסף יחידה"
                          onClick={() =>
                            void handleQuickAdjust(
                              lastScan.code,
                              1,
                              lastScan.inventory?.location ?? scanLocation,
                            )
                          }
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <div className="scan-result-foot">
                      <span className="tag-muted">
                        {lastScan.inventory?.location ?? scanLocation}
                      </span>
                      {lastScan.appliedDelta !== 0 && (
                        <div className="undo-group">
                          <span
                            className={`delta-text ${lastScan.appliedDelta > 0 ? "in" : "out"}`}
                          >
                            {lastScan.appliedDelta > 0
                              ? "נוסף +1 למלאי"
                              : "ירד −1 מהמלאי"}
                          </span>
                          <button
                            type="button"
                            className="text-action"
                            onClick={() =>
                              void handleQuickAdjust(
                                lastScan.code,
                                -lastScan.appliedDelta,
                              )
                            }
                          >
                            בטל
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <form
                    className="add-unknown"
                    onSubmit={(e) => void handleSaveManualProduct(e)}
                  >
                    <div>
                      <strong className="product-title">מוצר חדש</strong>
                      <p className="sub">
                        הברקוד לא נמצא בקטלוג — הוסף שם פעם אחת ונזכור אותו עבורך
                      </p>
                    </div>
                    <input
                      type="text"
                      placeholder="שם המוצר"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      required
                    />
                    <div className="two-col">
                      <input
                        type="text"
                        placeholder="מותג (אופציונלי)"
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
                      className="btn-solid"
                      disabled={savingProduct}
                    >
                      {savingProduct
                        ? "שומר..."
                        : scanMode === "in"
                          ? "שמור והוסף למזווה"
                          : "שמור מוצר"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>
        )}

        {hasAccess && tab === "pantry" && (
          <section className="stack">
            {showQuickAdd && (
              <form
                className="card stack-sm"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAddQuickItem(quickItemName);
                }}
              >
                <div>
                  <strong className="product-title">הוספת פריט ללא ברקוד</strong>
                  <p className="sub">ירקות, פירות, ביצים, תבלינים ועוד — למיקום אוטומטי</p>
                </div>
                <div className="inline-search">
                  <input
                    type="text"
                    placeholder="שם הפריט (למשל עגבניות, ביצים...)"
                    value={quickItemName}
                    onChange={(e) => setQuickItemName(e.target.value)}
                    required
                  />
                  <input
                    type="number"
                    min={1}
                    max={99}
                    className="qty-input"
                    aria-label="כמות"
                    value={quickItemQty}
                    onChange={(e) => setQuickItemQty(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn-solid"
                    disabled={addingQuickItem || !quickItemName.trim()}
                  >
                    הוסף
                  </button>
                </div>
                <div className="pill-row scroll">
                  {["אוטומטי", ...LOCATIONS].map((loc) => (
                    <button
                      key={loc}
                      type="button"
                      className={`pill sm ${quickItemLocation === loc ? "active" : ""}`}
                      onClick={() => setQuickItemLocation(loc)}
                    >
                      {loc}
                    </button>
                  ))}
                </div>
                <div className="quick-chips">
                  {QUICK_FRESH_ITEMS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className="chip-btn"
                      disabled={addingQuickItem}
                      onClick={() =>
                        void handleAddQuickItem(chip, 1, "אוטומטי")
                      }
                    >
                      + {chip}
                    </button>
                  ))}
                </div>
              </form>
            )}

            <div className="search-field">
              <span className="search-icon" aria-hidden>
                <IconSearch />
              </span>
              <input
                type="search"
                placeholder="חיפוש במזווה..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <div className="pill-row scroll">
              {["הכל", ...LOCATIONS].map((loc) => (
                <button
                  key={loc}
                  type="button"
                  className={`pill ${locationFilter === loc ? "active" : ""}`}
                  onClick={() => setLocationFilter(loc)}
                >
                  {loc}
                </button>
              ))}
            </div>

            {inStockCount > 0 && (
              <div className="ai-bar">
                <div className="ai-bar-head">
                  <strong>מה לבשל היום?</strong>
                  <button
                    type="button"
                    className="text-action accent"
                    onClick={() => setTab("account")}
                  >
                    חיבור MCP קבוע ›
                  </button>
                </div>
                <div className="ai-bar-actions">
                  <button
                    type="button"
                    className="chip-btn strong"
                    onClick={() => handleOpenAiRecipes("chatgpt")}
                  >
                    פתח ב-ChatGPT
                  </button>
                  <button
                    type="button"
                    className="chip-btn strong"
                    onClick={() => handleOpenAiRecipes("claude")}
                  >
                    פתח ב-Claude
                  </button>
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => void handleCopyRecipePrompt()}
                  >
                    {recipePromptCopied ? "הועתק ✓" : "העתק ל-Gemini / AI"}
                  </button>
                </div>
              </div>
            )}

            {filteredInventory.length === 0 ? (
              <div className="empty-card">
                <p className="empty-title">
                  {inventory.length === 0
                    ? "המזווה עדיין ריק"
                    : "לא נמצאו מוצרים תואמים"}
                </p>
                <p className="sub">
                  {inventory.length === 0
                    ? "סרוק מוצרים מהמטבח והם יופיעו כאן אוטומטית"
                    : "נסה לחפש שם אחר או להחליף מיקום"}
                </p>
                {inventory.length === 0 && (
                  <button
                    type="button"
                    className="btn-solid"
                    onClick={() => setTab("scan")}
                  >
                    עבור לסריקה
                  </button>
                )}
              </div>
            ) : (
              <div className="list-group">
                {filteredInventory.map((item) => {
                  const pack = [item.pack_quantity, item.pack_unit]
                    .filter(Boolean)
                    .join(" ");
                  const expStatus = getExpiryStatus(item.expiry_date);
                  const isLow = item.quantity <= item.min_quantity;
                  const isOpen = expandedBarcode === item.barcode;

                  return (
                    <article key={item.gtin14} className="list-row">
                      <div className="row-main">
                        <button
                          type="button"
                          className="row-tap"
                          onClick={() =>
                            setExpandedBarcode(isOpen ? null : item.barcode)
                          }
                        >
                          <div className="row-title-line">
                            <strong className="row-title">
                              {item.name || item.barcode}
                            </strong>
                            <IconChevron open={isOpen} />
                          </div>
                          <div className="row-meta">
                            {[item.manufacturer, pack, item.location]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                          {(isLow || item.expiry_date) && (
                            <div className="row-tags">
                              {isLow && (
                                <span
                                  className={`mini-tag ${item.quantity === 0 ? "danger" : "warn"}`}
                                >
                                  {item.quantity === 0 ? "אזל" : "עומד להיגמר"}
                                </span>
                              )}
                              {item.expiry_date && (
                                <span
                                  className={`mini-tag ${expStatus === "expired" ? "danger" : expStatus === "soon" ? "warn" : ""}`}
                                >
                                  תוקף {formatExpiryLabel(item.expiry_date)}
                                </span>
                              )}
                            </div>
                          )}
                        </button>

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

                      {isOpen && (
                        <div className="row-drawer">
                          <div className="drawer-field">
                            <span>מיקום</span>
                            <div className="pill-row">
                              {LOCATIONS.map((loc) => (
                                <button
                                  key={loc}
                                  type="button"
                                  className={`pill sm ${item.location === loc ? "active" : ""}`}
                                  onClick={() =>
                                    void handleUpdateItem(item.barcode, {
                                      location: loc,
                                    })
                                  }
                                >
                                  {loc}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="two-col">
                            <label className="drawer-field">
                              <span>התראת קנייה מתחת ל-</span>
                              <input
                                type="number"
                                min={0}
                                step={1}
                                value={item.min_quantity}
                                onChange={(e) =>
                                  void handleUpdateItem(item.barcode, {
                                    min_quantity: Math.max(
                                      0,
                                      Number(e.target.value),
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="drawer-field">
                              <span>תאריך תפוגה</span>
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
                          </div>

                          <button
                            type="button"
                            className="btn-delete"
                            onClick={() => void handleDeleteItem(item.barcode)}
                          >
                            הסר מהמזווה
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

        {hasAccess && tab === "shopping" && (
          <section className="stack">
            {shoppingItems.length === 0 ? (
              <div className="empty-card">
                <p className="empty-title">הכל מסודר במזווה</p>
                <p className="sub">
                  כשמוצר ירד מתחת לכמות המינימום או ייגמר, הוא יופיע כאן אוטומטית
                </p>
              </div>
            ) : (
              <div className="list-group">
                {shoppingItems.map((item) => {
                  const pack = [item.pack_quantity, item.pack_unit]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <article key={item.gtin14} className="list-row shopping-row">
                      <button
                        type="button"
                        className="check-circle"
                        aria-label={`סמן ${item.name || item.barcode} כנקנה`}
                        onClick={() => void handleQuickAdjust(item.barcode, 1)}
                      >
                        <IconCheck />
                      </button>
                      <div className="shopping-info">
                        <strong className="row-title">
                          {item.name || item.barcode}
                        </strong>
                        <p className="row-meta">
                          {[
                            item.manufacturer,
                            pack,
                            item.quantity === 0
                              ? "אזל מהמלאי"
                              : `נשארו ${item.quantity}`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === "account" && (
          <AccountPage
            user={me.user}
            household={me.household}
            entitlement={me.entitlement}
            stats={{
              totalItems: inventory.length || me.stats.totalItems,
              inStockCount: hasAccess ? inStockCount : me.stats.inStockCount,
              lowStockCount: hasAccess
                ? shoppingItems.length
                : me.stats.lowStockCount,
            }}
            billingEnabled={me.billingEnabled}
            billingConfigured={me.billingConfigured}
            hasYearlyPlan={me.hasYearlyPlan}
            onRefreshSession={refreshSession}
            onOpenLegal={setLegalDoc}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="ניווט ראשי">
        <button
          type="button"
          className={tab === "scan" ? "active" : ""}
          onClick={() => setTab("scan")}
        >
          <span className="nav-icon">
            <IconScan />
          </span>
          <span className="nav-label">סריקה</span>
        </button>
        <button
          type="button"
          className={tab === "pantry" ? "active" : ""}
          onClick={() => {
            setTab("pantry");
            void refreshData();
          }}
        >
          <span className="nav-icon">
            <IconPantry />
            {hasAccess && inStockCount > 0 && (
              <span className="dot-count">{inStockCount}</span>
            )}
          </span>
          <span className="nav-label">מזווה</span>
        </button>
        <button
          type="button"
          className={tab === "shopping" ? "active" : ""}
          onClick={() => {
            setTab("shopping");
            void refreshData();
          }}
        >
          <span className="nav-icon">
            <IconCart />
            {hasAccess && shoppingItems.length > 0 && (
              <span className="dot-count warn">{shoppingItems.length}</span>
            )}
          </span>
          <span className="nav-label">קניות</span>
        </button>
        <button
          type="button"
          className={tab === "account" ? "active" : ""}
          onClick={() => {
            setTab("account");
            void refreshSession();
          }}
        >
          <span className="nav-icon">
            {me.user.avatarUrl ? (
              <img
                src={me.user.avatarUrl}
                alt=""
                className="nav-avatar"
                referrerPolicy="no-referrer"
              />
            ) : (
              <IconUser />
            )}
            {accountNeedsAttention && <span className="dot-alert" />}
          </span>
          <span className="nav-label">אישי</span>
        </button>
      </nav>

      {showReceiptScanner && (
        <ReceiptScanner
          configured={me.receiptScannerConfigured}
          onClose={() => setShowReceiptScanner(false)}
          onImported={async (count) => {
            await refreshData();
            setTab("pantry");
            setReceiptImportNotice(count);
            window.setTimeout(() => setReceiptImportNotice(null), 5000);
          }}
        />
      )}

      {legalDoc && (
        <LegalModal
          doc={legalDoc}
          billingEnabled={me.billingEnabled}
          onClose={handleCloseLegal}
        />
      )}

      {invitePreview && invitePreview.householdId !== me.household.id && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setInvitePreview(null)}
        >
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>הזמנה למזווה משותף</h2>
              <button
                type="button"
                className="text-action"
                onClick={() => setInvitePreview(null)}
              >
                סגור
              </button>
            </div>
            <div className="modal-body stack-sm">
              <p>
                <strong>{invitePreview.ownerName}</strong> מזמין אותך להצטרף
                למזווה <strong>״{invitePreview.householdName}״</strong>.
              </p>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={mergeOnJoin}
                  onChange={(e) => setMergeOnJoin(e.target.checked)}
                />
                <span>אחד את הפריטים הקיימים שלי למזווה המשותף</span>
              </label>
              <div className="two-col" style={{ marginTop: "0.5rem" }}>
                <button
                  type="button"
                  className="btn-outline"
                  disabled={joiningInvite}
                  onClick={() => setInvitePreview(null)}
                >
                  ביטול
                </button>
                <button
                  type="button"
                  className="btn-solid"
                  disabled={joiningInvite}
                  onClick={() => void handleJoinInvite()}
                >
                  {joiningInvite ? "מצטרף..." : "הצטרף למזווה"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
