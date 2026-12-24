import { ImagePlus } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

export function ReferenceDropZone({ children, onFiles, className }: { children: ReactNode; onFiles: (files: File[]) => void; className?: string }) {
    const [dragging, setDragging] = useState(false);
    const depth = useRef(0);

    const hasFiles = (event: DragEvent<HTMLElement>) => event.dataTransfer.types.includes("Files");
    const reset = () => {
        depth.current = 0;
        setDragging(false);
    };
    const onDragEnter = (event: DragEvent<HTMLElement>) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setDragging(true);
    };
    const onDragOver = (event: DragEvent<HTMLElement>) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (event: DragEvent<HTMLElement>) => {
        if (!hasFiles(event) && !dragging) return;
        event.preventDefault();
        depth.current -= 1;
        if (depth.current <= 0) reset();
    };
    const onDrop = (event: DragEvent<HTMLElement>) => {
        const files = Array.from(event.dataTransfer.files);
        if (!files.length) return;
        event.preventDefault();
        reset();
        onFiles(files);
    };

    return (
        <div className={cn("relative h-full min-h-0", className)} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
            {children}
            {dragging ? <div className="pointer-events-none absolute inset-0 z-[100] grid place-items-center bg-background/80 p-6 backdrop-blur-[2px]" role="status" aria-live="polite">
                <div className="rounded-2xl border-2 border-dashed border-primary/70 bg-card/95 px-8 py-7 text-center shadow-2xl">
                    <ImagePlus className="mx-auto size-9 animate-pulse text-primary" aria-hidden />
                    <p className="mt-3 text-base font-semibold">松开鼠标添加参考图</p>
                    <p className="mt-1 text-xs text-muted-foreground">支持 PNG、JPG、WEBP 等图片格式</p>
                </div>
            </div> : null}
        </div>
    );
}
