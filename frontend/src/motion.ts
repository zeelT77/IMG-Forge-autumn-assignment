// Movement that CSS cannot do alone: cards that glide to their new place.
//
// The trick is called FLIP. React puts a card in its new place at once. We know
// where it was before, so we start it from there and let it glide back to where
// it really is. The browser only moves a picture of the card, which is cheap.

import { type RefObject, useLayoutEffect, useRef } from "react";

interface Place {
  x: number;
  y: number;
}

const GLIDE = { duration: 320, easing: "cubic-bezier(0.2, 0.9, 0.3, 1.12)" }; // goes a tiny bit too far, then settles
const APPEAR = { duration: 260, easing: "ease-out" };

/** Some people get dizzy from movement and switch it off on their computer. */
const wantsLess = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Moves every element with data-glide="some key" inside the board. Returns a
 * function that says: "this one starts from here", for a card that was dropped.
 */
export function useGlide(board: RefObject<HTMLElement | null>) {
  const before = useRef<Map<string, Place> | null>(null);

  useLayoutEffect(() => {
    const box = board.current;
    if (!box) return;
    const now = new Map<string, Place>();
    const elements = [...box.querySelectorAll<HTMLElement>("[data-glide]")];
    for (const element of elements) {
      // offsetLeft is where a card belongs, even while it is still on its way.
      now.set(element.dataset.glide!, { x: element.offsetLeft, y: element.offsetTop });
    }

    if (!wantsLess()) {
      elements.forEach((element, i) => {
        const to = now.get(element.dataset.glide!)!;
        const from = before.current?.get(element.dataset.glide!);
        if (!from) {
          // The first cards come in one after another, later ones right away.
          const delay = before.current ? 0 : Math.min(i, 12) * 25;
          element.animate?.([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], {
            ...APPEAR,
            delay,
            fill: "backwards",
          });
        } else if (Math.abs(from.x - to.x) + Math.abs(from.y - to.y) > 1) {
          element.animate?.(
            [{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` }, { transform: "none" }],
            GLIDE,
          );
        }
      });
    }
    before.current = now;
  });

  return (key: string, rect: { left: number; top: number }) => {
    const box = board.current;
    if (!box) return;
    const corner = box.getBoundingClientRect();
    before.current?.set(key, { x: rect.left - corner.left + box.scrollLeft, y: rect.top - corner.top });
  };
}
