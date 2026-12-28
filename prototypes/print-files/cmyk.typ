// File C: does Typst write CMYK and K-only black? One page, text in cmyk(0,0,0,100%) and a CMYK panel.
//   typst compile cmyk.typ C-cmyk.pdf
#set page(paper: "a4")
#set text(fill: cmyk(0%, 0%, 0%, 100%), font: "Charter")
Black text in K only.
#rect(fill: cmyk(100%, 30%, 40%, 20%), width: 50mm, height: 10mm)
