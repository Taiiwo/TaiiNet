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
