// Photos from a phone camera are often 3–8 MB. Before upload they're redrawn at most 1600px
// on the long side as JPEG (usually 200–500 KB), so they go up fast on mobile data.
// Anything else, or a photo the browser can't decode (HEIC in Chrome), goes up unchanged.
export async function shrinkPhoto(file: File): Promise<File> {
  if (!/^image\/(jpeg|heic|heif)$/.test(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file); // turned upright using the photo's own orientation
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  }
}
