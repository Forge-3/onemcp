import { NodeHtmlMarkdown } from 'node-html-markdown';
import { HTMLElement, parse } from 'node-html-parser';

/** Elements that are layout or decoration, not content an agent should read. */
const DROP = [
  'script',
  'style',
  'svg',
  'template',
  '[aria-hidden="true"]',
  '.skip',
  'header.nav',
  'footer',
  '.filters',
  '.feature-art',
  // Decorative step numbers; the lists are already ordered.
  '.problem-grid .num',
  '.tools .step',
  '.pipeline small',
  '.start-grid h3 span',
].join(', ');

const meta = (doc: HTMLElement, selector: string) =>
  doc.querySelector(selector)?.getAttribute('content') ?? '';

/** YAML double-quoted scalar (JSON strings are valid YAML). */
const yaml = (v: string) => JSON.stringify(v);

const escapeHtml = (t: string) =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cellText = (el: HTMLElement) => el.text.trim().replace(/\s+/g, ' ');

/** The comparison grid is a role="table" of divs; give the converter a real table. */
function realTables(main: HTMLElement): void {
  for (const grid of main.querySelectorAll('[role="table"]')) {
    const rows = grid
      .querySelectorAll('[role="row"]')
      .map((row) => row.childNodes.filter((n) => n instanceof HTMLElement).map(cellText));
    const [head, ...body] = rows;
    if (!head) continue;
    // An empty header cell collapses the column in Markdown; a no-break space keeps it.
    const tr = (cells: string[], tag: 'th' | 'td') =>
      `<tr>${cells.map((c) => `<${tag}>${escapeHtml(c) || '\u00a0'}</${tag}>`).join('')}</tr>`;
    grid.replaceWith(
      `<table><thead>${tr(head, 'th')}</thead><tbody>${body.map((r) => tr(r, 'td')).join('')}</tbody></table>`,
    );
  }
}

/** Term lists read better as "**term**: description" paragraphs. */
function flattenDefinitions(main: HTMLElement): void {
  for (const dl of main.querySelectorAll('dl')) {
    const items = dl.querySelectorAll('div').map((d) => {
      const dt = d.querySelector('dt');
      const dd = d.querySelector('dd');
      return `<li><strong>${escapeHtml(dt ? cellText(dt) : '')}</strong>: ${escapeHtml(dd ? cellText(dd) : '')}</li>`;
    });
    dl.replaceWith(`<ul>${items.join('')}</ul>`);
  }
}

/**
 * Visual layout glues words together (`<strong>4</strong><span>tools</span>`, chips, line breaks in
 * headings). Separate adjacent elements with a space and turn heading breaks into spaces.
 */
function separateInline(main: HTMLElement): void {
  for (const br of main.querySelectorAll('h1 br, h2 br, h3 br, .cta-title br')) br.replaceWith(' ');
  for (const el of main.querySelectorAll('*')) {
    const next = el.nextElementSibling;
    if (next && el.nextSibling === next) el.insertAdjacentHTML('afterend', ' ');
  }
}

/** Catalog cards are headings, captions and badges; one line per source reads better. */
function flattenCards(main: HTMLElement): void {
  for (const li of main.querySelectorAll('.cards li')) {
    const name = cellText(li.querySelector('h3') ?? li);
    const desc = cellText(li.querySelector('p') ?? li);
    const count = li.querySelector('.card-foot div');
    const label = count?.querySelector('small');
    const n = count
      ? cellText(count)
          .replace(label ? cellText(label) : '', '')
          .trim()
      : '';
    const sample = cellText(li.querySelector('code') ?? li);
    const cost = cellText(li.querySelector('em') ?? li);
    li.set_content(
      `<strong>${escapeHtml(name)}</strong>: ${escapeHtml(desc)} · ${n} ${escapeHtml(label ? cellText(label) : '')} · <code>${escapeHtml(sample)}</code> · ${escapeHtml(cost)}`,
    );
  }
}

/** Headings inside list items render as "1. ### Title"; keep them as bold lead-ins instead. */
function headingsInLists(main: HTMLElement): void {
  for (const h of main.querySelectorAll('li h3')) {
    h.replaceWith(`<p><strong>${escapeHtml(cellText(h))}</strong></p>`);
  }
}

/** Every <pre> becomes a plain fenced block (a bare <pre> without <code> would not be fenced at all). */
function fenceBarePre(main: HTMLElement): void {
  for (const pre of main.querySelectorAll('pre')) {
    // Drop syntax-highlighting markup; the fence only needs the text.
    pre.set_content(`<code>${escapeHtml(pre.text)}</code>`);
  }
}

/** Strips indentation the HTML source left at line starts, outside fenced code blocks. */
function trimIndent(md: string): string {
  let fenced = false;
  return md
    .split('\n')
    .map((line) => {
      if (line.startsWith('```')) fenced = !fenced;
      return fenced ? line.trimEnd() : line.trim();
    })
    .join('\n');
}

/**
 * Markdown version of a built landing page, served to agents that send `Accept: text/markdown`.
 * Layout mirrors Cloudflare's Markdown for Agents: YAML frontmatter from meta tags, then the main content.
 */
export function pageToMarkdown(html: string, origin: string): string {
  // <pre> is parsed as markup (not raw text) so its <code> child and highlighting spans are visible.
  const doc = parse(html, { blockTextElements: { script: true, style: true } });
  const main = doc.querySelector('main');
  if (!main) throw new Error('site: page has no <main>');
  for (const el of main.querySelectorAll(DROP)) el.remove();
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';
  // Absolute links, so the document still works when an agent reads it out of context.
  for (const a of main.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('/')) a.setAttribute('href', origin + href);
    else if (href.startsWith('#')) a.setAttribute('href', canonical + href);
  }
  realTables(main);
  flattenDefinitions(main);
  flattenCards(main);
  headingsInLists(main);
  fenceBarePre(main);
  separateInline(main);

  const front = [
    '---',
    `title: ${yaml(doc.querySelector('title')?.text.trim() ?? '')}`,
    `description: ${yaml(meta(doc, 'meta[name="description"]'))}`,
    `url: ${yaml(canonical)}`,
    `lang: ${yaml(doc.querySelector('html')?.getAttribute('lang') ?? '')}`,
    '---',
  ].join('\n');

  const body = trimIndent(
    NodeHtmlMarkdown.translate(main.innerHTML, { bulletMarker: '-', maxConsecutiveNewlines: 2 }),
  ).trim();
  return `${front}\n\n${body}\n`;
}
