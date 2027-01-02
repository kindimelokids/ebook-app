const en = {
  // A13, the page a download link that cannot open leads to (p6-f08-04): an expired link (`#s-recov`), any other (`#s-fatal`): one
  // never given, or one whose book, version or file was removed (p6-f08-04.m1).
  'meta.linkRefused': 'Download link',
  'library.link.expired.title': 'This download link has run out',
  'library.link.expired.lead': 'Links last 15 minutes.',
  'library.link.expired.notice': 'Please download it again',
  'library.link.expired.body': 'Open My Library and ask for the file again.',
  'library.link.expired.action': 'Go to My Library',
  'library.link.invalid.title': 'We cannot open that',
  'library.link.invalid.notice': 'This link does not lead to a file',
  'library.link.invalid.body': 'The link may not have been copied in full, or the book or version it was for may have been removed. Ask for the file again in My Library.',
  'library.link.invalid.action': 'Back to My Library',
  // A12, a book's page (p6-f08-05): its versions, what made each, its check and its screen PDF.
  'library.book.meta': 'Your book',
  'library.book.tag': 'Book',
  'library.book.versions': 'Versions',
  'library.book.version': 'Version {number}',
  'library.book.latest': 'Latest',
  'library.book.origin.order': 'Order',
  'library.book.origin.edit': 'Edit',
  'library.book.origin.rewrite': 'Rewrite with AI',
  'library.book.origin.fix': 'Fix',
  'library.book.passed': 'Passed our quality checks',
  'library.book.disclaimer.tick': 'A disclaimer page was added because you marked the topic as medical, legal or financial.',
  'library.book.disclaimer.aiJudge': 'A disclaimer page was added because our AI check found {kinds} content in it.',
  'library.book.kind.medical': 'medical',
  'library.book.kind.legal': 'legal',
  'library.book.kind.financial': 'financial',
  'library.book.download': 'Download screen PDF',
  'library.book.downloadFailed': 'We could not get the file. Please try again.',
  // A11, My Library (p6-f08-06): a failed order, refunded (feature-08 AC4, A7), and the way to the terms.
  'library.refunded.cover': 'Order',
  'library.refunded.line': 'Order ended, no book was made · no file',
  'library.refunded.mark': 'Refunded',
  'library.refunded.nothing': 'Nothing to download.',
  'library.refunded.see': 'See what happened',
  'library.terms.link': 'Terms: the book is yours',
  // The terms (p6-f08-06): the ownership words of R21 only (f08 plan Risk 9; the full terms are the owner's and a lawyer's).
  'terms.meta': 'Terms',
  'terms.title': 'Your books are yours',
  'terms.own': 'Every book you make here is yours. You may sell it, print it and publish it anywhere.',
  'terms.back': 'Back to My Library',
} as const;

export default en;
