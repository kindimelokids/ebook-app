import type en from './en.ts';

const hi: Record<keyof typeof en, string> = {
  'app.name': 'बुक वर्कशॉप',
  'nav.main': 'मुख्य',
  'nav.newBook': 'नई किताब',
  'notfound.title': 'यह पन्ना नहीं मिला',
  'notfound.body': 'आपने जो पता खोला, वहाँ कुछ नहीं है। आप यहाँ से नई किताब शुरू कर सकते हैं।',
  'error.title': 'कुछ गड़बड़ हो गई',
  'error.body': 'हम यह पन्ना नहीं दिखा सके। कुछ वसूला नहीं गया है। कृपया फिर कोशिश करें।',
  'error.retry': 'फिर कोशिश करें',
};

export default hi;
