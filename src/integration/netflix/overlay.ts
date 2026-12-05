import type { Match } from '../../core/types.ts';
import { findMatches } from '../../core/matcher.ts';
import { redactDisplaySegments } from '../caption-display.ts';

type Part = { node: Text | null; source: string };
type Edit = { source: string; applied: string };

// Only the title-owned video sibling and the span/BR hierarchy confirmed on
// Netflix. Work with text nodes so React's element identities and styles survive.
export class NetflixOverlay {
  private edits = new Map<Text, Edit>();
  private terms: readonly string[] = [];
  private rendered = new WeakMap<
    Element,
    { source: string; output: string[]; parts: string[]; policy: string }
  >();

  setTerms(terms: readonly string[]): void {
    this.terms = terms;
    this.rendered = new WeakMap();
  }

  private restoreExcept(keep: Set<Text>): void {
    for (const [node, edit] of this.edits) {
      if (keep.has(node)) continue;
      if (node.data === edit.applied) node.data = edit.source;
      this.edits.delete(node);
    }
  }

  restore(): void {
    this.restoreExcept(new Set());
    this.rendered = new WeakMap();
  }

  private parts(group: Element): Part[] | null {
    const parts: Part[] = [];
    let size = 0;
    let visited = 0;
    const visit = (node: Node): boolean => {
      if (++visited > 512) return false;
      if (node instanceof Text) {
        const saved = this.edits.get(node);
        const source = saved && node.data === saved.applied ? saved.source : node.data;
        size += source.length;
        parts.push({ node, source });
        return size <= 8000;
      }
      if (node instanceof HTMLBRElement) {
        parts.push({ node: null, source: '\n' });
        return true;
      }
      return node instanceof HTMLSpanElement && Array.from(node.childNodes).every(visit);
    };
    return Array.from(group.childNodes).every(visit) ? parts : null;
  }

  originalLine(group: Element): string | undefined {
    return this.parts(group)
      ?.map((part) => part.source)
      .join('')
      .trim();
  }

  apply(
    root: HTMLElement,
    review?: (source: string) => Match[] | null,
  ): 'watching' | 'waiting' | 'unsupported' {
    const layers = root.querySelectorAll(':scope > .player-timedtext');
    const groups = layers[0]?.children;
    if (layers.length !== 1 || !groups?.length) {
      this.restore();
      return layers.length > 1 ? 'unsupported' : 'waiting';
    }
    const keep = new Set<Text>();
    let hasText = false;
    const lines = [];
    if (groups.length > 24) {
      this.restore();
      return 'unsupported';
    }
    for (const group of groups) {
      const parts = group.matches('div.player-timedtext-text-container') ? this.parts(group) : null;
      if (!parts) {
        this.restore();
        return 'unsupported';
      }
      lines.push({ group, parts });
    }
    for (const { group, parts } of lines) {
      const strings = parts.map((part) => part.source);
      const source = strings.join('');
      if (!source.trim()) continue;
      hasText = true;
      const matches = review?.(source);
      const policy = matches?.map((m) => m.start + '-' + m.end).join(',') ?? 'terms';
      let cached = this.rendered.get(group);
      if (
        !cached ||
        cached.source !== source ||
        cached.policy !== policy ||
        cached.parts.length !== parts.length ||
        cached.parts.some((s, i) => s !== strings[i])
      ) {
        cached = {
          source,
          policy,
          parts: strings,
          output: redactDisplaySegments(strings, matches ?? findMatches(source, this.terms)),
        };
        this.rendered.set(group, cached);
      }
      parts.forEach(({ node, source }, i) => {
        if (!node) return;
        const applied = cached.output[i]!;
        if (applied === source) return;
        keep.add(node);
        this.edits.set(node, { source, applied });
        if (node.data !== applied) node.data = applied;
      });
    }
    this.restoreExcept(keep);
    return hasText ? 'watching' : 'waiting';
  }
}
