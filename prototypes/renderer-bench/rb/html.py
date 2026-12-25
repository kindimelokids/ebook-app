# Copied unchanged from prototypes/page-fit/pf (app commit 905c607, card p4-03).
"""Just enough HTML handling to take the Phase 3 theme samples apart: top-level children,
inner HTML, class tests. The samples are machine-written and well formed."""
import re

_TAG = re.compile(r"<(/?)([a-zA-Z][\w:-]*)((?:[^>\"']|\"[^\"]*\"|'[^']*')*?)(/?)>|<!--.*?-->", re.S)
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}


def children(fragment):
    """Top-level elements of an HTML fragment, as strings, in order (text between them dropped)."""
    out, depth, start = [], 0, None
    for m in _TAG.finditer(fragment):
        if m.group(0).startswith("<!--"):
            continue
        closing, name, selfclose = m.group(1), m.group(2).lower(), m.group(4)
        if closing:
            depth -= 1
            if depth == 0:
                out.append(fragment[start:m.end()])
        elif selfclose or name in VOID:
            if depth == 0:
                out.append(m.group(0))
        else:
            if depth == 0:
                start = m.start()
            depth += 1
    return out


def inner(element):
    """Inner HTML of one element string."""
    open_end = _TAG.match(element).end()
    return element[open_end:element.rfind("</")]


def open_tag(element):
    return _TAG.match(element).group(0)


def classes(element):
    m = re.search(r'class="([^"]*)"', open_tag(element))
    return m.group(1).split() if m else []


def has_class(element, name):
    return name in classes(element)


def drop_svg(s):
    """Replace inline art by nothing: frames keep their size from CSS, the art does not affect layout."""
    return re.sub(r"<svg\b.*?</svg>", "", s, flags=re.S)


def text_of(s):
    t = re.sub(r"<[^>]+>", " ", s)
    t = t.replace("&nbsp;", " ").replace("&amp;", "&").replace("&middot;", "·")
    t = re.sub(r"&#?\w+;", " ", t)
    return " ".join(t.split())
