import { InjectionToken } from '@angular/core';
import type { ResolvedTheme } from '../../../core/theme.service';

/** The slice of the mermaid API `ui-doc-prose` uses (the Docs tabs and the idea page). */
export interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, source: string): Promise<{ readonly svg: string }>;
}

/** Mermaid with its ELK layout, a package of its own since mermaid 13; without it a diagram falls back to `layered`. */
async function importMermaid(): Promise<MermaidApi> {
  const [{ default: mermaid }, { default: elkLayouts }] = await Promise.all([import('mermaid'), import('@mermaid-js/layout-elk')]);
  mermaid.registerLayoutLoaders(elkLayouts);
  return mermaid;
}

let pinned: Promise<MermaidApi> | undefined;

/**
 * Loads the pinned `mermaid` package. A dynamic `import()` on purpose: mermaid and its diagram modules are several
 * hundred kB and must stay lazy chunks, fetched only when a rendered doc shows a diagram, never in the initial bundle
 * (`web/tests/docs-lazy-chunk.test.ts`). A token so a spec can hold the import open or hand in a fake. Loaded and set
 * up once; a failed load is tried again on the next call.
 */
export const MERMAID_LOADER = new InjectionToken<() => Promise<MermaidApi>>('MERMAID_LOADER', {
  providedIn: 'root',
  factory: () => () =>
    (pinned ??= importMermaid().catch((error: unknown) => {
      pinned = undefined;
      throw error;
    })),
});

/**
 * Token → mermaid theme variable. The tokens are OKLCH; mermaid's colour parser reads only hex / rgb / hsl. The
 * values follow the Help page's workflow figure (`features/help/workflow-figure.css`, ISC-154): nodes are cards
 * (`--color-base-100`, 1 px `--track`), labels `--color-base-content`, edges and arrowheads `--track`, clusters a
 * `--lane` surface with a `--line` border (the Help canvas). Mermaid 13 writes no style sheet, only presentation
 * attributes, which any page rule outranks: what the variables cannot say (radius, label weight, edge width, accent
 * edge) lives in `doc-prose.css`.
 */
const THEME_TOKENS: Readonly<Record<string, string>> = {
  background: '--color-base-100',
  mainBkg: '--color-base-100',
  primaryColor: '--color-base-100',
  primaryTextColor: '--color-base-content',
  primaryBorderColor: '--track',
  secondaryColor: '--color-base-300',
  tertiaryColor: '--lane',
  lineColor: '--track',
  arrowheadColor: '--track',
  textColor: '--color-base-content',
  nodeTextColor: '--color-base-content',
  nodeBorder: '--track',
  clusterBkg: '--lane',
  clusterBorder: '--line',
  edgeLabelBackground: '--color-base-100',
  titleColor: '--color-base-content',
};

/** The Help figure's node label size (`.node text` there: 13 px); mermaid measures its nodes with it. */
export const DIAGRAM_FONT_PX = 13;

/**
 * Resolves each token to `#rrggbb` by painting one pixel: canvas converts any CSS colour (OKLCH included) to sRGB.
 * `fontFamily` is the host's resolved font stack: mermaid measures its labels on a canvas, where `inherit` is no font
 * and silently measures 10 px text. Returns `{}` where there is no 2D canvas (a DOM emulation); mermaid then keeps its
 * base theme.
 */
export function themeVariables(host: Element): Record<string, string> {
  const canvas = host.ownerDocument.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  let context: CanvasRenderingContext2D | null;
  try {
    context = canvas.getContext('2d', { willReadFrequently: true });
  } catch {
    context = null;
  }
  if (!context) return {};
  const style = getComputedStyle(host);
  const variables: Record<string, string> = style.fontFamily === '' ? {} : { fontFamily: style.fontFamily };
  for (const [name, token] of Object.entries(THEME_TOKENS)) {
    const value = style.getPropertyValue(token).trim();
    if (!value) continue;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    variables[name] = `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
  }
  return variables;
}

/** The weight the style sheets give every node label (`.node text`, the Help figure's). */
const LABEL_WEIGHT = 600;

/** The slice of mermaid's `Measurer` it calls: the font it is about to draw, and its style bits. */
interface LabelFont {
  readonly family: string;
  readonly size: number;
  readonly weight: number;
}
interface LabelMeasurer {
  readonly id: string;
  width(text: string, font: LabelFont, style: number): number;
  metrics(font: LabelFont): { ascent: number; descent: number; lineHeight: number };
}
const BOLD = 1;
const ITALIC = 2;
const MONO = 4;
/** Sub- or superscript, drawn at the size divided by 1.2 (CSS `smaller`). */
const SMALL = 8 | 16;

/**
 * Measures labels on a canvas at the weight the style sheets draw them with. Mermaid 13 always measures a flowchart
 * label at 400, so a 600 label came out wider than the box drawn for it. `undefined` without a canvas: mermaid's own.
 */
function labelMeasurer(): LabelMeasurer | undefined {
  let context: CanvasRenderingContext2D | null;
  try {
    context = document.createElement('canvas').getContext('2d');
  } catch {
    context = null;
  }
  if (!context) return undefined;
  const canvas = context;
  const measure = (text: string, font: LabelFont, style: number): TextMetrics => {
    const weight = Math.max(font.weight, (style & BOLD) === 0 ? LABEL_WEIGHT : 700);
    const size = (style & SMALL) === 0 ? font.size : font.size / 1.2;
    canvas.font = `${(style & ITALIC) === 0 ? '' : 'italic '}${String(weight)} ${String(size)}px ${(style & MONO) === 0 ? font.family : 'monospace'}`;
    return canvas.measureText(text);
  };
  return {
    id: `canvas-${String(LABEL_WEIGHT)}`,
    width: (text, font, style) => measure(text, font, style).width,
    metrics: (font) => {
      const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = measure('Mg', font, 0);
      return { ascent, descent, lineHeight: ascent + descent };
    },
  };
}

/**
 * Mermaid's configuration for one theme: strict security (no HTML labels, no click handlers), never auto-start, the ELK
 * layout (registered by `MERMAID_LOADER`), named here so a later default change cannot swap it silently; labels wrap at
 * mermaid's default width. `theme: 'base'` set in `initialize()` outranks the default theme of a diagram type, so every
 * colour still comes from the app's tokens (`themeVariables`, `THEME_TOKENS`).
 */
export function mermaidConfig(theme: ResolvedTheme, variables: Record<string, string>): Record<string, unknown> {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    layout: 'elk',
    darkMode: theme === 'dark',
    measurer: labelMeasurer(),
    // Flat, no drop shadow (master decision 2026-09-29); `doc-prose.css` catches the shadows this switch does not.
    themeVariables: { ...variables, fontSize: `${String(DIAGRAM_FONT_PX)}px`, darkMode: theme === 'dark', dropShadow: 'none' },
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The Help figure's role bar (`.node .bar`, `workflow-figure.ts`): 3 wide, 7 in from the left, 8 from top and bottom. */
const ACCENT = { width: 3, inset: 7, block: 8, radius: 1.5 } as const;

/** A node's outline: the first shape mermaid drew for it (a rect for the default shape, a path or polygon otherwise). */
function nodeShape(node: SVGGElement): SVGGraphicsElement | null {
  return node.querySelector<SVGGraphicsElement>(
    ':scope > :is(rect, path, polygon, circle, ellipse),'
      + ' :scope > g:not(.node-accent) > :is(rect, path, polygon, circle, ellipse)',
  );
}

/** The shape's box in the node's own units: a rect's attributes (no layout needed), else `getBBox` (0 when hidden). */
function shapeBox(shape: SVGGraphicsElement): { x: number; y: number; width: number; height: number } | null {
  const attr = (name: string): number => Number.parseFloat(shape.getAttribute(name) ?? '');
  if (shape.localName === 'rect') {
    const box = { x: attr('x'), y: attr('y'), width: attr('width'), height: attr('height') };
    if (Object.values(box).every(Number.isFinite) && box.width > 0 && box.height > 0) return box;
  }
  try {
    const box = shape.getBBox();
    return box.width > 0 && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
  } catch {
    return null;
  }
}

/**
 * Gives every node of a drawn flowchart the Help figure's left accent edge: one `g.node-accent > rect` per `g.node`,
 * placed over the node's outline the way `workflow-figure.ts` places its `.bar` (3 wide, 7 in from the left edge, 8 in
 * from top and bottom, radius 1.5), coloured by `doc-prose.css`. A real element instead of a stroke trick: SVG has no
 * per-side stroke, a dasharray depends on the path's start point and direction (different per shape), and a filter
 * or `box-shadow` does not paint on SVG shapes. Inserted right after the outline, so the label stays on top.
 * Idempotent: a node that already has its accent is left alone. Nodes whose box cannot be measured are skipped.
 */
export function accentMermaidNodes(svg: SVGSVGElement): void {
  for (const node of svg.querySelectorAll<SVGGElement>('g.node')) {
    if (node.querySelector(':scope > g.node-accent')) continue;
    const shape = nodeShape(node);
    const box = shape ? shapeBox(shape) : null;
    if (!shape || !box) continue;
    const height = Math.max(box.height - 2 * ACCENT.block, ACCENT.width);
    const group = svg.ownerDocument.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'node-accent');
    group.setAttribute('aria-hidden', 'true');
    // `getBBox` is in the shape's own units, before its `transform` (a cylinder is drawn translated): the edge takes it too.
    const transform = shape.getAttribute('transform');
    if (transform) group.setAttribute('transform', transform);
    const accent = svg.ownerDocument.createElementNS(SVG_NS, 'rect');
    group.append(accent);
    accent.setAttribute('x', String(box.x + ACCENT.inset));
    accent.setAttribute('y', String(box.y + (box.height - height) / 2));
    accent.setAttribute('width', String(ACCENT.width));
    accent.setAttribute('height', String(height));
    accent.setAttribute('rx', String(ACCENT.radius));
    const anchor: Node | null = shape.parentNode === node ? shape : shape.parentNode;
    node.insertBefore(group, anchor?.nextSibling ?? null);
  }
}

/**
 * Lets assistive technology into a drawn diagram: mermaid 13 marks its SVG `role="img"`, which hides the labels and
 * every focusable node inside it. `graphics-document document` is the role mermaid 12 gave it.
 */
export function exposeDiagram(svg: SVGSVGElement): void {
  svg.setAttribute('role', 'graphics-document document');
}

/** Below this rendered label size a scaled-down diagram is no longer readable (the shared renderer's floor). */
export const MIN_DIAGRAM_LABEL_PX = 12;

/** Mermaid's label size when the SVG's computed one cannot be read (its theme default). */
const MERMAID_DEFAULT_FONT_PX = 16;

/**
 * Whether a drawn diagram keeps its natural width and scrolls sideways instead of scaling to its container: only when
 * scaling `viewBoxWidth` user units into `containerWidth` px would draw its `fontSize` labels below
 * `MIN_DIAGRAM_LABEL_PX`. No input depends on the figure's own rendered width, so applying the answer never changes the
 * next measurement (no layout loop). An unmeasured side (0, NaN) decides nothing: the figure keeps scaling.
 */
export function mermaidKeepsNaturalWidth(viewBoxWidth: number, containerWidth: number, fontSize: number): boolean {
  if (!(viewBoxWidth > 0) || !(containerWidth > 0) || !(fontSize > 0)) return false;
  if (viewBoxWidth <= containerWidth) return false;
  return (fontSize * containerWidth) / viewBoxWidth < MIN_DIAGRAM_LABEL_PX;
}

/**
 * Caps a drawn diagram at its natural width (its `viewBox` width in px), never upscaled: mermaid draws its SVG
 * `width="100%"`, and the `max-width` style its `useMaxWidth` would add does not survive into the page, so a small
 * `viewBox` was stretched to the column (a 365-unit plan figure drawn 738 px wide and 2173 px tall). The cap is a
 * custom property the stylesheet reads (`--mermaid-max-width`, doc-prose.css), so zooming (`zoomDiagram`) still
 * overrides it inline. No `viewBox`: nothing to cap, the figure keeps scaling to its container.
 */
export function capAtNaturalWidth(svg: SVGSVGElement): void {
  const natural = viewBoxWidth(svg);
  if (natural > 0) svg.style.setProperty('--mermaid-max-width', `${String(natural)}px`);
  else svg.style.removeProperty('--mermaid-max-width');
}

/** The width of an SVG's `viewBox` in user units, or 0 when it has none. */
function viewBoxWidth(svg: SVGSVGElement): number {
  const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/);
  const width = Number.parseFloat(parts.at(2) ?? '');
  return parts.length === 4 && Number.isFinite(width) ? width : 0;
}

/**
 * Measures one drawn diagram after render (`.mermaid-svg`, the box holding mermaid's SVG: its `viewBox` width and
 * computed font size against the box's own width) and switches it between the two shapes: scaled to 100 % of the
 * container, or kept at its natural width as a labelled, focusable horizontal scroll region (`data-natural`,
 * `role="region"`, `tabindex="0"`, `aria-label`), the way tables are. Idempotent; it writes only on a change.
 */
export function fitMermaid(scroller: HTMLElement, label: string): void {
  const svg = scroller.querySelector<SVGSVGElement>(':scope > svg');
  const container = scroller.clientWidth;
  if (!svg || !(container > 0)) return; // not laid out (a hidden panel): the resize observer measures once it is
  const fontSize = Number.parseFloat(getComputedStyle(svg).fontSize) || MERMAID_DEFAULT_FONT_PX;
  const natural = viewBoxWidth(svg);
  const keep = mermaidKeepsNaturalWidth(natural, container, fontSize);
  const width = `${natural}px`;
  if (keep) {
    if (scroller.hasAttribute('data-natural') && scroller.getAttribute('aria-label') === label
      && scroller.style.getPropertyValue('--mermaid-natural-width') === width) return;
    scroller.setAttribute('data-natural', '');
    scroller.style.setProperty('--mermaid-natural-width', width);
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('tabindex', '0');
    scroller.setAttribute('aria-label', label);
  } else if (scroller.hasAttribute('data-natural')) {
    scroller.removeAttribute('data-natural');
    scroller.style.removeProperty('--mermaid-natural-width');
    scroller.removeAttribute('role');
    scroller.removeAttribute('tabindex');
    scroller.removeAttribute('aria-label');
  }
}
