import { useEffect, useRef, useState } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { CameraIcon, RefreshCwIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { languageLabel, type Language } from "@/lib/languages";
import type { VariantStatus } from "@/lib/model";

/** OCR reads fine at this longest side; it also bounds the IPC payload. */
const MAX_SIDE = 1600;

/**
 * Re-encodes an image to a bounded-size JPEG and returns it as base64.
 * Drawing through a canvas flattens the EXIF orientation phones bake in,
 * which is what the OCR models need.
 */
async function imageToBase64(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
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
    return btoa(binary);
  } finally {
    URL.revokeObjectURL(url);
  }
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
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // Object URLs live until revoked. forceMount keeps this pane mounted while
  // its tab is hidden, so the cleanup fires when the image is replaced or the
  // app itself tears the pane down — never on a mere tab switch.
  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);
  const take = (file: File | undefined) => {
    if (!file?.type.startsWith("image/")) {
      toast.error("请选择图片文件");
      return;
    }
    setOutput("");
    setImage({ url: URL.createObjectURL(file), name: file.name, file });
  };

  const run = async () => {
    if (!image || busy) return;
    if (!ocr || ocr.state !== "installed") {
      toast.error("识图模型未下载，请先到 设置 → 识图模型 下载");
      return;
    }
    setBusy(true);
    setOutput("");
    try {
      const channel = new Channel<string>();
      channel.onmessage = (piece) => setOutput((prev) => prev + piece);
      await invoke("ocr_translate", {
        image: await imageToBase64(image.file),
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
          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-3 md:grid-cols-2">
            <div className="flex min-h-0 items-center justify-center rounded-lg border bg-muted/30 p-2">
              <img src={image.url} alt={image.name} className="max-h-full object-contain" />
            </div>
            <Textarea
              readOnly
              value={output}
              placeholder={`图中文字的${languageLabel(target)}译文`}
              aria-label="译文"
              className="h-full min-h-40 resize-none text-base leading-relaxed"
            />
          </div>
          <div className="flex justify-end gap-2">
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
