import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fromPretrained = vi.fn();

vi.mock('kokoro-js', () => ({ KokoroTTS: { from_pretrained: (...a) => fromPretrained(...a) } }));
vi.mock('@huggingface/transformers', () => ({ env: { backends: { onnx: { wasm: {} } } } }));

async function freshModule() {
  vi.resetModules();
  return await import('../../src/offscreen/tts/kokoro.ts');
}

const fakeModel = () => ({ generate_from_ids: async () => ({}), model: async () => ({}) });

describe('kokoro model loading', () => {
  beforeEach(() => {
    fromPretrained.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    delete navigator.gpu;
  });

  it('shares one load between concurrent callers', async () => {
    navigator.gpu = { requestAdapter: async () => ({}) };
    fromPretrained.mockImplementation(async () => fakeModel());
    const { loadKokoro } = await freshModule();
    await Promise.all([loadKokoro(null, true), loadKokoro(null, true), loadKokoro(null, true)]);
    expect(fromPretrained).toHaveBeenCalledTimes(1);
  });

  it('falls back to WASM when requestAdapter() hangs', async () => {
    navigator.gpu = { requestAdapter: () => new Promise(() => {}) };
    fromPretrained.mockImplementation(async () => fakeModel());
    const { loadKokoro, getKokoroDevice } = await freshModule();
    const p = loadKokoro(null, true);
    await vi.advanceTimersByTimeAsync(6_000);
    await p;
    expect(fromPretrained).toHaveBeenCalledTimes(1);
    expect(fromPretrained.mock.calls[0][1]).toMatchObject({ device: 'wasm', dtype: 'q8' });
    expect(getKokoroDevice()).toBe('wasm');
  });

  it('falls back to WASM when the WebGPU load stalls', async () => {
    navigator.gpu = { requestAdapter: async () => ({}) };
    fromPretrained.mockImplementation((_id, opts) =>
      opts.device === 'webgpu' ? new Promise(() => {}) : Promise.resolve(fakeModel())
    );
    const { loadKokoro, getKokoroDevice } = await freshModule();
    const p = loadKokoro(null, true);
    await vi.advanceTimersByTimeAsync(91_000);
    await p;
    expect(fromPretrained).toHaveBeenCalledTimes(2);
    expect(getKokoroDevice()).toBe('wasm');
  });

  it('aggregates real download progress across files and ignores cache hits', async () => {
    navigator.gpu = { requestAdapter: async () => ({}) };
    fromPretrained.mockImplementation(async (_id, opts) => {
      opts.progress_callback({ status: 'ready' });
      opts.progress_callback({ status: 'progress', file: 'a', loaded: 50, total: 100 });
      opts.progress_callback({ status: 'progress', file: 'b', loaded: 100, total: 300 });
      return fakeModel();
    });
    const { loadKokoro } = await freshModule();
    const seen = [];
    await loadKokoro((p) => seen.push(p), true);
    expect(seen).toEqual([
      { percent: 50, loadedBytes: 50, totalBytes: 100 },
      { percent: 38, loadedBytes: 150, totalBytes: 400 }
    ]);
  });
});
