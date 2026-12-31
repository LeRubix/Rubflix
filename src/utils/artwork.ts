/** Images set by hand for a title. Stored once, resized, in the app's own folder. */
export type ArtKind = 'backdrop' | 'poster' | 'logo';

export interface CustomArt {
  backdrop?: string;
  poster?: string;
  logo?: string;
  /** width / height of the logo */
  logoAspect?: number;
}

const MAX_WIDTH: Record<ArtKind, number> = { backdrop: 1920, poster: 780, logo: 1000 };

/** Reads an image's shape (width / height), or throws if it isn't one. */
export async function imageAspect(src: string): Promise<number> {
  const img = new Image();
  img.src = src;
  try {
    await img.decode();
  } catch {
    throw new Error("That file isn't an image Kudflix can read.");
  }
  return img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
}

/** Crops and resizes an image, saves it as WebP and returns its file URL. */
export async function saveArtwork(kind: ArtKind, image: Blob, crop: { x: number; y: number; width: number; height: number }): Promise<CustomArt> {
  const source = URL.createObjectURL(image);
  try {
    const img = new Image();
    img.src = source;
    await img.decode();
    const vector = image.type.includes('svg');
    const width = vector ? MAX_WIDTH[kind] : Math.min(crop.width, MAX_WIDTH[kind]);
    const height = Math.max(1, Math.round((width * crop.height) / crop.width));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    const webp = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85));
    if (!webp) throw new Error('Could not process that image.');
    const url = await window.electronAPI.artworkSave(new Uint8Array(await webp.arrayBuffer()));
    if (!url) throw new Error('Could not save that image.');
    return kind === 'logo' ? { logo: url, logoAspect: width / height } : { [kind]: url };
  } finally {
    URL.revokeObjectURL(source);
  }
}

/** Downloads an image link once; from then on the saved copy is used. */
export async function downloadArtwork(url: string): Promise<Blob> {
  const got = await window.electronAPI.artworkDownload(url.trim());
  if (!got.ok) throw new Error(got.error);
  return new Blob([got.bytes as BlobPart], { type: got.type });
}
