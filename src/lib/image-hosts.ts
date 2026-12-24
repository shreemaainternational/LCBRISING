/**
 * Hosts the Next.js image optimiser may fetch from. Kept to hosts we use:
 * a wildcard turns /_next/image into an open proxy that decodes any file on
 * the internet. Images from other hosts still render, just unoptimised.
 */
export const OPTIMIZED_IMAGE_HOSTS = [
  'mvtqqlfzawyhntnsavbx.supabase.co',
  'images.unsplash.com',
  'res.cloudinary.com',
];

export function canOptimizeImage(src: string): boolean {
  if (src.startsWith('/') && !src.startsWith('//')) return true;
  try {
    const url = new URL(src);
    return url.protocol === 'https:' && !url.port && OPTIMIZED_IMAGE_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}
