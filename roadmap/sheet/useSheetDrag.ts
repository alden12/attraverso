/**
 * The editor sheet's gesture (MOBILE-5): drag it, throw it, and let it settle.
 *
 * Three things here are load-bearing and easy to get subtly wrong:
 *
 * 1. **Nothing re-renders during the drag.** The transform is written straight to the
 *    node, the same discipline `useSharedGridScroll` uses - a React state write per
 *    pointermove would re-render the whole workspace (arrangement, roll, rack) at 120Hz.
 *    React only hears about it once, when the sheet settles.
 * 2. **The settle is a spring seeded with the release velocity**, not a CSS transition. A
 *    transition restarts from rest and discards the speed you built, which is exactly the
 *    discontinuity people read as "not native". Carrying the velocity through costs about
 *    ten lines and is the single biggest difference in how the gesture feels.
 * 3. **Transform while moving, layout on settle.** The sheet is full height and translated
 *    down; animating its height instead would relayout the piano roll every frame.
 *
 * The pure maths (detents, projection, velocity fitting) is in `detents.ts` so it can be
 * tested without a DOM.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { projectDetent, trimSamples, velocityFrom, type Detent, type DetentSet, type PointerSample } from "./detents";

/** Fast enough to feel decisive, slow enough to read as physical. */
const STIFFNESS = 220;
/**
 * How much the settle gives, as a share of critical damping (`2 * sqrt(STIFFNESS)`, the fastest
 * settle that never overshoots): 1 lands dead, lower overshoots more. Tuned by feel on a phone
 * (MOBILE-19.1): critical felt lifeless, 0.83 lands with a little give. Kept as a ratio so a
 * change of stiffness keeps the feel.
 */
const DAMPING_RATIO = 0.83;
const DAMPING = 2 * DAMPING_RATIO * Math.sqrt(STIFFNESS);
/** Sub-step the integration: a stiff spring on a dropped frame explodes at a variable dt. */
const MAX_STEP_S = 0.004;
const REST_POSITION = 0.4;
const REST_VELOCITY = 8;
/** Past the end stops the sheet gives, rather than hitting a wall. */
const RUBBER_BAND = 0.22;
/** The furthest above the panel the sheet is ever drawn, however hard it is thrown: `sheet.css` fills in this much below. */
const MAX_PAST_PX = 24;

export interface SheetDrag {
  /** Attach to the sheet element itself - it owns the transform. */
  sheetRef: React.RefObject<HTMLDivElement | null>;
  /** Spread onto whatever should drag the sheet (the whole header, not just the grabber). */
  handleProps: {
    onPointerDown: (event: React.PointerEvent) => void;
    onPointerMove: (event: React.PointerEvent) => void;
    onPointerUp: (event: React.PointerEvent) => void;
    onPointerCancel: (event: React.PointerEvent) => void;
  };
}

/** How far a press may wander and still be a tap rather than a drag. */
const TAP_SLOP_PX = 6;

export function useSheetDrag({
  detent,
  detents,
  onDetentChange,
  onTap,
}: {
  detent: Detent;
  detents: DetentSet;
  onDetentChange: (next: Detent) => void;
  /** A press on the drag surface that barely moved. Lets a surface that drags also take a tap. */
  onTap?: () => void;
}): SheetDrag {
  const sheetRef = useRef<HTMLDivElement>(null);
  const coverRef = useRef(detents[detent]);
  const frameRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startCover: number;
    samples: PointerSample[];
    /** The furthest the pointer got from where it went down, to tell a tap from a drag. */
    travel: number;
  } | null>(null);

  /** The band the sheet moves in - its offset parent, which is the workspace column. */
  const workspaceHeight = useCallback(() => sheetRef.current?.parentElement?.clientHeight ?? 0, []);

  /**
   * Mid-gesture: full height, translated. Cheap (no layout), but the content below the
   * fold is off-screen, which is fine for the ~300ms a drag lasts.
   */
  const paint = useCallback(
    (cover: number) => {
      coverRef.current = cover;
      const node = sheetRef.current;
      if (!node) return;
      node.style.height = "100%";
      const top = workspaceHeight() * (1 - cover);
      // Past the top it slows towards the limit rather than stopping dead at it.
      const drawn = top < 0 ? (top * MAX_PAST_PX) / (MAX_PAST_PX - top) : top;
      node.style.transform = `translate3d(0, ${Math.round(drawn)}px, 0)`;
    },
    [workspaceHeight],
  );

  /**
   * At rest: the sheet takes exactly the height it covers, and the transform goes away.
   *
   * This is the other half of "transform while moving, layout on settle", and without it
   * the sheet is *always* laid out at the full workspace height - so at Half the bottom
   * 45% of the editor, including the piano roll's horizontal scroller, sits below the
   * screen where it cannot be reached.
   *
   * The swap does not move anything: the sheet is anchored to the bottom, so a box of
   * `cover` height with no transform has its top edge in exactly the same place as a
   * full-height box translated down by `(1 - cover)`.
   */
  const commit = useCallback((cover: number) => {
    coverRef.current = cover;
    const node = sheetRef.current;
    if (!node) return;
    node.style.height = `${cover * 100}%`;
    node.style.transform = "translate3d(0, 0, 0)";
    delete node.dataset.moving;
  }, []);

  /**
   * Flag the sheet as travelling, from the moment a settle or drag starts until `commit`. Height
   * alone cannot say it has landed now that full is 100% (MOBILE-19.1), and the first spring
   * frame is a frame away, so the flag is set up front rather than on the first paint.
   */
  const markMoving = useCallback(() => {
    if (sheetRef.current) sheetRef.current.dataset.moving = "";
  }, []);

  const stopSpring = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  /** Settle to `target`, carrying `velocity` (px/ms, positive downward) into the spring. */
  const springTo = useCallback(
    (target: number, velocity: number) => {
      stopSpring();
      const height = workspaceHeight();
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!height || reduceMotion) {
        commit(target);
        return;
      }
      markMoving();
      // Integrate in pixels of coverage so the constants read like any other spring.
      let position = coverRef.current * height;
      let speed = -velocity * 1000; // downward pointer travel shrinks coverage
      const goal = target * height;
      let last = performance.now();
      const step = (now: number) => {
        const elapsed = Math.min((now - last) / 1000, 0.064);
        last = now;
        const steps = Math.max(1, Math.ceil(elapsed / MAX_STEP_S));
        const dt = elapsed / steps;
        for (let index = 0; index < steps; index++) {
          const acceleration = -STIFFNESS * (position - goal) - DAMPING * speed;
          speed += acceleration * dt;
          position += speed * dt;
        }
        if (Math.abs(position - goal) < REST_POSITION && Math.abs(speed) < REST_VELOCITY) {
          frameRef.current = null;
          commit(target); // hand the height back to layout now that it has stopped
          return;
        }
        paint(position / height);
        frameRef.current = requestAnimationFrame(step);
      };
      frameRef.current = requestAnimationFrame(step);
    },
    [commit, markMoving, paint, stopSpring, workspaceHeight],
  );

  /**
   * Follow the detent when something else moves it (selecting a track, a keyboard step).
   * Not during a drag - the finger wins.
   *
   * A **layout** effect, and the first placement is painted rather than sprung: the sheet
   * renders with no transform, which is "covering everything", so animating into position
   * from an ordinary effect would show one frame of the sheet over the whole arrangement
   * before it dropped to Half. Positioning before the browser paints removes the flash.
   */
  const placed = useRef(false);
  /** Where a throw is already springing to: following its detent change here would restart it from rest. */
  const thrownTo = useRef<Detent | null>(null);
  useLayoutEffect(() => {
    const thrown = thrownTo.current === detent;
    thrownTo.current = null;
    if (dragRef.current || thrown) return;
    if (!placed.current) {
      placed.current = true;
      commit(detents[detent]);
      return;
    }
    springTo(detents[detent], 0);
  }, [commit, detent, detents, springTo]);

  useEffect(() => stopSpring, [stopSpring]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      // Only the main button drags, and a second finger doesn't take over from the first.
      if (event.button !== 0 || dragRef.current) return;
      // Buttons inside the header keep their taps; everything else is drag surface.
      if ((event.target as HTMLElement).closest("button, a, input, select")) return;
      stopSpring();
      markMoving();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startCover: coverRef.current,
        samples: [{ y: event.clientY, t: event.timeStamp }],
        travel: 0,
      };
      event.preventDefault();
    },
    [markMoving, stopSpring],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const height = workspaceHeight();
      if (!height) return;
      drag.travel = Math.max(drag.travel, Math.abs(event.clientY - drag.startY));
      drag.samples.push({ y: event.clientY, t: event.timeStamp });
      drag.samples = trimSamples(drag.samples, event.timeStamp);
      const raw = drag.startCover - (event.clientY - drag.startY) / height;
      const min = 0.02;
      const banded = raw > 1 ? 1 + (raw - 1) * RUBBER_BAND : raw < min ? min + (raw - min) * RUBBER_BAND : raw;
      paint(banded);
    },
    [paint, workspaceHeight],
  );

  const endDrag = useCallback(
    (event: React.PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      if (onTap && drag.travel < TAP_SLOP_PX && event.type === "pointerup") {
        springTo(detents[detent], 0);
        onTap();
        return;
      }
      const height = workspaceHeight();
      const velocity = velocityFrom(drag.samples);
      const landing = projectDetent(coverRef.current, velocity, height, detents);
      springTo(detents[landing], velocity);
      // The one React write in the whole gesture, and only if it actually moved.
      if (landing === detent) return;
      thrownTo.current = landing;
      onDetentChange(landing);
    },
    [detent, detents, onDetentChange, onTap, springTo, workspaceHeight],
  );

  return {
    sheetRef,
    handleProps: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag },
  };
}
