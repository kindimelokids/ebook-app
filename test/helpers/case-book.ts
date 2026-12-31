import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = Record<string, any>;

const schema: Json = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../src/modules/book-model/book-schema.json'), 'utf8'));

/** The version's creation time the fixtures are valid at: its year is the copyright year. */
export const CASE_CREATED_AT = '2026-12-23T10:00:00+05:30';

/** The schema's own English case book: "Everyday Medicine", 3 chapters, 11 cases, medical, every extra, the medical disclaimer. */
const englishSample = (): Json => structuredClone(schema.examples.find((e: Json) => e.versions[0].content.profile.type === 'reference-case-book').versions[0].content);

const para = (text: string) => ({ kind: 'paragraph', text });
const list = (...items: string[]) => ({ kind: 'list', items });
const table = (columns: string[], ...rows: string[][]) => ({ kind: 'table', columns, rows });

/** Hindi extras for a chapter, every kind, in the numbers feature-05 AC19 sets. */
const hindiExtras = (topic: string): Json => ({
  tips: [
    { heading: 'तकनीक देखें', text: `मरीज़ से कहें कि वह ${topic} की दवा लेकर दिखाए। ग़लत तरीका सबसे आम कारण है।` },
    { heading: 'साँसें गिनें', text: 'वयस्क में एक मिनट में 30 से अधिक साँसें ख़तरे का संकेत है।' },
    { heading: 'धुएँ के बारे में पूछें', text: 'रसोई का धुआँ भी गिना जाता है। सिगरेट के साथ रसोई के बारे में भी पूछें।' },
  ],
  worksheet: {
    title: 'मेरी साँस की डायरी',
    instructions: 'एक सप्ताह तक हर दिन एक पंक्ति भरें।',
    items: [{ kind: 'table', columns: ['दिन', 'सुबह', 'रात में जागे?', 'टिप्पणी'], rows: [['सोम', '380', 'नहीं', 'काम पर धूल']], blankRows: 6 }],
  },
  mcqs: [
    { question: 'दौरे में तुरंत राहत कौन-सा इनहेलर देता है?', options: ['स्टेरॉयड इनहेलर', 'सालब्यूटामॉल', 'नाक का स्प्रे', 'सेटिरिज़िन'], answer: 1, explanation: 'सालब्यूटामॉल कुछ ही मिनटों में साँस की नली खोलता है।' },
    { question: 'निमोनिया में किस बात पर तुरंत देखभाल चाहिए?', options: ['हल्की छींक', 'आँखों में खुजली', 'ऑक्सीजन 94 प्रतिशत से कम', 'गले में ख़राश'], answer: 2 },
    { question: 'तीव्र ब्रोंकाइटिस प्रायः किससे होता है?', options: ['वायरस', 'केवल बैक्टीरिया', 'फफूँद', 'एलर्जी'], answer: 0 },
    { question: 'स्पेसर का उपयोग क्यों किया जाता है?', options: ['इनहेलर सस्ता करने के लिए', 'अधिक दवा फेफड़ों तक पहुँचती है', 'यह इनहेलर की जगह लेता है', 'यह कश को ठंडा करता है'], answer: 1 },
    { question: 'एलर्जी के लक्षण कैसे कम होते हैं?', options: ['खाना छोड़कर', 'दिन भर बिस्तर में रहकर', 'एंटीबायोटिक लेकर', 'बिस्तर हर हफ़्ते गर्म पानी में धोकर'], answer: 3 },
  ],
  qna: [
    { question: 'दमा का मरीज़ अपने ट्रिगर क्यों लिखता है?', modelAnswer: 'इससे पता चलता है कि लक्षण किससे बढ़ते हैं, ताकि वह उनसे बच सके और डॉक्टर को बता सके।' },
    { question: 'छाती के संक्रमण को 48 घंटे में दोबारा कब देखें?', modelAnswer: 'जब इलाज शुरू होने के बाद भी बुख़ार, खाँसी या साँस में सुधार न हो।' },
    { question: 'अधिकतर ब्रोंकाइटिस में एंटीबायोटिक क्यों नहीं दी जाती?', modelAnswer: 'ज़्यादातर मामले वायरस से होते हैं, जिन पर एंटीबायोटिक असर नहीं करती।' },
  ],
  checklist: [
    'मैं तुरंत राहत वाले इनहेलर का नाम बता सकता/सकती हूँ।',
    'मैं निमोनिया के दो ख़तरे के संकेत बता सकता/सकती हूँ।',
    'मैं समझा सकता/सकती हूँ कि वायरल खाँसी में एंटीबायोटिक क्यों नहीं चाहिए।',
    'मैं एलर्जी के ट्रिगर कम करने के दो तरीके बता सकता/सकती हूँ।',
  ],
});

/** A Hindi case, medical, sized as the sample's cases are (each part well inside its box). */
const hindiCase = (title: string, asset: string): Json => ({
  title,
  photo: { asset, source: 'generated' },
  parts: [
    [list('रात में या धूल के पास घरघराहट और छाती में जकड़न', 'सूखी खाँसी और सीढ़ियाँ चढ़ने पर साँस फूलना', 'लक्षण आते-जाते रहते हैं')],
    [para('संभावित दमा: बदलती घरघराहट जो राहत वाले इनहेलर से कम होती है।')],
    [list('सुबह और शाम पीक फ़्लो', 'राहत के कश से पहले और बाद में स्पाइरोमेट्री')],
    [table(['दवा', 'खुराक', 'टिप्पणी'], ['सालब्यूटामॉल', '1 से 2 कश ज़रूरत पर', 'तुरंत राहत'], ['स्टेरॉयड इनहेलर', 'दिन में दो बार', 'दौरे रोकता है'])],
    [list('ट्रिगर लिखकर रखें', 'स्टेरॉयड के बाद मुँह धोएँ', 'धुएँ और धूल से बचें')],
    [para('4 हफ़्ते में, फिर हर 3 महीने में।')],
    [list('गंभीर दौरा: पूरा वाक्य न बोल पाना', 'होंठ नीले पड़ना', 'राहत का इनहेलर काम न करे')],
  ],
});

/** A valid Hindi case book: 2 chapters, 3 cases, medical, every extra, the medical disclaimer in Hindi. */
function hindiSample(): Json {
  const content = englishSample();
  content.profile.language = { code: 'hi', script: 'Deva', direction: 'ltr' };
  content.cover = { title: 'रोज़ की चिकित्सा', subtitle: 'प्राथमिक देखभाल की आम बीमारियों की केस बुक', author: 'डॉ. आशा वर्मा', image: { asset: 'img-hi-case-cover', source: 'generated' } };
  content.backCover = { description: ['यह पुस्तक प्राथमिक देखभाल की आम बीमारियों को एक-एक पन्ने पर रखती है।', 'हर पन्ना एक ही सात क़दमों में चलता है।', 'हर अध्याय के अंत में अभ्यास हैं, उत्तर पीछे दिए गए हैं।'] };
  content.disclaimerPage = {
    addedBecause: 'tick',
    wordings: [
      {
        kind: 'medical',
        wordingRef: 'wording-medical-hi-1',
        heading: 'चिकित्सा अस्वीकरण',
        paragraphs: ['यह पुस्तक सामान्य जानकारी है, चिकित्सा सलाह नहीं। यह किसी डॉक्टर की देखभाल की जगह नहीं लेती।', 'हर खुराक को किसी मौजूदा, भरोसेमंद स्रोत से जाँचें।'],
      },
    ],
  };
  content.body = {
    chapters: [
      { title: 'छाती और साँस', cases: [hindiCase('दमा (वयस्क)', 'img-hi-case-1-1'), hindiCase('निमोनिया', 'img-hi-case-1-2')], extras: hindiExtras('इनहेलर') },
      { title: 'पेट और बुख़ार', cases: [hindiCase('टाइफ़ाइड बुख़ार', 'img-hi-case-2-1')], extras: hindiExtras('बुख़ार') },
    ],
  };
  return content;
}

/** A valid case book in English (the schema's sample) or Hindi, medical, every extra, with its disclaimer page. */
export const caseSample = (lang: 'en' | 'hi'): Json => (lang === 'en' ? englishSample() : hindiSample());

/**
 * The book with the Treatment (or What to do) part of one case replaced by a table: a header and `rows` rows. The writer is told a
 * table of doses fits that row; each row here is short enough to take one line.
 */
export function withTreatment(content: Json, rows: number, at: { chapter: number; case: number } = { chapter: 0, case: 0 }): Json {
  const book = structuredClone(content);
  const doses = ['Paracetamol', 'Amoxicillin', 'Cetirizine', 'Metformin', 'Salbutamol', 'Zinc', 'Iron', 'Fluids'];
  book.body.chapters[at.chapter].cases[at.case].parts[3] = [
    { kind: 'table', columns: ['Medicine', 'Dose', 'Note'], rows: Array.from({ length: rows }, (_, i) => [doses[i % doses.length], `${(i + 1) * 100} mg a day`, 'with food']) },
  ];
  return book;
}

/**
 * The book with the Treatment part of one case replaced by `table` alone (p6-f05-04-lay-out-case-book.f1-case-table-shape): the
 * reviewer's tables below, or a canonical drug / dose / note one.
 */
export function withTreatmentTable(content: Json, table: Json, at: { chapter: number; case: number } = { chapter: 0, case: 0 }): Json {
  const book = structuredClone(content);
  book.body.chapters[at.chapter].cases[at.case].parts[3] = [structuredClone(table)];
  return book;
}

/**
 * Round 1 of f1, High 1: three Treatment tables whose second dose is told apart only by its column's name, three rows each (the
 * sample's Treatment holds three). Each must print its column names as labels, or the reader cannot tell the adult's dose from the child's.
 */
export const TWO_DOSE_TABLES: { lang: 'en' | 'hi'; table: Json; labels: string[] }[] = [
  {
    lang: 'en',
    table: table(['Medicine', 'Adult', 'Child'], ['Paracetamol', '1 tablet every 6 hours', 'half a tablet every 6 hours'], ['Ibuprofen', '1 tablet every 8 hours', 'syrup 5 ml every 8 hours'], ['ORS', '1 sachet after each stool', 'half a sachet after each stool']),
    labels: ['Adult:', 'Child:'],
  },
  {
    lang: 'hi',
    table: table(['दवा', 'बड़ों के लिए', 'बच्चों के लिए'], ['पैरासिटामोल', '500 एमजी हर 6 घंटे', '120 एमजी हर 6 घंटे'], ['आइबुप्रोफ़ेन', '400 एमजी हर 8 घंटे', '100 एमजी हर 8 घंटे'], ['ओआरएस', 'हर दस्त के बाद एक पैकेट', 'हर दस्त के बाद आधा पैकेट']),
    labels: ['बड़ों के लिए:', 'बच्चों के लिए:'],
  },
  {
    lang: 'hi',
    table: table(['दवा', 'बड़ों की डोज़', 'बच्चों की डोज़'], ['पैरासिटामोल', 'एक गोली हर 6 घंटे', 'आधी गोली हर 6 घंटे'], ['आइबुप्रोफ़ेन', 'एक गोली हर 8 घंटे', 'एक चम्मच सिरप हर 8 घंटे'], ['ओआरएस', 'हर दस्त के बाद एक पैकेट', 'हर दस्त के बाद आधा पैकेट']),
    labels: ['बड़ों की डोज़:', 'बच्चों की डोज़:'],
  },
];

/** The book with its first chapter titled `title`. */
export function withChapterTitle(content: Json, title: string): Json {
  const book = structuredClone(content);
  book.body.chapters[0].title = title;
  return book;
}

/**
 * The same book recorded as not medical: the general heading set, no topic kind found, no disclaimer page (feature-05 AC13, D6;
 * the schema ties `caseHeadingSet` to `topicCheckKinds`).
 */
export function asGeneral(content: Json): Json {
  const general = structuredClone(content);
  Object.assign(general.profile, { caseHeadingSet: 'general', topicCheckKinds: [], sensitiveTick: false, confirmedNotSensitive: false });
  general.disclaimerPage = null;
  // What to do is a list of steps, as the writer asks for it: a general book has no table (p6-f05-04-lay-out-case-book.f1-case-table-shape
  // AC3), so the sample's Treatment tables become lists, a row an item.
  for (const chapter of general.body.chapters) {
    for (const c of chapter.cases) c.parts[3] = c.parts[3].map((b: Json) => (b.kind === 'table' ? list(...b.rows.map((row: string[]) => row.filter(Boolean).join(', '))) : b));
  }
  return general;
}

/** The book with only the extras named ordered, in every chapter. */
export function withExtras(content: Json, kinds: string[]): Json {
  const book = structuredClone(content);
  for (const kind of ['tips', 'worksheet', 'mcqs', 'qna', 'checklist']) book.profile.extrasOrdered[kind] = kinds.includes(kind);
  for (const chapter of book.body.chapters) chapter.extras = Object.fromEntries(Object.entries(chapter.extras).filter(([kind]) => kinds.includes(kind)));
  return book;
}
