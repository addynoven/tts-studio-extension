import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock modules BEFORE any imports
vi.mock('../../src/background/offscreen-manager.js', () => ({
  ensureOffscreen: vi.fn(async () => {}),
  closeOffscreen: vi.fn(async () => {}),
  setOffscreenReady: vi.fn(),
  sendToOffscreen: vi.fn((msg) => { chrome.runtime.sendMessage({ ...msg, _forwarded: true }); })
}));

vi.mock('../../src/background/context-menus.js', () => ({
  initContextMenus: vi.fn()
}));

vi.mock('../../src/background/commands.js', () => ({
  initCommands: vi.fn()
}));

vi.mock('../../src/background/state-manager.js', () => ({
  initStateSync: vi.fn()
}));

import { ensureOffscreen } from '../../src/background/offscreen-manager.js';
import { MSG } from '../../src/shared/constants.js';

describe('background message router', () => {
  let messageHandler = null;

  beforeEach(async () => {
    vi.clearAllMocks();
    // Clear module cache so we get a fresh import each time
    vi.resetModules();
    // Fresh import — module registers its listener on load
    await import('../../src/background/index.js');
    // Extract the handler from the last addListener call
    const calls = chrome.runtime.onMessage.addListener.mock.calls;
    messageHandler = calls[calls.length - 1]?.[0];
  });

  it('has a registered message handler', () => {
    expect(typeof messageHandler).toBe('function');
  });

  it('responds to ENSURE_OFFSCREEN with ok:true', async () => {
    const sendResponse = vi.fn();
    const result = messageHandler({ type: MSG.ENSURE_OFFSCREEN }, {}, sendResponse);
    expect(result).toBe(true); // async response
    expect(ensureOffscreen).toHaveBeenCalled();
    // Wait for promise resolution
    await new Promise(r => setTimeout(r, 10));
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
  });

  it('forwards offscreen-target messages with _forwarded flag', async () => {
    const msg = { target: 'offscreen', type: MSG.TTS_GENERATE, text: 'hello' };
    messageHandler(msg, {}, vi.fn());
    await new Promise(r => setTimeout(r, 10));
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'offscreen', type: MSG.TTS_GENERATE, _forwarded: true })
    );
  });

  it('forwards popup-target messages with _forwarded flag', () => {
    const msg = { target: 'popup', type: MSG.STATUS_DONE };
    messageHandler(msg, {}, vi.fn());
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'popup', type: MSG.STATUS_DONE, _forwarded: true })
    );
  });

  it('does NOT re-forward messages with _forwarded=true', () => {
    chrome.runtime.sendMessage.mockClear();
    const msg = { target: 'popup', type: MSG.STATUS_DONE, _forwarded: true };
    const result = messageHandler(msg, {}, vi.fn());
    expect(result).toBe(false);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('does NOT re-forward offscreen messages with _forwarded=true', () => {
    chrome.runtime.sendMessage.mockClear();
    const msg = { target: 'offscreen', type: MSG.TTS_STOP, _forwarded: true };
    const result = messageHandler(msg, {}, vi.fn());
    expect(result).toBe(false);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('handles ARTICLE_EXTRACTED without forwarding', () => {
    const msg = { type: MSG.ARTICLE_EXTRACTED, article: { title: 'Test' } };
    const result = messageHandler(msg, {}, vi.fn());
    expect(result).toBe(false);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MSG.ARTICLE_EXTRACTED })
    );
  });

  it('routes TTS_SKIP_FORWARD to both offscreen and content tabs', async () => {
    const msg = { type: MSG.TTS_SKIP_FORWARD };
    messageHandler(msg, {}, vi.fn());
    await new Promise(r => setTimeout(r, 10));
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'offscreen', type: MSG.TTS_SKIP_FORWARD })
    );
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: MSG.TTS_SKIP_FORWARD, _forwarded: true })
    );
  });

  it('routes STREAM_SEEK with epoch to offscreen', async () => {
    const msg = { type: MSG.STREAM_SEEK, blockIndex: 5, epoch: 42 };
    messageHandler(msg, {}, vi.fn());
    await new Promise(r => setTimeout(r, 10));
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'offscreen', type: MSG.STREAM_SEEK, blockIndex: 5, epoch: 42 })
    );
  });

  describe('reading tab', () => {
    const wait = () => new Promise(r => setTimeout(r, 10));
    const sentTo = (tabId, type) =>
      chrome.tabs.sendMessage.mock.calls.filter(([id, m]) => id === tabId && m.type === type).length;

    beforeEach(async () => {
      await chrome.storage.session.remove('tts_reading_tab');
    });

    it('asks the tab being read for the next block, not the active tab', async () => {
      messageHandler({ type: MSG.STREAM_SEEK, blockIndex: 0, epoch: 7 }, { tab: { id: 42 } }, vi.fn());
      messageHandler({ type: MSG.STATUS_NEED_BLOCK, nextBlockIndex: 1, epoch: 7 }, {}, vi.fn());
      messageHandler({ target: 'content', type: MSG.HIGHLIGHT_BLOCK, blockIndex: 0, epoch: 7 }, {}, vi.fn());
      await wait();
      expect(sentTo(42, MSG.REQUEST_BLOCK)).toBe(1);
      expect(sentTo(42, MSG.HIGHLIGHT_BLOCK)).toBe(1);
      expect(sentTo(1, MSG.REQUEST_BLOCK)).toBe(0);
    });

    it('remembers the tab after the service worker restarts', async () => {
      messageHandler({ type: MSG.STREAM_SEEK, blockIndex: 0, epoch: 7 }, { tab: { id: 42 } }, vi.fn());
      await wait();
      vi.resetModules();
      await import('../../src/background/index.js');
      const restarted = chrome.runtime.onMessage.addListener.mock.calls.at(-1)[0];
      restarted({ type: MSG.STATUS_NEED_BLOCK, nextBlockIndex: 1, epoch: 7 }, {}, vi.fn());
      await wait();
      expect(sentTo(42, MSG.REQUEST_BLOCK)).toBe(1);
    });

    it('ends reading in the old tab when another tab starts', async () => {
      messageHandler({ type: MSG.STREAM_SEEK, blockIndex: 0, epoch: 7 }, { tab: { id: 42 } }, vi.fn());
      messageHandler({ type: MSG.STREAM_SEEK, blockIndex: 0, epoch: 8 }, { tab: { id: 43 } }, vi.fn());
      await wait();
      expect(sentTo(42, MSG.STATUS_DONE)).toBe(1);
      expect(sentTo(43, MSG.STATUS_DONE)).toBe(0);
    });
  });

  it('routes STATUS_NEED_BLOCK with epoch to content tabs', async () => {
    const msg = { type: MSG.STATUS_NEED_BLOCK, nextBlockIndex: 6, epoch: 42 };
    messageHandler(msg, {}, vi.fn());
    await new Promise(r => setTimeout(r, 10));
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: MSG.REQUEST_BLOCK, blockIndex: 6, epoch: 42, _forwarded: true })
    );
  });
});
