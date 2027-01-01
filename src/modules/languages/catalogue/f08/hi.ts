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
};

export default hi;
