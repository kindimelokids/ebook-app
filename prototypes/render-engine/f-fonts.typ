// File F (Q3): headings at weight 800 and 900 in Avenir Next, Hindi in Kohinoor Devanagari, Urdu in Noto Nastaliq Urdu.
//   typst compile f-fonts.typ F-system.pdf
//   typst compile --ignore-system-fonts --font-path FONTDIR f-fonts.typ F-fontdir.pdf
#set page(paper: "a5", margin: 15mm)
#set text(font: "Charter", size: 11pt)
#text(font: "Avenir Next", weight: 800, size: 20pt)[Weight 800 heading]
#text(font: "Avenir Next", weight: 900, size: 20pt)[Weight 900 heading]

#text(font: "Kohinoor Devanagari", lang: "hi", size: 12pt)[पहला वेतन आने पर हर खर्च एक महीने तक लिखिए।]

#set text(font: "Noto Nastaliq Urdu", lang: "ur", size: 13pt)
#par(leading: 1.3em)[پہلی تنخواہ آنے پر ایک مہینے تک ہر خرچ لکھیے۔]
