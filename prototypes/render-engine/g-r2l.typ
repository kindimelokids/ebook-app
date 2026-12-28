// Q5 (QUESTION-R2L.md): what sets /ViewerPreferences /Direction, and does binding follow it?
//   typst compile --input case=G1|G2|G3|G4|G5 g-r2l.typ G1.pdf
#let case = sys.inputs.at("case", default: "G1")
#set text(lang: "ur") if case in ("G1", "G4")          // document-level, first line (G1, G4)
#set page(paper: "a5", binding: auto, margin: 15mm, bleed: (top: 3mm, bottom: 3mm, outside: 3mm, inside: 0pt))
#set text(font: ("Charter", "Noto Nastaliq Urdu"), size: 11pt)
#let ur = [پہلی تنخواہ آنے پر ایک مہینے تک ہر خرچ لکھیے۔ پھر بجٹ بنائیے۔]
#let en = [Write down every spend for one month after your first salary. Then make a budget.]
#let urdu-chapter(title) = [
  #set text(font: "Noto Nastaliq Urdu", lang: "ur")
  #par(leading: 1.3em)[*#title* \ #ur #ur #ur]
]
#let english-title = [#text(lang: "en", size: 20pt)[Personal finance basics] #pagebreak()]

#if case == "G1" [
  #urdu-chapter[باب ۱] #pagebreak() #urdu-chapter[باب ۲]
] else if case == "G2" [
  #[#set text(lang: "en"); #en #en] #pagebreak() #urdu-chapter[باب ۲]
] else if case == "G3" [
  #english-title #urdu-chapter[باب ۱] #pagebreak() #urdu-chapter[باب ۲]
] else if case == "G4" [
  #english-title #urdu-chapter[باب ۱] #pagebreak() #urdu-chapter[باب ۲]
]
#if case == "G5" [#english-title]
#set text(lang: "ur") if case == "G5"                   // document-level, after the title page (G5)
#if case == "G5" [#urdu-chapter[باب ۱] #pagebreak() #urdu-chapter[باب ۲]]
