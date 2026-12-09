/**
 * Keeps a scroll pane at its bottom while the user follows new content, and holds it still while they read.
 *
 * The Following rule: a scroll that moves the bottom edge of the view up starts Reading. A scroll that reaches the
 * bottom starts Following. While Following, the pane returns to the bottom after any size change. While Reading, the
 * text in view stays where it is on screen. A text selection in the pane starts Reading.
 *
 * The rule reads scroll and selection events only, so it works the same for a wheel, a touchpad, a scrollbar drag, the
 * keyboard, and touch.
 */
export interface Following {
  /** Start Following and return to the bottom. */
  follow(): void;
  readonly following: boolean;
  dispose(): void;
}

export interface FollowingOptions {
  /** Glide to the bottom over a few frames; otherwise jump there. */
  readonly spring: boolean;
  /** Called each time Following starts or ends. */
  readonly onChange: (following: boolean) => void;
}

/** Scroll positions can be fractional under zoom; within this distance counts as the same position. */
const TOLERANCE = 1;
/** The spring closes this share of the remaining distance in each 60 Hz frame, scaled to the time that passed. */
const SPRING_SHARE = 0.2;
const FRAME_60 = 1000 / 60;

export function createFollowing(pane: HTMLElement, content: HTMLElement, { spring, onChange }: FollowingOptions): Following {
  let following = true;
  /** The pressed pointer's release listeners; the controller does not move the pane while a pointer is pressed. */
  let endPress: (() => void) | undefined;
  /**
   * The view's bottom edge (scrollTop + clientHeight) as the controller last saw or left it. Each write updates it, so
   * the scroll event of the controller's own write never reads as the edge moving up.
   */
  let lastEdge = bottomEdge();
  let lastHeight = pane.clientHeight;
  let lastPaneTop = pane.getBoundingClientRect().top;
  let springFrame = 0;
  /** When the spring last stepped, or when it was started; frame times are on the same clock. */
  let springTime = 0;

  function bottomEdge() { return pane.scrollTop + pane.clientHeight; }
  function maxTop() { return pane.scrollHeight - pane.clientHeight; }
  function atBottom() { return bottomEdge() >= pane.scrollHeight - TOLERANCE; }

  function setFollowing(value: boolean) {
    if (following === value) { return; }
    following = value;
    // While Following the controller owns the position; browser scroll anchoring would fight it. While Reading,
    // anchoring helps keep the text in view still when content above it changes.
    pane.style.overflowAnchor = following ? 'none' : '';
    onChange(following);
  }

  function startReading() {
    stopSpring();
    setFollowing(false);
  }

  function write(top: number) {
    pane.scrollTop = top;
    lastEdge = bottomEdge();
  }

  /**
   * Correct the position for a pane resize, before it is painted. While Following, keep the bottom edge, so the newest
   * text stays where it was on screen. While Reading, scroll by as much as the pane's top edge moved (a region above it
   * appeared or ended), so the text in view stays where it was on screen. Runs from whichever sees the resize first in
   * a frame: the scroll event, the spring, or the resize observation.
   */
  function correctResize() {
    const height = pane.clientHeight;
    const paneTop = pane.getBoundingClientRect().top;
    if (height === lastHeight && paneTop === lastPaneTop) { return; }
    // A taller pane can already have clamped scrollTop to the smaller scrollable range. Then the position before the
    // resize is the one to correct, not the clamped one.
    const before = lastEdge - lastHeight;
    const clamped = pane.scrollTop >= maxTop() - TOLERANCE / 2 && before > pane.scrollTop;
    const top = clamped ? before : pane.scrollTop;
    const moved = paneTop - lastPaneTop;
    lastHeight = height;
    lastPaneTop = paneTop;
    if (endPress) { return; }
    if (following) {
      write(lastEdge - height);
    } else if (moved !== 0) {
      write(top + moved);
    }
  }

  function toBottom() {
    if (endPress) { return; }
    if (!spring) {
      stopSpring();
      write(maxTop());
    } else if (!springFrame) {
      springTime = performance.now();
      springFrame = requestAnimationFrame(springStep);
    }
  }

  function stopSpring() {
    cancelAnimationFrame(springFrame);
    springFrame = 0;
  }

  /** Each frame closes a share of the distance to the bottom that depends on the time passed, not the refresh rate. */
  function springStep(now: number) {
    springFrame = 0;
    if (!following || endPress) { return; }
    correctResize();
    // A user scroll can land in the same frame as the spring's last write, and the browser then reports one scroll
    // for both. Compare with the edge the spring left before writing again.
    if (bottomEdge() < lastEdge - TOLERANCE / 2) {
      startReading();
      return;
    }
    const distance = maxTop() - pane.scrollTop;
    if (distance < TOLERANCE / 2) { return; }
    const share = 1 - (1 - SPRING_SHARE) ** (Math.max(0, now - springTime) / FRAME_60);
    write(Math.min(maxTop(), pane.scrollTop + Math.max(1, Math.ceil(distance * share))));
    springTime = now;
    springFrame = requestAnimationFrame(springStep);
  }

  function onScroll() {
    // A size change can be laid out before this event. Correct it first, so a shorter pane is not read as the user
    // moving the bottom edge up.
    correctResize();
    const edge = bottomEdge();
    const movedUp = edge < lastEdge - TOLERANCE / 2;
    lastEdge = edge;
    if (atBottom()) {
      setFollowing(true);
    } else if (movedUp) {
      startReading();
    }
  }

  // Streaming text is hard to select while it moves. A mouse drag, a double-click, the keyboard and select-all all
  // end in a selectionchange event.
  function selectionInPane() {
    const selection = document.getSelection();
    return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(pane);
  }

  function onSelectionChange() {
    if (selectionInPane()) { startReading(); }
  }

  function onPointerDown() {
    endPress?.();
    stopSpring();
    const release = () => {
      endPress?.();
      // selectionchange arrives as a later task; read the selection now, so the release does not start the spring
      // under a new selection.
      if (selectionInPane()) { startReading(); }
      if (following) { toBottom(); }
    };
    endPress = () => {
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', release, true);
      endPress = undefined;
    };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
  }

  const resizes = new ResizeObserver(() => {
    correctResize();
    if (following) { toBottom(); }
    lastEdge = bottomEdge();
  });

  pane.style.overflowAnchor = 'none';
  pane.addEventListener('scroll', onScroll, { passive: true });
  pane.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('selectionchange', onSelectionChange);
  resizes.observe(pane);
  resizes.observe(content);

  return {
    follow() {
      setFollowing(true);
      toBottom();
    },
    get following() { return following; },
    dispose() {
      stopSpring();
      endPress?.();
      resizes.disconnect();
      pane.removeEventListener('scroll', onScroll);
      pane.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('selectionchange', onSelectionChange);
    },
  };
}
