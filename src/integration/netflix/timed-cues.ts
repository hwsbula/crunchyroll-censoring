import { parseCaptions } from '../../core/captions.ts';
import { LIMITS } from '../../core/settings.ts';

export interface TimedSpan {
  from: number;
  to: number;
  start: number;
  end: number;
}
export type TimedLine = { start: number; end: number; text: string; spans?: TimedSpan[] };

export function spokenInterval(
  cue: TimedLine,
  from: number,
  to: number,
): { start: number; end: number } {
  let cursor = from;
  let first: number | undefined;
  let last = 0;
  for (const span of cue.spans ?? []) {
    if (span.to <= from || span.from >= to) continue;
    if (cue.text.slice(cursor, span.from).trim()) return cue;
    first ??= span.start;
    last = Math.max(last, span.end);
    cursor = Math.max(cursor, span.to);
  }
  return first !== undefined && !cue.text.slice(cursor, to).trim()
    ? { start: first, end: last }
    : cue;
}

function imscTime(value: string, tickRate: number): number {
  const ticks = /^(\d+(?:\.\d+)?)t$/.exec(value);
  if (ticks && tickRate > 0) return Number(ticks[1]) / tickRate;
  const seconds = /^(\d+(?:\.\d+)?)s$/.exec(value);
  if (seconds) return Number(seconds[1]);
  if (/^\d{2,}:[0-5]\d:[0-5]\d(?:\.\d+)?$/.test(value))
    return value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return NaN;
}

export async function timedLines(source: string): Promise<TimedLine[]> {
  if (/^\uFEFF?WEBVTT(?:[ \t]|\r?$)/m.test(source)) {
    if (/^X-TIMESTAMP-MAP\s*=/im.test(source)) throw new Error('Mapped WebVTT is unsupported.');
    return (await parseCaptions(source, 'vtt')).cues.map((cue) => {
      const line: TimedLine = { start: cue.start, end: cue.end, text: cue.text };
      const spans: TimedSpan[] = [];
      let from = 0,
        position = 0,
        start = cue.start;
      for (const tag of cue.sourceText.matchAll(/<((?:\d+:)?[0-5]\d:[0-5]\d\.\d{3})>/g)) {
        const end = tag[1]!.split(':').reduce((value, part) => value * 60 + Number(part), 0);
        if (end <= start || end >= cue.end) return line;
        while (position < cue.map.length && cue.map[position]![0] < tag.index) position++;
        if (position > from) spans.push({ from, to: position, start, end });
        from = position;
        start = end;
      }
      if (start !== cue.start) {
        if (from < cue.text.length) spans.push({ from, to: cue.text.length, start, end: cue.end });
        line.spans = spans;
      }
      return line;
    });
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Unsupported XML declaration.');
  const document = new DOMParser().parseFromString(source, 'application/xml');
  const root = document.documentElement;
  const ns = 'http://www.w3.org/ns/ttml';
  const parameters = ns + '#parameter';
  const tickRate = Number(root.getAttributeNS(parameters, 'tickRate'));
  if (
    root.localName !== 'tt' ||
    root.namespaceURI !== ns ||
    (root.hasAttributeNS(parameters, 'timeBase') &&
      root.getAttributeNS(parameters, 'timeBase') !== 'media')
  )
    throw new Error('Unsupported caption format or timebase.');
  const paragraphs = root.getElementsByTagNameNS(ns, 'p');
  if (!paragraphs.length || paragraphs.length > LIMITS.cues)
    throw new Error('Unsupported cue count.');
  const result: TimedLine[] = [];
  for (const p of paragraphs) {
    if (!p.hasAttribute('begin')) continue;
    const start = imscTime(p.getAttribute('begin')!, tickRate);
    const end = p.hasAttribute('end')
      ? imscTime(p.getAttribute('end')!, tickRate)
      : start + imscTime(p.getAttribute('dur') ?? '', tickRate);
    if (!(start >= 0 && end > start && end <= 86400)) throw new Error('Unsupported cue timing.');
    for (let parent = p.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (
        ['begin', 'end', 'dur', 'timeContainer'].some((attribute) =>
          parent!.hasAttribute(attribute),
        )
      )
        throw new Error('Unsupported inherited timing.');
    }
    if (p.hasAttribute('timeContainer')) throw new Error('Unsupported cue timing.');
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let text = '';
    const spans: TimedSpan[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) text += node.data;
      else if (node instanceof Element) {
        if (
          node.namespaceURI !== ns ||
          !['span', 'br'].includes(node.localName) ||
          node.hasAttribute('timeContainer')
        )
          throw new Error('Unsupported timed text markup.');
        if (['begin', 'end', 'dur'].some((attr) => (node as Element).hasAttribute(attr))) {
          if (node.parentElement !== p || node.localName !== 'span' || node.childElementCount)
            throw new Error('Unsupported nested span timing.');
          const begin = start + imscTime(node.getAttribute('begin') ?? '0s', tickRate);
          const finish = node.hasAttribute('end')
            ? start + imscTime(node.getAttribute('end')!, tickRate)
            : begin + imscTime(node.getAttribute('dur') ?? '', tickRate);
          if (!(
            begin >= start &&
            finish > begin &&
            finish <= end &&
            begin >= (spans.at(-1)?.end ?? start)
          ))
            throw new Error('Unsupported span timing.');
          spans.push({
            from: text.length,
            to: text.length + node.textContent.length,
            start: begin,
            end: finish,
          });
        }
        if (node.localName === 'br') text += '\n';
      }
      if (text.length > 8000) throw new Error('Unsupported cue size.');
    }
    if (text.trim()) result.push({ start, end, text, ...(spans.length ? { spans } : {}) });
  }
  if (!result.length) throw new Error('No timed lines.');
  return result;
}

export const normalizeCue = (text: string): string => text.replace(/\s+/g, ' ').trim();
