// The bench book in @react-pdf/renderer: the Course / workbook theme ported to react-pdf's
// flexbox styles, reading the same book.json and images as the HTML and Typst ports.
//   node render.mjs WORK/book.json OUT.pdf [--print]
// Each chapter is its own wrapping <Page>, so its running head can be a fixed element.
// What differs from the HTML port is in the README (section "How each port differs").
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { Document, Page, View, Text, Image, Font, renderToFile } from '@react-pdf/renderer';

const [bookPath, outPath] = process.argv.slice(2);
const PRINT = process.argv.includes('--print');
const book = JSON.parse(fs.readFileSync(bookPath, 'utf8'));
const work = path.dirname(path.resolve(bookPath));
const chs = PRINT ? book.chapters.filter((c) => [1, 18, 22].includes(c.n)) : book.chapters;
const h = React.createElement;

// fonts: macOS system collections, picked by PostScript name
const SYS = '/System/Library/Fonts';
const reg = (family, file, fonts) => Font.register({ family, fonts: fonts.map(([ps, fontWeight, fontStyle]) =>
  ({ src: file, postscriptName: ps, fontWeight, fontStyle: fontStyle || 'normal' })) });
reg('Charter', `${SYS}/Supplemental/Charter.ttc`, [['Charter-Roman', 400], ['Charter-Bold', 700], ['Charter-Italic', 400, 'italic']]);
reg('Avenir', `${SYS}/Avenir Next.ttc`, [['AvenirNext-Regular', 400], ['AvenirNext-Bold', 700], ['AvenirNext-Heavy', 800], ['AvenirNext-Italic', 400, 'italic']]);
reg('Kohinoor', `${SYS}/Kohinoor.ttc`, [['KohinoorDevanagari-Regular', 400], ['KohinoorDevanagari-Bold', 700], ['KohinoorDevanagari-Bold', 800]]);
reg('Sangam', `${SYS}/Supplemental/Devanagari Sangam MN.ttc`, [['DevanagariSangamMN', 400], ['DevanagariSangamMN-Bold', 700]]);
reg('Nastaliq', `${SYS}/NotoNastaliq.ttc`, [['NotoNastaliqUrdu', 400], ['NotoNastaliqUrdu-Bold', 700], ['NotoNastaliqUrdu-Bold', 800]]);
Font.registerHyphenationCallback((w) => [w]); // the theme does not hyphenate

// tokens (course-workbook/tokens.md)
const C = { ink: '#000000', paper: '#FFFFFF', accent: '#0B5C63', tint: '#E2F0F0', key: '#F4B740', keyTint: '#FDF1D8', write: '#EBEBEB', rule: '#7A7A7A' };
const S = { s1: '1.5mm', s2: '3mm', s3: '4.5mm', s4: '6mm', s5: '9mm', s6: '12mm', s7: '18mm' };
const L = {
  en: { body: ['Charter'], head: ['Avenir'], size: 11, lh: 1.4, tight: 1.2, align: 'left', row: 'row' },
  hi: { body: ['Sangam', 'Kohinoor', 'Charter'], head: ['Kohinoor', 'Sangam', 'Avenir'], size: 11, lh: 1.4, tight: 1.2, align: 'left', row: 'row' },
  ur: { body: ['Charter', 'Nastaliq'], head: ['Avenir', 'Nastaliq'], size: 13, lh: 2.3, tight: 2.1, align: 'right', row: 'row-reverse' },
};
const BLEED = PRINT ? 9 : 0; // pt (3.175 mm), added to every side of the page by hand: react-pdf has no bleed
const A4 = [595.28 + 2 * BLEED, 841.89 + 2 * BLEED];
const pad = (t, r, b, l) => ({ paddingTop: `${t}mm`, paddingRight: `${r}mm`, paddingBottom: `${b}mm`, paddingLeft: `${l}mm` });
const mm = 25.4 / 72;
const B = BLEED * mm;

const T = (style, ...kids) => h(Text, { style }, ...kids);
const V = (style, ...kids) => h(View, { style }, ...kids);
const frame = (src, w, hgt) => h(Image, { src: path.join(work, src), style: { width: w, height: hgt, objectFit: 'cover', borderRadius: '2mm' } });

const head = (lang, extra) => ({ fontFamily: L[lang].head, lineHeight: L[lang].tight, textAlign: L[lang].align, ...extra });
const h2 = (lang, txt) => V({ borderBottom: `1.5mm solid ${C.accent}`, paddingBottom: S.s1, marginBottom: S.s3 },
  T(head(lang, { fontSize: 17, fontWeight: 800 }), txt));

const callout = (lang, sd) => sd && V({
  backgroundColor: sd.kind === 'key' ? C.keyTint : C.tint, borderLeft: `1.5mm solid ${sd.kind === 'key' ? C.key : C.accent}`,
  borderTopRightRadius: '2mm', borderBottomRightRadius: '2mm', paddingVertical: S.s2, paddingHorizontal: S.s3, marginBottom: S.s3,
}, T(head(lang, { fontSize: 10, fontWeight: 800, lineHeight: L[lang].lh, marginBottom: S.s1 }), sd.lab),
  T(head(lang, { fontSize: 10, lineHeight: L[lang].lh }), sd.text));

// main column 118 mm, side 50 mm, 7 mm apart; Urdu reverses the row
const sec = (lang, main, side, opts = {}) => V({ flexDirection: L[lang].row, justifyContent: 'space-between', marginBottom: opts.last ? 0 : S.s5 },
  V({ width: '118mm' }, ...main), V({ width: '50mm' }, callout(lang, side)));
const sx = (lang, main, side, opts) => h(View, { wrap: false }, sec(lang, main, side, opts));

const runningHead = (title, lang) => [
  h(Text, { fixed: true, style: { position: 'absolute', top: `${13.5 + B}mm`, left: `${15 + B}mm`, fontFamily: L.en.head, fontSize: 9 },
    render: ({ pageNumber }) => (pageNumber % 2 === 0 ? book.title : '') }),
  h(Text, { fixed: true, style: { position: 'absolute', top: `${13.5 + B}mm`, right: `${15 + B}mm`, fontFamily: L[lang].head, fontSize: 9, textAlign: 'right' },
    render: ({ pageNumber }) => (pageNumber % 2 === 1 ? title : '') }),
  h(View, { fixed: true, style: { position: 'absolute', top: `${18 + B}mm`, left: `${17.5 + B}mm`, right: `${17.5 + B}mm`, borderBottom: `0.25mm solid ${C.ink}` } }),
  h(Text, { fixed: true, style: { position: 'absolute', bottom: `${12 + B}mm`, left: `${15 + B}mm`, fontFamily: L.en.head, fontSize: 9, fontWeight: 700 },
    render: ({ pageNumber }) => (pageNumber % 2 === 0 ? String(pageNumber) : '') }),
  h(Text, { fixed: true, style: { position: 'absolute', bottom: `${12 + B}mm`, right: `${15 + B}mm`, fontFamily: L.en.head, fontSize: 9, fontWeight: 700 },
    render: ({ pageNumber }) => (pageNumber % 2 === 1 ? String(pageNumber) : '') }),
];

const flowPage = (key, children, title, lang = 'en') => h(Page, {
  key, size: A4, wrap: true,
  style: { ...pad(22 + B, 15 + B, 24 + B, 20 + B), fontFamily: L[lang].body, fontSize: L[lang].size, lineHeight: L[lang].lh, color: C.ink },
}, ...(title ? runningHead(title, lang) : []), ...children);

function chapter(c) {
  const lang = c.lang; const l = L[lang];
  const P = (t) => T({ marginBottom: S.s2, textAlign: l.align }, t);
  const capStyle = lang === 'en' ? 'italic' : 'normal';
  const out = [];
  out.push(V({ flexDirection: l.row, alignItems: 'flex-end', marginBottom: S.s4 },
    T(head(lang, { fontSize: 96, lineHeight: 1, fontWeight: 800, color: C.accent, marginRight: lang === 'ur' ? 0 : S.s5, marginLeft: lang === 'ur' ? S.s5 : 0 }), String(c.n)),
    V({ flexGrow: 1 }, T(head(lang, { fontSize: 14, fontWeight: 800 }), c.kicker), T(head(lang, { fontSize: 30, fontWeight: 800, color: C.accent }), c.title))));
  out.push(T({ fontSize: 12.5, textAlign: l.align }, c.lead));
  out.push(V({ marginVertical: S.s5 }, frame(c.opener_img, '175mm', '105mm')));
  const small = lang === 'ur';
  out.push(V({ fontFamily: l.head, fontSize: small ? 10 : 11, lineHeight: small ? 2.1 : l.lh },
    ...c.inthis.map(([a, b]) => V({ flexDirection: l.row, borderBottom: `0.25mm solid ${C.rule}`, paddingVertical: small ? '0.5mm' : S.s1 },
      T({ width: S.s6, fontWeight: 700, textAlign: l.align }, a), T({ textAlign: l.align, flexGrow: 1 }, b)))));
  out.push(h(View, { break: true }));
  for (const s of c.sections) {
    const main = [T(head(lang, { fontSize: 14, fontWeight: 800, marginBottom: S.s2 }), `${s.num}  ${s.title}`), ...s.paras.map(P)];
    if (s.img) {
      main.push(h(View, { wrap: false, style: { marginTop: S.s2 } }, frame(s.img, '118mm', '56mm'),
        T(head(lang, { fontSize: 9, fontStyle: capStyle, marginTop: S.s1 }), s.cap)));
    }
    out.push(sec(lang, main, s.side));
  }
  out.push(sx(lang, [V({ backgroundColor: C.tint, borderTop: `1.5mm solid ${C.accent}`, borderBottomLeftRadius: '2mm', borderBottomRightRadius: '2mm', paddingVertical: S.s3, paddingHorizontal: S.s4 },
    T(head(lang, { fontSize: 14, fontWeight: 800, marginBottom: S.s1 }), c.summary.lab), T({ textAlign: l.align }, c.summary.text))]));
  out.push(sx(lang, [h2(lang, c.tips.h), ...c.tips.items.map((t, i) => V({ flexDirection: l.row, marginBottom: S.s3 },
    V({ width: S.s5, height: S.s5, borderRadius: '4.5mm', backgroundColor: C.key, justifyContent: 'center', alignItems: 'center', marginRight: lang === 'ur' ? 0 : S.s3, marginLeft: lang === 'ur' ? S.s3 : 0 },
      T({ fontFamily: L.en.head, fontWeight: 800, fontSize: 11, lineHeight: 1 }, String(i + 1))),
    T({ flex: 1, textAlign: l.align }, t)))], c.tips.side));
  const w = c.worksheet;
  const cell = (txt, extra) => V({ border: `0.25mm solid ${C.ink}`, paddingVertical: S.s1, paddingHorizontal: S.s2, ...extra }, T(head(lang, { fontSize: 10 }), txt));
  out.push(sx(lang, [h2(lang, w.h), ...w.fields.map((f) => V({ marginBottom: S.s2 }, T(head(lang, { fontSize: 10, fontWeight: 700, marginBottom: S.s1 }), f),
    V({ height: '8mm', backgroundColor: C.write, borderRadius: '2mm', borderBottom: `0.5mm solid ${C.rule}` }))),
  V({}, V({ flexDirection: l.row }, cell(w.thead[0], { width: S.s7, backgroundColor: C.tint }), cell(w.thead[1], { flex: 1, backgroundColor: C.tint })),
    ...w.rows.map((r) => V({ flexDirection: l.row }, cell(r, { width: S.s7 }), cell('', { flex: 1, backgroundColor: C.write }))))], w.side));
  const q = c.quiz;
  out.push(sx(lang, [h2(lang, q.h), ...q.qs.map((x, i) => V({ marginBottom: S.s2 },
    V({ flexDirection: l.row }, T({ width: S.s6, fontWeight: 700, fontFamily: L.en.head }, `${i + 1}.`), T({ flex: 1, fontWeight: 700, textAlign: l.align }, x.q)),
    V({ flexDirection: l.row, flexWrap: 'wrap', [lang === 'ur' ? 'marginRight' : 'marginLeft']: S.s6 },
      ...x.opts.map(([a, b]) => T(head(lang, { width: '50%', fontSize: 10 }), `${a}. ${b}`)))))], q.side));
  const a = c.qna;
  out.push(sx(lang, [h2(lang, a.h), ...a.qs.map((x, i) => V({ marginBottom: S.s3 }, T({ fontWeight: 700, marginBottom: S.s1, textAlign: l.align }, `${i + 1}. ${x}`),
    V({ height: '24mm', backgroundColor: C.write, borderRadius: '2mm', borderBottom: `0.5mm solid ${C.rule}` })))], a.side));
  const k = c.check;
  const bx = () => V({ width: S.s7, border: `0.25mm solid ${C.ink}`, alignItems: 'center', justifyContent: 'center', paddingVertical: S.s1 },
    V({ width: S.s3, height: S.s3, border: `0.5mm solid ${C.ink}`, borderRadius: S.s1 }));
  out.push(sx(lang, [h2(lang, k.h), V({ flexDirection: l.row }, cell(k.thead[0], { flex: 1, backgroundColor: C.tint }), ...k.thead.slice(1).map((t) => cell(t, { width: S.s7, backgroundColor: C.tint }))),
    ...k.rows.map((r) => V({ flexDirection: l.row }, cell(r, { flex: 1 }), bx(), bx(), bx()))], k.side, { last: true }));
  return flowPage(`ch${c.n}`, out, c.running, lang);
}

const fixedPage = (key, style, ...kids) => h(Page, { key, size: A4, style: { ...style } }, ...kids);
const doc = h(Document, { title: book.title, author: book.author },
  fixedPage('cover', { backgroundColor: C.accent, ...pad(18 + B, 18 + B, 18 + B, 18 + B), fontFamily: L.en.head, color: C.paper },
    V({ width: S.s7, height: '1.5mm', backgroundColor: C.key }),
    T({ fontSize: 44, fontWeight: 800, lineHeight: 1.2, marginTop: S.s5 }, book.title),
    T({ fontSize: 17, lineHeight: 1.2, marginTop: S.s4 }, book.subtitle),
    V({ alignItems: 'center', marginVertical: S.s7 }, frame(book.cover_img, '160mm', '120mm')),
    V({ flexGrow: 1 }),
    V({ borderTop: `0.5mm solid ${C.key}`, paddingTop: S.s3 }, T({ fontSize: 17, fontWeight: 700 }, book.author))),
  fixedPage('tp', { ...pad(22 + B + 54, 15 + B, 24 + B, 20 + B), fontFamily: L.en.head },
    V({ width: S.s7, height: '1.5mm', backgroundColor: C.accent, marginBottom: S.s5 }),
    T({ fontSize: 30, fontWeight: 800, color: C.accent, lineHeight: 1.2 }, book.title),
    T({ fontSize: 17, marginTop: S.s4 }, book.subtitle),
    T({ fontSize: 12.5, fontWeight: 700, marginTop: '54mm' }, book.author)),
  fixedPage('cr', { ...pad(22 + B, 20 + B, 24 + B, 15 + B), fontFamily: L.en.head, fontSize: 10, lineHeight: 1.4, justifyContent: 'flex-end' },
    ...book.copyright.map((p) => T({ marginBottom: S.s2 }, p))),
  flowPage('toc', [h2('en', book.labels.contents),
    ...chs.map((c) => V({ flexDirection: L[c.lang].row, alignItems: 'flex-end', marginTop: S.s5 },
      T(head(c.lang, { fontSize: 14, fontWeight: 800 }), `${c.n}  ${c.title}`),
      V({ flexGrow: 1, borderBottom: `0.25mm dotted ${C.ink}`, marginHorizontal: S.s2, marginBottom: '1mm' }))),
    V({ flexDirection: 'row', marginTop: S.s7 }, T(head('en', { fontSize: 14, fontWeight: 800 }), book.labels.key))]),
  ...chs.map(chapter),
  (() => {
    const ks = book.key.map((k, i) => ({ ...k, n: i + 1 })).filter((k) => chs.some((c) => c.n === k.n));
    const half = Math.ceil(ks.length / 2);
    const col = (items) => V({ width: '83mm' }, ...items.map((k) => h(View, { wrap: false, style: { marginBottom: S.s4 } },
      V({ borderBottom: `0.25mm solid ${C.ink}`, paddingBottom: S.s1, marginBottom: S.s2 }, T(head(k.lang, { fontSize: 11, fontWeight: 800 }), k.title)),
      V({ flexDirection: L[k.lang].row, flexWrap: 'wrap', marginBottom: S.s2 }, ...k.marks.map((m) => T(head(k.lang, { fontSize: 10, backgroundColor: C.tint, paddingHorizontal: S.s2, marginRight: S.s3, marginBottom: S.s1 }), m))),
      ...k.answers.map((a, j) => T(head(k.lang, { fontSize: 10, lineHeight: L[k.lang].lh, marginBottom: S.s2 }), `${j + 1}. ${a}`)))));
    return flowPage('key', [h2('en', book.labels.key), T(head('en', { fontSize: 10, marginBottom: S.s4 }), book.labels.key_note),
      V({ flexDirection: 'row', justifyContent: 'space-between' }, col(ks.slice(0, half)), col(ks.slice(half)))], book.labels.key);
  })(),
  fixedPage('back', { backgroundColor: C.accent, ...pad(18 + B, 18 + B, 18 + B, 18 + B), fontFamily: L.en.head, color: C.paper },
    T({ fontSize: 30, fontWeight: 800, lineHeight: 1.2 }, book.back.title),
    V({ width: S.s7, height: '1.5mm', backgroundColor: C.key, marginVertical: S.s5 }),
    ...book.back.paras.map((p) => T({ fontSize: 12.5, lineHeight: 1.4, marginBottom: S.s4 }, p)),
    V({ flexGrow: 1 }), T({ fontSize: 17, fontWeight: 700 }, book.author)),
);

await renderToFile(doc, outPath);
