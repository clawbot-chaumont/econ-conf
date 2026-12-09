#!/usr/bin/env python3
"""
Custom parser for AFFI 2026 program PDF.
Uses precise line-level extraction from PyMuPDF get_text("dict").
"""

import json, os, re, sys
from collections import Counter, defaultdict

# Column boundaries
TITLE_MAX_X = 210
SPEAKER_MAX_X = 268
AUTHOR_MIN_X = 265
DISCUSSANT_MIN_X = 498

# The title column actually starts its lines at x ~= 20-140; the Speaker column
# begins near x ~= 200. Titles wrap onto continuation lines that sit in the SAME
# column but are interleaved (in y-order) with speaker/author/discussant lines
# belonging to the row. Title membership must therefore be decided by x-position
# only, well below the Speaker column, not by y-adjacency.
TITLE_BOUND_X = 195

# The Speaker column holds the presenter's short name and is the per-paper row
# marker. It sits between the title column and the Authors column.
SPEAKER_COL_MIN = 195
SPEAKER_COL_MAX = 255

#: An Authors-column presenter cell: a proper name followed by the opening
#: parenthesis of its affiliation (the closing parenthesis may wrap to the next
#: line, so only the "Name (" shape is required).
_AUTHOR_CELL = re.compile(r"^[A-ZÀ-Þ][\w’'.\-]+(?:\s+[A-ZÀ-Þ]?[\w’'.\-]*){1,4}\s*\([^)]")

def get_lines(page):
    """Extract lines with spans from a page."""
    lines = []
    for block in page.get_text("dict")['blocks']:
        if block['type'] != 0:
            continue
        for line in block['lines']:
            spans = [(s['bbox'][0], s['text']) for s in line['spans'] if s['text'].strip()]
            if spans:
                lines.append({
                    'y': line['bbox'][1],
                    'x0': min(s[0] for s in spans),
                    'x1': max(s[0] + len(s[1]) * 5 for s in spans),  # approx
                    'spans': spans,
                    'text': ' '.join(s[1] for s in spans)
                })
    lines.sort(key=lambda l: (l['y'], l['x0']))
    return lines

def is_letter_spaced(text):
    """Detect truly letter-spaced text (e.g. ``P a r a l l e l  s e s s i o n s``).

    Only headings are rendered with every character as its own token. Natural
    titles can contain a few one-letter words (``A``, ``I``) or hyphenated
    fragments, so a low single-token ratio is not enough: letter-spacing shows up
    as a majority of single characters over a run of many tokens.
    """
    words = text.split()
    if len(words) < 5:
        return False
    singles = sum(1 for w in words if len(w) == 1 and w.isalpha())
    return singles >= 0.5 * len(words)

def _segment_into_papers(session_lines):
    """Split one session block's lines into paper rows.

    The programme is a borderless 4-column table (Title | Speaker | Authors |
    Discussant). Wrapped titles produce Title-column lines that interleave, in
    y-order, with the Speaker / Authors / Discussant cells of the same row, so a
    vertical-gap heuristic cannot tell a wrapped title from the next paper.

    The cell that appears exactly once per paper is the **Speaker** cell: the
    presenter's short name (``x`` ~ 195-255). Its lines form a small group (the
    name wraps onto 1-3 lines) and those groups are the row delimiters. Each
    Title-column line is attached to the speaker group nearest to it by vertical
    distance (titles sit just above their presenter, with continuations a few
    points below). Some blocks inline the presenter name inside the Title cell
    instead of using the Speaker column; those blocks are anchored on their
    topmost Authors ``Name (Institution …)`` cell.

    Returns ``[(speaker_name, title, author_text, discussant_text), ...]``.
    """
    speaker_lines = [(l['y'], l['text'].strip()) for l in session_lines
                     if SPEAKER_COL_MIN <= l['x0'] < SPEAKER_COL_MAX]
    title_lines = [(l['y'], l['x0'], l['text'].strip()) for l in session_lines
                   if l['x0'] < TITLE_BOUND_X and _is_title_text(l['text'])]

    # Group the speaker short-name lines: a person's name wraps at the same
    # column, so merge consecutive lines that are close in y.
    groups = []
    for y, text in sorted(speaker_lines):
        if groups and y - groups[-1][-1][0] <= 14:
            groups[-1].append((y, text))
        else:
            groups.append([(y, text)])

    # Some blocks (notably the first one on a day) inline the presenter's short
    # name inside the Title cell instead of using the Speaker column, leaving the
    # first paper unanchored. Anchor it on the block's topmost Authors cell.
    if title_lines:
        first_title_y = min(y for y, _x, _t in title_lines)
        anchored = any(abs(g[0][0] - first_title_y) <= 36 for g in groups)
        if not anchored:
            author_cells = [
                (l['y'], l['text'].strip()) for l in session_lines
                if SPEAKER_COL_MAX <= l['x0'] < DISCUSSANT_MIN_X
                and _AUTHOR_CELL.match(l['text'].strip())
                and l['y'] <= first_title_y + 2
            ]
            if author_cells:
                top_y, top_text = min(author_cells)
                groups.insert(0, [(top_y, top_text)])

    # Inline-presenter rows: some papers name the presenter only in the Authors
    # column and embed that name at the end of the title's last line (e.g.
    # '... Asset Management? Vikram Nanda'). That Authors cell sits just above
    # its title run. Treat such a cell as a row anchor when its surname closes a
    # nearby title line and it is not already one of the speaker groups.
    group_names = ' '.join(t for g in groups for _y, t in g).lower()
    for line in session_lines:
        if not (SPEAKER_COL_MAX <= line['x0'] < DISCUSSANT_MIN_X):
            continue
        name = _presenter_name(line['text'])
        if not name or name.lower() in group_names:
            continue
        surname = name.split()[-1]
        closes_title = any(
            abs(tl_y - line['y']) <= 16 and _t.rstrip().endswith(surname)
            for tl_y, _x, _t in title_lines
        )
        if closes_title and not any(abs(g[0][0] - line['y']) <= 6 for g in groups):
            groups.append([(line['y'], name)])

    groups.sort(key=lambda g: g[0][0])
    group_starts = [g[0][0] for g in groups]
    papers = []
    for k, group in enumerate(groups):
        top = group_starts[k]
        title_parts = []
        for y, _x, text in title_lines:
            nearest = min(range(len(group_starts)),
                          key=lambda i: abs(group_starts[i] - y))
            if nearest == k and abs(group_starts[k] - y) <= 36:
                title_parts.append((y, text))
        title_parts.sort()
        title = _clean_title(' '.join(text for _y, text in title_parts))

        bottom = group_starts[k + 1] if k + 1 < len(group_starts) else float('inf')
        author_parts = []
        discussant_parts = []
        for line in session_lines:
            if not (top - 9 <= line['y'] < bottom):
                continue
            for span_x, span_text in line['spans']:
                span_text = span_text.strip()
                if not span_text or span_x < SPEAKER_COL_MAX:
                    continue
                if span_x < DISCUSSANT_MIN_X:
                    author_parts.append(span_text)
                else:
                    discussant_parts.append(span_text)

        speaker = ' '.join(t for _y, t in group)
        author_text = ' '.join(author_parts)
        # When the presenter's short name is inlined into the title cell it can end
        # up glued to the end of the title; drop it once we know the presenter.
        presenter = _presenter_name(author_text)
        if presenter and title.endswith(presenter):
            title = title[: -len(presenter)].rstrip(' ,-')

        # The source occasionally leaves a paper without any Speaker/Authors cell
        # (e.g. a short standalone 'I don't know'), so its title is a single short
        # line, right after a question mark, with no Authors cell at or below it.
        # That is the one shape that is unambiguously a separate paper; subtitles
        # of the same paper sit among the Authors cells instead.
        if len(title_parts) >= 2:
            last_y = title_parts[-1][0]
            prev_ends_q = title_parts[-2][1].rstrip().endswith('?')
            short_last = len(title_parts[-1][1].split()) <= 4
            no_author_below = not any(
                SPEAKER_COL_MAX <= l['x0'] < DISCUSSANT_MIN_X and l['y'] >= last_y - 2
                for l in session_lines
            )
            if prev_ends_q and short_last and no_author_below:
                head = ' '.join(t for _y, t in title_parts[:-1]).strip()
                tail = title_parts[-1][1].strip()
                papers.append((speaker, head, author_text, ' '.join(discussant_parts)))
                papers.append(('', tail, '', ''))
                continue

        papers.append((speaker, title, author_text, ' '.join(discussant_parts)))
    return papers


def _presenter_name(author_text):
    """Return the first author's name from ``Name (Institution …)`` text."""
    m = re.match(r"([A-ZÀ-Þ][\w’'.\-]+(?:\s+[A-ZÀ-Þ]?[\w’'.\-]*){1,4})\s*\(",
                 author_text.strip())
    if not m:
        return None
    return m.group(1).strip()


def _is_title_text(text):
    """True for a Title-column line that is real title copy (not a header)."""
    t = text.strip()
    if len(t) < 4 or '|' in t:
        return False
    if is_letter_spaced(t):
        return False
    if t in ('Title', 'Speaker', 'Authors', 'Discussant'):
        return False
    if re.match(r'^(Monday|Tuesday|Wednesday|Thursday|Friday|P a|s e|S e)', t):
        return False
    if re.match(r'^\d{1,2}:\d{2}\s*[ap]\.?m', t):
        return False
    return True


def _clean_title(title):
    title = re.sub(r'^\s*[›>\-\u2022]\s*', '', title)
    title = title.replace('\xa0', ' ')
    return re.sub(r'\s+', ' ', title).strip()


def _parse_author_cell(author_text, speaker):
    """Return ``(author, institution)`` from the row's Authors-column text."""
    final_author = ''
    final_institution = ''
    people = re.findall(r'([A-Za-z\-\'À-ÿ\s.]+?)\s*\(([^)]+)\)', author_text)
    if people:
        first_name = people[0][0].strip()
        parts_list = first_name.split()
        if len(parts_list) >= 3:
            unique = []
            for p in parts_list:
                if p not in unique:
                    unique.append(p)
            first_name = ' '.join(unique)
        final_author = first_name
        final_institution = people[0][1].strip()
    elif speaker:
        final_author = speaker
    return final_author, final_institution


def classify_line(line):
    """Classify a line based on its x-position of spans."""
    x0 = line['x0']
    text = line['text']
    
    if x0 < TITLE_MAX_X:
        return 'title'
    elif x0 < AUTHOR_MIN_X:
        return 'speaker'
    elif x0 < DISCUSSANT_MIN_X:
        return 'author'
    else:
        return 'discussant'

def parse_affi_pdf(pdf_path):
    """Parse the AFFI 2026 PDF program."""
    import fitz

    doc = fitz.open(pdf_path)
    all_sessions = []

    # Pages 5-21 contain program content (0-indexed 4-20).
    # Skip: page 7 (keynote), pages 14-15 (restaurant info + keynote 2).
    skip_pages = {6, 13, 14}
    for pnum in range(4, min(21, len(doc))):
        if pnum in skip_pages:
            continue
        page = doc[pnum]
        lines = get_lines(page)

        # Order lines by (y, x) so a session block is a contiguous slice between
        # session headers ("Name | Room ... Chairman: ...").
        header_idx = [
            i for i, l in enumerate(lines)
            if '|' in l['text'] and 'Chairman' in l['text']
        ]

        # The content above the first header (page title, times) is ignored; each
        # header opens a session that runs until the next header (or page end).
        bounds = header_idx + [len(lines)]
        for h in range(len(header_idx)):
            header = lines[bounds[h]]
            body = lines[bounds[h] + 1: bounds[h + 1]]

            parts = header['text'].split('|')
            session_name = parts[0].strip()
            rest = parts[1] if len(parts) > 1 else ''
            room_m = re.search(r'Room\s*(\d+[A-Za-z]*)', rest)
            room = f"Room {room_m.group(1)}" if room_m else ''
            chair_m = re.search(r'Chairman:\s*(.+)$', rest)
            chair = chair_m.group(1).strip() if chair_m else ''

            session = {
                'session_title': session_name,
                'room': room,
                'chair': chair,
                'papers': [],
            }
            for speaker, title, author_text, _discussant in _segment_into_papers(body):
                if not title or len(title) <= 5:
                    continue
                author, institution = _parse_author_cell(author_text, speaker)
                session['papers'].append({
                    'author': author,
                    'institution': institution,
                    'title': title,
                })
            if session['papers']:
                all_sessions.append(session)

    doc.close()
    return all_sessions


def normalize_data(sessions):
    """Build participant index."""
    participants = {}
    for s in sessions:
        for p in s.get('papers', []):
            name = p.get('author', '').strip()
            if not name:
                continue
            if name not in participants:
                participants[name] = {
                    'name': name,
                    'institution': p.get('institution', ''),
                    'papers': [],
                    'is_presenter': True
                }
            participants[name]['papers'].append({
                'title': p.get('title', ''),
                'session': s.get('session_title', '')
            })
    return sessions, participants


if __name__ == "__main__":
    import sys
    pdf_path = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/economics-conferences/affi2026/program.pdf")
    output_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.expanduser("~/economics-conferences/affi2026")
    
    print(f"Parsing: {pdf_path}")
    sessions = parse_affi_pdf(pdf_path)
    sessions, participants = normalize_data(sessions)
    
    total_papers = sum(len(s.get('papers', [])) for s in sessions)
    
    print(f"\nFound {len(sessions)} sessions, {total_papers} papers, {len(participants)} participants\n")
    
    for i, s in enumerate(sessions, 1):
        print(f"  {i:2d}. {s.get('session_title', '?')[:55]}")
        print(f"      Room: {s.get('room', '')}, Chair: {s.get('chair', '')[:35]}")
        for p in s.get('papers', []):
            auth = p.get('author', '?')[:35]
            print(f"      - {auth:35s} | {p.get('title', '?')[:60]}")
            if p.get('institution'):
                print(f"        {p.get('institution', '')[:60]}")
    
    # Institution stats
    inst_counts = Counter()
    inst_counts_all = Counter()
    for s in sessions:
        for p in s.get('papers', []):
            inst = p.get('institution', '')
            if len(inst) > 5:
                inst_counts[inst] += 1
            inst_counts_all[inst] += 1
    
    print(f"\n\n🏛️  TOP INSTITUTIONS (with at least 2 papers):")
    for i, (inst, count) in enumerate(inst_counts.most_common(20), 1):
        if count >= 2:
            print(f"  {i:2d}. {inst:60s} {count:2d}")
    
    # Save
    output = {
        "conference": "AFFI 2026 - 42nd International Conference of the French Finance Association",
        "source": pdf_path,
        "source_page": "https://affi2026.sciencesconf.org",
        "pdf_download_url": "https://drive.uca.fr/seafhttp/f/af1e47423c0f4c42a1ca/",
        "total_papers": total_papers,
        "total_participants": len(participants),
        "sessions": sessions,
        "participants": sorted(participants.values(), key=lambda x: x['name'])
    }
    
    os.makedirs(output_dir, exist_ok=True)
    out_path = os.path.join(output_dir, "data.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)
    
    print(f"\n✅ Saved to {out_path}")
