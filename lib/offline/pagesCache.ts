// Talks to public/sw.js about the staff pages it keeps for offline use.

/** Removes the saved pages from this device (call on sign-out). Never throws. */
export async function clearOfflinePages(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.controller?.postMessage({ type: 'cf-clear' });
    if (typeof caches !== 'undefined') await caches.delete('camperflow-pages-v1');
  } catch { /* nothing saved */ }
}
