# Copied unchanged from prototypes/page-fit/pf (app commit 905c607, card p4-03).
"""Deterministic sample text. No AI: every sentence comes from the Phase 3 theme samples
(text the designers wrote), reshuffled with a fixed seed. Trim and pad are exact word counts."""
import html as _html
import random
import re

ENDS = {"en": ".", "hi": "।", "ur": "۔"}
_SPLIT = re.compile(r"(?<=[.!?।۔])\s+")


def sentences(texts):
    out = []
    for t in texts:
        for s in _SPLIT.split(t.strip()):
            if len(s.split()) >= 3:
                out.append(s.strip())
    if not out:
        raise ValueError("empty corpus")
    return out


class Stream:
    """An endless, seeded sequence of corpus sentences; words(n) is always the first n words."""

    def __init__(self, corpus, seed, lang="en"):
        self.corpus, self.seed, self.end = list(corpus), seed, ENDS[lang]
        self._sents = []
        self._rng = random.Random(seed)

    def _fill(self, n_words):
        while sum(len(s.split()) for s in self._sents) < n_words:
            batch = self.corpus[:]
            self._rng.shuffle(batch)
            self._sents += batch

    def paragraphs(self, n_words, para_words=55):
        """Exactly n_words words, cut into paragraphs at sentence ends near para_words."""
        if n_words <= 0:
            return []
        self._fill(n_words)
        paras, cur, total = [], [], 0
        for s in self._sents:
            w = s.split()
            if total + len(w) >= n_words:
                w = w[: n_words - total]
                last = w[-1].rstrip(".,;:!?।۔")
                w[-1] = (last or w[-1]) + self.end
                cur += w
                total += len(w)
                break
            cur += w
            total += len(w)
            if len(cur) >= para_words:
                paras.append(" ".join(cur))
                cur = []
        if cur:
            paras.append(" ".join(cur))
        assert sum(len(p.split()) for p in paras) == n_words
        return paras

    def words(self, n_words):
        return " ".join(self.paragraphs(n_words, para_words=10 ** 9))


def esc(s):
    return _html.escape(s, quote=False)


def substitute(fragment, stream):
    """Replace every word of every text node by the next word of another language's stream,
    keeping the word count of each node (used where a theme has no sample in that language)."""
    pool = stream.words(20000).split()
    it = iter(pool)

    def rep(m):
        t = m.group(1)
        n = len(t.split())
        if n == 0 or not re.search(r"[A-Za-z]", t):
            return m.group(0)
        return ">" + " ".join(next(it) for _ in range(n)) + "<"

    return re.sub(r">([^<>]+)<", rep, fragment)
