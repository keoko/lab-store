import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const sdkURL = 'https://payments-sdk.live.commerce-payment-services.com/v0/7/PaymentSDK.js?v=0.7.0';
export const sdkSHA256 = 'c63ac912f6b8e89cd97932ba6381a048f8e780c4dd7b444e2c20fd863ed03bd0';
const destination = new URL('.artifacts/PaymentSDK.js', import.meta.url);

export async function sdkSource({ download = false } = {}) {
  let bytes;
  try {
    bytes = await readFile(destination);
  } catch (error) {
    if (error.code !== 'ENOENT' || !download) throw error;
    const response = await fetch(sdkURL, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`SDK download failed: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== sdkSHA256) {
    throw new Error(`SDK bytes changed: expected ${sdkSHA256}, got ${actual}. Re-review before updating the pin.`);
  }
  if (download) {
    await mkdir(new URL('.artifacts/', import.meta.url), { recursive: true });
    await writeFile(destination, bytes);
  }
  return bytes.toString('utf8');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await sdkSource({ download: true });
  console.info(`Verified external SDK ${sdkSHA256}; cached locally, not committed.`);
}
