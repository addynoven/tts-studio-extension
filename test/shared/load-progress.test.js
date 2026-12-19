import { describe, it, expect } from 'vitest';
import { formatDownloadStatus, formatEta } from '../../src/shared/load-progress.ts';

describe('load-progress formatting', () => {
  it('formats the remaining time', () => {
    expect(formatEta(null)).toBe('');
    expect(formatEta(0.2)).toBe('~1s left');
    expect(formatEta(45)).toBe('~45s left');
    expect(formatEta(150)).toBe('~3 min left');
  });

  it('formats the download status line', () => {
    const MB = 1024 * 1024;
    expect(formatDownloadStatus({ percent: 38, loadedBytes: 124 * MB, totalBytes: 326 * MB, etaSec: 130 }))
      .toBe('Downloading voice model (first time only) 124 / 326 MB, 38% · ~2 min left');
    expect(formatDownloadStatus({ percent: 5, loadedBytes: 16 * MB, totalBytes: 326 * MB }))
      .toBe('Downloading voice model (first time only) 16 / 326 MB, 5%');
  });
});
