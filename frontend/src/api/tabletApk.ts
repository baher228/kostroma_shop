const DOWNLOAD_ORIGIN = 'https://affera.co.uk';
const TABLET_APK_PATH = /^\/downloads\/analitika-tablet-[a-zA-Z0-9_.-]+\.apk$/;

export const fetchLatestTabletApkUrl = async (): Promise<string> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const response = await fetch(`${DOWNLOAD_ORIGIN}/downloads/analitika-latest.json?t=${Date.now()}`, {
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Tablet APK manifest unavailable');

    const manifest = (await response.json()) as { url?: unknown } | null;
    const path = manifest?.url;
    if (typeof path !== 'string' || !TABLET_APK_PATH.test(path)) {
      throw new Error('Invalid tablet APK path');
    }
    return DOWNLOAD_ORIGIN + path;
  } finally {
    clearTimeout(timeout);
  }
};
