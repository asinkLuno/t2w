import { useEffect, useRef, useState } from "react";
import { CameraIcon, RefreshCwIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { languageLabel, type Language } from "@/lib/languages";

export function PhotoPane({ target }: { target: Language }) {
  const [image, setImage] = useState<{ url: string; name: string } | null>(null);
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
    setImage({ url: URL.createObjectURL(file), name: file.name });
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
              placeholder={`图中文字的${languageLabel(target)}译文`}
              aria-label="译文"
              className="h-full min-h-40 resize-none text-base leading-relaxed"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => picker.current?.click()}>
              <RefreshCwIcon /> 换一张
            </Button>
            <Button onClick={() => toast.info("识图翻译功能还在开发中")}>识别并翻译</Button>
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
