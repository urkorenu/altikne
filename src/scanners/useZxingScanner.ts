import { useCallback, useEffect, useRef, useState } from "react";
import {
  BrowserMultiFormatReader,
  type IScannerControls,
} from "@zxing/browser";
import { DecodeHintType, BarcodeFormat } from "@zxing/library";

export type ScanHit = {
  text: string;
  format: string;
  msSinceStart: number;
};

export function useZxingScanner(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const controlsRef = useRef<IScannerControls | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startedAtRef = useRef(0);
  const [active, setActive] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setActive(false);
    setTorchOn(false);
    setTorchAvailable(false);
  }, []);

  const start = useCallback(
    async (onHit: (hit: ScanHit) => void) => {
      stop();
      setError(null);
      const video = videoRef.current;
      if (!video) {
        setError("אין אלמנט וידאו");
        return;
      }

      const hints = new Map();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
      ]);
      hints.set(DecodeHintType.TRY_HARDER, true);

      const reader = new BrowserMultiFormatReader(hints, {
        delayBetweenScanAttempts: 250,
      });

      try {
        const constraints: MediaStreamConstraints = {
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        streamRef.current = stream;
        startedAtRef.current = performance.now();

        const controls = await reader.decodeFromStream(stream, video, (result, err) => {
          if (result) {
            const ms = Math.round(performance.now() - startedAtRef.current);
            const fmt = result.getBarcodeFormat();
            onHit({
              text: result.getText(),
              format: BarcodeFormat[fmt] ?? fmt.toString(),
              msSinceStart: ms,
            });
          }
          if (err && err.name !== "NotFoundException") {
            // continuous scan — ignore frame misses
          }
        });
        controlsRef.current = controls;
        setTorchAvailable(Boolean(controls.switchTorch));
        setActive(true);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        stop();
      }
    },
    [stop, videoRef],
  );

  const toggleTorch = useCallback(async () => {
    const switchTorch = controlsRef.current?.switchTorch;
    if (!switchTorch) {
      return;
    }
    const next = !torchOn;
    try {
      await switchTorch(next);
      setTorchOn(next);
    } catch {
      setTorchAvailable(false);
    }
  }, [torchOn]);

  useEffect(() => () => stop(), [stop]);

  return { start, stop, active, error, torchOn, torchAvailable, toggleTorch };
}