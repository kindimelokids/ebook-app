import type en from './en.ts';

const hi: Record<keyof typeof en, string> = {
  'meta.linkRefused': 'डाउनलोड लिंक',
  'library.link.expired.title': 'इस डाउनलोड लिंक का समय ख़त्म हो गया है',
  'library.link.expired.lead': 'लिंक 15 मिनट तक चलते हैं।',
  'library.link.expired.notice': 'कृपया इसे फिर से डाउनलोड करें',
  'library.link.expired.body': 'मेरी लाइब्रेरी खोलें और फ़ाइल फिर से माँगें।',
  'library.link.expired.action': 'मेरी लाइब्रेरी पर जाएँ',
  'library.link.invalid.title': 'हम इसे नहीं खोल सकते',
  'library.link.invalid.notice': 'यह हमारा दिया हुआ डाउनलोड लिंक नहीं है',
  'library.link.invalid.body': 'देखें कि आपने पूरा लिंक कॉपी किया है, या मेरी लाइब्रेरी में फ़ाइल फिर से माँगें।',
  'library.link.invalid.action': 'मेरी लाइब्रेरी पर लौटें',
  'library.book.meta': 'आपकी किताब',
  'library.book.tag': 'किताब',
  'library.book.versions': 'संस्करण',
  'library.book.version': 'संस्करण {number}',
  'library.book.latest': 'सबसे नया',
  'library.book.origin.order': 'ऑर्डर',
  'library.book.origin.edit': 'बदलाव',
  'library.book.origin.rewrite': 'एआई से दोबारा लिखा गया',
  'library.book.origin.fix': 'सुधार',
  'library.book.passed': 'हमारी गुणवत्ता जाँचों में सफल',
  'library.book.disclaimer.tick': 'अस्वीकरण पृष्ठ जोड़ा गया, क्योंकि आपने विषय को चिकित्सा, क़ानूनी या वित्तीय बताया था।',
  'library.book.disclaimer.aiJudge': 'अस्वीकरण पृष्ठ जोड़ा गया, क्योंकि हमारी एआई जाँच को इसमें {kinds} सामग्री मिली।',
  'library.book.kind.medical': 'चिकित्सा',
  'library.book.kind.legal': 'क़ानूनी',
  'library.book.kind.financial': 'वित्तीय',
  'library.book.download': 'स्क्रीन पीडीएफ़ डाउनलोड करें',
  'library.book.downloadFailed': 'फ़ाइल नहीं मिल सकी। कृपया फिर से कोशिश करें।',
};

export default hi;
