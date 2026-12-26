import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MSG } from '../../src/shared/constants.ts';
import { GPU_RETRY_COOLDOWN_MS } from '../../src/offscreen/tts/gpu-recovery.ts';

const enqueueChunk = vi.fn();
vi.mock('../../src/offscreen/audio/scheduler.js', () => {
  const names = ['enqueuePause', 'resetScheduler', 'pauseScheduler', 'resumeScheduler', 'skipToChunk', 'getNextPlayIndex',
    'setTimingCallback', 'setWordTimingCallback', 'setPlaybackCompleteCallback', 'setQueueDrained', 'setPlaybackRate'];
  return {
    ...Object.fromEntries(names.map((n) => [n, vi.fn()])),
    enqueueChunk: (...a) => enqueueChunk(...a),
    createAudioBuffer: () => ({}),
    resumeAudioContext: async () => {}
  };
});
vi.mock('../../src/offscreen/tts/index.js', () => ({ loadModel: vi.fn(), generateAudio: vi.fn() }));
vi.mock('../../src/offscreen/tts/kokoro.js', () => ({ hasGPUAdapter: async () => true, resetGPUProbe: vi.fn() }));

/** Fake TTS worker: each instance keeps its device until a test crashes its GPU. */
const workers = [];
class FakeWorker {
  constructor() {
    this.device = null;
    this.crashNext = false;
    this.hang = false;
    this.terminated = false;
    this.infers = [];
    workers.push(this);
  }
  postMessage({ id, type, useGPU, text }) {
    if (type === 'load') {
      this.device ??= useGPU ? 'webgpu' : 'wasm';
      queueMicrotask(() => this.reply({ id, type: 'loaded', device: this.device }));
    } else if (type === 'infer') {
      this.infers.push(text);
      if (this.crashNext) this.device = 'wasm';
      if (this.hang) return;
      queueMicrotask(() => this.reply({ id, type: 'result', device: this.device, audio: new Float32Array(10), sampleRate: 24000, playbackRate: 1 }));
    }
  }
  reply(data) { if (!this.terminated) this.onmessage({ data }); }
  terminate() { this.terminated = true; }
}

describe('GPU recovery in the offscreen engine', () => {
  let send;
  const flush = () => vi.advanceTimersByTimeAsync(50);
  const notices = () => chrome.runtime.sendMessage.mock.calls
    .filter(([m]) => m.target === 'content' && m.type === MSG.STATUS_ENGINE_FALLBACK).length;
  const seek = async (epoch, text) => {
    send({ target: 'offscreen', type: MSG.STREAM_SEEK, blockIndex: 0, epoch });
    send({ target: 'offscreen', type: MSG.TTS_BUFFER, block: { index: 0, text, epoch } });
    await flush();
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    workers.length = 0;
    enqueueChunk.mockClear();
    vi.stubGlobal('Worker', FakeWorker);
    chrome.runtime.sendMessage.mockReset();
    chrome.runtime.sendMessage.mockImplementation(async (m) =>
      m.type === MSG.GET_SETTINGS
        ? { settings: { defaultModel: 'kokoro', defaultVoice: 'af_heart', defaultSpeed: 1, executionProvider: 'webgpu' } }
        : undefined);
    vi.resetModules();
    await import('../../src/offscreen/index.ts');
    send = chrome.runtime.onMessage.addListener.mock.calls.at(-1)[0];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('announces a crash once and returns to the GPU on a later click', async () => {
    await seek(1, 'First sentence here.');
    expect(workers[0].device).toBe('webgpu');
    expect(notices()).toBe(0);

    workers[0].crashNext = true;
    await seek(2, 'Second sentence here.');
    await seek(3, 'Third sentence here.');
    expect(notices()).toBe(1);
    expect(workers).toHaveLength(1); // still cooling down

    await vi.advanceTimersByTimeAsync(GPU_RETRY_COOLDOWN_MS);
    enqueueChunk.mockClear();
    await seek(4, 'Fourth sentence here.');
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    expect(workers[1]).toMatchObject({ device: 'webgpu', terminated: false, infers: ['Fourth sentence here.'] });
    expect(enqueueChunk).toHaveBeenCalledTimes(1);
  });

  it('keeps the new worker when a sentence was still being made on the old one', async () => {
    await seek(1, 'First sentence here.');
    workers[0].crashNext = true;
    await seek(2, 'Second sentence here.');
    workers[0].hang = true;
    await seek(3, 'Third sentence here.');
    await vi.advanceTimersByTimeAsync(GPU_RETRY_COOLDOWN_MS);
    enqueueChunk.mockClear();
    await seek(4, 'Fourth sentence here.');
    expect(workers).toHaveLength(2);
    expect(workers[1].terminated).toBe(false);
    expect(enqueueChunk).toHaveBeenCalledTimes(1);
  });

  it('uses a short first piece after a seek only', async () => {
    const long = 'Starting with a Parking Lot is the absolute best way to learn Low-Level Design because it maps directly to real objects.';
    await seek(1, long);
    send({ target: 'offscreen', type: MSG.TTS_BUFFER, block: { index: 1, text: long, epoch: 1 } });
    await flush();
    const [head, tail, next] = workers[0].infers;
    expect(head.length).toBeLessThanOrEqual(60);
    expect(`${head} ${tail}`).toBe(long);
    expect(next).toBe(long);
  });
});
