/**
 * WebGPU adapter probe cache.
 *
 * Offscreen documents only receive the chrome.runtime API (“The runtime API is the
 * only extensions API supported by offscreen documents”), so they cannot read or
 * write chrome.storage. The service worker owns this cache instead and decides
 * whether to ask the offscreen document to use WebGPU at all.
 */

const GPU_PROBE_KEY = 'kokoro_gpu_probe';
const GPU_PROBE_TTL_MS = 60 * 60 * 1000; // re-check GPU availability hourly

interface GPUProbeEntry {
  ok: boolean;
  ts: number;
}

/**
 * Read the cached adapter probe result.
 * @returns true/false for a fresh entry, or null when missing, stale, or unreadable.
 */
export async function getCachedGPUProbe(): Promise<boolean | null> {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
    const res = await chrome.storage.local.get(GPU_PROBE_KEY);
    const entry = res?.[GPU_PROBE_KEY] as GPUProbeEntry | undefined;
    if (!entry || typeof entry.ok !== 'boolean' || typeof entry.ts !== 'number') return null;
    if (Date.now() - entry.ts > GPU_PROBE_TTL_MS) return null;
    return entry.ok;
  } catch {
    return null;
  }
}

/**
 * Persist an adapter probe result so later sessions skip requestAdapter().
 * @param ok Whether a usable adapter was found.
 */
export async function setCachedGPUProbe(ok: boolean): Promise<void> {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    await chrome.storage.local.set({ [GPU_PROBE_KEY]: { ok, ts: Date.now() } });
  } catch {
    // Storage unavailable — callers fall back to probing.
  }
}

/**
 * Drop the cached probe so the next engine load re-detects the hardware.
 * Called when the user switches the execution provider back to WebGPU.
 */
export async function clearCachedGPUProbe(): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.remove(GPU_PROBE_KEY);
    }
  } catch {
    // Ignore
  }
}
