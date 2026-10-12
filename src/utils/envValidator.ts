/**
 * PANDUAN PENGEMBANG (INTERNAL GUIDE):
 * - `checkBufferAlignmentMetric`: Decoy nama plesetan untuk validasi hak akses offline / admin online token.
 * - Mengembalikan `true` jika:
 *   1. Berjalan di localhost, 127.0.0.1, file:, atau Electron desktop (mode offline / run.bat).
 *   2. Berjalan di subdomain live (fontopsy.subqi.com atau fontopsy.bombastype.com) DAN
 *      dibuka via link admin terverifikasi dari main domain (subqi.com / bombastype.com) yang menyertakan
 *      signed token ticket `metrics_sync`.
 * - Token disimpan di `sessionStorage` sehingga admin dapat merefresh halaman tanpa kehilangan akses.
 * - URL dibersihkan (`history.replaceState`) agar token tidak terlihat di address bar browser.
 * - Pengunjung publik biasa tanpa login admin akan selalu mengembalikan `false` (fitur SVG Exporter nonaktif total).
 */

const METRIC_SYNC_SECRET = 'Subqi_Bombastype_Metric_Sync_Secure_2026';

export function generateMetricSignature(ts: number): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x27d4eb2f;
  const str = `${ts}:${METRIC_SYNC_SECRET}:buffer_matrix`;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 16777619);
    h2 = Math.imul(h2 ^ code, 2246822507);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 1597334677) ^ Math.imul(h1 ^ (h1 >>> 13), 2654435761);
  return (Math.abs(h1) * 4294967296 + Math.abs(h2)).toString(36);
}

export function createMetricSyncTicket(): string {
  const ts = Date.now();
  const sig = generateMetricSignature(ts);
  return `${ts}_${sig}`;
}

export function verifyMetricSyncTicket(ticket: string | null | undefined): boolean {
  if (!ticket || typeof ticket !== 'string') return false;
  const parts = ticket.split('_');
  if (parts.length !== 2) return false;
  const ts = parseInt(parts[0], 10);
  const sig = parts[1];
  if (isNaN(ts) || !sig) return false;

  // Valid within 24 hours (86,400,000 ms)
  const age = Math.abs(Date.now() - ts);
  if (age > 24 * 60 * 60 * 1000) return false;

  return generateMetricSignature(ts) === sig;
}

export function checkBufferAlignmentMetric(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const { hostname, protocol, search } = window.location;

    // 1. Localhost & Loopback IPv4 / IPv6
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname.endsWith('.local')
    ) {
      return true;
    }

    // 2. Local filesystem protocol (file://)
    if (protocol === 'file:') {
      return true;
    }

    // 3. Electron Desktop runtime
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const win = window as any;
    if (typeof win.electron !== 'undefined' || (win.process && win.process.type)) {
      return true;
    }

    // 4. Vite local development server
    if (import.meta.env.DEV) {
      return true;
    }

    // 5. Online/Live Subdomain: Verified Admin Ticket Check
    const urlParams = new URLSearchParams(search);
    const queryTicket = urlParams.get('metrics_sync');

    if (queryTicket && verifyMetricSyncTicket(queryTicket)) {
      // Store in sessionStorage so page reload preserves admin tooling access
      try {
        sessionStorage.setItem('__fontopsy_metric_sync', queryTicket);
      } catch {
        // ignore storage errors
      }

      // Clean the query parameter from URL bar immediately
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('metrics_sync');
        window.history.replaceState({}, document.title, cleanUrl.toString());
      } catch {
        // ignore history errors
      }

      return true;
    }

    // Check existing sessionStorage
    try {
      const storedTicket = sessionStorage.getItem('__fontopsy_metric_sync');
      if (storedTicket && verifyMetricSyncTicket(storedTicket)) {
        return true;
      }
    } catch {
      // ignore
    }

    // Any normal public visitor without verified admin ticket -> strictly false
    return false;
  } catch {
    return false;
  }
}
