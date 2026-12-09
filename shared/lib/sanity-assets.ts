import { getSanityClient } from './sanity-client.js';
import type { SanityConfig } from '../sites/types.js';

export async function uploadImageToSanity(
  sanityConfig: SanityConfig,
  imageBuffer: Buffer,
  filename: string,
): Promise<{ assetId: string; url: string }> {
  const client = getSanityClient(sanityConfig);
  const asset = await client.assets.upload('image', imageBuffer, {
    filename,
    contentType: 'image/png',
  });
  return {
    assetId: asset._id,
    url: asset.url,
  };
}
