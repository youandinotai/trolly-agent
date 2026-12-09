// Small byte helpers shared by the Locker panel and the studio host.
// They work in the renderer, where Node's Buffer does not exist.

/** UTF-8 safe base64 of raw bytes. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/** The bytes behind a `data:` URL. Returns null when the URL is not data. */
export function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const marker = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || marker < 0) return null;
  const binary = atob(dataUrl.slice(marker + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
