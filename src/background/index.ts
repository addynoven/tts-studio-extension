/**
 * Background Service Worker — Entry Point
 * Wires together all background modules.
 * Central router forwarding messages between popup ↔ offscreen ↔ content scripts.
 */

import { MSG, defaultVoiceForModel, resolveVoiceForModel } from '../shared/constants.js';
import { ensureOffscreen, setOffscreenReady, sendToOffscreen } from './offscreen-manager.js';
import { initContextMenus } from './context-menus.js';
import { initCommands } from './commands.js';
import { initStateSync } from './state-manager.js';
import { speakNative, stopNative, pauseNative, isNativeSpeaking, skipForwardNative, skipBackwardNative } from './native-tts.js';
import { claimReadingTab, getReadingTab, releaseReadingTab } from './reading-tab.js';
import { log } from '../shared/logger.js';
import { setModuleStatus, recordError } from '../shared/state-tracker.js';
import { getSettings, onSettingsChanged, updateSettings } from '../shared/storage.js';
import { clearCachedGPUProbe, getCachedGPUProbe, setCachedGPUProbe } from '../shared/gpu.js';

interface ArticleData {
  title?: string;
  text?: string;
}

// ── Initialize modules ─────────────────────────────────────────────────────

initContextMenus();
initCommands();
initStateSync();

// Auto-inject content scripts into existing tabs upon reload or install
chrome.runtime.onInstalled.addListener(async (details) => {
  log('bg', 'log', 'Extension installed or reloaded:', details.reason);
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (tab.id) {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        }).catch(() => {
          // Tab may not allow scripting (e.g. restricted or discarded)
        });
      }
    }
  } catch (err) {
    log('bg', 'warn', 'Failed to auto-inject content scripts on install:', (err as Error).message);
  }

  // Pre-warm offscreen neural engine in background after a brief delay
  setTimeout(() => {
    void prewarmEngine();
  }, 1000);
});

// Pre-warm on browser startup if enabled
chrome.runtime.onStartup?.addListener(() => {
  setTimeout(() => {
    void prewarmEngine();
  }, 1000);
});

/**
 * Pre-load the neural engine in the offscreen document.
 * The background owns the WebGPU decision: it is the only context that can read
 * the persisted adapter probe, and offscreen documents must not call
 * requestAdapter() when the hardware is already known to be unusable.
 */
async function prewarmEngine(): Promise<void> {
  const settings = await getSettings();
  if (settings.defaultModel === 'native') return;
  const cached = await getCachedGPUProbe();
  const useGPU = settings.executionProvider === 'webgpu' && cached !== false;
  sendToOffscreen({ target: 'offscreen', type: MSG.TTS_PREWARM, model: 'kokoro', useGPU });
}

// ── Helpers: forward to content scripts ────────────────────────────────────

function sendToTab(tabId: number, message: Record<string, unknown>): void {
  chrome.tabs.sendMessage(tabId, { ...message, _forwarded: true }).catch(() => {});
}

async function getActiveTabId(): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

/** Forward to the tab being read, or to the active tab when nothing is being read. */
export async function forwardToContent(message: Record<string, unknown>): Promise<void> {
  const tabId = (await getReadingTab()) ?? (await getActiveTabId());
  if (tabId) sendToTab(tabId, message);
}

/** Hand playback to a tab, and tell the tab that was being read before that it is over. */
async function startReadingTab(tabId: number | undefined): Promise<void> {
  if (!tabId) return;
  const previous = await claimReadingTab(tabId);
  if (previous) sendToTab(previous, { type: MSG.STATUS_DONE });
}

chrome.tabs.onRemoved?.addListener((tabId) => {
  void releaseReadingTab(tabId);
});

// ── Message router ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message._forwarded) return false;

  setModuleStatus('bg', 'active');
  log('bg', 'log', 'Received:', message.type || '(no type)', '| target:', message.target || '(no target)');

  // ── A page or the popup starts reading → remember which tab it is ──
  if (sender?.tab?.id) {
    if (message.type === MSG.STREAM_SEEK || message.type === MSG.TTS_GENERATE || message.type === MSG.ARTICLE_EXTRACTED) {
      void startReadingTab(sender.tab.id);
    }
  } else if (message.type === MSG.TTS_GENERATE) {
    void getActiveTabId().then(startReadingTab);
  }

  // ── Offscreen announces it's ready ──
  if (message.type === MSG.OFFSCREEN_READY) {
    log('bg', 'log', 'Offscreen ready');
    setOffscreenReady(true);
    return false;
  }

  // ── Popup asks us to create offscreen doc ──
  if (message.type === MSG.ENSURE_OFFSCREEN) {
    ensureOffscreen()
      .then(() => {
        log('bg', 'log', 'Offscreen document ensured');
        setModuleStatus('offscreen', 'active');
        sendResponse({ ok: true });
      })
      .catch((e: Error) => {
        log('bg', 'error', 'ensureOffscreen failed:', e.message);
        recordError('bg', e.message);
        setModuleStatus('offscreen', 'error');
        sendResponse({ ok: false, error: e.message });
      });
    return true;
  }

  // ── Offscreen asks for live settings (it cannot read chrome.storage) ──
  if (message.type === MSG.GET_SETTINGS) {
    getSettings()
      .then((settings) => sendResponse({ settings }))
      .catch(() => sendResponse({ settings: null }));
    return true;
  }

  // ── Offscreen reports no usable GPU adapter → persist it and drop to WASM ──
  if (message.type === MSG.GPU_UNAVAILABLE) {
    log('bg', 'warn', 'No WebGPU adapter available — switching the engine to WASM');
    void setCachedGPUProbe(false)
      .then(() => updateSettings({ executionProvider: 'wasm' }))
      .catch((e: Error) => log('bg', 'error', 'Failed to switch the engine to WASM:', e.message));
    return false;
  }

  // ── Streaming: BLOCK_READY from content → forward to offscreen as TTS_BUFFER ──
  if (message.type === MSG.BLOCK_READY) {
    log('bg', 'log', 'Streaming block', message.block?.index, '| last:', message.block?.isLastBlock);
    sendToOffscreen({
      target: 'offscreen',
      type: MSG.TTS_BUFFER,
      block: message.block
    });
    return false;
  }

  // ── Streaming: STATUS_NEED_BLOCK from offscreen → forward to content as REQUEST_BLOCK ──
  if (message.type === MSG.STATUS_NEED_BLOCK) {
    log('bg', 'log', 'Offscreen needs block', message.nextBlockIndex, 'epoch:', message.epoch);
    void forwardToContent({
      type: MSG.REQUEST_BLOCK,
      blockIndex: message.nextBlockIndex,
      epoch: message.epoch
    });
    return false;
  }

  // ── Streaming: STREAM_START from popup/commands → forward to content ──
  if (message.type === MSG.STREAM_START) {
    log('bg', 'log', 'STREAM_START received, forwarding to the active tab');
    void getActiveTabId().then((tabId) => {
      if (tabId) sendToTab(tabId, message);
    });
    return false;
  }

  // ── Streaming: STREAM_SEEK from content → forward to offscreen ──
  if (message.type === MSG.STREAM_SEEK) {
    log('bg', 'log', 'STREAM_SEEK received, forwarding to offscreen, epoch:', message.epoch);
    sendToOffscreen({
      target: 'offscreen',
      type: MSG.STREAM_SEEK,
      blockIndex: message.blockIndex,
      epoch: message.epoch
    });
    return false;
  }

  // ── Streaming: STREAM_END from content → forward to offscreen ──
  if (message.type === MSG.STREAM_END) {
    log('bg', 'log', 'STREAM_END received, forwarding to offscreen');
    sendToOffscreen({ target: 'offscreen', type: MSG.STREAM_END });
    return false;
  }

  // ── TTS Generation Routing ──
  if (message.type === MSG.TTS_GENERATE) {
    if (message.model === 'native') {
      log('bg', 'log', 'Native TTS generate requested');
      stopNative();
      speakNative(String(message.text || ''), {
        voice: typeof message.voice === 'string' && message.voice !== 'default' ? message.voice : undefined,
        speed: Number(message.speed ?? 1.0),
        onStart: () => {
          chrome.runtime.sendMessage({ target: 'popup', type: MSG.STATUS_PLAYING, _forwarded: true }).catch(() => {});
          void forwardToContent({ type: MSG.STATUS_PLAYING });
        },
        onWord: (charIndex, charLength) => {
          void forwardToContent({ type: MSG.HIGHLIGHT_WORD, charIndex, charLength });
        },
        onEnd: () => {
          chrome.runtime.sendMessage({ target: 'popup', type: MSG.STATUS_DONE, _forwarded: true }).catch(() => {});
          void forwardToContent({ type: MSG.STATUS_DONE });
        },
        onError: (err) => {
          log('bg', 'error', 'Native TTS speech error:', err);
          chrome.runtime.sendMessage({ target: 'popup', type: MSG.STATUS_ERROR, error: err, _forwarded: true }).catch(() => {});
        }
      });
      return false;
    } else {
      log('bg', 'log', 'Kokoro neural TTS generate requested, routing to offscreen');
      stopNative();
      void forwardToContent({ type: MSG.STATUS_PLAYING });
      sendToOffscreen({
        target: 'offscreen',
        type: MSG.TTS_GENERATE,
        text: message.text,
        model: 'kokoro',
        voice: resolveVoiceForModel('kokoro', typeof message.voice === 'string' ? message.voice : undefined),
        speed: Number(message.speed ?? 1.0),
        useGPU: message.useGPU !== false
      });
      return false;
    }
  }

  if (message.type === MSG.TTS_STOP) {
    stopNative();
    sendToOffscreen({ target: 'offscreen', type: MSG.TTS_STOP });
    void forwardToContent({ type: MSG.TTS_STOP });
    chrome.runtime.sendMessage({ target: 'popup', type: MSG.STATUS_DONE, _forwarded: true }).catch(() => {});
    return false;
  }

  if (message.type === MSG.TTS_SPEED_CHANGE) {
    sendToOffscreen({ target: 'offscreen', type: MSG.TTS_SPEED_CHANGE, speed: message.speed });
    return false;
  }

  if (message.type === MSG.TTS_TOGGLE_PLAYBACK) {
    if (isNativeSpeaking()) {
      pauseNative();
      return false;
    }
    sendToOffscreen({ target: 'offscreen', type: MSG.TTS_TOGGLE_PLAYBACK });
    return false;
  }

  if (message.type === MSG.TTS_SKIP_FORWARD) {
    if (isNativeSpeaking()) {
      skipForwardNative();
      return false;
    }
    sendToOffscreen({ target: 'offscreen', type: MSG.TTS_SKIP_FORWARD });
    void forwardToContent({ type: MSG.TTS_SKIP_FORWARD });
    return false;
  }

  if (message.type === MSG.TTS_SKIP_BACKWARD) {
    if (isNativeSpeaking()) {
      skipBackwardNative();
      return false;
    }
    sendToOffscreen({ target: 'offscreen', type: MSG.TTS_SKIP_BACKWARD });
    void forwardToContent({ type: MSG.TTS_SKIP_BACKWARD });
    return false;
  }

  // ── Popup/commands → offscreen ──
  if (message.target === 'offscreen') {
    log('bg', 'log', 'Forwarding to offscreen:', message.type);
    ensureOffscreen()
      .then(() => {
        setModuleStatus('offscreen', 'active');
        chrome.runtime.sendMessage({ ...message, _forwarded: true }).catch((e: Error) => {
          log('bg', 'error', 'Failed to forward to offscreen:', e.message);
        });
      })
      .catch((e: Error) => {
        log('bg', 'error', 'ensureOffscreen failed:', e.message);
      });
    return false;
  }

  // ── Offscreen → popup (status updates, errors, progress) ──
  if (message.target === 'popup') {
    log('bg', 'log', 'Forwarding to popup:', message.type);
    chrome.runtime.sendMessage({ ...message, _forwarded: true }).catch(() => {
      // Popup may be closed
    });
    return false;
  }

  // ── Offscreen → content script (highlighting) ──
  if (message.target === 'content') {
    log('bg', 'log', 'Forwarding to content:', message.type);
    void forwardToContent(message);
    return false;
  }

  // ── Content script → background (legacy batch mode) ──
  if (message.type === MSG.ARTICLE_EXTRACTED) {
    console.log('[TTS Studio] BG received ARTICLE_EXTRACTED:', message.article?.title);
    log('bg', 'log', 'Article extracted:', message.article?.title);
    const article = message.article as ArticleData | undefined;
    if (article?.text) {
      getSettings().then((settings) => {
        const model = settings.defaultModel;
        const voice = settings.defaultVoice || defaultVoiceForModel(model);
        const speed = settings.defaultSpeed;
        const useGPU = settings.executionProvider === 'webgpu';
        console.log('[TTS Studio] BG forwarding TTS_GENERATE. model:', model, '| voice:', voice);
        sendToOffscreen({
          target: 'offscreen',
          type: MSG.TTS_GENERATE,
          text: article.text,
          model,
          voice,
          speed: Number(speed),
          useGPU
        });
      });
    }
    return false;
  }
});

// ── Settings relay (offscreen documents cannot observe chrome.storage) ────

onSettingsChanged((settings, changedKeys) => {
  // The user explicitly selected WebGPU again — let the next load re-probe.
  if (changedKeys.includes('settings') && settings.executionProvider === 'webgpu') {
    void clearCachedGPUProbe();
  }
  sendToOffscreen({ target: 'offscreen', type: MSG.SETTINGS_CHANGED, settings });
});

log('bg', 'log', 'Background service worker initialized');
