/**
 * Speed control: slider with a live value readout and a reset-to-1× button.
 */

const speedSlider = document.getElementById('speedSlider') as HTMLInputElement | null;
const speedVal = document.getElementById('speedVal') as HTMLSpanElement | null;
const speedReset = document.getElementById('btnSpeedReset') as HTMLButtonElement | null;

/**
 * Initialize speed control.
 */
export function initSpeedControl(initialValue: number | null, onChange: (speed: number) => void): void {
  const initial = initialValue != null && initialValue > 0 ? initialValue : 1.0;
  if (speedSlider) {
    speedSlider.value = String(initial);
  }
  updateDisplay(initial);

  speedSlider?.addEventListener('input', () => {
    const v = parseFloat(speedSlider.value);
    updateDisplay(v);
    onChange(v);
  });

  speedReset?.addEventListener('click', () => {
    if (speedSlider) speedSlider.value = '1';
    updateDisplay(1);
    onChange(1);
  });
}

function updateDisplay(v: number): void {
  if (speedVal) {
    speedVal.textContent = v.toFixed(2).replace(/0$/, '') + '×';
  }
  if (speedReset) speedReset.disabled = Math.abs(v - 1) < 0.01;
}

/**
 * Get current speed value.
 */
export function getSpeed(): number {
  return speedSlider ? parseFloat(speedSlider.value) : 1.0;
}

/**
 * Programmatically update speed slider and label.
 */
export function setSpeed(v: number): void {
  if (speedSlider && !Number.isNaN(v) && v > 0) {
    speedSlider.value = String(v);
    updateDisplay(v);
  }
}
