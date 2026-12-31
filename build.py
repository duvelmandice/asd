#!/usr/bin/env python3
"""Build the For Gold & Glory searchable reference site.

Extracts the full text of For_Gold_&_Glory.pdf with pdftotext (-raw, which
preserves column reading order), maps every PDF bookmark (heading / spell /
bestiary entry) to its actual page using the outline destination + in-page
title verification, and emits:

  index.html      - single-page app (sidebar TOC, search, reader)
  data/pages.json - one array of per-page HTML strings
  data/index.json - flat search index metadata (titles, pages)
"""
import json
import os
import re
import subprocess
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
PDF = os.path.join(HERE, 'For_Gold_&_Glory.pdf')
OUT = os.path.join(HERE, 'site')
DATA = os.path.join(OUT, 'data')

# ---------------------------------------------------------------- extraction
def extract():
    raw = subprocess.run(['pdftotext', '-raw', PDF, '-'],
                         capture_output=True, text=True, check=True).stdout
    pages = raw.split('\f')
    if pages and not pages[-1].strip():
        pages.pop()
    return pages

# ---------------------------------------------------------------- utilities
def norm_ws(s):
    return re.sub(r'\s+', ' ', s)

def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')

def slugify(s, used=None):
    base = re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-') or 'x'
    if used is None:
        return base
    cand, n = base, 2
    while cand in used:
        cand = f'{base}-{n}'
        n += 1
    used.add(cand)
    return cand

def title_variants(t):
    t = t.replace('\u2019', "'").replace('\u2013', '-').replace('\u2014', '-')
    base = norm_ws(t).lower()
    out = {base, base.replace("'", ''), re.sub(r"[^a-z0-9 ]", '', base)}
    out |= {' '.join(v.split()) for v in out}
    return {v for v in out if len(v) > 4}

# ---------------------------------------------------------------- headings
H_RE = re.compile(r'^(CHAPTER\s+\d+\.?\s*)?(APPENDIX\s+[A-Z]\.?\s*)?([A-Z][A-Za-z\u2019\'\-\(\)/,&\. ]*?)\s*$')

def looks_like_heading(line, entries_here):
    """line is a raw line from a -raw page whose first char is uppercase."""
    s = line.strip()
    if not s or len(s) > 70:
        return None
    if re.match(r'^(CHAPTER|APPENDIX)\s', s):
        m = re.match(r'^((?:CHAPTER|APPENDIX)\s+\S+\.?)\s*(.*)$', s)
        rest = m.group(2).strip()
        return rest if rest else None
    # heuristic filters
    if s.endswith('.'):
        return None
    words = s.split()
    if len(words) > 8:
        return None
    # mostly-capitalised words (allow lowercase inside like "O' Wisp")
    caps = sum(1 for w in words if w[0].isupper())
    if caps < max(1, len(words) - 1):
        return None
    return s

RUNHEADERS = {'FOR GOLD & GLORY', 'OLD SCHOOL ROLEPLAYING'}

def is_runheader(s):
    u = s.upper()
    if u in RUNHEADERS:
        return True
    if re.fullmatch(r'(CHAPTER\s+\d+\.?\s*|APPENDIX\s+[A-Z]\.?\s*)?[A-Z ]*', s) and \
       ('CHAPTER' in u or 'APPENDIX' in u):
        return True
    return False

def clean_page_lines(page):
    """Split page into lines, strip running headers/footers, group wrapped
    paragraph lines into logical lines (joined with spaces, de-hyphenated)."""
    lines = [l.rstrip() for l in page.split('\n')]

    def strip_hf(ls):
        # footer: last non-empty line if it's just a number
        for i in range(len(ls) - 1, max(len(ls) - 5, -1), -1):
            if ls[i].strip() == '':
                continue
            if re.fullmatch(r'\d{1,3}', ls[i].strip()):
                ls[i] = ''
            break
        # running headers: short all-caps chapter/page markers
        out = []
        for l in ls:
            s = l.strip()
            if s and is_runheader(s) and len(s) < 60:
                continue
            out.append(l)
        return out

    # Cover pages (pdf 0-8) are full-page art; render as title/credits pages.
    cleaned = strip_hf(lines)
    # group logical lines: a line continues while next line is long (text flow)
    logical = []          # list of (text, blank_before)
    cur = None
    prev_blank = True
    for l in cleaned:
        s = l.strip()
        if s == '':
            if cur is not None:
                logical.append(cur)
                cur = None
            prev_blank = True
            continue
        if cur is None:
            cur = s
        else:
            # continuation only if previous physical line was fairly full
            if len(cur.split('\n')[-1]) >= 28 and len(s) >= 20:
                if cur.endswith('-'):
                    cur = cur[:-1] + s
                else:
                    cur = cur + ' ' + s
            else:
                logical.append(cur)
                cur = s
        cur_last = l
    if cur is not None:
        logical.append(cur)
    return logical

def build_page_html(pages, entries):
    """Return list of HTML strings, one per PDF page, with heading anchors."""
    need = {}
    for e in entries:
        need.setdefault(e['found'], []).append(e)

    used_ids = set()
    html_pages = []
    for pi, page in enumerate(pages):
        logical = clean_page_lines(page)
        wanted = need.get(pi, [])
        pending = [[e, title_variants(e['t']), False] for e in wanted]

        def match_title(line):
            ll = norm_ws(line).lower().replace('\u2019', "'")
            if len(ll) > 70:
                return None
            for item in pending:
                if item[2]:
                    continue
                for v in item[1]:
                    vv = v.replace('\u2019', "'")
                    if ll == vv or (vv in ll and len(vv) > 3):
                        return item
            return None

        out = []
        for line in logical:
            item = match_title(line) if line[:1].isupper() else None
            if item is not None:
                item[2] = True
                e = item[0]
                aid = slugify(e['t'], used_ids)
                e['id'] = aid
                out.append(f'<h2 class="sec" id="{aid}">{esc(norm_ws(line))}</h2>')
            else:
                out.append(esc(norm_ws(line)))
        # unmatched wanted titles -> empty anchor at top of page
        for e, vs, done in pending:
            if not done or not e.get('id'):
                aid = slugify(e['t'], used_ids)
                e['id'] = aid
                out.insert(0, f'<span class="sec-anchor" id="{aid}"></span>')
        # group into blocks separated by h2 / spans; wrap runs in <p>
        blocks, buf = [], []
        for o in out:
            if o.startswith('<h2') or o.startswith('<span class="sec-anchor"'):
                if buf:
                    blocks.append('<p>' + ' '.join(buf) + '</p>')
                    buf = []
                blocks.append(o)
            else:
                buf.append(o)
        if buf:
            blocks.append('<p>' + ' '.join(buf) + '</p>')
        html_pages.append('\n'.join(blocks))
    return html_pages

# ---------------------------------------------------------------- main
def main():
    pages = extract()
    print(f'pages extracted: {len(pages)}')

    from pypdf import PdfReader
    r = PdfReader(PDF)
    toc_entries = []
    def walk(o, d=0):
        for i in o:
            if isinstance(i, list):
                walk(i, d + 1)
            else:
                toc_entries.append({'l': d, 't': i.title,
                                    'p': r.get_destination_page_number(i)})
    walk(r.outline)
    entries = [e for e in toc_entries if e['t'] != 'Table of Contents']

    npages = [norm_ws(p).lower() for p in pages]
    unmatched = []
    for i, e in enumerate(entries):
        start = e['p']
        end = entries[i + 1]['p'] if i + 1 < len(entries) else len(pages) - 1
        end = max(end, start + 1)
        vs = title_variants(e['t'])
        found = None
        for pi in range(start, min(end + 2, len(pages))):
            txt = npages[pi]
            if any(v in txt for v in vs):
                found = pi
                break
        if found is None:
            # wider window fallback then trust outline
            for pi in range(start, min(start + 6, len(pages))):
                txt = npages[pi]
                if any(v in txt for v in vs):
                    found = pi
                    break
        if found is None:
            found = start
            unmatched.append(e['t'])
        e['found'] = found
    print('entries:', len(entries), '| unmatched (used outline page):', unmatched)

    page_html = build_page_html(pages, entries)

    missing_id = [e['t'] for e in entries if not e.get('id')]
    print('entries without anchor id:', len(missing_id), missing_id[:10])

    os.makedirs(DATA, exist_ok=True)

    # printed book page = pdf page - 9 for body (pdf0 12 -> printed 3)
    meta = {
        'title': 'For Gold & Glory',
        'subtitle': 'The Adventurer\u2019s Compendium',
        'version': 'v2.0.1 (6 June 2016)',
        'author': 'Justen P. Brown',
        'npages': len(page_html),
        'offset': 9,
    }
    index = [{
        't': e['t'], 'l': e['l'], 'p': e['found'],
        'id': e['id'],
        'c': next((x['t'] for x in reversed(entries[:i]) if x['l'] == 0), '')
    } for i, e in enumerate(entries)]

    json.dump(page_html, open(os.path.join(DATA, 'pages.json'), 'w'))
    json.dump(index, open(os.path.join(DATA, 'index.json'), 'w'))
    json.dump(meta, open(os.path.join(DATA, 'meta.json'), 'w'))
    size = os.path.getsize(os.path.join(DATA, 'pages.json')) / 1e6
    print(f'pages.json: {size:.2f} MB')

if __name__ == '__main__':
    main()
