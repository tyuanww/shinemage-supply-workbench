export function legacyRasterMime(bytes: Uint8Array): string | null {
  const header = new TextDecoder().decode(bytes.subarray(0, 'GIF89a'.length));
  if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  if (header.startsWith('BM')) return 'image/bmp';
  return null;
}
