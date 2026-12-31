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
};

export default hi;
