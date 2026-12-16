/**
 * Client-side media helpers for profile avatars and post file attachments.
 * Resizes/compresses avatars cleanly so they stay tiny (~10–40 KB) while keeping
 * general file/image uploads faithful to the original bytes.
 */

export async function compressAvatarFile(
  file: File,
  maxDim = 256,
): Promise<{ bytes: Uint8Array; mimeType: string; name: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  // Fall back to raw bytes in headless/canvas-less environments or tiny files
  if (typeof document === "undefined" || file.size <= 32 * 1024) {
    return {
      bytes: raw,
      mimeType: file.type || "image/png",
      name: file.name || "avatar.png",
    };
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = objectUrl;
      });

      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const width = Math.max(1, Math.round(img.width * scale));
      const height = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return { bytes: raw, mimeType: file.type || "image/png", name: file.name };
      }
      ctx.drawImage(img, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", 0.82),
      );
      if (!blob) {
        return { bytes: raw, mimeType: file.type || "image/png", name: file.name };
      }
      const compressed = new Uint8Array(await blob.arrayBuffer());
      return {
        bytes: compressed,
        mimeType: blob.type || "image/webp",
        name: "avatar.webp",
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return { bytes: raw, mimeType: file.type || "image/png", name: file.name };
  }
}

export function isImageMime(mimeType: string): boolean {
  return mimeType.startsWith("image/");
}

export function isVideoMime(mimeType: string): boolean {
  return mimeType.startsWith("video/");
}

/**
 * Extracts pasted image/file items from a clipboard paste event.
 * Assigns a clean timestamped filename when clipboard screenshots lack a real name.
 */
export function extractPastedFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i]!;
      if (item.kind !== "file") continue;
      const f = item.getAsFile();
      if (!f) continue;
      if (f.name && f.name !== "image.png" && f.name !== "blob") {
        files.push(f);
      } else {
        const ext = (f.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
        files.push(
          new File([f], `pasted-${Date.now()}-${i}.${ext || "png"}`, {
            type: f.type || "image/png",
          }),
        );
      }
    }
  } else if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const f = clipboardData.files[i]!;
      files.push(f);
    }
  }

  return files;
}
