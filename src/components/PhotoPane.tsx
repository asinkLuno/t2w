import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import {
  CameraIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  RefreshCwIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { languageLabel, type Language } from "@/lib/languages";
import type { VariantStatus } from "@/lib/model";

/** OCR reads fine at this longest side; it also bounds the IPC payload. */
const MAX_SIDE = 1600;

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
  const [output, setOutput] = useState("");
  const [boxes, setBoxes] = useState<OverlayLine[]>([]);
  const [showText, setShowText] = useState(true);
  const [busy, setBusy] = useState(false);
  const [avail, setAvail] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const picker = useRef<HTMLInputElement>(null);
  const preparedRef = useRef<PreparedImage | null>(null);
  const sizer = useRef<HTMLDivElement>(null);

  // Object URLs live until revoked. forceMount keeps this pane mounted while
  // its tab is hidden, so the cleanup fires when the image is replaced or the
  // app itself tears the pane down — never on a mere tab switch.
  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);

  // The available box for the image (the pane's content area), re-measured
  // on every resize — including the text pane toggle, which reflows it.
  useEffect(() => {
    const el = sizer.current;
    if (!el) return;
    const measure = () => setAvail({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [image]);

  // The img box: the natural size fitted into the available box, never
  // upscaled. Sizing the wrapper in pixels avoids the broken percentage
  // chain (max-height against an auto-height parent) that let tall phone
  // screenshots overflow their pane and push the overlays off-view.
  const fit = useMemo(() => {
    if (!avail.w || !avail.h || !natural.w || !natural.h) return null;
    const scale = Math.min(1, avail.w / natural.w, avail.h / natural.h);
    return { w: Math.floor(natural.w * scale), h: Math.floor(natural.h * scale) };
  }, [avail, natural]);

  const take = (file: File | undefined) => {
    if (!file?.type.startsWith("image/")) {
      toast.error("请选择图片文件");
      return;
    }
    setOutput("");
    setBoxes([]);
    preparedRef.current = null;
    setImage({ url: URL.createObjectURL(file), name: file.name, file });
  };

  const run = async () => {
    if (!image || busy) return;
    if (!ocr || ocr.state !== "installed") {
      toast.error("识图模型未下载，请先到 设置 → 识图模型 下载");
      return;
    }
    setBusy(true);
    setBoxes([]);
    setOutput("");
    try {
      const prepared = await prepareImage(image.file);
      preparedRef.current = prepared;
      const channel = new Channel<string>();
      channel.onmessage = (piece) => {
        let line: { bbox: number[][]; text: string };
        try {
          line = JSON.parse(piece);
        } catch {
          return;
        }
        const { bg, fg } = boxColors(prepared.canvas, line.bbox);
        setBoxes((prev) => [...prev, { ...line, bg, fg }]);
        setOutput((prev) => (prev ? `${prev}\n${line.text}` : line.text));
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
          <div
            className={`grid min-h-0 flex-1 gap-3 ${showText ? "md:grid-cols-2" : ""}`}
          >
            <div className="flex min-h-0 items-center justify-center rounded-lg border bg-muted/30 p-2">
              <div
                ref={sizer}
                className="flex h-full w-full items-center justify-center"
              >
                <div
                  className="relative"
                  style={fit ? { width: fit.w, height: fit.h } : undefined}
                >
                  <img
                    src={image.url}
                    alt={image.name}
                    onLoad={(e) => {
                      const el = e.currentTarget;
                      setNatural({ w: el.naturalWidth, h: el.naturalHeight });
                    }}
                    className="block h-full w-full"
                  />
                  {fit &&
                    boxes.map((line, i) => (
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
              </div>
            </div>
            {showText && (
              <Textarea
                readOnly
                value={output}
                placeholder={`图中文字的${languageLabel(target)}译文`}
                aria-label="译文"
                className="h-full min-h-40 resize-none text-base leading-relaxed"
              />
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => setShowText((v) => !v)}
              aria-label={showText ? "隐藏译文栏" : "显示译文栏"}
            >
              {showText ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
            </Button>
            <Button variant="ghost" onClick={() => picker.current?.click()}>
              <RefreshCwIcon /> 换一张
            </Button>
            <Button onClick={run} disabled={busy}>
              {busy ? "翻译中…" : "识别并翻译"}
            </Button>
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
              拍下路牌、菜单或文档，识别其中的文字并翻译成{languageLabel(target)}
            </p>
            <Button onClick={() => picker.current?.click()}>拍照或选择图片</Button>
            <span className="text-sm text-muted-foreground">也可以把图片拖到这里</span>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
