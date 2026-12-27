// Content JSON to the Course workbook layout. Deterministic: the model never decides layout.
// The theme is theme/course.css, a copy of the approved Phase 3 theme; FLOW lets Chrome break its fixed pages.
import { readFileSync } from 'node:fs';

const THEME = readFileSync(new URL('../theme/course.css', import.meta.url), 'utf8');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// A CSS string: everything but letters, digits and spaces becomes an escape, so a title cannot leave it.
const cssString = (s) => `"${String(s).replace(/[^\p{L}\p{N} ]/gu, (c) => `\\${c.codePointAt(0).toString(16)} `)}"`;

const HEAD_FONT = `font-family:"Avenir Next","Helvetica Neue",Helvetica,Arial,sans-serif;font-size:9pt`;
const pageRules = (name, right, left) => `
@page ${name}{size:A4;margin:22mm 15mm 24mm 20mm}
@page ${name}:right{@top-right{content:${cssString(right)};${HEAD_FONT};vertical-align:bottom;padding-bottom:3mm}@bottom-right{content:counter(page);${HEAD_FONT};font-weight:700}}
@page ${name}:left{@top-left{content:${cssString(left)};${HEAD_FONT};vertical-align:bottom;padding-bottom:3mm}@bottom-left{content:counter(page);${HEAD_FONT};font-weight:700}}`;

const FLOW = `
.page{page:fixed}
@page fixed{size:A4;margin:0}
.flow{--cols:var(--col-main) var(--col-side);break-before:page}
.flow .m{grid-column:1}.flow .s{grid-column:2}
.flow .opener{break-after:page}
.flow h2,.flow h3{break-after:avoid}
.flow p{orphans:2;widows:2}
.flow .callout,.flow .summary,.flow .tips li,.flow .field,.flow .toc .row,.flow tr{break-inside:avoid}
.flow .whole{break-inside:avoid}
.flow>.sec:nth-last-child(2){margin-bottom:0}
.goals{margin:var(--s6) 0 var(--s6)}
.toc a{color:inherit;text-decoration:none}
.toc .row.ch{break-after:avoid}
.toc .row .pn{min-width:9mm;text-align:right}
.art{height:var(--fr-cover-h);width:var(--fr-cover-w)}
.probe{position:absolute;width:1px;height:1px;display:block}
.at{position:relative;height:0}
`;

// Abstract cover art in the theme's colours: this demo has no pictures.
const COVER_ART = `<svg class="art" viewBox="0 0 160 120"><rect class="bgt" width="160" height="120"/><rect class="a1" x="22" y="68" width="24" height="52"/><rect class="a2" x="52" y="50" width="24" height="70"/><rect class="a3" x="82" y="32" width="24" height="88"/><rect class="a4" x="112" y="16" width="24" height="104"/><circle class="a6" cx="34" cy="50" r="7"/></svg>`;

const row = (kind, id, label, pageOf) => `<div class="row ${kind}"><a class="lbl" href="#${id}">${label}</a><span class="dots"></span><span class="pn">${pageOf[id] ?? 0}</span></div>`;
const block = (main, side = '', whole = false) => `<div class="sec${whole ? ' whole' : ''}"><div class="m">${main}</div>${side ? `<div class="s">${side}</div>` : ''}</div>`;
const callout = (label, text, key = false) => `<div class="callout${key ? ' key' : ''}"><span class="lab">${label}</span>${esc(text)}</div>`;
const each = (items, f) => items.map(f).join('');

function chapterHtml(info, c, i, mark) {
  const n = i + 1;
  const opener = `<div class="opener" id="c${i}">${mark(`c${i}`)}<div class="opener-top"><div class="opener-num">${n}</div><div><div class="opener-kicker">Chapter ${n}</div><h1>${esc(info.title)}</h1></div></div>
<p class="lead">${esc(info.lead)}</p>
<div class="summary goals"><span class="lab">You will be able to</span><ul class="inthis">${each(info.goals, (g) => `<li>${esc(g)}</li>`)}</ul></div>
<ul class="inthis">${each(c.sections, (s, k) => `<li><b>${n}.${k + 1}</b>${esc(s.title)}</li>`)}<li><b>&#8226;</b>Tips, worksheet, quiz, questions and self check</li></ul></div>`;
  const sections = each(c.sections, (s, k) => `<div id="c${i}.s${k}">${mark(`c${i}.s${k}`)}${block(
    `<h3><span class="num">${n}.${k + 1}</span>${esc(s.title)}</h3>${each(s.paragraphs, (p) => `<p>${esc(p)}</p>`)}`,
    callout(s.callout.kind === 'key' ? 'Key point' : 'Tip', s.callout.text, s.callout.kind === 'key'))}</div>`);
  const w = c.worksheet;
  const extras = [
    block(`<div class="summary"><span class="lab">Summary</span><p>${esc(c.summary)}</p></div>`),
    `<div id="c${i}.x">${mark(`c${i}.x`)}${block(`<h2>Tips</h2><ol class="tips">${each(c.tips, (t) => `<li>${esc(t)}</li>`)}</ol>`, callout('How to use these', 'Pick one tip and try it this week. Come back to the others next week.'), true)}</div>`,
    block(`<h2>Worksheet: ${esc(w.title)}</h2>${each(w.fields, (f) => `<div class="field"><label>${esc(f)}</label><div class="write h1w"></div></div>`)}<table><tr>${each(w.table.columns, (h, k) => `<th${k ? '' : ' style="width:35%"'}>${esc(h)}</th>`)}</tr>${each(w.table.rows, (r) => `<tr><td>${esc(r)}</td><td class="wr"></td></tr>`)}</table>`, callout('Worksheet', w.instructions), true),
    block(`<h2>Quiz: choose one answer</h2>${each(c.mcqs, (q, k) => `<div class="mcq"><div class="q"><span class="n">${k + 1}.</span><span>${esc(q.question)}</span></div><div class="opts">${each(q.options, (o, j) => `<div><b>${'ABCD'[j]}.</b>${esc(o)}</div>`)}</div></div>`)}`, callout('Answers', 'Check your answers in the answer key at the back of the book.')),
    block(`<h2>Questions and answers</h2>${each(c.questions, (q, k) => `<div class="qna"><div class="q">${k + 1}. ${esc(q.question)}</div><div class="write h3w"></div></div>`)}`, callout('Your own words', 'Write two or three sentences for each. A model answer is in the answer key.')),
    block(`<h2>How much did you learn?</h2><table class="check"><tr><th style="text-align:left">I can ...</th><th>Yes</th><th>Partly</th><th>Not yet</th></tr>${each(c.checklist, (t) => `<tr><td class="st">${esc(t)}</td>${'<td class="bx"><span class="box"></span></td>'.repeat(3)}</tr>`)}</table>`, callout('Next step', 'Any \u201cNot yet\u201d? Read that section again before you move on.', true), true),
  ].join('');
  return `<div class="flow" style="page:chap${i}">${opener}${sections}${extras}${mark(`c${i}.end`)}</div>`;
}

const keyHtml = (outline, chapters) => `<h2>Answer key</h2><p class="note">Quiz answers are letters. The other answers are models; your own words may differ.</p><div class="key2">${each(chapters, (c, i) => `<div class="ch"><h3>Chapter ${i + 1}: ${esc(outline.chapters[i].title)}</h3><div class="mk">${each(c.mcqs, (q, k) => `<span>${k + 1}. ${'ABCD'[q.answer]}</span>`)}</div>${each(c.questions, (q, k) => `<p><b>${k + 1}.</b> ${esc(q.answer)}</p>`)}</div>`)}</div>`;

// probes: invisible links that tell pdf.js where each part landed.
export function bookHtml(outline, chapters, { pageOf = {}, probes = false } = {}) {
  // The box stays in the final book, without its link: taking it out can move a page break.
  const mark = (id) => `<div class="at">${probes ? `<a class="probe" href="https://p.invalid/${id}"></a>` : ''}</div>`;
  const title = esc(outline.title);
  const css = [THEME, FLOW, pageRules('toc', 'Contents', outline.title), pageRules('key', 'Answer key', outline.title),
    ...outline.chapters.map((c, i) => pageRules(`chap${i}`, `Chapter ${i + 1}: ${c.title}`, outline.title))].join('\n');
  const toc = each(chapters, (c, i) => row('ch', `c${i}`, `${i + 1}&nbsp;&nbsp;${esc(outline.chapters[i].title)}`, pageOf)
    + each(c.sections, (s, k) => row('se', `c${i}.s${k}`, `${i + 1}.${k + 1}&nbsp;&nbsp;${esc(s.title)}`, pageOf))
    + row('ex', `c${i}.x`, 'Tips, worksheet, quiz, questions, self check', pageOf));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body>
<section class="page" style="padding:0"><div class="cover"><div class="bar"></div><div class="ctitle">${title}</div><div class="csub">${esc(outline.subtitle)}</div><div class="frame fr-cover">${COVER_ART}</div></div></section>
<section class="page verso"><div class="tp"><div class="bar"></div><h1>${title}</h1><div class="sub">${esc(outline.subtitle)}</div></div></section>
<section class="page recto"><div class="cr"><p>${title}</p><p>Demo book. The text was written by AI and has not been checked by a person.</p></div></section>
<div class="flow" style="page:toc"><div class="toc"><h2>Contents</h2>${toc}${row('pl', 'key', 'Answer key', pageOf)}</div></div>
${each(chapters, (c, i) => chapterHtml(outline.chapters[i], c, i, mark))}
<div class="flow" style="page:key" id="key">${mark('key')}${keyHtml(outline, chapters)}</div>
<section class="page" style="padding:0;break-before:page"><div class="back"><div class="btitle">${title}</div><div class="bar"></div>${each(outline.backCover, (p) => `<p>${esc(p)}</p>`)}</div></section>
</body></html>`;
}
