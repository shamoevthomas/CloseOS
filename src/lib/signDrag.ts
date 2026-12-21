/**
 * Glisser d'un champ / d'une image dans l'éditeur Sign, au pointeur (souris, stylet, doigt).
 *
 * Remplace le drag & drop HTML5 natif : il ne démarre pas partout sur un <button> (Firefox), n'existe
 * pas au doigt, et ne laisse pas maîtriser le défilement. Ici l'élément suit le pointeur dans un calque
 * flottant : on peut faire défiler (molette ou bord de la zone) et lâcher sur n'importe quelle page.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

type Box = { left: number; top: number; right: number; bottom: number };
export type PageBox = Box & { page: number };

const clamp = (v: number, max: number) => Math.max(0, Math.min(Math.max(0, max), v));

/** Distance d'un point à une boîte (0 à l'intérieur). */
export function distanceToBox(b: Box, x: number, y: number): number {
  return Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom));
}

/** Page sous le point, sinon la plus proche (espace entre deux pages, marges autour). */
export function nearestPage(pages: PageBox[], x: number, y: number): PageBox | null {
  let best: PageBox | null = null;
  let bestD = Infinity;
  for (const p of pages) {
    const d = distanceToBox(p, x, y);
    if (d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

/** Position, dans la page visée, d'un élément w×h saisi à (dx, dy) de son coin : toujours entier dans la page. */
export function placeOnPage(p: PageBox, x: number, y: number, dx: number, dy: number, w: number, h: number) {
  return { page: p.page, x: clamp(x - dx - p.left, p.right - p.left - w), y: clamp(y - dy - p.top, p.bottom - p.top - h) };
}

const EDGE = 70; // zone de défilement automatique, en px depuis le bord
const MAX_SPEED = 18; // px par image

/** Vitesse de défilement auto (négative = vers le haut). Exige un mouvement vers le bord depuis le départ. */
export function autoScrollSpeed(box: Box, x: number, y: number, startY: number): number {
  if (x < box.left || x > box.right) return 0;
  const up = box.top + EDGE - y;
  if (up > 0 && y < startY - 8) return -Math.ceil(MAX_SPEED * Math.min(1, up / EDGE));
  const down = y - (box.bottom - EDGE);
  if (down > 0 && y > startY + 8) return Math.ceil(MAX_SPEED * Math.min(1, down / EDGE));
  return 0;
}

const MOVE_THRESHOLD = 4; // en dessous : simple clic
const LONG_PRESS_MS = 220; // au doigt dans le panneau : appui long, pour laisser défiler la page

export type DragItem<T> = { payload: T; w: number; h: number; dx: number; dy: number; x: number; y: number };

type Options<T> = {
  /** Zone qui défile (la première réellement défilable est utilisée). */
  scrollers: () => (HTMLElement | null)[];
  /** À chaque déplacement du pointeur OU du contenu sous le pointeur. */
  onMove?: (item: DragItem<T>, x: number, y: number) => void;
  onDrop: (item: DragItem<T>, x: number, y: number) => void;
  /** Lâché sans avoir bougé. */
  onClick?: (item: DragItem<T>) => void;
  /** Fin du geste, quelle qu'en soit l'issue. */
  onEnd?: () => void;
};

export function activeScroller(list: (HTMLElement | null)[]): HTMLElement | null {
  return list.find((el) => el && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) ?? null;
}

export function useSignDrag<T>(options: Options<T>) {
  const opts = useRef(options);
  useEffect(() => {
    opts.current = options;
  });
  const [dragging, setDragging] = useState<DragItem<T> | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef(false);
  const draggedRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  // Déclaré d'avance (et non au début du geste) : Safari ignore sinon le preventDefault.
  useEffect(() => {
    const block = (e: TouchEvent) => {
      if (activeRef.current && e.cancelable) e.preventDefault();
    };
    window.addEventListener('touchmove', block, { passive: false });
    return () => {
      window.removeEventListener('touchmove', block);
      cleanupRef.current?.();
    };
  }, []);

  const start = useCallback((e: React.PointerEvent, item: Omit<DragItem<T>, 'x' | 'y'>, touchLongPress = false) => {
    if (e.button !== 0 || !e.isPrimary) return;
    cleanupRef.current?.();
    draggedRef.current = false;
    const { pointerId } = e;
    const startX = e.clientX;
    const startY = e.clientY;
    const full: DragItem<T> = { ...item, x: startX, y: startY };
    const longPress = touchLongPress && e.pointerType === 'touch';
    let x = startX;
    let y = startY;
    let raf = 0;
    let timer = 0;
    let lastKey = '';

    const frame = () => {
      const scroller = activeScroller(opts.current.scrollers());
      if (scroller) {
        const speed = autoScrollSpeed(scroller.getBoundingClientRect(), x, y, startY);
        if (speed) scroller.scrollTop += speed;
      }
      if (ghostRef.current) ghostRef.current.style.transform = `translate(${x - full.dx}px, ${y - full.dy}px)`;
      const key = `${x},${y},${scroller?.scrollTop ?? 0}`;
      if (key !== lastKey) {
        lastKey = key;
        opts.current.onMove?.(full, x, y);
      }
      raf = requestAnimationFrame(frame);
    };
    const activate = () => {
      activeRef.current = true;
      draggedRef.current = true;
      document.documentElement.style.cursor = 'grabbing';
      setDragging(full);
      raf = requestAnimationFrame(frame);
    };
    const finish = () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      cleanupRef.current = null;
      if (activeRef.current) {
        activeRef.current = false;
        document.documentElement.style.cursor = '';
        setDragging(null);
        // Le `click` éventuel suit immédiatement ; ensuite un vrai clic (ou Entrée) doit repasser.
        window.setTimeout(() => (draggedRef.current = false), 50);
      }
      opts.current.onEnd?.();
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      x = ev.clientX;
      y = ev.clientY;
      if (activeRef.current) return;
      const far = Math.hypot(x - startX, y - startY);
      if (longPress) {
        if (far > 10) finish(); // le doigt fait défiler la page
      } else if (far >= MOVE_THRESHOLD) activate();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const moved = activeRef.current;
      finish();
      if (moved) opts.current.onDrop(full, ev.clientX, ev.clientY);
      else opts.current.onClick?.(full);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish();
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !activeRef.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish();
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    cleanupRef.current = finish;
    if (longPress) timer = window.setTimeout(activate, LONG_PRESS_MS);
  }, []);

  /** Vrai si le clic reçu n'est que la fin d'un glisser (à ignorer). */
  const wasDragged = useCallback(() => draggedRef.current, []);

  return { dragging, ghostRef, start, wasDragged };
}
