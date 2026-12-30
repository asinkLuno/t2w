import {
  memo,
  startTransition,
  useEffect,
  useMemo,
  useRef,
  useState,
  ViewTransition,
  type CSSProperties,
} from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { TransformWrapper, TransformComponent } from "react-zoom-pan-pinch";
import {
  CameraIcon,
  MoveHorizontalIcon,
  MoveVerticalIcon,
  XIcon,
  RefreshCwIcon,
  Undo2Icon,
  LoaderCircleIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Card, CardContent } from "@/components/ui/card";
import { languageLabel, type Language } from "@/lib/languages";
import type { VariantStatus } from "@/lib/model";

/** OCR reads fine at this longest side; it also bounds the IPC payload. */
const MAX_SIDE = 1600;

/** Viewer controls stay compact under a mouse but grow to a comfortable
 * tap size on coarse-pointer (touch) devices. */
const touchBtn = "pointer-coarse:size-10";
const touchPill = "pointer-coarse:gap-1 pointer-coarse:p-1";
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
    const scale = Math.min(
      1,
      MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight),
    );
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
    return {
      base64: btoa(binary),
      width: canvas.width,
      height: canvas.height,
      canvas,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The box's dominant color is its background: glyph pixels are the minority,
 * so the 4-bit-per-channel mode lands on the fill around the text. The text
 * color then contrasts against it.
 */
function boxColors(
  canvas: HTMLCanvasElement,
  bbox: number[][],
): { bg: string; fg: string } {
  const xs = bbox.map((p) => p[0]);
  const ys = bbox.map((p) => p[1]);
  const x = Math.max(0, Math.floor(Math.min(...xs)));
  const y = Math.max(0, Math.floor(Math.min(...ys)));
  const w = Math.min(canvas.width - x, Math.ceil(Math.max(...xs)) - x);
  const h = Math.min(canvas.height - y, Math.ceil(Math.max(...ys)) - y);
  if (w <= 0 || h <= 0) return { bg: "#ffffff", fg: "#1a1a1a" };
  const data = canvas.getContext("2d")!.getImageData(x, y, w, h).data;
  // One pass: accumulate per-bucket color sums, then take the largest bucket.
  const buckets = new Map<
    number,
    { n: number; r: number; g: number; b: number }
  >();
  for (let i = 0; i < data.length; i += 4) {
    const key =
      ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const acc = buckets.get(key);
    if (acc) {
      acc.n += 1;
      acc.r += data[i];
      acc.g += data[i + 1];
      acc.b += data[i + 2];
    } else {
      buckets.set(key, { n: 1, r: data[i], g: data[i + 1], b: data[i + 2] });
    }
  }
  let best: { n: number; r: number; g: number; b: number } | undefined;
  for (const acc of buckets.values()) {
    if (!best || acc.n > best.n) best = acc;
  }
  if (!best) return { bg: "#ffffff", fg: "#1a1a1a" };
  const r = Math.round(best.r / best.n);
  const g = Math.round(best.g / best.n);
  const b = Math.round(best.b / best.n);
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

/** One painted box. Memoized: appending a line must not recompute the others. */
const OverlayBox = memo(function OverlayBox({
  line,
  width,
  height,
  displayH,
}: {
  line: OverlayLine;
  width: number;
  height: number;
  displayH: number;
}) {
  return (
    <div
      className="absolute flex select-none items-center justify-center overflow-hidden rounded-sm px-0.5 text-center leading-tight"
      style={{
        ...boxStyle(line, width, height, displayH),
        background: line.bg,
        color: line.fg,
      }}
    >
      {line.text}
    </div>
  );
});

export function PhotoPane({
  target,
  ocr,
}: {
  target: Language;
  ocr: VariantStatus | null;
}) {
  const [image, setImage] = useState<{
    url: string;
    name: string;
    file: File;
  } | null>(null);
  const [boxes, setBoxes] = useState<OverlayLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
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
  useEffect(
    () => () => {
      if (image) URL.revokeObjectURL(image.url);
    },
    [image],
  );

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
    // The image↔empty-state swap animates via ViewTransition, so the state
    // flips run inside a transition.
    startTransition(() => {
      setBoxes([]);
      setProgress(null);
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
        .then(() =>
          setNatural({ w: probe.naturalWidth, h: probe.naturalHeight }),
        )
        .catch(() => toast.error("图片解码失败"));
      setImage({ url, name: file.name, file });
    });
  };

  const cancelRun = () => {
    invoke("cancel_translation");
  };
  const run = async () => {
    if (!image || busy) return;
    if (!ocr || ocr.state !== "installed") {
      toast.error("识图模型未下载，请先到 设置 → 识图模型 下载");
      return;
    }
    startTransition(() => setBusy(true));
    setBoxes([]);
    setProgress(null);
    const id = ++runId.current;
    try {
      const prepared = await prepareImage(image.file);
      preparedRef.current = prepared;
      const channel = new Channel<string>();
      channel.onmessage = (piece) => {
        if (runId.current !== id) return;
        let msg: { total?: number; bbox?: number[][]; text?: string };
        try {
          msg = JSON.parse(piece);
        } catch {
          return;
        }
        const { total, bbox, text } = msg;
        // The run opens with one announcement of the line count, then one
        // payload per translated line.
        if (typeof total === "number") {
          setProgress({ done: 0, total });
          return;
        }
        if (!bbox || typeof text !== "string") return;
        const { bg, fg } = boxColors(prepared.canvas, bbox);
        setBoxes((prev) => [...prev, { bbox, text, bg, fg }]);
        setProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
      };
      await invoke("ocr_translate", {
        image: prepared.base64,
        targetLang: target,
        onToken: channel,
      });
    } catch (e) {
      toast.error(String(e));
    } finally {
      startTransition(() => setBusy(false));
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
        <ViewTransition
          enter="fade-in"
          exit="fade-out"
          update="none"
          default="none"
        >
          <div className="flex min-h-0 flex-1 flex-col gap-3">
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
                            setNatural({
                              w: el.naturalWidth,
                              h: el.naturalHeight,
                            });
                          }}
                          className="block h-full w-full"
                          draggable={false}
                        />
                        {boxes.map((line, i) => (
                          <OverlayBox
                            key={i}
                            line={line}
                            width={preparedRef.current?.width ?? 1}
                            height={preparedRef.current?.height ?? 1}
                            displayH={fit.h}
                          />
                        ))}
                      </div>
                    </TransformComponent>
                  </TransformWrapper>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              {/* Fit modes as an icon-only segment: viewer controls, identical
                on every screen size; the names live in title/aria. */}
              <div
                className={`order-2 flex items-center gap-0.5 rounded-lg border bg-background p-0.5 sm:order-1 ${touchPill}`}
                role="group"
                aria-label="视图缩放"
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={`${touchBtn} ${mode === "width" ? "bg-accent" : ""}`}
                  title="适应宽度"
                  aria-label="适应宽度"
                  aria-pressed={mode === "width"}
                  onClick={() => setMode("width")}
                >
                  <MoveHorizontalIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={`${touchBtn} ${mode === "height" ? "bg-accent" : ""}`}
                  title="适应高度"
                  aria-label="适应高度"
                  aria-pressed={mode === "height"}
                  onClick={() => setMode("height")}
                >
                  <MoveVerticalIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={`${touchBtn} ${mode === "actual" ? "bg-accent" : ""}`}
                  title="1:1 原始大小"
                  aria-label="1:1 原始大小"
                  aria-pressed={mode === "actual"}
                  onClick={() => setMode("actual")}
                >
                  1:1
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={`${touchBtn} ${mode === "both" ? "bg-accent" : ""}`}
                  title="重置视图"
                  aria-label="重置视图"
                  aria-pressed={mode === "both"}
                  onClick={() => setMode("both")}
                >
                  <Undo2Icon />
                </Button>
              </div>
              {/* Run progress, between the fit controls and the actions.
                OCR has no line-level signal, so until the backend announces
                the line total this is a plain busy indicator. */}
              {busy && (
                <div className="order-1 flex w-full min-w-0 items-center gap-3 px-2 sm:order-2 sm:w-auto sm:flex-1">
                  {progress ? (
                    <>
                      <Progress
                        value={(progress.done / progress.total) * 100}
                      />
                      <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                        {progress.done}/{progress.total}
                      </span>
                    </>
                  ) : (
                    <span className="flex items-center gap-2 text-sm text-muted-foreground">
                      <LoaderCircleIcon className="size-4 animate-spin" />
                      正在识别文字…
                    </span>
                  )}
                </div>
              )}
              {/* Bare VT: the idle↔busy button swap (取消 mount + label change)
                cross-fades this group; the image region above stays silent. */}
              <ViewTransition>
                <div className="order-3 flex flex-1 items-center gap-2 sm:flex-none">
                  <Button className="pointer-coarse:h-10"
                    variant="ghost"
                    title="换一张" aria-label="换一张" onClick={() => picker.current?.click()}
                  >
                    <RefreshCwIcon />
                    <span className="hidden sm:inline">换一张</span>
                  </Button>
                  {busy && (
                    <Button
                      variant="ghost" className="pointer-coarse:h-10"
                      title="取消" aria-label="取消" onClick={cancelRun}
                    >
                      <XIcon />
                      <span className="hidden sm:inline">取消</span>
                    </Button>
                  )}
                  <Button className="flex-1 sm:flex-none pointer-coarse:h-10" onClick={run} disabled={busy}>
                    {busy ? "翻译中…" : "识别并翻译"}
                  </Button>
                </div>
              </ViewTransition>
            </div>
          </div>
        </ViewTransition>
      ) : (
        <ViewTransition
          enter="fade-in"
          exit="fade-out"
          update="none"
          default="none"
        >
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
                拍下路牌、菜单或文档，把图中的文字就地换成
                {languageLabel(target)}
              </p>
              <Button className="pointer-coarse:h-10" onClick={() => picker.current?.click()}>
                拍照或选择图片
              </Button>
              <span className="text-sm text-muted-foreground">
                也可以把图片拖到这里
              </span>
            </CardContent>
          </Card>
        </ViewTransition>
      )}
    </div>
  );
}
