import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = Record<string, any>;

const schema: Json = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../src/modules/book-model/book-schema.json'), 'utf8'));

/** The version's creation time the fixtures are valid at: its year is the copyright year. */
export const PICTURE_CREATED_AT = '2026-12-23T10:00:00+05:30';

/**
 * The schema's own English picture book: "Pip and the Big Red Kite", 4 parts of 4 pages, Let's talk and play with every extra a picture
 * book is ordered with (3 tips, a worksheet, 5 MCQs, 3 QnA), no disclaimer. It is the approved picture-book sample's text
 * (design/book-themes/picture-book/sample-screen.pdf, 25 pages).
 */
const englishSample = (): Json =>
  structuredClone(schema.examples.find((e: Json) => e.versions[0].content.profile.type === 'picture-book' && e.versions[0].content.profile.language.code === 'en').versions[0].content);

const picture = (asset: string) => ({ asset, source: 'generated' });

/** A valid Hindi picture book: 3 parts of 3 pages, Let's talk and play with every extra, no disclaimer. */
function hindiSample(): Json {
  const content = englishSample();
  content.profile.language = { code: 'hi', script: 'Deva', direction: 'ltr' };
  content.cover = { title: 'पिप और बड़ी लाल पतंग', subtitle: 'मदद करने वाले दोस्तों की कहानी', author: 'मीरा आनंद', image: picture('img-hi-pic-cover') };
  content.backCover = {
    description: [
      'नन्हे लोमड़ पिप को एक बड़ी लाल पतंग मिली, और फिर हवा उसे उड़ा ले गई।',
      'पतंग कहाँ गई? खरगोश, कछुआ और उल्लू, हर एक थोड़ा-थोड़ा जानता है।',
      'मदद माँगने, धन्यवाद कहने और अच्छा दिन बाँटने की एक प्यारी कहानी।',
    ],
  };
  const parts: [string, string[]][] = [
    ['हवा वाली सुबह', ['पिप लोमड़ जाग गया। धूप खिली थी और हवा खेल रही थी।', 'बड़े पेड़ के नीचे पिप को एक लाल पतंग मिली। “वाह, कितनी सुंदर!”', 'सर्र! डोर हाथ से फिसल गई। पतंग ऊपर, और ऊपर उड़ गई!']],
    ['पतंग कहाँ गई?', ['पिप ने बाएँ देखा। पिप ने दाएँ देखा। पतंग कहीं नहीं थी।', 'खरगोश फुदकता हुआ आया। “मैंने उसे तालाब की ओर उड़ते देखा!”', 'ऊँचे पेड़ पर उल्लू बैठा था। “हू! मुझे तुम्हारी पतंग दिख रही है।”']],
    ['सब साथ मिलकर', ['कछुआ नीचे खड़ा रहा। खरगोश ऊपर चढ़ा। पिप भी ऊपर चढ़ा।', '“मिल गई!” सब सँभलकर नीचे उतरे।', 'पिप मुस्कुराया। अच्छे दोस्त हर दिन को सुंदर बना देते हैं।']],
  ];
  content.body = {
    parts: parts.map(([title, pages], p) => ({ title, pages: pages.map((text, q) => ({ text, picture: picture(`img-hi-pic-${p + 1}-${q + 1}`) })) })),
    letsTalkAndPlay: {
      tips: [
        { text: 'धीरे-धीरे पढ़ें, और जब भी हवा चले, बच्चे को “सर्र” कहने दें।' },
        { text: 'हर चित्र पर रुकें और शब्द पढ़ने से पहले पूछें, “तुम्हें क्या दिख रहा है?”' },
        { text: 'कल फिर से पढ़ें। बच्चों को अपनी पसंद की कहानी दोबारा सुनना अच्छा लगता है।' },
      ],
      worksheet: {
        title: 'पतंग बनाओ',
        items: [
          { kind: 'draw', label: 'पतंग में अपने पसंद के रंग भरो।' },
          { kind: 'write', label: 'पिप की मदद कितने दोस्तों ने की? संख्या लिखो:' },
        ],
      },
      mcqs: [
        { question: 'पिप को बड़े पेड़ के नीचे क्या मिला?', options: ['लाल पतंग', 'नीली गेंद', 'पीली टोपी'], answer: 0, explanation: 'पेड़ के नीचे लाल पतंग पड़ी थी।' },
        { question: 'पतंग को तालाब की ओर उड़ते किसने देखा?', options: ['उल्लू ने', 'खरगोश ने', 'कछुए ने'], answer: 1, explanation: 'खरगोश ने पिप को बताया।' },
        { question: 'पतंग कहाँ अटकी थी?', options: ['तालाब में', 'पहाड़ी पर', 'सबसे ऊँची डाल पर'], answer: 2, explanation: 'पतंग सबसे ऊँची डाल में फँसी थी।' },
        { question: 'सबसे नीचे कौन खड़ा रहा?', options: ['कछुआ', 'खरगोश', 'पिप'], answer: 0, explanation: 'कछुआ सबसे नीचे खड़ा रहा।' },
        { question: 'कहानी का अंत कैसे होता है?', options: ['पिप उदास है', 'दोस्त साथ मिलकर पतंग उड़ाते हैं', 'पतंग खो जाती है'], answer: 1, explanation: 'सब मिलकर पतंग उड़ाते हैं।' },
      ],
      qna: [
        { question: 'पिप के दोस्तों ने उसकी मदद कैसे की?', modelAnswer: 'उल्लू ने पतंग दिखाई। कछुआ, खरगोश और पिप एक-दूसरे पर चढ़े, और पिप ने पतंग उतार ली।' },
        { question: 'पतंग उड़ गई तो पिप को कैसा लगा होगा?', modelAnswer: 'उदास और हैरान। बाद में वह खुश हुआ, क्योंकि दोस्तों ने मदद की।' },
        { question: 'जब तुम अटक जाते हो, तो तुम्हारी मदद कौन करता है?', modelAnswer: 'हर प्यारा उत्तर सही है, जैसे माँ, पापा, शिक्षक, भाई, बहन या कोई दोस्त।' },
      ],
    },
  };
  return content;
}

/** A valid picture book in English (the schema's sample) or Hindi. */
export const pictureSample = (lang: 'en' | 'hi'): Json => (lang === 'en' ? englishSample() : hindiSample());

/**
 * A picture book in the shape the writer makes it (`writer`'s `pictureExtrasSchema` in strict mode, which sends every property, and its
 * prompt, which asks for a worksheet "with a title, instructions and its items"): the sample with a subtitle on the cover, a heading on
 * every tip, the worksheet's instructions and an item of each kind (draw, choose, a table with prefilled and blank rows, write), and a
 * reason with each quiz answer.
 */
export function pictureGenerated(lang: 'en' | 'hi'): Json {
  const content = pictureSample(lang);
  const extras = content.body.letsTalkAndPlay;
  if (lang === 'en') {
    const headings = ['Say it together', 'Look first', 'Again tomorrow'];
    extras.tips.forEach((tip: Json, k: number) => (tip.heading = headings[k]));
    extras.worksheet = {
      title: 'Make a kite',
      instructions: 'Use crayons or pencils. A grown-up can read each line aloud.',
      items: [
        { kind: 'draw', label: 'Colour the kite with your favourite colours.' },
        { kind: 'choose', label: 'Which colour was the kite?', options: ['Red', 'Blue', 'Yellow'] },
        { kind: 'table', columns: ['Friend', 'How they helped'], rows: [['Owl', 'Saw the kite']], blankRows: 2 },
        { kind: 'write', label: 'How many friends helped Pip? Write the number:' },
      ],
    };
    const reasons = ['Pip found the kite under the big tree.', 'Bunny saw it fly toward the pond.', 'It was stuck in the tallest branch.', 'Turtle stood at the bottom.', 'The friends fly the kite together.'];
    extras.mcqs.forEach((m: Json, k: number) => (m.explanation = reasons[k]));
  } else {
    const headings = ['साथ में बोलें', 'पहले देखें', 'फिर से पढ़ें'];
    extras.tips.forEach((tip: Json, k: number) => (tip.heading = headings[k]));
    extras.worksheet = {
      title: 'पतंग बनाओ',
      instructions: 'रंग या पेंसिल लो। बड़े हर पंक्ति पढ़कर सुनाएँ।',
      items: [
        { kind: 'draw', label: 'पतंग में अपने पसंद के रंग भरो।' },
        { kind: 'choose', label: 'पतंग किस रंग की थी?', options: ['लाल', 'नीली', 'पीली'] },
        { kind: 'table', columns: ['दोस्त', 'कैसे मदद की'], rows: [['उल्लू', 'पतंग देखी']], blankRows: 2 },
        { kind: 'write', label: 'पिप की मदद कितने दोस्तों ने की? संख्या लिखो:' },
      ],
    };
  }
  return content;
}

/** The book with only the extras named ordered; with none, it has no Let's talk and play (feature-05 AC17). */
export function withExtras(content: Json, kinds: string[]): Json {
  const book = structuredClone(content);
  for (const kind of ['tips', 'worksheet', 'mcqs', 'qna', 'checklist']) book.profile.extrasOrdered[kind] = kinds.includes(kind);
  const kept = Object.fromEntries(Object.entries(book.body.letsTalkAndPlay ?? {}).filter(([kind]) => kinds.includes(kind)));
  book.body.letsTalkAndPlay = kinds.length === 0 ? null : kept;
  return book;
}

/** The book with the text of page `page` of part `part` (both from 0) replaced. */
export function withPageText(content: Json, part: number, page: number, text: string): Json {
  const book = structuredClone(content);
  book.body.parts[part].pages[page].text = text;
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

/** Every picture's asset id, in book order: the cover's, then each story page's. */
export const pictureAssets = (content: Json): string[] => [content.cover.image.asset, ...content.body.parts.flatMap((p: Json) => p.pages.map((g: Json) => g.picture.asset))];
