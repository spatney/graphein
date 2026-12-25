/**
 * Still pictures of the examples, drawn by the library itself.
 *
 * A picture is made only when its frame comes near the screen, and one at a time between
 * frames, so scrolling stays smooth. Frames far away give theirs up again, which keeps the
 * page light however far a reader goes.
 */
import type { AnySpec } from 'graphein';
import { engine, withTheme } from '../lib/engine';
import { neededHeight } from '../lib/needed-height';
import type { ThemeName } from '../lib/theme';
import { defaultSpec } from '../stories/registry';
import type { Story } from '../stories/types';

/** What a frame shows, still or live: the example without its title, which the caption gives already. */
export async function frameSpec(story: Story, theme: ThemeName): Promise<AnySpec> {
  await story.load?.();
  const spec: AnySpec & { title?: unknown; zoom?: unknown } = { ...withTheme(defaultSpec(story), theme) };
  // A filter's title is its label, and has to stay.
  if (!('field' in spec)) delete spec.title;
  // Scrolling over a frame scrolls the page.
  if (spec.zoom) spec.zoom = { ...(typeof spec.zoom === 'object' && spec.zoom), wheel: false };
  return spec;
}

/** Pages are laid out this wide in a frame, and shown smaller. */
const PAGE_WIDTH = 800;

const pageHeights = new Map<string, number>();

async function pageHeight(story: Story, spec: AnySpec): Promise<number> {
  let height = pageHeights.get(story.id);
  if (!height) {
    const { renderToSVG } = await engine();
    height = neededHeight(renderToSVG(spec, { width: PAGE_WIDTH, height: 1 }).report) ?? 1;
    pageHeights.set(story.id, height);
  }
  return height;
}

/** How much smaller than life an example is shown in a frame, so that a whole page fits in it. */
export async function scaleFor(story: Story, spec: AnySpec, frame: HTMLElement): Promise<number> {
  if (spec.type !== 'dashboard') return 1;
  return Math.min(1, frame.clientWidth / PAGE_WIDTH, frame.clientHeight / (await pageHeight(story, spec)));
}

interface Job {
  visible: boolean;
  run(): Promise<void>;
}

const jobs = new Map<Element, Job>();
let running = false;

const between: (task: () => void) => void =
  typeof requestIdleCallback === 'function' ? (task) => void requestIdleCallback(task, { timeout: 200 }) : (task) => void setTimeout(task, 16);

function next(): void {
  const entry = [...jobs].find(([, job]) => job.visible) ?? [...jobs][0];
  if (!entry) {
    running = false;
    return;
  }
  const [element, job] = entry;
  jobs.delete(element);
  void job.run().finally(() => (job.visible ? setTimeout(next) : between(next)));
}

function enqueue(element: Element, job: Job): void {
  jobs.set(element, job);
  if (running) return;
  running = true;
  setTimeout(next);
}

const pictures = new Map<string, string>();

/** Pictures are measured with the fonts they will be shown in. */
const fonts = Promise.race([
  Promise.all([document.fonts.load('400 12px Inter'), document.fonts.load('600 12px Inter')]),
  new Promise((resolve) => setTimeout(resolve, 1500)),
]);

let serial = 0;

async function picture({ story, theme, scale }: Watched, frame: HTMLElement): Promise<string> {
  const { clientWidth, clientHeight } = frame;
  const key = `${story.id}/${theme}/${clientWidth}x${clientHeight}`;
  let svg = pictures.get(key);
  if (!svg) {
    const [{ renderToSVG }, spec] = await Promise.all([engine(), frameSpec(story, theme), fonts]);
    const shown = Math.min(scale, await scaleFor(story, spec, frame));
    svg = renderToSVG(spec, { width: Math.round(clientWidth / shown), height: Math.round(clientHeight / shown), idPrefix: `f${serial++}` }).svg;
    if (pictures.size > 400) pictures.clear();
    pictures.set(key, svg);
  }
  return svg;
}

interface Watched {
  story: Story;
  theme: ThemeName;
  /** Below 1 the picture is drawn larger and shown smaller, for frames too narrow to read at full size. */
  scale: number;
}

const watched = new WeakMap<Element, Watched>();

function draw(element: HTMLElement, visible: boolean): void {
  enqueue(element, {
    visible,
    async run() {
      const frame = watched.get(element);
      if (!frame || !element.clientWidth || !element.clientHeight) return;
      const svg = await picture(frame, element);
      if (watched.get(element) === frame && element.isConnected) element.innerHTML = svg;
    },
  });
}

let observers: IntersectionObserver[] | undefined;

function observe(element: Element): void {
  observers ??= [
    new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) draw(target as HTMLElement, false);
          else {
            jobs.delete(target);
            target.replaceChildren();
          }
        }
      },
      { rootMargin: '600px 0px' },
    ),
    new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const job = jobs.get(target);
        if (job) job.visible = isIntersecting;
      }
    }),
  ];
  for (const observer of observers) observer.observe(element);
}

/** Keeps `element` filled with a picture of the story while it is near the screen. */
export function showPicture(element: HTMLElement, frame: Watched): () => void {
  watched.set(element, frame);
  observe(element);
  // The old picture stays until the next one replaces it.
  return () => {
    watched.delete(element);
    jobs.delete(element);
    for (const observer of observers ?? []) observer.unobserve(element);
  };
}
