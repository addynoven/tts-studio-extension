/**
 * Remembers when the engine dropped from WebGPU to the CPU, so playback can go back
 * to the GPU later instead of staying slow until the extension is reloaded.
 */

/** Wait before trying the GPU again, so full video memory does not cause a crash loop. */
export const GPU_RETRY_COOLDOWN_MS = 2 * 60_000;

export type EngineDevice = 'webgpu' | 'wasm';

export class GPURecovery {
  private device: EngineDevice | null = null;
  private gpuRequested = false;
  private retryAt = 0;

  /** Record what the next load asks for. */
  request(useGPU: boolean): void {
    this.gpuRequested = useGPU;
  }

  /**
   * Record the device the worker actually used.
   * @returns true when the engine has just fallen back from the GPU to the CPU.
   */
  report(device: EngineDevice | undefined, now = Date.now()): boolean {
    if (!device) return false;
    const fellBack = this.gpuRequested && device === 'wasm' && !this.onFallback;
    this.device = device;
    if (fellBack) this.retryAt = now + GPU_RETRY_COOLDOWN_MS;
    else if (device === 'webgpu') this.retryAt = 0;
    return fellBack;
  }

  /** True while the CPU is standing in for a GPU that was asked for. */
  get onFallback(): boolean {
    return this.device === 'wasm' && this.retryAt > 0;
  }

  /** True when the engine is on the CPU and it is time to try the GPU again. */
  shouldRetry(useGPU: boolean, now = Date.now()): boolean {
    return useGPU && this.device === 'wasm' && now >= this.retryAt;
  }

  /** Forget the device: the worker that used it is gone. */
  reset(): void {
    this.device = null;
    this.retryAt = 0;
  }
}
