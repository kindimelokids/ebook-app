// p4-04: isolate react-pdf's script shaping from the theme port. One page, one font per paragraph.
//   node shaping-test.mjs OUT.pdf
import React from 'react';
import { Document, Page, Text, Font, renderToFile } from '@react-pdf/renderer';
const h = React.createElement;
const SYS = '/System/Library/Fonts';
Font.register({ family: 'Nastaliq', src: `${SYS}/NotoNastaliq.ttc`, postscriptName: 'NotoNastaliqUrdu' });
Font.register({ family: 'Sangam', src: `${SYS}/Supplemental/Devanagari Sangam MN.ttc`, postscriptName: 'DevanagariSangamMN' });
Font.register({ family: 'Kohinoor', src: `${SYS}/Kohinoor.ttc`, postscriptName: 'KohinoorDevanagari-Regular' });
const UR = 'پِپ لومڑ جاگ اٹھا۔ دھوپ تیز تھی اور ہوا کھیل رہی تھی۔ بڑے درخت کے نیچے پِپ کو ایک سرخ پتنگ ملی۔';
const HI = 'कार्यपत्रक और प्रश्नोत्तरी: विषय-सूची में क्षेत्र, स्व-जाँच, शुरुआत, ज़्यादातर हफ़्तों में।';
await renderToFile(h(Document, null, h(Page, { size: 'A5', style: { padding: 30 } },
  h(Text, { style: { fontFamily: 'Nastaliq', fontSize: 18, lineHeight: 2.3, textAlign: 'right', marginBottom: 20 } }, UR),
  h(Text, { style: { fontFamily: 'Sangam', fontSize: 18, lineHeight: 1.6, marginBottom: 20 } }, HI),
  h(Text, { style: { fontFamily: 'Kohinoor', fontSize: 18, lineHeight: 1.6 } }, HI))), process.argv[2]);
