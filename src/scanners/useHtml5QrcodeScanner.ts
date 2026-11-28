import { useCallback, useEffect, useRef, useState } from "react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";

export type ScanHit = {
  text: string;
  format: string;
  msSinceStart: number;
};

const elementId = "html5-qrcode-reader";

export function useHtml5QrcodeScanner() {
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const startedAtRef = useRef(0);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(async () => {
    const scanner = scannerRef.current;
    if (scanner?.isScanning) {
      try {
        await scanner.stop();
      } catch {
        // already stopped
      }
    }
    scannerRef.current = null;
    setActive(false);
  }, []);

  const start = useCallback(
    async (onHit: (hit: ScanHit) => void) => {
      await stop();
      setError(null);
      startedAtRef.current = performance.now();

      const scanner = new Html5Qrcode(elementId, {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
        ],
        verbose: false,
      });
      scannerRef.current = scanner;

      const config = {
        fps: 10,
        qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
          const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
          const size = Math.floor(minEdge * 0.75);
          return { width: size, height: Math.floor(size * 0.45) };
        },
        aspectRatio: 0.75,
      };

      const cameraConfig = { facingMode: "environment" as const };

      try {
        await scanner.start(
          cameraConfig,
          config,
          (decodedText, decodedResult) => {
            const ms = Math.round(performance.now() - startedAtRef.current);
            onHit({
              text: decodedText,
              format: decodedResult.result.format?.formatName ?? "unknown",
              msSinceStart: ms,
            });
          },
          () => {
            // per-frame miss
          },
        );
        setActive(true);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        await stop();
      }
    },
    [stop],
  );

  useEffect(() => () => {
    void stop();
  }, [stop]);

  return { start, stop, active, error, elementId };
}