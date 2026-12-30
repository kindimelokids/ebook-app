// A stand-in for the AI writer that costs nothing: filler text of a chosen length, with a chosen length error.
// For tests, for calibration, and for trying the page without a key (DEMO_SAMPLE_TEXT=1).
const WORDS = 'small steps help you learn because each one ends with something you can see and use before the next begins so pick a time that suits your day write down what you plan and look back at it when the week is over then keep what worked change what did not and tell a friend about the part that surprised you most'.split(' ');

export class SampleWriter {
  constructor({ seed = 1, bias = 0, noise = 0 } = {}) {
    Object.assign(this, { state: seed * 7919, bias, noise });
  }

  random() {
    this.state = (this.state * 48271) % 2147483647;
    return this.state / 2147483647;
  }

  text(n) {
    const start = Math.floor(this.random() * WORDS.length);
    const words = Array.from({ length: n }, (_, i) => WORDS[(start + i) % WORDS.length]);
    for (let i = 0; i < n; i += 13) {
      words[i] = words[i][0].toUpperCase() + words[i].slice(1);
      if (i) words[i - 1] += '.';
    }
    return `${words.join(' ')}.`;
  }

  sections(titles, words) {
    const total = Math.round(words * (1 + this.bias + (this.random() * 2 - 1) * this.noise));
    return titles.map((title, i) => {
      const n = Math.floor((total * (i + 1)) / titles.length) - Math.floor((total * i) / titles.length);
      const count = Math.max(1, Math.round(n / 50));
      const paragraphs = Array.from({ length: count }, (_, p) => this.text(Math.floor((n * (p + 1)) / count) - Math.floor((n * p) / count)));
      return { title, paragraphs, callout: { kind: i % 2 ? 'tip' : 'key', text: this.text(16) } };
    });
  }

  async outline(topic, plan) {
    return {
      title: `Sample text: ${topic}`, subtitle: 'Filler words, not a real book', backCover: [this.text(30), this.text(30), this.text(20)],
      chapters: Array.from({ length: plan.chapters }, (_, c) => ({
        title: `Sample chapter ${c + 1}`, lead: this.text(18), goals: [this.text(9), this.text(9), this.text(9)],
        sections: Array.from({ length: plan.sectionsPerChapter }, (_, s) => ({ title: `Sample section ${s + 1}`, covers: this.text(10) })),
      })),
    };
  }

  async chapter(outline, index, words) {
    return {
      sections: this.sections(outline.chapters[index].sections.map((s) => s.title), words),
      summary: this.text(38), tips: [this.text(18), this.text(14), this.text(20)],
      worksheet: { title: 'My sample plan', instructions: this.text(20), fields: [this.text(5), this.text(6), this.text(5)], table: { columns: ['Day', 'My task'], rows: ['Mon', 'Tue', 'Wed', 'Thu'] } },
      mcqs: Array.from({ length: 5 }, (_, i) => ({ question: this.text(10), options: [this.text(4), this.text(5), this.text(3), this.text(5)], answer: i % 4 })),
      questions: Array.from({ length: 3 }, () => ({ question: this.text(11), answer: this.text(30) })),
      checklist: Array.from({ length: 4 }, () => this.text(9)),
    };
  }

  async grow(outline, index, chapter, words) {
    const count = Math.max(1, Math.round(words / 200));
    return { ...chapter, sections: [...chapter.sections, ...this.sections(Array.from({ length: count }, (_, i) => `Another sample ${i + 1}`), words)] };
  }

  async shorten(outline, index, chapter, words) {
    return { ...chapter, sections: this.sections(chapter.sections.map((s) => s.title), words) };
  }
}
