import type en from './en.ts';

const hi: Record<keyof typeof en, string> = {
  // A case book's fixed words (p6-f05-04): `layout` sets them in the book's language. The two heading sets are feature-05 AC13's.
  'case.heading.medical.complaints': 'शिकायतें',
  'case.heading.medical.diagnosis': 'निदान',
  'case.heading.medical.investigations': 'जाँचें',
  'case.heading.medical.treatment': 'उपचार',
  'case.heading.medical.advice': 'सलाह',
  'case.heading.medical.followUp': 'आगे की जाँच',
  'case.heading.medical.complications': 'जटिलताएँ',
  'case.heading.general.situation': 'स्थिति',
  'case.heading.general.whatItIs': 'यह क्या है',
  'case.heading.general.howToCheck': 'कैसे जाँचें',
  'case.heading.general.whatToDo': 'क्या करें',
  'case.heading.general.advice': 'सलाह',
  'case.heading.general.whenToReview': 'दोबारा कब देखें',
  'case.heading.general.whatCanGoWrong': 'क्या ग़लत हो सकता है',
  'case.number': 'केस {n}',
  'case.extras': 'अभ्यास',
  // A how-to's fixed words (p6-f05-06): its five part headings (feature-05 AC14), and the words the approved how-to sample sets that
  // the other types' templates do not: its quiz heading, the lines under its extras' headings, its answer key's two headings.
  'howto.part.achieve': 'आप क्या कर पाएँगे',
  'howto.part.needs': 'आपको क्या चाहिए',
  'howto.part.steps': 'क़दम',
  'howto.part.mistakes': 'आम ग़लतियाँ',
  'howto.part.check': 'कैसे जाँचें कि काम हो गया',
  'howto.extras.mcqs': 'बहुविकल्पीय प्रश्न',
  'howto.note.tips': 'तीन छोटी बातें जो इस अध्याय को आसान बनाती हैं।',
  'howto.note.mcqs': 'हर प्रश्न का एक उत्तर चुनें। उत्तर पीछे उत्तर-कुंजी में हैं।',
  'howto.note.checklist': 'जो-जो आप अब कर सकते हैं, उन पर निशान लगाएँ।',
  'howto.answerKey.mcqs': 'बहुविकल्पीय प्रश्नों के उत्तर',
  'howto.answerKey.qna': 'प्रश्नों के आदर्श उत्तर',
  // A picture book's fixed words (p6-f05-07): the headings speak to the child, the lines under them to the grown-up reading with them.
  'picture.byline': 'रचना: {author}',
  'picture.part': 'भाग {n}: {title}',
  'picture.letsTalkAndPlay': 'आओ बातें करें और खेलें',
  'picture.lead': 'कहानी के बाद बड़े और बच्चे मिलकर करें।',
  'picture.extras.tips': 'साथ पढ़ने के लिए सुझाव',
  'picture.extras.worksheet': 'कार्यपत्रक',
  'picture.extras.worksheet.titled': 'कार्यपत्रक: {title}',
  'picture.extras.mcqs': 'सही उत्तर चुनो',
  'picture.note.mcqs': 'बड़े हर प्रश्न और उसके तीनों उत्तर पढ़कर सुनाएँ। बच्चा किसी एक पर उँगली रखे।',
  'picture.extras.qna': 'आओ इस पर बात करें',
  'picture.note.qna': 'हर प्रश्न पर साथ मिलकर बात करें। बच्चा जो कहे, बड़े उसे लिख सकते हैं।',
};

export default hi;
