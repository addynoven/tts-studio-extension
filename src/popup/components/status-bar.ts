/**
 * Status bar, progress, and waveform components.
 */

const statusDot = document.getElementById('statusDot') as HTMLDivElement;
const statusText = document.getElementById('statusText') as HTMLDivElement;
const progressWrap = document.getElementById('progressWrap') as HTMLDivElement;
const progressFill = document.getElementById('progressFill') as HTMLDivElement;
const waveform = document.getElementById('waveform') as HTMLDivElement;

export type StatusState = 'idle' | 'loading' | 'generating' | 'playing' | 'paused' | 'error' | 'ready';

/**
 * Set the status state and message.
 */
export function setStatus(state: StatusState, text: string): void {
  statusDot.className = 'status-dot ' + state;
  renderStatusText(text);

  const showProgress = state === 'loading' || state === 'generating';
  progressWrap.classList.toggle('visible', showProgress);
  if (showProgress) {
    progressFill.classList.add('indeterminate');
  } else {
    progressFill.classList.remove('indeterminate');
    progressFill.style.width = '0%';
  }

  if (state === 'playing') {
    waveform.classList.add('playing');
  } else {
    waveform.classList.remove('playing');
  }
}

/**
 * Long download messages ("Downloading voice model (first time only) 4 / 88 MB, 5%")
 * are split so the numbers sit in their own right-aligned, steady column
 * instead of wrapping mid-sentence.
 */
const SIZE_RE = /^(.*?)\s*(\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\s*MB),?\s*(\d+%)?\s*$/;

function renderStatusText(text: string): void {
  const m = SIZE_RE.exec(text);
  if (!m) { statusText.textContent = text; return; }
  const main = document.createElement('span');
  main.textContent = m[1].replace(/\s*\(first time only\)/i, '');
  const meta = document.createElement('span');
  meta.className = 'status-meta';
  meta.textContent = [m[2].replace(/\s+/g, ' '), m[3]].filter(Boolean).join(' · ');
  statusText.replaceChildren(main, meta);
  if (/first time only/i.test(m[1])) {
    const note = document.createElement('small');
    note.className = 'status-note';
    note.textContent = 'First time only. After this it starts instantly.';
    statusText.append(note);
  }
}

/**
 * Update progress bar percentage.
 */
export function updateProgress(percent: number): void {
  progressFill.classList.remove('indeterminate');
  progressFill.style.width = percent + '%';
}
