import { describe, it, expect } from 'vitest';
import { splitForQuickStart, splitTextIntoTTSChunks } from '../../src/shared/sentence-splitter.ts';

const LONG = 'Starting with a Parking Lot is the absolute best way to learn Low-Level Design (LLD) because it maps directly to physical objects you already understand.';
const words = (chunks) => chunks.join(' ').split(/\s+/);

describe('splitForQuickStart', () => {
  it('shortens only the first chunk and keeps every word in order', () => {
    const chunks = splitForQuickStart(LONG);
    expect(chunks[0].length).toBeLessThanOrEqual(60);
    expect(splitTextIntoTTSChunks(LONG)[0].length).toBeGreaterThan(100);
    expect(words(chunks)).toEqual(LONG.split(/\s+/));
  });

  it('leaves short sentences alone', () => {
    const text = "You don't start by writing code. You start with nouns.";
    expect(splitForQuickStart(text)).toEqual(splitTextIntoTTSChunks(text));
    expect(splitForQuickStart('')).toEqual([]);
  });
});
