// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFollowing, type Following } from '@/webview/views/transcript/Following';

const FRAME_60 = 1000 / 60;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

/**
 * jsdom has no layout, so this models the part of one that the controller reads: the pane's height, its top edge on
 * screen, the content's height, and a scrollTop the browser clamps to the scrollable range. Each frame runs in the
 * order a browser does: pending scroll events, then animation frames, then resize observations.
 */
function layout({ paneHeight = 300, contentHeight = 1000, spring = false } = {}) {
  let now = 0;
  let client = paneHeight;
  let height = contentHeight;
  let paneTop = 50;
  let top = 0;
  let scrolled = false;
  let resized = false;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 1;
  const observers = new Set<ResizeObserverCallback>();

  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(nextFrame, callback);
    return nextFrame++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  // Animation frame times are on the performance.now() clock.
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe() { observers.add(this.callback); }
    unobserve() {}
    disconnect() { observers.delete(this.callback); }
  });

  const pane = document.createElement('div');
  const content = document.createElement('div');
  content.textContent = 'transcript text';
  pane.append(content);
  const outside = document.createElement('p');
  outside.textContent = 'composer text';
  document.body.append(pane, outside);

  const maxTop = () => Math.max(0, height - client);
  const setTop = (value: number) => {
    const clamped = Math.min(Math.max(0, value), maxTop());
    if (clamped !== top) { top = clamped; scrolled = true; }
  };
  Object.defineProperties(pane, {
    clientHeight: { get: () => client },
    scrollHeight: { get: () => Math.max(height, client) },
    scrollTop: { get: () => top, set: setTop },
  });
  Object.defineProperty(content, 'offsetHeight', { get: () => height });
  pane.getBoundingClientRect = () => new DOMRect(0, paneTop, 400, client);

  const changes: boolean[] = [];
  const controller: Following = createFollowing(pane, content, { spring, onChange: (value) => changes.push(value) });

  const page = {
    pane,
    controller,
    /** Each value `onChange` reported, in order. */
    changes,
    get top() { return top; },
    get maxTop() { return maxTop(); },
    /** Lines the user can still scroll down to. */
    get gap() { return maxTop() - top; },
    /** One rendering update, `ms` after the last one. */
    frame(ms = FRAME_60, { scrollBeforeAnimation }: { scrollBeforeAnimation?: number } = {}) {
      now += ms;
      if (scrolled) { scrolled = false; pane.dispatchEvent(new Event('scroll')); }
      // A user scroll the browser applied after this frame's scroll events; it reports it in the next frame.
      if (scrollBeforeAnimation !== undefined) { setTop(scrollBeforeAnimation); }
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) { callback(now); }
      if (resized) {
        resized = false;
        for (const callback of [...observers]) { callback([], {} as ResizeObserver); }
      }
    },
    frames(count: number, ms = FRAME_60) {
      for (let index = 0; index < count; index++) { page.frame(ms); }
    },
    /** The user scrolls with any device: the browser moves scrollTop, then reports it in the next frame. */
    scrollTo(value: number) {
      setTop(value);
      page.frame();
    },
    /** New content below: a streamed message, a tool call, a row. */
    grow(by: number) {
      height += by;
      resized = true;
    },
    /** The pane's height changes by `by`; `topMovesBy` says how much of that is at its top edge. */
    resizePane(by: number, { topMovesBy = 0 } = {}) {
      client += by;
      paneTop += topMovesBy;
      resized = true;
      // A taller pane clamps scrollTop to the smaller scrollable range, and the browser reports it as a scroll.
      setTop(top);
    },
    pointerDown() { pane.dispatchEvent(new Event('pointerdown', { bubbles: true })); },
    pointerUp() { document.dispatchEvent(new Event('pointerup', { bubbles: true })); },
    /** Selects text without the browser's `selectionchange` yet, which arrives as a later task. */
    select(node: Node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    },
    selectionChanged() { document.dispatchEvent(new Event('selectionchange')); },
    outside,
    content,
  };
  return page;
}

/** A page Reading at `top`, with Following already ended by a user scroll up from the bottom. */
function reading(top: number, options?: Parameters<typeof layout>[0]) {
  const page = layout(options);
  page.controller.follow();
  page.frames(2);
  page.scrollTo(top);
  expect(page.controller.following).toBe(false);
  page.changes.length = 0;
  return page;
}

describe('the Following rule', () => {
  it('starts Following', () => {
    const page = layout();
    expect(page.controller.following).toBe(true);
    expect(page.changes).toEqual([]);
  });

  it('starts Reading on a scroll that moves the bottom edge up, and Following on a scroll that reaches the bottom', () => {
    const page = layout();
    page.controller.follow();
    page.frames(2);
    expect(page.gap).toBe(0);

    // Within 1 px of the bottom still counts as the bottom: zoom gives fractional scroll positions.
    page.scrollTo(page.top - 1);
    expect(page.controller.following).toBe(true);
    page.scrollTo(page.top - 20);
    expect(page.controller.following).toBe(false);

    page.scrollTo(page.maxTop);
    expect(page.controller.following).toBe(true);
    expect(page.changes).toEqual([false, true]);
  });

  it('keeps Reading on a scroll down that stops short of the bottom', () => {
    const page = reading(100);
    page.scrollTo(600);
    expect(page.controller.following).toBe(false);
    expect(page.changes).toEqual([]);
  });

  it('returns to the bottom after new content while Following', () => {
    const page = layout();
    page.controller.follow();
    page.frames(2);
    page.grow(200);
    page.frames(2);
    expect(page.gap).toBe(0);
    expect(page.controller.following).toBe(true);
  });

  it('keeps the text in view where it is when new content arrives while Reading', () => {
    const page = reading(100);
    page.grow(200);
    page.frames(3);
    expect(page.top).toBe(100);
    expect(page.controller.following).toBe(false);
  });

  it('does not read its own scrolls as the user scrolling', () => {
    const page = layout({ spring: true });
    page.controller.follow();
    page.frames(40);
    page.grow(500);
    page.frames(40);
    expect(page.gap).toBe(0);
    expect(page.changes).toEqual([]);
  });

  it('starts Reading when a user scroll up lands in the same frame as the spring', () => {
    const page = layout({ spring: true });
    page.controller.follow();
    page.frames(40);
    page.grow(500);
    page.frames(3);
    const glidingTo = page.top;
    // The spring's next step runs before the browser reports the user's scroll, so the step sees it first.
    page.frame(FRAME_60, { scrollBeforeAnimation: glidingTo - 40 });
    page.frames(5);
    expect(page.controller.following).toBe(false);
    expect(page.top).toBe(glidingTo - 40);
  });
});

describe('pane size changes', () => {
  it('keeps the bottom in view when the pane gets shorter while Following, in the same frame', () => {
    const page = layout({ spring: true });
    page.controller.follow();
    page.frames(40);
    page.resizePane(-60);
    page.frame();
    expect(page.gap).toBe(0);
    expect(page.controller.following).toBe(true);
  });

  it('keeps Following when a taller pane clamps the scroll position', () => {
    const page = layout({ spring: true });
    page.controller.follow();
    page.frames(40);
    page.resizePane(60);
    page.frame();
    expect(page.gap).toBe(0);
    expect(page.controller.following).toBe(true);
    expect(page.changes).toEqual([]);
  });

  it('keeps the text in view where it is on screen when a region above the pane appears and ends while Reading', () => {
    const page = reading(300);
    page.resizePane(-40, { topMovesBy: 40 });
    page.frame();
    expect(page.top).toBe(340);

    page.resizePane(40, { topMovesBy: -40 });
    page.frame();
    expect(page.top).toBe(300);
    expect(page.controller.following).toBe(false);
  });

  it('corrects from the position before the resize when a taller pane already clamped it', () => {
    // Reading 10 px above the bottom; a region of 40 px above the pane ends, so the browser clamps first.
    const page = reading(690);
    page.resizePane(40, { topMovesBy: -40 });
    page.frame();
    expect(page.top).toBe(650);
    expect(page.controller.following).toBe(false);
  });

  it('keeps the scroll position when only the bottom edge of the pane moves while Reading', () => {
    const page = reading(300);
    page.resizePane(-60);
    page.frame();
    expect(page.top).toBe(300);
    page.resizePane(60);
    page.frame();
    expect(page.top).toBe(300);
    expect(page.controller.following).toBe(false);
  });
});

describe('a pressed pointer', () => {
  it('does not move the pane while pressed, and returns to the bottom on release while Following', () => {
    const page = layout();
    page.controller.follow();
    page.frames(2);
    const top = page.top;
    page.pointerDown();
    page.grow(200);
    page.frames(3);
    expect(page.top).toBe(top);

    page.pointerUp();
    page.frames(3);
    expect(page.gap).toBe(0);
    expect(page.controller.following).toBe(true);
  });
});

describe('browser scroll anchoring', () => {
  it('is off while Following and on while Reading', () => {
    const page = layout();
    expect(page.pane.style.overflowAnchor).toBe('none');
    page.controller.follow();
    page.frames(2);
    page.scrollTo(100);
    expect(page.pane.style.overflowAnchor).toBe('');
    page.scrollTo(page.maxTop);
    expect(page.pane.style.overflowAnchor).toBe('none');
  });
});

describe('follow()', () => {
  it('starts Following and jumps to the bottom without the spring', () => {
    const page = reading(100);
    page.controller.follow();
    expect(page.controller.following).toBe(true);
    expect(page.gap).toBe(0);
    expect(page.changes).toEqual([true]);
  });

  it('starts Following and glides to the bottom with the spring', () => {
    const page = reading(100, { spring: true });
    page.controller.follow();
    expect(page.controller.following).toBe(true);
    page.frame();
    expect(page.top).toBeGreaterThan(100);
    expect(page.gap).toBeGreaterThan(0);
    page.frames(60);
    expect(page.gap).toBe(0);
    expect(page.changes).toEqual([true]);
  });
});

describe('a text selection', () => {
  it('in the pane starts Reading and holds the text still', () => {
    const page = layout();
    page.controller.follow();
    page.frames(2);
    const top = page.top;
    page.select(page.content);
    page.selectionChanged();
    expect(page.controller.following).toBe(false);
    page.grow(200);
    page.frames(3);
    expect(page.top).toBe(top);
  });

  it('made with a pointer starts Reading on release, before the browser reports the selection', () => {
    const page = layout({ spring: true });
    page.controller.follow();
    page.frames(40);
    const top = page.top;
    page.pointerDown();
    page.grow(200);
    page.select(page.content);
    page.pointerUp();
    page.frames(3);
    expect(page.controller.following).toBe(false);
    expect(page.top).toBe(top);
  });

  it('outside the pane is ignored', () => {
    const page = layout();
    page.controller.follow();
    page.frames(2);
    page.select(page.outside);
    page.selectionChanged();
    expect(page.controller.following).toBe(true);
    page.grow(200);
    page.frames(2);
    expect(page.gap).toBe(0);
  });
});

describe('without the spring', () => {
  it('jumps to the bottom in the frame the content grows', () => {
    const page = layout();
    page.controller.follow();
    page.grow(200);
    page.frame();
    expect(page.gap).toBe(0);
  });
});

describe('the spring', () => {
  it('reaches the same position after the same time at 60 and 120 frames per second', () => {
    const after100ms = (fps: number) => {
      const page = layout({ spring: true, paneHeight: 300, contentHeight: 300 });
      page.controller.follow();
      page.frames(2);
      page.grow(1000);
      // The resize observation schedules the spring; its first step runs one frame later.
      page.frame(1000 / fps);
      page.frames(100 * fps / 1000, 1000 / fps);
      return page.gap;
    };
    const at60 = after100ms(60);
    const at120 = after100ms(120);
    expect(at60).toBeGreaterThan(0);
    // Each step rounds up to whole pixels, so the two differ by a few pixels at most.
    expect(Math.abs(at60 - at120)).toBeLessThanOrEqual(5);
  });
});

describe('a missing layout', () => {
  it('works with a pane of no size and no resize observations', () => {
    const page = layout({ paneHeight: 0, contentHeight: 0 });
    page.controller.follow();
    page.frames(2);
    expect(page.controller.following).toBe(true);
    expect(page.top).toBe(0);
  });
});

describe('dispose()', () => {
  it('stops reacting to scrolls, size changes and the spring', () => {
    const page = layout({ spring: true });
    page.controller.follow();
    page.frames(40);
    page.grow(500);
    page.frames(2);
    const top = page.top;
    page.controller.dispose();
    page.frames(10);
    expect(page.top).toBe(top);
    page.scrollTo(0);
    page.selectionChanged();
    expect(page.changes).toEqual([]);
  });
});
