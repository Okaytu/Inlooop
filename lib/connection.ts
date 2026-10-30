// Whether the server really answers, not just whether the device says it's online. A phone on a
// weak line often claims to be online while nothing gets through, and a refresh that fails then
// hands the tab to the browser's "no internet" page and the typed message with it (H008). Anything
// that refreshes on its own asks this first. Any answer at all counts, even an error page.
export async function reachable(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    await fetch("/manifest.webmanifest", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
}
