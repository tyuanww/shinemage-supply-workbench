type Axis = 'inline' | 'block';

type RailLayout = {
  readonly axis: Axis;
  readonly pitch: number;
  readonly peek: number;
  readonly limit: number;
};

const pixelsPerMillisecond = 23 / 1000;
const scrollIdleMs = 140;

export function mountProductRail(track: HTMLOListElement, announce: (index: number) => void) {
  return new ProductRailScroll(track, announce);
}

class ProductRailScroll {
  readonly #track: HTMLOListElement;
  readonly #slides: readonly HTMLElement[];
  readonly #announce: (index: number) => void;
  readonly #observer: ResizeObserver;
  readonly #listeners = new AbortController();
  readonly #motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  #layout: RailLayout;
  #start = 0;
  #current = 0;
  #pending: number | undefined;
  #frame: number | undefined;
  #idle: number | undefined;
  #isTouching = false;
  #shouldPlay = false;

  constructor(track: HTMLOListElement, announce: (index: number) => void) {
    this.#track = track;
    this.#slides = Array.from(track.children).filter(slide => slide instanceof HTMLElement);
    this.#announce = announce;
    this.#layout = measureRail(track, this.#slides[0]);
    this.#observer = new ResizeObserver(this.#resize);
    this.#observer.observe(track);
    const first = this.#slides[0];
    if (first !== undefined) this.#observer.observe(first);
    const options = { passive: true, signal: this.#listeners.signal };
    track.addEventListener('scroll', this.#queueSettle, options);
    track.addEventListener('touchstart', this.#touchStart, options);
    track.addEventListener('touchend', this.#touchEnd, options);
    track.addEventListener('touchcancel', this.#touchEnd, options);
    this.#align(0);
  }

  move(direction: -1 | 1) {
    const { pitch } = this.#layout;
    if (pitch === 0 || this.#slides.length < 2) return;
    const from = this.#pending ?? this.#indexFor(this.#nearestSlot(this.#position));
    const to = this.#wrap(from + direction);
    const nextSlot = this.#slotFor(from) + direction;
    if (this.#canLoop && (nextSlot < 0 || nextSlot >= this.#slides.length)) {
      this.#park(direction, this.#position);
    }
    const target = Math.max(0, Math.min(this.#layout.limit, this.#center(this.#slotFor(to))));
    if (Math.abs(target - this.#position) < .5) return;
    this.#pending = to;
    this.#seek(target, this.#motion.matches ? 'instant' : 'smooth');
  }

  reveal(target: HTMLElement) {
    const index = this.#slides.findIndex(slide => slide.contains(target));
    if (index >= 0) {
      this.#pause();
      this.#align(index);
    }
  }

  setPlaying(value: boolean) {
    this.#shouldPlay = value;
    if (value) this.#play();
    else this.#pause();
  }

  dispose() {
    this.#pause();
    window.clearTimeout(this.#idle);
    this.#observer.disconnect();
    this.#listeners.abort();
  }

  #play() {
    const { limit, pitch } = this.#layout;
    if (!this.#shouldPlay || this.#motion.matches || this.#isTouching || this.#pending !== undefined ||
      this.#idle !== undefined || this.#frame !== undefined || limit < 1) return;
    let last: number | undefined;
    let pos = this.#position;
    let direction = 1;
    const tick = (now: number) => {
      if (last !== undefined) {
        pos += direction * pixelsPerMillisecond * Math.min(40, now - last);
        if (this.#canLoop) {
          if (pos >= pitch) pos = this.#park(1, pos);
        } else if (pos >= limit || pos <= 0) {
          pos = Math.max(0, Math.min(limit, pos));
          direction *= -1;
        }
        this.#seek(pos);
        this.#current = this.#indexFor(this.#nearestSlot(pos));
      }
      last = now;
      this.#frame = window.requestAnimationFrame(tick);
    };
    this.#frame = window.requestAnimationFrame(tick);
  }

  #pause() {
    if (this.#frame === undefined) return;
    window.cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
  }

  #queueSettle = () => {
    if (this.#frame !== undefined || this.#isTouching) return;
    window.clearTimeout(this.#idle);
    this.#idle = window.setTimeout(() => {
      this.#idle = undefined;
      this.#settle();
    }, scrollIdleMs);
  };

  #settle() {
    const { pitch, peek, limit } = this.#layout;
    if (this.#frame !== undefined || this.#isTouching || pitch === 0) return;
    const pos = this.#position;
    const index = this.#indexFor(this.#nearestSlot(pos));
    if (this.#current !== index || this.#pending !== undefined) {
      if (this.#canLoop && pos >= pitch) this.#park(Math.floor(pos / pitch), pos);
      else if (this.#canLoop && pos < Math.min(peek, limit - pitch) / 2) this.#park(-1, pos);
      this.#announce(index);
    }
    this.#current = index;
    this.#pending = undefined;
    this.#play();
  }

  #touchStart = () => {
    this.#isTouching = true;
    this.#pending = undefined;
    this.#pause();
  };

  #touchEnd = () => {
    this.#isTouching = false;
    this.#queueSettle();
  };

  #resize = () => {
    this.#pause();
    this.#layout = measureRail(this.#track, this.#slides[0]);
    this.#order(0);
    this.#align(this.#current);
    this.#play();
  };

  #align(index: number) {
    this.#pending = undefined;
    if (this.#slides.length === 0) return;
    if (this.#canLoop) this.#order(index - 1);
    this.#seek(this.#center(this.#slotFor(index)));
    this.#current = index;
  }

  #park(shift: number, pos: number) {
    this.#order(this.#start + shift);
    const parked = pos - shift * this.#layout.pitch;
    this.#seek(parked);
    return parked;
  }

  #order(first: number) {
    this.#start = this.#wrap(first);
    for (const [index, slide] of this.#slides.entries()) slide.style.order = String(this.#slotFor(index));
  }

  get #canLoop() {
    return this.#slides.length > 2 && this.#layout.pitch > 0 && this.#layout.limit > this.#layout.pitch;
  }

  get #position() {
    return this.#layout.axis === 'block' ? this.#track.scrollTop : this.#track.scrollLeft;
  }

  #seek(pos: number, behavior: ScrollBehavior = 'instant') {
    this.#track.scrollTo(this.#layout.axis === 'block' ? { top: pos, behavior } : { left: pos, behavior });
  }

  #wrap(index: number) {
    const length = Math.max(1, this.#slides.length);
    return (index % length + length) % length;
  }

  #indexFor(slot: number) { return this.#wrap(this.#start + slot); }
  #slotFor(index: number) { return this.#wrap(index - this.#start); }
  #center(slot: number) { return slot * this.#layout.pitch - this.#layout.peek; }

  #nearestSlot(pos: number) {
    const { peek, pitch } = this.#layout;
    return Math.max(0, Math.min(this.#slides.length - 1, Math.round((pos + peek) / pitch)));
  }
}

function measureRail(track: HTMLOListElement, slide: HTMLElement | undefined): RailLayout {
  const style = window.getComputedStyle(track);
  const axis = style.flexDirection === 'column' ? 'block' : 'inline';
  const isBlock = axis === 'block';
  const box = slide?.getBoundingClientRect();
  const size = box === undefined ? 0 : box[isBlock ? 'height' : 'width'];
  const gap = Number.parseFloat(isBlock ? style.rowGap : style.columnGap);
  const viewport = isBlock ? track.clientHeight : track.clientWidth;
  const content = isBlock ? track.scrollHeight : track.scrollWidth;
  return { axis, pitch: size > 0 ? size + gap : 0, peek: Math.max(0, (viewport - size) / 2), limit: content - viewport };
}
