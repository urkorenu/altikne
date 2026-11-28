import { useCallback, useEffect, useRef, useState } from "react";
import {
  BrowserMultiFormatReader,
  DecodeHintType,
  BarcodeFormat,
} from "@zxing/library";

export type ScanHit = {
  text: string;
  format: string;
  msSinceStart: number;
};

type TorchCapableTrack = MediaStreamTrack & {
  applyConstraints?: (c: MediaTrackConstraints) => Promise<void>;
};

export function useZxingScanner(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const readerRef = useRef<BrowserMultiFormatReader | null>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startedAtRef = useRef(0);
  const [active, setActive] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    readerRef.current?.reset();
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

      const reader = new BrowserMultiFormatReader(hints, 250);
      readerRef.current = reader;
      startedAtRef.current = performance.now();

      try {
        const devices = await BrowserMultiFormatReader.listVideoInputDevices();
        const back =
          devices.find((d) => /back|rear|environment/i.test(d.label)) ??
          devices[devices.length - 1];

        const constraints: MediaStreamConstraints = {
          video: {
            deviceId: back?.deviceId ? { exact: back.deviceId } : undefined,
            facingMode: back ? undefined : { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        streamRef.current = stream;
        video.srcObject = stream;
        await video.play();

        const track = stream.getVideoTracks()[0] as TorchCapableTrack;
        const caps = track.getCapabilities?.() as MediaTrackCapabilities & {
          torch?: boolean;
          zoom?: { min?: number; max?: number };
        };
        if (caps?.torch) {
          setTorchAvailable(true);
        }

        const controls = await reader.decodeFromStream(stream, video, (result, err) => {
          if (result) {
            const ms = Math.round(performance.now() - startedAtRef.current);
            onHit({
              text: result.getText(),
              format: result.getBarcodeFormat().toString(),
              msSinceStart: ms,
            });
          }
          if (err && err.name !== "NotFoundException") {
            // continuous scan — ignore frame misses
          }
        });
        controlsRef.current = controls;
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
    const track = streamRef.current?.getVideoTracks()[0] as
      | TorchCapableTrack
      | undefined;
    if (!track?.applyConstraints) {
      return;
    }
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchAvailable(false);
    }
  }, [torchOn]);

  useEffect(() => () => stop(), [stop]);

  return { start, stop, active, error, torchOn, torchAvailable, toggleTorch };
}