import { useCallback, useEffect, useRef } from "react";
import { useStore, useStoreApi } from "@xyflow/react";

/**
 * The fade from an area's cards to its overview as the graph zooms out (`VIEW-52`), as two CSS variables on the
 * canvas: `--cards`, the cards' opacity, and `--overview`, the overview's. `data-far` marks where the cards are
 * mostly gone, which is where they stop taking clicks so a click lands on the area.
 *
 * Written straight onto the element rather than through React state: zooming changes them every frame, and as
 * state they would re-render every node each time, where as variables only the browser repaints.
 *
 * **Two bands, so each can be tuned.** The cards fade out over one band of zoom and the overview fades in over
 * another. Set by eye on this repo's plan (2026-11-13), first with dev sliders and then refined by hand: one
 * crossfade from 0.35 to 0.1, which leaves the cards in place past the point their text is legible, since their
 * shapes and edges still say where things are after their words stop, and finishes before the floor at 0.05.
 *
 * **The cards never fade to nothing** (`VIEW-53`). Gone completely, the overview read as all there was to an area,
 * with nothing to say that zooming in would show more, so they stop at `CARDS_FLOOR` behind its translucent veil.
 */
export interface FadeBands {
  /** Zoom at which the cards start to fade, and at which they are gone. */
  cardsFrom: number;
  cardsTo: number;
  /** Zoom at which the overview starts to appear, and at which it is fully shown. */
  overviewFrom: number;
  overviewTo: number;
}

export const FADE_BANDS: FadeBands = { cardsFrom: 0.35, cardsTo: 0.1, overviewFrom: 0.35, overviewTo: 0.1 };

/** The cards' opacity when fully zoomed out: a hint that they are there, too faint to compete with the overview. */
export const CARDS_FLOOR = 0.3;

/** How far into a band `zoom` is, 0 above its start to 1 past its end (zooming out runs from high to low). */
const ramp = (zoom: number, from: number, to: number): number =>
  from === to ? (zoom <= to ? 1 : 0) : Math.min(Math.max((from - zoom) / (from - to), 0), 1);

/**
 * Where the cards give way to each area's picture of them (`VIEW-78`), and back. Two zooms rather than one, so a zoom
 * resting on the line doesn't swap back and forth. Both inside the cards' fade, where their text is three or four
 * pixels high and the picture's bars read the same, and high enough in it that few cards are on screen to mount on the
 * way back in.
 */
export const PICTURE_BELOW = 0.26;
export const CARDS_ABOVE = 0.3;

/**
 * The CSS variables, written only when they change: a custom property set on the canvas is inherited by every element
 * in every card, so each write restyles the whole graph (~35ms a zoom step at 344 nodes on a slowed CPU, measured
 * 2026-12-05), and outside the fade bands the values don't change at all. `--zoom` goes only to the nested plans'
 * names that use it (`zoomLabel`) for the same reason, since it changes on every step.
 *
 * `onFar` hears when the picture should replace the cards, and only when that changes, so the graph rebuilds its nodes
 * at the swap rather than on every zoom. It hears `false` when this unmounts, since its `far` starts false on every
 * mount while the owner's outlives the graph: back from the board at a readable zoom, nothing would otherwise change to
 * tell the owner the cards should show.
 */
export function ZoomFade({ onFar }: { onFar?: (far: boolean) => void }) {
  const zoom = useStore((state) => state.transform[2]);
  const canvas = useStore((state) => state.domNode);
  const far = useRef(false);

  useEffect(() => {
    if (canvas === null) return;
    const set = (name: string, value: string) => canvas.style.getPropertyValue(name) !== value && canvas.style.setProperty(name, value);
    const cards = 1 - (1 - CARDS_FLOOR) * ramp(zoom, FADE_BANDS.cardsFrom, FADE_BANDS.cardsTo);
    set("--cards", cards.toFixed(3));
    set("--overview", ramp(zoom, FADE_BANDS.overviewFrom, FADE_BANDS.overviewTo).toFixed(3));
    canvas.querySelectorAll<HTMLElement>(".area-box__project").forEach((label) => label.style.setProperty("--zoom", zoom.toFixed(3)));
    // Far once the cards are mostly faded, measured on the ramp now that they never reach 0.
    const clickThrough = String(ramp(zoom, FADE_BANDS.cardsFrom, FADE_BANDS.cardsTo) > 0.5);
    if (canvas.dataset.far !== clickThrough) canvas.dataset.far = clickThrough;
    const picture = far.current ? zoom < CARDS_ABOVE : zoom < PICTURE_BELOW;
    if (picture !== far.current) {
      far.current = picture;
      onFar?.(picture);
    }
  }, [zoom, canvas, onFar]);
  useEffect(() => () => onFar?.(false), [onFar]);

  return null;
}

/** A nested plan's name takes the zoom when it mounts, which culling does mid-pan, as well as on every zoom after. */
export function useZoomLabel(): (label: HTMLElement | null) => void {
  const store = useStoreApi();
  return useCallback((label: HTMLElement | null) => label?.style.setProperty("--zoom", store.getState().transform[2].toFixed(3)), [store]);
}
