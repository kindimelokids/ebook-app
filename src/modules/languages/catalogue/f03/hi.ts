import type en from './en.ts';

const hi: Record<keyof typeof en, string> = {
  // The fixed words of a book's template (p6-f03-04): `layout` sets them in the book's language.
  'book.contents': 'विषय-सूची',
  'book.chapter': 'अध्याय {n}',
  'book.chapter.runningHead': 'अध्याय {n}: {title}',
  'book.answerKey': 'उत्तर-कुंजी',
  'book.copyright': '© {year} {author}',
  'book.summary': 'सारांश',
  'book.callout.tip': 'सुझाव',
  'book.callout.keyPoint': 'मुख्य बात',
  'book.extras.tips': 'सुझाव',
  'book.extras.worksheet': 'कार्यपत्रक',
  'book.extras.mcqs': 'प्रश्नोत्तरी: एक सही उत्तर चुनें',
  'book.extras.qna': 'प्रश्न और उत्तर',
  'book.extras.checklist': 'आपने कितना सीखा?',
  'book.checklist.statement': 'मैं ...',
  'book.checklist.yes': 'हाँ',
  'book.checklist.partly': 'कुछ हद तक',
  'book.checklist.notYet': 'अभी नहीं',
  'book.option.1': 'क',
  'book.option.2': 'ख',
  'book.option.3': 'ग',
  'book.option.4': 'घ',
};

export default hi;
