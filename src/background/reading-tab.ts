/**
 * Tracks which tab is being read aloud.
 *
 * Block requests, highlights and player state belong to the tab that started the
 * reading, not to whichever tab is focused. The id is mirrored to session storage
 * because Chrome evicts this service worker while audio keeps playing.
 */

const READING_TAB_KEY = 'tts_reading_tab';

/** undefined = not read from session storage yet since this worker started. */
let readingTabId: number | null | undefined;

async function loadReadingTab(): Promise<number | null> {
  try {
    const stored = (await chrome.storage.session.get(READING_TAB_KEY))?.[READING_TAB_KEY];
    return typeof stored === 'number' ? stored : null;
  } catch {
    return null;
  }
}

/** The tab being read, or null when nothing has claimed playback. */
export async function getReadingTab(): Promise<number | null> {
  if (readingTabId !== undefined) return readingTabId;
  const stored = await loadReadingTab();
  // A tab may have claimed playback while storage was being read.
  readingTabId ??= stored;
  return readingTabId;
}

/**
 * Make `tabId` the tab being read.
 * @returns the tab that was being read before, or null when it did not change.
 */
export async function claimReadingTab(tabId: number): Promise<number | null> {
  const known = readingTabId;
  // Read the old value first: the write below would overwrite it.
  const previous = known !== undefined ? Promise.resolve(known) : loadReadingTab();
  readingTabId = tabId;
  const old = await previous;
  if (old === tabId) return null;
  await chrome.storage.session.set({ [READING_TAB_KEY]: readingTabId }).catch(() => {});
  return old;
}

/** Forget the tab once it is closed. */
export async function releaseReadingTab(tabId: number): Promise<void> {
  if ((await getReadingTab()) !== tabId) return;
  readingTabId = null;
  await chrome.storage.session.remove(READING_TAB_KEY).catch(() => {});
}
