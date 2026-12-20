// Turns raw press/release events (from mouse, touch, keyboard or MIDI) into pedal gestures.
//
// Single-button pedal ("pedal"):
//   tap          → onTap        (fires on press, so Record/Play timing is immediate)
//   double tap   → onDoubleTap  (Stop)
//   hold         → onHold       (Undo / Redo)   after holdMs
//   double+hold  → onDoubleHold (Clear)         after clearMs
//
// Because taps fire on press, a double tap or hold first triggers the tap action;
// the app reverts that first tap before stopping/undoing (like a hardware pedal).

export class PedalGesture {
  constructor({ onTap, onDoubleTap, onHold, onDoubleHold, onProgress, doubleMs = 350, holdMs = 1500, clearMs = 2000 }) {
    Object.assign(this, { onTap, onDoubleTap, onHold, onDoubleHold, onProgress, doubleMs, holdMs, clearMs });
    this.isDown = false;
    this.lastDown = -Infinity;
    this.lastWasShort = false;
    this.timer = null;
    this.raf = null;
  }

  down() {
    if (this.isDown) return;
    this.isDown = true;
    const t = performance.now();
    const isDouble = this.lastWasShort && t - this.lastDown < this.doubleMs;
    this.lastDown = t;
    this.downAt = t;
    this.wasDouble = isDouble;
    if (isDouble) {
      this.onDoubleTap?.();
      this._armHold('clear', this.clearMs, this.onDoubleHold);
    } else {
      this.onTap?.();
      this._armHold('undo', this.holdMs, this.onHold);
    }
  }

  up() {
    if (!this.isDown) return;
    this.isDown = false;
    // A double-tap's second press never starts another double-tap.
    this.lastWasShort = !this.wasDouble && !this.held && performance.now() - this.downAt < this.doubleMs;
    this._disarm();
  }

  _armHold(kind, ms, fn) {
    this.held = false;
    const start = performance.now();
    const frame = () => {
      const p = Math.min(1, (performance.now() - start) / ms);
      this.onProgress?.(kind, p);
      if (p < 1) this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
    this.timer = setTimeout(() => {
      this.held = true;
      this.timer = null;
      fn?.();
    }, ms);
  }

  _disarm() {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.raf);
    this.timer = null;
    this.onProgress?.(null, 0);
  }
}

/** A button that only fires after being held (used for Clear, to avoid accidents). */
export class HoldGesture {
  constructor({ ms = 1000, onFire, onProgress }) {
    Object.assign(this, { ms, onFire, onProgress });
    this.timer = null;
    this.raf = null;
  }
  down() {
    if (this.timer) return;
    const start = performance.now();
    const frame = () => {
      const p = Math.min(1, (performance.now() - start) / this.ms);
      this.onProgress?.(p);
      if (p < 1) this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onProgress?.(0);
      this.onFire?.();
    }, this.ms);
  }
  up() {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.raf);
    this.timer = null;
    this.onProgress?.(0);
  }
}

/** Wire an element's pointer events to a gesture's down/up. */
export function bindPointer(el, gesture) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture?.(e.pointerId);
    gesture.down();
  });
  const up = () => gesture.up();
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
