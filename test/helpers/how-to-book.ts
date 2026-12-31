import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = Record<string, any>;

const schema: Json = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../src/modules/book-model/book-schema.json'), 'utf8'));

/** The version's creation time the fixtures are valid at: its year is the copyright year. */
export const HOWTO_CREATED_AT = '2026-12-23T10:00:00+05:30';

/**
 * The schema's own English how-to: "Fix a Flat", 3 chapters of 4 steps, 9 of the 12 steps with a picture, every extra, no disclaimer.
 * It is the approved how-to sample's text (design/book-themes/how-to-guide/sample-screen.pdf, 25 pages).
 */
const englishSample = (): Json => structuredClone(schema.examples.find((e: Json) => e.versions[0].content.profile.type === 'how-to-guide').versions[0].content);

const figure = (asset: string, caption: string) => ({ image: { asset, source: 'generated' }, caption });

/** Hindi extras for a chapter, every kind, in the numbers feature-05 AC19 sets. */
const hindiExtras = (thing: string): Json => ({
  tips: [
    { heading: 'पहले गियर बदलें', text: `पिछला पहिया उतारने से पहले सबसे छोटे गियर पर आ जाएँ। तब ${thing} आसानी से बाहर आता है।` },
    { heading: 'एक फ़ोटो लें', text: 'कुछ भी खोलने से पहले एक फ़ोटो ले लें। वापस लगाते समय वह आपका नक़्शा होगा।' },
    { heading: 'एक कटोरी रखें', text: 'नट, वॉशर और छोटे पुर्ज़े एक कटोरी में रखें। सोफ़े के नीचे लुढ़का पुर्ज़ा पूरी दोपहर ले सकता है।' },
  ],
  worksheet: {
    instructions: 'औज़ार उठाने से पहले इसे भरें। दो मिनट लगते हैं।',
    items: [
      { kind: 'choose', label: 'पंक्चर वाला पहिया है', options: ['आगे का', 'पीछे का'] },
      { kind: 'write', label: 'मेरे पास ये औज़ार हैं' },
      { kind: 'draw', label: 'पीछे चेन कहाँ बैठती है, उसका चित्र बनाएँ' },
    ],
  },
  mcqs: [
    { question: 'पिछला पहिया उतारने से पहले सबसे छोटे गियर पर क्यों आएँ?', options: ['पहिया हल्का हो जाता है', 'चेन सबसे छोटे दाँते पर रहती है, पहिया आसानी से निकलता है', 'टायर पंक्चर नहीं होता', 'ब्रेक कस जाता है'], answer: 1, explanation: 'सबसे छोटे दाँते से चेन आसानी से छूटती है।' },
    { question: 'पहिया उतारने से पहले ब्रेक का क्या करें?', options: ['उसे कसें', 'लीवर निकाल दें', 'उसे ढीला करें ताकि टायर निकल सके', 'उसमें तेल डालें'], answer: 2, explanation: 'ढीला ब्रेक टायर को जगह देता है।' },
    { question: 'क्विक-रिलीज़ लीवर कैसे खोलते हैं?', options: ['उसे घुमाकर खोलें', 'हथौड़े से खोलें', 'उसे दबाएँ', 'उसे काट दें'], answer: 0, explanation: 'लीवर घुमाकर खुलता है, नट की तरह नहीं।' },
    { question: 'उतरा हुआ पहिया कहाँ रखें?', options: ['रेत वाली सड़क पर', 'साफ़ तौलिये या फ़र्श पर', 'चेन से लटकाकर', 'पानी में'], answer: 1, explanation: 'साफ़ जगह पर टायर में कंकड़ नहीं चिपकते।' },
    { question: 'कैसे पता चले कि पहिया छूट गया?', options: ['वह बिना अटके बाहर आता है', 'ब्रेक उसे पकड़े है', 'चेन उस पर कसी है', 'लीवर बंद है'], answer: 0, explanation: 'छूटा हुआ पहिया बिना अटके निकलता है।' },
  ],
  qna: [
    { question: 'पहले ब्रेक क्यों ढीला करते हैं?', modelAnswer: 'टायर बंद ब्रेक पैड से चौड़ा होता है, इसलिए अटक जाता है। ढीला करने से उसे जगह मिलती है।' },
    { question: 'पहिया निकालते समय चेन उलझ जाए तो क्या करें?', modelAnswer: 'रुकें, चेन को हाथ से फ़्रेम पर चढ़ाएँ, गियर देखें और फिर से कोशिश करें।' },
    { question: 'पहिया उतारने से पहले फ़ोटो क्यों लें?', modelAnswer: 'फ़ोटो दिखाती है कि पहिया, चेन और ब्रेक कैसे लगे थे, और वापस लगाने में मदद करती है।' },
  ],
  checklist: [
    'मैं साइकिल को बिना खरोंच के उलटा कर सकता/सकती हूँ।',
    'मैं ब्रेक ढीला कर सकता/सकती हूँ ताकि टायर निकल सके।',
    'मैं क्विक-रिलीज़ लीवर खोल सकता/सकती हूँ।',
    'मैं चेन उलझाए बिना पहिया निकाल सकता/सकती हूँ।',
  ],
});

/** A valid Hindi how-to: 2 chapters of 4 steps, 6 with a picture, every extra, no disclaimer. */
function hindiSample(): Json {
  const content = englishSample();
  content.profile.language = { code: 'hi', script: 'Deva', direction: 'ltr' };
  content.cover = { title: 'पंक्चर ठीक करें', subtitle: 'साइकिल का टायर घर पर ठीक करने की आसान गाइड', author: 'माया राव', image: { asset: 'img-hi-howto-cover', source: 'generated' } };
  content.backCover = {
    description: [
      'पंक्चर साइकिल की सबसे आम परेशानी है, और सबसे आसानी से ठीक होने वाली भी।',
      'यह गाइड आपको एक-एक क़दम करके ले चलती है, कठिन जगहों पर चित्र के साथ।',
      'हर अध्याय के अंत में प्रश्न और एक छोटा कार्यपत्रक है।',
    ],
  };
  content.body = {
    chapters: [
      {
        title: 'पहिया उतारें',
        achieve: ['इस अध्याय के बाद आप पंक्चर वाला पहिया सुरक्षित रूप से उतार लेंगे, कुछ भी मोड़े बिना। लगभग दस मिनट लगेंगे।'],
        needs: ['पंक्चर वाली साइकिल', 'एक पुराना तौलिया', 'एक पाना, अगर पहिये में नट हैं', 'दस्ताने, चाहें तो'],
        steps: [
          { title: 'साइकिल उलटी करें', text: ['साइकिल को सीट और हैंडल के बल उलटा रखें, या दीवार से टिका दें।'], figure: figure('img-hi-howto-1-1', 'क़दम 1: साइकिल सीट और हैंडल पर टिकी है।') },
          { title: 'ब्रेक ढीला करें', text: ['ब्रेक पैड चौड़े करें या छोटा लीवर खोलें, ताकि टायर उनके बीच से निकल सके।'], figure: null },
          { title: 'पहिये की पकड़ खोलें', text: ['क्विक-रिलीज़ लीवर घुमाकर खोलें। अगर नट हैं, तो पाने से ढीले करें।'], figure: figure('img-hi-howto-1-3', 'क़दम 3: लीवर खुला है।') },
          { title: 'पहिया बाहर निकालें', text: ['फ़्रेम उठाएँ और पहिये को नीचे आने दें। पीछे के पहिये में पहले सबसे छोटा गियर लगाएँ।'], figure: figure('img-hi-howto-1-4', 'क़दम 4: पहिया फ़ोर्क से निकलता है।') },
        ],
        mistakes: ['ब्रेक ढीला करना भूल जाना, जिससे टायर पैड में अटकता है।', 'लीवर को नट की तरह घुमाना।', 'पहिये को गंदे फ़र्श पर रखना।'],
        check: ['पहिया बिना अटके निकल आता है और हाथ में आसानी से घूमता है।'],
        extras: hindiExtras('पहिया'),
      },
      {
        title: 'छेद ढूँढें और ट्यूब ठीक करें',
        achieve: ['इस अध्याय के बाद आप जान लेंगे कि टायर क्यों बैठा, और ट्यूब को ऐसे ठीक करेंगे कि उसमें फिर हवा रुके।'],
        needs: ['दो टायर लीवर', 'पैच और गोंद वाली किट', 'पानी की एक कटोरी', 'एक पंप'],
        steps: [
          { title: 'टायर का एक किनारा निकालें', text: ['सारी हवा निकाल दें। लीवर को टायर के किनारे के नीचे फँसाकर रिम के ऊपर खींचें।'], figure: figure('img-hi-howto-2-1', 'क़दम 1: लीवर किनारे को रिम के ऊपर उठाता है।') },
          { title: 'ट्यूब बाहर निकालें', text: ['वाल्व को रिम के छेद से निकालें, फिर ट्यूब को टायर से बाहर उठा लें।'], figure: null },
          { title: 'छेद ढूँढें', text: ['ट्यूब में थोड़ी हवा भरें और सुनें। फिर भी न मिले तो ट्यूब को पानी में डुबोकर बुलबुले देखें।'], figure: figure('img-hi-howto-2-3', 'क़दम 3: बुलबुलों की लकीर छेद दिखाती है।') },
          { title: 'पैच लगाएँ', text: ['ट्यूब को रेगमाल से घिसें, गोंद लगाएँ, पाँच मिनट रुकें, फिर पैच को कसकर दबाएँ।'], figure: null },
        ],
        mistakes: ['गोंद गीला रहते पैच लगा देना।', 'लीवर की जगह पेचकस इस्तेमाल करना।', 'काँटा टायर में ही छोड़ देना।'],
        check: ['ट्यूब में थोड़ी हवा भरकर पानी में डुबोएँ। न सीटी, न बुलबुले, तो पैच ठीक लगा है।'],
        extras: hindiExtras('ट्यूब'),
      },
    ],
  };
  return content;
}

/** A valid how-to in English (the schema's sample) or Hindi. */
export const howToSample = (lang: 'en' | 'hi'): Json => (lang === 'en' ? englishSample() : hindiSample());

/** The book with every step's picture left out: its places unfilled (feature-05 AC22). */
export function withoutFigures(content: Json): Json {
  const book = structuredClone(content);
  for (const chapter of book.body.chapters) for (const step of chapter.steps) step.figure = null;
  return book;
}

/** The book with the figure of one step left out. */
export function withoutFigure(content: Json, chapter: number, step: number): Json {
  const book = structuredClone(content);
  book.body.chapters[chapter].steps[step].figure = null;
  return book;
}

/** The book with only the extras named ordered, in every chapter. */
export function withExtras(content: Json, kinds: string[]): Json {
  const book = structuredClone(content);
  for (const kind of ['tips', 'worksheet', 'mcqs', 'qna', 'checklist']) book.profile.extrasOrdered[kind] = kinds.includes(kind);
  for (const chapter of book.body.chapters) chapter.extras = Object.fromEntries(Object.entries(chapter.extras).filter(([kind]) => kinds.includes(kind)));
  return book;
}

/** The same book ticked as sensitive and found legal: its legal disclaimer page, in the book's language (feature-04 AC26). */
export function withDisclaimer(content: Json): Json {
  const book = structuredClone(content);
  const hindi = book.profile.language.code === 'hi';
  Object.assign(book.profile, { sensitiveTick: true, confirmedNotSensitive: false, topicCheckKinds: ['legal'] });
  book.disclaimerPage = {
    addedBecause: 'tick',
    wordings: [
      hindi
        ? { kind: 'legal', wordingRef: 'wording-legal-hi-1', heading: 'क़ानूनी अस्वीकरण', paragraphs: ['यह पुस्तक सामान्य जानकारी है, क़ानूनी सलाह नहीं।', 'किसी फ़ैसले से पहले किसी योग्य वकील से बात करें।'] }
        : { kind: 'legal', wordingRef: 'wording-legal-en-1', heading: 'Legal disclaimer', paragraphs: ['This book is general information, not legal advice.', 'Speak to a qualified lawyer before you act on anything in it.'] },
    ],
  };
  return book;
}
