import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import {
  TransformWrapper,
  TransformComponent,
} from "react-zoom-pan-pinch";
import {
  CameraIcon,
  MoveHorizontalIcon,
  MoveVerticalIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  ScanIcon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { languageLabel, type Language } from "@/lib/languages";
import type { VariantStatus } from "@/lib/model";

/** OCR reads fine at this longest side; it also bounds the IPC payload. */
const MAX_SIDE = 1600;

/** How the image is fitted into the pane before any manual zoom. */
type FitMode = "both" | "width" | "height" | "actual";

/** One translated line painted back onto the image, over its original box. */
type OverlayLine = {
  bbox: number[][];
  text: string;
  bg: string;
  fg: string;
};

/**
 * The scaled image the OCR actually saw, plus its canvas — bbox coordinates
 * come back in this space, and the canvas samples each box's background
 * color for the overlay fill.
 */
type PreparedImage = {
  base64: string;
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
};

/**
 * Re-encodes an image to a bounded-size JPEG, returning the base64 and the
 * scaled dimensions the OCR boxes are relative to. Drawing through a canvas
 * flattens the EXIF orientation phones bake in, which is what the OCR
 * models need.
 */
async function prepareImage(file: File): Promise<PreparedImage> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("image encode failed"))),
        "image/jpeg",
        0.9,
      ),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return { base64: btoa(binary), width: canvas.width, height: canvas.height, canvas };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The box's dominant color is its background: glyph pixels are the minority,
 * so the 4-bit-per-channel mode lands on the fill around the text. The text
 * color then contrasts against it.
 */
function boxColors(canvas: HTMLCanvasElement, bbox: number[][]): { bg: string; fg: string } {
  const xs = bbox.map((p) => p[0]);
  const ys = bbox.map((p) => p[1]);
  const x = Math.max(0, Math.floor(Math.min(...xs)));
  const y = Math.max(0, Math.floor(Math.min(...ys)));
  const w = Math.min(canvas.width - x, Math.ceil(Math.max(...xs)) - x);
  const h = Math.min(canvas.height - y, Math.ceil(Math.max(...ys)) - y);
  if (w <= 0 || h <= 0) return { bg: "#ffffff", fg: "#1a1a1a" };
  const data = canvas.getContext("2d")!.getImageData(x, y, w, h).data;
  const counts = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    if (key === best) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
  }
  r = Math.round(r / n);
  g = Math.round(g / n);
  b = Math.round(b / n);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return {
    bg: `rgb(${r} ${g} ${b})`,
    fg: luminance > 0.55 ? "#1a1a1a" : "#ffffff",
  };
}

/**
 * The overlay box for one line: percentages of the image, with a font sized
 * to the line height and shrunk when the translation runs wider than the
 * original text (CJK glyphs count a full em, Latin about half). The font
 * lives in displayed pixels, so it scales with the pane, not the OCR image.
 */
function boxStyle(
  line: OverlayLine,
  width: number,
  height: number,
  displayH: number,
): CSSProperties {
  const xs = line.bbox.map((p) => p[0]);
  const ys = line.bbox.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  const scale = displayH / height;
  const est = [...line.text].reduce(
    (n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55),
    0,
  );
  let fs = bh * scale * 0.72;
  const boxW = bw * scale;
  if (est * fs > boxW) fs = Math.max(bh * scale * 0.45, boxW / est);
  return {
    left: `${(x0 / width) * 100}%`,
    top: `${(y0 / height) * 100}%`,
    width: `${(bw / width) * 100}%`,
    height: `${(bh / height) * 100}%`,
    fontSize: `${fs}px`,
  };
}

export function PhotoPane({
  target,
  ocr,
}: {
  target: Language;
  ocr: VariantStatus | null;
}) {
  const [image, setImage] = useState<{ url: string; name: string; file: File } | null>(null);
  const [boxes, setBoxes] = useState<OverlayLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [avail, setAvail] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [mode, setMode] = useState<FitMode>("both");
  const picker = useRef<HTMLInputElement>(null);
  const preparedRef = useRef<PreparedImage | null>(null);
  const sizer = useRef<HTMLDivElement>(null);
  // Monotonic run token: messages from a stale run (e.g. after 换一张)
  // must not paint onto the current image.
  const runId = useRef(0);

  // Object URLs live until revoked. forceMount keeps this pane mounted while
  // its tab is hidden, so the cleanup fires when the image is replaced or the
  // app itself tears the pane down — never on a mere tab switch.
  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);

  // The available box for the image (the pane's content area), re-measured
  // on every resize.
  useEffect(() => {
    const el = sizer.current;
    if (!el) return;
    const measure = () => setAvail({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [image]);

  // The base image box for the current fit mode. Zooming beyond that is
  // TransformWrapper's job (wheel, pinch, drag), so the overlays only need
  // this one size — they live inside the transform and scale with it.
  const fit = useMemo(() => {
    if (!avail.w || !avail.h || !natural.w || !natural.h) return null;
    const scale =
      mode === "width"
        ? avail.w / natural.w
        : mode === "height"
          ? avail.h / natural.h
          : mode === "actual"
            ? 1
            : Math.min(1, avail.w / natural.w, avail.h / natural.h);
    return { w: natural.w * scale, h: natural.h * scale };
  }, [avail, natural, mode]);

  const take = (file: File | undefined) => {
    if (!file?.type.startsWith("image/")) {
      toast.error("请选择图片文件");
      return;
    }
    setBoxes([]);
    preparedRef.current = null;
    runId.current += 1;
    setNatural({ w: 0, h: 0 });
    const url = URL.createObjectURL(file);
    // The viewer (img included) only mounts once `fit` exists, so the
    // dimensions come from a decode probe instead of the img's onLoad.
    const probe = new Image();
    probe.src = url;
    probe
      .decode()
      .then(() => setNatural({ w: probe.naturalWidth, h: probe.naturalHeight }))
      .catch(() => toast.error("图片解码失败"));
    setImage({ url, name: file.name, file });
  };

  const togglePause = () => {
    const next = !paused;
    setPaused(next);
    invoke("set_translation_paused", { paused: next });
  };
  const run = async () => {
    if (!image || busy) return;
    if (!ocr || ocr.state !== "installed") {
      toast.error("识图模型未下载，请先到 设置 → 识图模型 下载");
      return;
    }
    setBusy(true);
    setPaused(false);
    setBoxes([]);
    const id = ++runId.current;
    try {
      const prepared = await prepareImage(image.file);
      preparedRef.current = prepared;
      const channel = new Channel<string>();
      channel.onmessage = (piece) => {
        if (runId.current !== id) return;
        let line: { bbox: number[][]; text: string };
        try {
          line = JSON.parse(piece);
        } catch {
          return;
        }
        const { bg, fg } = boxColors(prepared.canvas, line.bbox);
        setBoxes((prev) => [...prev, { ...line, bg, fg }]);
      };
      await invoke("ocr_translate", {
        image: prepared.base64,
        targetLang: target,
        onToken: channel,
      });
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <input
        ref={picker}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          take(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {image ? (
        <>
          <div className="min-h-0 flex-1 rounded-lg border bg-muted/30 p-2">
            <div
              ref={sizer}
              className="relative h-full w-full overflow-hidden"
            >
              {fit && (
                <TransformWrapper
                  key={`${image.url}-${mode}`}
                  minScale={0.2}
                  maxScale={10}
                  centerOnInit
                  centerZoomedOut
                  doubleClick={{ mode: "zoomIn", step: 2 }}
                >
                  <TransformComponent
                    wrapperStyle={{ width: "100%", height: "100%" }}
                    contentStyle={{ width: fit.w, height: fit.h }}
                  >
                    <div
                      className="relative"
                      style={{ width: fit.w, height: fit.h }}
                    >
                      <img
                        src={image.url}
                        alt={image.name}
                        onLoad={(e) => {
                          const el = e.currentTarget;
                          setNatural({ w: el.naturalWidth, h: el.naturalHeight });
                        }}
                        className="block h-full w-full"
                        draggable={false}
                      />
                      {boxes.map((line, i) => (
                        <div
                          key={i}
                          className="absolute flex items-center justify-center overflow-hidden rounded-sm px-0.5 text-center leading-tight"
                          style={{
                            ...boxStyle(
                              line,
                              preparedRef.current?.width ?? 1,
                              preparedRef.current?.height ?? 1,
                              fit.h,
                            ),
                            background: line.bg,
                            color: line.fg,
                          }}
                        >
                          {line.text}
                        </div>
                      ))}
                    </div>
                  </TransformComponent>
                </TransformWrapper>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className={mode === "width" ? "bg-accent" : ""}
                onClick={() => setMode("width")}
              >
                <MoveHorizontalIcon /> 适应宽度
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className={mode === "height" ? "bg-accent" : ""}
                onClick={() => setMode("height")}
              >
                <MoveVerticalIcon /> 适应高度
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className={mode === "actual" ? "bg-accent" : ""}
                onClick={() => setMode("actual")}
              >
                <ScanIcon /> 1:1
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className={mode === "both" ? "bg-accent" : ""}
                onClick={() => setMode("both")}
              >
                <Undo2Icon /> 重置
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => picker.current?.click()}>
                <RefreshCwIcon /> 换一张
              </Button>
                {busy && (
                  <Button variant="ghost" onClick={togglePause}>
                    {paused ? <PlayIcon /> : <PauseIcon />} {paused ? "继续" : "暂停"}
                  </Button>
                )}
              <Button onClick={run} disabled={busy}>
                {busy ? "翻译中…" : "识别并翻译"}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <Card
          className="flex min-h-0 flex-1 items-center justify-center border-dashed"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            take(e.dataTransfer.files[0]);
          }}
        >
          <CardContent className="flex flex-col items-center gap-3 text-center">
            <CameraIcon className="size-10 text-muted-foreground" />
            <p className="text-muted-foreground">
              拍下路牌、菜单或文档，把图中的文字就地换成{languageLabel(target)}
            </p>
            <Button onClick={() => picker.current?.click()}>拍照或选择图片</Button>
            <span className="text-sm text-muted-foreground">也可以把图片拖到这里</span>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
