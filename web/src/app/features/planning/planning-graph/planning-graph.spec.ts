import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import type { SpecEdge } from '../../../../../../core/src/files';
import type { PlanningModel } from '../../../../../../core/src/planning';
import { type GraphLens, planningGraph, type RelationRef } from '../../../../../../core/src/relations';
import emptyMaster from '../../../../../../core/fixtures/empty-master.planning.golden.json';
import harbor from '../../../../../../core/fixtures/harbor.planning.golden.json';
import lantern from '../../../../../../core/fixtures/lantern.planning.golden.json';
import milestoneLines from '../../../../../../core/fixtures/milestone-lines.planning.golden.json';
import { ThemeService } from '../../../core/theme.service';
import { CATALOGUES, LANGS } from '../../../../i18n/catalogues';
import en from '../../../../i18n/en.json';
import { DetailSelection } from '../../../layout/detail-sidebar/selection';
import { ShellState } from '../../../layout/shell/shell-state.service';
import { MERMAID_LOADER, type MermaidApi } from '../../../shared/ui/doc-prose/mermaid';
import { graphSource, type GraphLabels } from './graph-source';
import { PlanningGraph } from './planning-graph';

// T23 · ISC-170: the graph lens draws Milestone → Feature → Spec with the pinned mermaid, offline. The counted state is
// core's default (`Alle`, archived drawn, bundles collapsed); its node and edge numbers are the golden's own, and the
// mermaid text the view generates defines exactly those nodes and links. jsdom has no layout, so mermaid itself cannot
// draw here: the count is taken on the generated mermaid text, and a fake renderer (one `g.node` per defined node, the
// `data-id` mermaid gives it) proves the view wires every drawn node to its object. Probe:
// `bun run --cwd web test -- --filter "planning-graph"`.

const FIXTURES = {
  'empty-master': emptyMaster,
  harbor,
  lantern,
  'milestone-lines': milestoneLines,
} as unknown as Record<string, PlanningModel>;

/** The counted state of ISC-170 per golden (nodes / edges), as plan.md names it. */
const COUNTED: Record<string, readonly [number, number]> = {
  harbor: [19, 16],
  'milestone-lines': [9, 6],
  lantern: [4, 2],
  'empty-master': [1, 0],
};

const LABELS: GraphLabels = {
  noMilestone: 'No milestone',
  archived: 'Archived',
  stage: (stage) => stage,
  bundle: (kind, count) => `${String(count)} ${kind}`,
  lane: (lane) => lane ?? 'No milestone',
};

const NODE_LINE = /^\s*([A-Za-z0-9_]+)(?:\(\[|\[|\()"/u;
const LINK_LINE = /^\s*([A-Za-z0-9_]+) (?:(se\d+)@)?(---|-\.->|-->) ([A-Za-z0-9_]+)\s*$/u; // single-core: allow — a mermaid link arrow, not the frontmatter delimiter

interface Link {
  readonly from: string;
  readonly to: string;
  readonly id: string | undefined;
  readonly arrow: string;
}

/** The node ids the mermaid text defines, in order, and its links as `from>to` (with each link's edge id and arrow). */
function parse(source: string): { nodes: string[]; links: string[]; edges: Link[] } {
  const nodes: string[] = [];
  const edges: Link[] = [];
  for (const line of source.split('\n')) {
    const node = NODE_LINE.exec(line);
    if (node) nodes.push(node[1]);
    const link = LINK_LINE.exec(line);
    if (link) edges.push({ from: link[1], id: link[2], arrow: link[3], to: link[4] });
  }
  return { nodes, links: edges.map((e) => `${e.from}>${e.to}`), edges };
}

/**
 * Draws one `g.node` per defined node and one `g.edge` per link as mermaid 13 writes them: both carry the source's id as
 * `data-id` (an edge without one a generated `L_…`), and an arrow's head is a `path.marker` beside its line.
 */
class FakeMermaid implements MermaidApi {
  readonly sources: string[] = [];
  initialize(): void {
    /* nothing to configure in a fake */
  }
  render(id: string, source: string): Promise<{ svg: string }> {
    this.sources.push(source);
    const { nodes, edges } = parse(source);
    const paths = edges.map((e, i) => {
      const head = e.arrow === '---' ? '' : '<path class="marker" d="M10,0L0,5L0,-5Z"></path>'; // single-core: allow — a mermaid open link, not the frontmatter delimiter
      return `<g class="edge flowchart-link" data-id="${e.id ?? `L_${e.from}_${e.to}_${String(i)}`}"><path d="M0,0L10,0"></path>${head}</g>`;
    });
    const drawn = nodes.map((n) => `<g class="node" data-id="${n}"><rect width="10" height="10"></rect></g>`);
    return Promise.resolve({ svg: `<svg data-icon-exempt id="${id}" role="img" viewBox="0 0 100 100">${paths.join('')}${drawn.join('')}</svg>` });
  }
}

/** Harbor with two spec edges as the stub's `X-Spectant-Stub-Edges` serves them: 009 waits on 002 (open), 002 on 006 (met). */
const edged = (): PlanningModel => {
  const edge = (from: string, to: string, state: 'open' | 'met'): SpecEdge => ({ fromSpec: from, fromKind: 'claim', fromId: 'ISC-1', toSpec: to, state });
  return { ...(harbor as unknown as PlanningModel), specEdges: [edge('009', '002', 'open'), edge('002', '006', 'met')] };
};
const arrows = (el: HTMLElement): SVGGElement[] => [...el.querySelectorAll<SVGGElement>('[data-graph-frame] g.edge[data-spec-edge]')];

class FakeSelection {
  readonly current = signal<RelationRef | null>(null);
  readonly selected = this.current.asReadonly();
  readonly picks: RelationRef[] = [];
  dock(): void {
    throw new Error('the graph never docks the sidebar');
  }
  select(ref: RelationRef): Promise<boolean> {
    this.picks.push(ref);
    this.current.set(ref);
    return Promise.resolve(true);
  }
}

@Component({ imports: [PlanningGraph], template: `<app-planning-graph [model]="model()" />` })
class Host {
  readonly model = signal<PlanningModel>(harbor as unknown as PlanningModel);
}

interface Rendered {
  el: HTMLElement;
  mermaid: FakeMermaid;
  selection: FakeSelection;
  router: Router;
  settle: () => Promise<void>;
}

async function render(
  model: PlanningModel,
  url = '/w/harbor/planning/graph',
  { selected = null, loaded = Promise.resolve() }: { selected?: RelationRef | null; loaded?: Promise<void> } = {},
): Promise<Rendered> {
  const selection = new FakeSelection();
  selection.current.set(selected);
  const mermaid = new FakeMermaid();
  TestBed.configureTestingModule({
    imports: [
      TranslocoTestingModule.forRoot({
        langs: CATALOGUES,
        translocoConfig: { availableLangs: [...LANGS], defaultLang: 'en' },
        preloadLangs: true,
      }),
    ],
    providers: [
      provideRouter([{ path: '**', children: [] }]),
      { provide: DetailSelection, useValue: selection },
      { provide: ShellState, useValue: { tier: signal('wide'), ws: signal('harbor') } },
      { provide: ThemeService, useValue: { resolved: signal('light') } },
      { provide: MERMAID_LOADER, useValue: () => loaded.then(() => mermaid) },
    ],
  });
  const router = TestBed.inject(Router);
  await router.navigateByUrl(url);
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.model.set(model);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  await settle();
  return { el: fixture.nativeElement as HTMLElement, mermaid, selection, router, settle };
}

const drawn = (el: HTMLElement): SVGGElement[] => [...el.querySelectorAll<SVGGElement>('[data-graph-frame] g.node')];
const nextDue = (model: PlanningModel): RelationRef | 'all' => {
  const next = model.milestones.find((m) => m.state !== 'complete');
  return next === undefined ? 'all' : (`milestone:${next.slug}` as RelationRef);
};

describe('planning-graph', () => {
  for (const [name, model] of Object.entries(FIXTURES)) {
    it(`${name}: the counted state equals the golden, and the mermaid text defines exactly those nodes and links`, () => {
      const lens: GraphLens = planningGraph(model);
      expect([lens.nodes.length, lens.edges.length]).toEqual(COUNTED[name]);
      const { nodes, links } = parse(graphSource(lens, LABELS));
      expect(nodes).toEqual(lens.nodes.map((n) => n.id));
      expect(links).toEqual(lens.edges.map((e) => `${e.from}>${e.to}`));
    });

    it(`${name}: drawn at ?m=all with archived specs on, every node of the golden is a focusable button naming its object`, async () => {
      const r = await render(model, '/w/harbor/planning/graph?m=all');
      const archived = r.el.querySelector<HTMLButtonElement>('[data-filter="archived"]');
      expect(archived?.getAttribute('aria-pressed')).toBe('false');
      archived?.click();
      await r.settle();
      expect(archived?.getAttribute('aria-pressed')).toBe('true');
      const lens = planningGraph(model);
      const nodes = drawn(r.el);
      expect(nodes.length).toBe(lens.nodes.length);
      expect(nodes.map((n) => n.getAttribute('data-node'))).toEqual(lens.nodes.map((n) => n.id));
      nodes.forEach((node, i) => {
        const want = lens.nodes[i];
        expect(node.getAttribute('data-ref')).toBe(want.ref);
        expect(node.getAttribute('tabindex')).toBe(want.ref === null && want.kind !== 'bundle' ? null : '0');
        if (want.ref !== null || want.kind === 'bundle') {
          expect(node.getAttribute('role')).toBe('button');
          expect(node.getAttribute('aria-label') ?? '').not.toBe('');
        }
      });
      expect(r.mermaid.sources.at(-1)?.startsWith('flowchart LR')).toBe(true);
    });
  }

  it('defaults to the next due milestone with archived specs hidden, and draws what core derives for that state', async () => {
    const model = harbor as unknown as PlanningModel;
    const r = await render(model);
    const milestone = nextDue(model);
    const lens = planningGraph(model, { milestone, archived: false });
    expect(drawn(r.el).map((n) => n.getAttribute('data-node'))).toEqual(lens.nodes.map((n) => n.id));
    const pressed = r.el.querySelector('[data-m][aria-pressed="true"]');
    expect(pressed?.getAttribute('data-m')).toBe(milestone === 'all' ? 'all' : milestone.slice('milestone:'.length));
    expect(r.el.querySelector('[data-filter="edges"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a selection closed before the graph is drawn gives its node the focus once it is; a redraw keeps it there', async () => {
    const ref: RelationRef = 'milestone:harbor-0-9';
    let load = (): void => undefined;
    const loaded = new Promise<void>((resolve) => (load = resolve));
    const r = await render(harbor as unknown as PlanningModel, '/w/harbor/planning/graph?m=all', { selected: ref, loaded });
    expect(drawn(r.el)).toEqual([]);
    r.selection.current.set(null);
    await r.settle();
    load();
    await r.settle();
    const focused = (): string | null => document.activeElement?.getAttribute('data-ref') ?? null;
    expect(focused()).toBe(ref);
    const before = document.activeElement;
    r.el.querySelector<HTMLButtonElement>('[data-m="harbor-0-9"]')?.click();
    await r.settle();
    expect(document.activeElement).not.toBe(before);
    expect(focused()).toBe(ref);
  });

  it('a graph drawn late never takes the focus from an element that has it, nor without a closed selection', async () => {
    const ref: RelationRef = 'milestone:harbor-0-9';
    let load = (): void => undefined;
    const loaded = new Promise<void>((resolve) => (load = resolve));
    const r = await render(harbor as unknown as PlanningModel, '/w/harbor/planning/graph?m=all', { selected: ref, loaded });
    r.selection.current.set(null);
    await r.settle();
    const pill = r.el.querySelector<HTMLElement>('[data-m="all"]');
    pill?.focus();
    load();
    await r.settle();
    expect(drawn(r.el).length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(pill);
  });

  it('a node click and Enter select its object; the selected node carries the selection look; the graph never docks', async () => {
    const r = await render(harbor as unknown as PlanningModel, '/w/harbor/planning/graph?m=all&sel=x');
    const spec = drawn(r.el).find((n) => n.getAttribute('data-ref')?.startsWith('spec:'));
    const feature = drawn(r.el).find((n) => n.getAttribute('data-ref')?.startsWith('feature:'));
    expect(spec).toBeDefined();
    spec?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await r.settle();
    expect(r.selection.picks).toEqual([spec?.getAttribute('data-ref')]);
    expect(drawn(r.el).find((n) => n.getAttribute('data-ref') === spec?.getAttribute('data-ref'))?.getAttribute('data-selected')).toBe('node');
    expect(r.el.querySelector('[data-graph]')?.hasAttribute('data-has-selection')).toBe(true);
    feature?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await r.settle();
    expect(r.selection.picks.at(-1)).toBe(feature?.getAttribute('data-ref'));
  });

  it('a bundle click draws its features in place of the bundle, and "Bundle again" folds them', async () => {
    const model = harbor as unknown as PlanningModel;
    const r = await render(model, '/w/harbor/planning/graph?m=all');
    const bundle = drawn(r.el).find((n) => n.hasAttribute('data-bundle'));
    expect(bundle).toBeDefined();
    const id = bundle?.getAttribute('data-node') ?? '';
    bundle?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await r.settle();
    const open = planningGraph(model, { archived: false, expand: [id] });
    expect(drawn(r.el).map((n) => n.getAttribute('data-node'))).toEqual(open.nodes.map((n) => n.id));
    expect(r.selection.picks).toEqual([]);
    r.el.querySelector<HTMLButtonElement>('[data-rebundle]')?.click();
    await r.settle();
    expect(drawn(r.el).some((n) => n.getAttribute('data-node') === id)).toBe(true);
  });

  it('the pills write ?m=, the legend names the four line kinds, and "Read as a tree" keeps ?sel=', async () => {
    const r = await render(harbor as unknown as PlanningModel, '/w/harbor/planning/graph?sel=spec%3A001');
    r.el.querySelector<HTMLButtonElement>('[data-m="all"]')?.click();
    await r.settle();
    expect(r.router.routerState.snapshot.root.queryParamMap.get('m')).toBe('all');
    const legend = r.el.querySelector('[data-graph-legend]')?.textContent ?? '';
    for (const key of ['contains', 'open', 'met', 'bundle'] as const) expect(legend).toContain(en.planning.graph.legend[key]);
    const tree = r.el.querySelector<HTMLAnchorElement>('a[data-as-tree]');
    expect(tree?.getAttribute('href')).toContain('/w/harbor/planning/tree');
    expect(tree?.getAttribute('href')).toContain('sel=spec');
    expect(r.el.querySelector('[data-graph] ui-diagram-toolbar')).not.toBeNull();
  });

  // T33 · ISC-170.1 (spec 025): spec edges are arrows between spec nodes, an open one drawn otherwise than a met one;
  // without spec edges the graph has no such arrow. The drawing itself is mermaid's (T34 checks it in a browser); here
  // the source names each arrow and its line, and the view marks each drawn path with its state and name.
  describe('spec edges (ISC-170.1)', () => {
    it('edges: each spec edge is one arrow, open dotted and violet-dashed, met solid and muted, each with its own arrowhead and a name', async () => {
      const model = edged();
      const lens = planningGraph(model, { archived: false });
      const want = lens.edges.filter((e) => e.kind === 'spec-edge');
      expect(want.map((e) => `${e.from}>${e.to}:${e.state ?? ''}`)).toEqual(['s_009>s_002:open', 's_002>s_006:met']);
      const source = parse(graphSource(lens, LABELS)).edges.filter((e) => e.id !== undefined);
      expect(source.map((e) => `${e.from}>${e.to} ${e.arrow}`)).toEqual(['s_009>s_002 -.->', 's_002>s_006 -->']);

      const r = await render(model, '/w/harbor/planning/graph?m=all');
      const drawnArrows = arrows(r.el);
      expect(drawnArrows.map((p) => p.getAttribute('data-spec-edge'))).toEqual(['open', 'met']);
      const [open, met] = drawnArrows;
      expect(open.getAttribute('aria-label')).toBe(`009 waits on 002, ${en.planning.graph.legend.open}`);
      expect(met.getAttribute('aria-label')).toBe(`002 waits on 006, ${en.planning.graph.legend.met}`);
      expect(open.querySelector('title')?.textContent).toBe(open.getAttribute('aria-label'));
      // The line and its own arrowhead both sit in the marked group, where planning-graph.css colours them.
      for (const arrow of drawnArrows) expect(arrow.querySelectorAll(':scope > path.marker').length).toBe(1);
      // Interactive nodes inside an `img` are hidden from assistive technology.
      expect(r.el.querySelector('[data-graph-frame] > svg')?.getAttribute('role')).toBe('graphics-document document');
      // Containment keeps mermaid's plain line: never marked as a spec edge.
      expect(r.el.querySelectorAll('[data-graph-frame] g.edge').length).toBe(lens.edges.length);
    });

    it('edges: the "Spec edges" chip hides every arrow and every ghost node, and shows them again', async () => {
      const r = await render(edged(), '/w/harbor/planning/graph?m=harbor-1-0');
      expect(arrows(r.el).length).toBe(1);
      expect(drawn(r.el).some((n) => n.getAttribute('data-node') === 's_006')).toBe(true);
      const chip = r.el.querySelector<HTMLButtonElement>('[data-filter="edges"]');
      chip?.click();
      await r.settle();
      expect(chip?.getAttribute('aria-pressed')).toBe('false');
      expect(arrows(r.el)).toEqual([]);
      expect(r.mermaid.sources.at(-1)).not.toMatch(/se\d+@/u);
      expect(drawn(r.el).some((n) => n.getAttribute('data-node') === 's_006')).toBe(false);
      chip?.click();
      await r.settle();
      expect(arrows(r.el).length).toBe(1);
    });

    it('edges: a workspace without spec edges draws no spec-edge arrow', async () => {
      for (const model of Object.values(FIXTURES)) {
        expect(parse(graphSource(planningGraph(model), LABELS)).edges.filter((e) => e.id !== undefined)).toEqual([]);
      }
      const r = await render(harbor as unknown as PlanningModel, '/w/harbor/planning/graph?m=all');
      expect(drawn(r.el).length).toBeGreaterThan(0);
      expect(arrows(r.el)).toEqual([]);
    });

    it('edges: a blocker outside the drawn lane is a dimmed ghost node "006 ↗ <lane>", selectable like any spec', async () => {
      const r = await render(edged(), '/w/harbor/planning/graph?m=harbor-1-0');
      const source = r.mermaid.sources.at(-1) ?? '';
      expect(source).toContain(`s_006("006 ↗ ${en.planning.tree.noMilestone}`);
      expect(source).toContain('class s_006 n-ghost');
      const ghost = drawn(r.el).find((n) => n.getAttribute('data-node') === 's_006');
      expect(ghost?.getAttribute('role')).toBe('button');
      expect(ghost?.getAttribute('aria-label')).toContain('006 ↗');
      ghost?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await r.settle();
      expect(r.selection.picks).toEqual(['spec:006']);
    });
  });
});
