#!/usr/bin/env python3
"""
ICMAIF 2026 Scraper — Parse Final Programme v8 PDF.
Conference: International Conference on Macroeconomic Analysis and International Finance
30th edition, May 27-30, 2026, Rethymno, Crete, Greece

Usage:
    python3 scrape_icmaif.py                        # uses cached text
    python3 scrape_icmaif.py --re-extract            # re-runs pdftotext
"""

import json, os, re, sys
from datetime import datetime

# ── Paths ──────────────────────────────────────────────────────────────────
HERE = os.path.dirname(os.path.abspath(__file__))
PDF_PATH = os.path.join(HERE, "Final-Programme-2026-v8.pdf")
TEXT_PATH = os.path.join(HERE, "icmaif_text.txt")
DATA_PATH = os.path.join(HERE, "data.json")


def extract_text(re_extract=False):
    if not re_extract and os.path.exists(TEXT_PATH):
        with open(TEXT_PATH, "r") as f:
            return f.read()
    try:
        import subprocess
        result = subprocess.run(
            ["pdftotext", "-layout", PDF_PATH, TEXT_PATH],
            capture_output=True, text=True
        )
        if result.returncode != 0:
            raise RuntimeError(result.stderr)
    except (FileNotFoundError, RuntimeError):
        import fitz
        text = "\n".join(page.get_text() for page in fitz.open(PDF_PATH))
        with open(TEXT_PATH, "w") as f:
            f.write(text)
    with open(TEXT_PATH, "r") as f:
        return f.read()


# ── Regex ──────────────────────────────────────────────────────────────────
DAY_RE = re.compile(r"^(Monday|Tuesday|Wednesday|Thursday|Firday|Saturday|Sunday),\s+(May|June)\s+\d+\w*,\s+2026$")
SESSION_RE = re.compile(r"^(Parallel\s+Session\s+\d+[A-Z]):?\s*(.*)$")
TIME_ROOM_RE = re.compile(r"^(\d{2}:\d{2})-(\d{2}:\d{2})\s+\(([^)]+)\)$")
CHAIR_RE = re.compile(r"Chair:\s*(.+)$")
DISCUSSANT_RE = re.compile(r"Discussant:\s*(.+)$")
KEYNOTE_RE = re.compile(r"^KEYNOTE\s+SPEECH")
NON_ACADEMIC = {"coffee", "lunch", "registration", "dinner", "welcome", "reception", "break"}
AUTHOR_RE = re.compile(r'(?:(?:^|,)\s*)([A-Za-z\u00c0-\u024f][A-Za-z\u00c0-\u024f\'\-\.\s]+?)\s*\(([A-Za-z\u00c0-\u024f][^)]+)\)')


def is_non_academic(line):
    return any(kw in line.lower() for kw in NON_ACADEMIC)


# ── Paper extraction ───────────────────────────────────────────────────────

def extract_papers_from_block(block_text):
    """
    Extract paper entries from a session text block.
    A block spans from session header to next session/day header.
    Within the block, papers are separated by Discussant: lines.
    
    Returns list of dicts: [{title, authors: [(name, inst), ...], discussant}]
    """
    # Normalise: remove form feeds, collapse multiple spaces, but keep line structure
    lines = []
    for line in block_text.split('\n'):
        line = line.replace('\f', '').strip()
        if line:
            lines.append(line)
    
    # Split on "Discussant:" lines — each segment is one paper
    papers_raw = []
    current = []
    for line in lines:
        if DISCUSSANT_RE.match(line):
            disc_name = DISCUSSANT_RE.match(line).group(1).strip()
            if current:
                papers_raw.append((' '.join(current), disc_name))
                current = []
            else:
                # Orphan discussant — attach to previous paper if any
                if papers_raw:
                    papers_raw[-1] = (papers_raw[-1][0], disc_name)
        else:
            # Skip lines that are just Chair/time/room headers
            if CHAIR_RE.match(line) or TIME_ROOM_RE.match(line) or line.startswith('Chair:'):
                continue
            current.append(line)
    
    # Remaining text (last paper, no discussant)
    if current:
        papers_raw.append((' '.join(current), ''))
    
    # Parse each paper
    papers = []
    for text, discussant in papers_raw:
        paper = parse_single_paper(text)
        if paper:
            if discussant:
                paper['discussant'] = discussant
            papers.append(paper)
        else:
            print(f"  ⚠️  Could not parse: {text[:80]}...")
    
    return papers


def parse_single_paper(text):
    """
    Parse a single paper's joined text into title + authors.
    Format: "Title , Name1 (Inst1), Name2 (Inst2), Name3 (Inst3)..."
    """
    text = text.strip()
    if not text:
        return None
    
    # Many titles have " , " separating title from author list
    # Also handle just ", " and other patterns
    # Strategy: find all Name (Institution) pairs first, then whatever's left is the title
    
    # Extract all author+institution pairs
    matches = list(AUTHOR_RE.finditer(text))
    authors = []
    for m in matches:
        name = m.group(1).strip().rstrip(',').strip()
        institution = m.group(2).strip()
        if name and len(name) > 1:
            authors.append((name, institution))
    
    if not authors:
        # No institution info — try treating everything as a title only
        return {'title': text, 'authors': [], 'presenter': ''}
    
    # Title = everything before the first author mention
    first_author_start = matches[0].start()
    title = text[:first_author_start].strip().rstrip(',').strip()
    
    if not title:
        # The text itself is a single "(Institution)" fragment — skip
        return None
    
    return {
        'title': title,
        'authors': [a[0] for a in authors],
        'presenter': authors[0][0] if authors else '',
    }


# ── Parser ─────────────────────────────────────────────────────────────────

def parse_program(lines):
    """Parse the full program into a list of session dicts."""
    sessions_out = []
    current_day = ""
    current_session = None
    session_text_lines = []
    in_session = False
    
    def flush_session():
        nonlocal current_session, session_text_lines, in_session
        if current_session and session_text_lines:
            block = '\n'.join(session_text_lines)
            papers = extract_papers_from_block(block)
            current_session['papers'] = papers
            sessions_out.append(current_session)
        current_session = None
        session_text_lines = []
        in_session = False
    
    i = 0
    while i < len(lines):
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()
        
        # Skip form feeds
        if stripped == '\f':
            i += 1
            continue
        
        # Day header
        m = DAY_RE.match(stripped)
        if m:
            flush_session()
            current_day = stripped
            i += 1
            continue
        
        # Non-academic (coffee, lunch, registration, etc.)
        if is_non_academic(stripped):
            i += 1
            continue
        
        # Session header
        m = SESSION_RE.match(stripped)
        if m:
            flush_session()
            session_id = m.group(1)
            session_title = m.group(2).strip().strip(':').strip()
            
            # Parse next lines for time/room and chair
            time_val = ""
            room_val = ""
            chair_val = ""
            
            j = i + 1
            while j < len(lines):
                next_line = lines[j].strip()
                if not next_line or next_line == '\f':
                    j += 1
                    continue
                
                tm = TIME_ROOM_RE.match(next_line)
                if tm:
                    time_val = f"{tm.group(1)}-{tm.group(2)}"
                    room_val = tm.group(3)
                    j += 1
                    continue
                
                cm = CHAIR_RE.match(next_line)
                if cm:
                    chair_val = cm.group(1).strip()
                    j += 1
                    continue
                
                # If we hit another session, day, or keynote, stop
                if SESSION_RE.match(next_line) or DAY_RE.match(next_line) or KEYNOTE_RE.match(next_line):
                    break
                if is_non_academic(next_line):
                    j += 1
                    break
                break
            
            current_session = {
                'session_id': session_id,
                'session_title': f"{session_id}: {session_title}" if session_title else session_id,
                'session_type': 'Contributed',
                'track': session_title,
                'day': current_day.split(',')[0] if ',' in current_day else '',
                'date': parse_date(current_day),
                'time': time_val,
                'room': room_val,
                'chair': chair_val,
                'papers': [],
            }
            in_session = True
            # Skip to the content after header lines
            i = j
            continue
        
        # Keynote speech
        if KEYNOTE_RE.match(stripped):
            flush_session()
            keynote = {
                'session_id': f"KEYNOTE_{len(sessions_out)+1}",
                'session_title': stripped,
                'session_type': 'Keynote',
                'track': 'Keynote',
                'day': current_day.split(',')[0] if ',' in current_day else '',
                'date': parse_date(current_day),
                'time': '',
                'room': '',
                'chair': '',
                'papers': [],
            }
            # Parse following lines for details
            j = i + 1
            speaker = ""
            talk_title = ""
            while j < len(lines):
                n = lines[j].strip()
                if not n:
                    j += 1
                    continue
                cm = CHAIR_RE.match(n)
                if cm:
                    keynote['chair'] = cm.group(1).strip()
                    j += 1
                    continue
                tm = TIME_ROOM_RE.match(n)
                if tm:
                    keynote['time'] = f"{tm.group(1)}-{tm.group(2)}"
                    keynote['room'] = tm.group(3)
                    j += 1
                    continue
                if SESSION_RE.match(n) or DAY_RE.match(n) or KEYNOTE_RE.match(n) or is_non_academic(n):
                    break
                # Store whatever line it is
                if not speaker:
                    speaker = n
                elif not talk_title and (n.startswith('"') or n.startswith('"')):
                    talk_title = n.strip('"').strip('"').strip()
                j += 1
            
            if speaker:
                sp_name = speaker.split('(')[0].strip() if '(' in speaker else speaker
                keynote['papers'].append({
                    'paper_id': f"K{len(sessions_out)+1:02d}-01",
                    'title': talk_title or f"Keynote: {sp_name}",
                    'authors': [sp_name],
                    'presenter': sp_name,
                })
            
            sessions_out.append(keynote)
            i = j
            continue
        
        # If we're inside a session, collect lines
        if in_session and stripped:
            session_text_lines.append(stripped)
        
        i += 1
    
    flush_session()
    return sessions_out


def parse_date(day_header):
    """Convert 'Thursday, May 28th, 2026' → '2026-05-28'."""
    if not day_header:
        return ""
    m = re.search(r'(May|June)\s+(\d+)', day_header)
    if not m:
        return ""
    month_map = {'May': '05', 'June': '06'}
    return f"2026-{month_map.get(m.group(1), '05')}-{int(m.group(2)):02d}"


# ── Build data.json ────────────────────────────────────────────────────────

PARTICIPANT_LIST_URL = "https://icmaif.soc.uoc.gr/list-of-participants/"


def scrape_participant_institutions():
    """
    Scrape the ICMAIF participant list page to get name → institution mapping.
    The page has an HTML table with columns: Surname, Name, Affiliation, Email.
    Returns dict: {canonical_name: institution_string}
    """
    import urllib.request
    from html.parser import HTMLParser
    import html

    print(f"  🌐 Scraping participant list from {PARTICIPANT_LIST_URL}...")
    try:
        req = urllib.request.Request(PARTICIPANT_LIST_URL, headers={
            'User-Agent': 'Mozilla/5.0 (compatible; HermesBot/1.0)'
        })
        with urllib.request.urlopen(req, timeout=30) as resp:
            html_content = resp.read().decode('utf-8')
    except Exception as e:
        print(f"  ⚠️  Could not fetch participant list: {e}")
        return {}

    # Parse HTML table properly
    class TableParser(HTMLParser):
        def __init__(self):
            super().__init__()
            self.in_td = False
            self.in_tr = False
            self.current_row = []
            self.rows = []
            self.current_text = ""
        def handle_starttag(self, tag, attrs):
            if tag == 'tr':
                self.current_row = []
                self.in_tr = True
            if self.in_tr and tag in ('td', 'th'):
                self.in_td = True
                self.current_text = ""
        def handle_endtag(self, tag):
            if tag == 'tr' and self.in_tr:
                if self.current_row:
                    self.rows.append(self.current_row)
                self.in_tr = False
            if tag in ('td', 'th') and self.in_td:
                self.in_td = False
                self.current_row.append(html.unescape(self.current_text.strip()))
        def handle_data(self, data):
            if self.in_td:
                self.current_text += data

    parser = TableParser()
    parser.feed(html_content)

    # Find rows with 4 cells (Surname, Name, Affiliation, Email)
    inst_map = {}
    for row in parser.rows:
        if len(row) >= 4:
            surname = row[0].strip()
            given_name = row[1].strip()
            affiliation = row[2].strip()
            
            # Skip header row
            if surname == 'Surname' or given_name == 'Name':
                continue
            
            # Build full name as "Given Surname"
            full_name = f"{given_name} {surname}"
            inst_map[full_name] = affiliation
            
            # Also store as "Given Surname" for matching
            # Names with middle initials: "Maria-Eleni Agoraki" vs "Maria-Eleni K. Agoraki"
            # Store both with and without middle initial from list
            parts = full_name.split()
            if len(parts) >= 3:
                # "Jan Acedański" → "Jan Acedański" only (2 parts = fine)
                # "Alin Marius Andries" → 3 parts
                # Store "Alin Andries" as variant
                no_mid = f"{parts[0]} {parts[-1]}"
                if no_mid != full_name:
                    inst_map[no_mid] = affiliation

    print(f"  ✅ Found {len(inst_map)} participant entries with institutions")
    
    # Build surname index for fuzzy matching
    inst_by_surname = {}
    for full_name, inst in inst_map.items():
        parts = full_name.split()
        if len(parts) >= 2:
            surname = parts[-1].lower()
            given = parts[0]
            if surname not in inst_by_surname:
                inst_by_surname[surname] = []
            inst_by_surname[surname].append((given, inst))
    
    return inst_map, inst_by_surname


def fuzzy_match_name(name, inst_map, inst_by_surname=None):
    """
    Try to match a name from the PDF against the participant list.
    """
    if not name:
        return ""
    
    # Direct match
    if name in inst_map:
        return inst_map[name]
    
    parts = name.split()
    if len(parts) < 2:
        return ""
    
    surname = parts[-1]
    given_first = parts[0]
    
    # Try reverse: "Calderon Luis" or "Calderon, Luis"
    reversed_name = f"{surname} {given_first}"
    if reversed_name in inst_map:
        return inst_map[reversed_name]
    reversed_comma = f"{surname}, {given_first}"
    if reversed_comma in inst_map:
        return inst_map[reversed_comma]
    
    # Try dropping middle initial: "Maria-Eleni K. Agoraki" → "Maria-Eleni Agoraki"
    no_mid = f"{given_first} {surname}"
    if no_mid in inst_map:
        return inst_map[no_mid]
    no_mid_rev = f"{surname} {given_first}"
    if no_mid_rev in inst_map:
        return inst_map[no_mid_rev]
    
    # Surname-based matching with ambiguity guard
    name_surname = surname.lower()
    name_given_init = given_first[0].lower()
    
    if inst_by_surname is not None:
        matches = inst_by_surname.get(name_surname, [])
        if len(matches) == 1:
            # Only one person with this surname — safe match
            return matches[0][1]
        elif len(matches) > 1:
            # Multiple people with same surname — check given name initial
            for g, aff in matches:
                if g and g[0].lower() == name_given_init:
                    return aff
            # Also check Unicode variations (Paweł vs Pawel, Nikoalos vs Nikolaos)
            for g, aff in matches:
                if g and (g.lower() == name_surname or 
                          name_surname in g.lower() or g.lower() in name_surname):
                    continue  # skip surname-only match
                # Check for close spelling (Levenshtein-like)
                g_normalized = g.lower().replace('ł', 'l').replace('ń', 'n')
                gn_normalized = given_first.lower().replace('ł', 'l').replace('ń', 'n')
                if g_normalized == gn_normalized:
                    return aff
    
    return ""


def build_data_json(sessions):
    # Scrape institutions
    inst_map, inst_by_surname = scrape_participant_institutions()
    
    participant_map = {}
    
    for session in sessions:
        for paper in session.get('papers', []):
            for name in paper.get('authors', []):
                if name:
                    institution = fuzzy_match_name(name, inst_map, inst_by_surname)
                    if name not in participant_map:
                        participant_map[name] = {
                            'name': name,
                            'institution': institution,
                            'is_presenter': name == paper.get('presenter'),
                            'papers': [paper.get('title', '')],
                            'paper_titles': [],
                        }
                    else:
                        if paper.get('title') not in participant_map[name]['papers']:
                            participant_map[name]['papers'].append(paper.get('title', ''))
                        if name == paper.get('presenter'):
                            participant_map[name]['is_presenter'] = True
                        # Fill institution if previously empty
                        if not participant_map[name]['institution'] and institution:
                            participant_map[name]['institution'] = institution

    # Also add chairs to participant list if not already there
    for session in sessions:
        chair = session.get('chair', '')
        if chair and chair not in participant_map:
            institution = fuzzy_match_name(chair, inst_map)
            participant_map[chair] = {
                'name': chair,
                'institution': institution,
                'is_presenter': False,
                'papers': [],
                'paper_titles': [],
            }

    participants = sorted(participant_map.values(), key=lambda x: x['name'])

    # Stats
    with_inst = sum(1 for p in participants if p['institution'])
    print(f"  🏢 Participants with institutions: {with_inst}/{len(participants)} ({100*with_inst//len(participants) if participants else 0}%)")
    
    # Detect truncated author names (2-letter uppercase codes)
    trunced = set()
    for s in sessions:
        for p in s['papers']:
            for a in p['authors']:
                if re.match(r'^[A-Z]{2}$', a.strip()):
                    trunced.add(a)
    if trunced:
        print(f"⚠️  Truncated author names found: {sorted(trunced)}")
    
    data = {
        "conference": {
            "name": "International Conference on Macroeconomic Analysis and International Finance",
            "short_name": "ICMAIF 2026",
            "year": 2026,
            "edition": "30th",
            "start_date": "2026-05-27",
            "end_date": "2026-05-30",
            "location": "Rethymno, Crete, Greece",
            "venue": "University of Crete",
            "city": "Rethymno",
            "country": "Greece",
            "website": "https://icmaif.soc.uoc.gr/",
            "program_url": "https://icmaif.soc.uoc.gr/wp-content/uploads/2026/06/Final-Programme-2026-v8.pdf",
            "organizer": "University of Crete, Department of Economics",
            "description": "30th International Conference on Macroeconomic Analysis and International Finance.",
            "extras": {
                "keynote_speakers": [
                    "Timothy Taylor (Journal of Economic Perspectives)",
                    "Steven J. Davis (Hoover Institution at Stanford University)",
                    "Stavros Panageas (UCLA)",
                    "Mark Spiegel (Federal Reserve Bank of San Francisco)",
                ],
                "associated_journals": [
                    "Journal of International Money and Finance",
                    "Journal of Financial Stability",
                    "Oxford Economic Papers",
                    "Journal of Forecasting",
                ],
            },
        },
        "scrape_metadata": {
            "scraped_at": datetime.now().strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source_url": "https://icmaif.soc.uoc.gr/",
            "program_url": "https://icmaif.soc.uoc.gr/wp-content/uploads/2026/06/Final-Programme-2026-v8.pdf",
            "program_available": True,
            "program_type": "pdf",
            "script_name": "scrape_icmaif.py",
            "notes": f"Parsed from Final Programme v8 PDF. {len(sessions)} sessions.",
            "errors": [],
        },
        "sessions": sessions,
        "participants": participants,
        "papers": [],
        "total_sessions": len(sessions),
        "total_papers": sum(len(s['papers']) for s in sessions),
        "total_participants": len(participants),
    }
    return data


# ── Main ───────────────────────────────────────────────────────────────────

def main():
    re_extract = "--re-extract" in sys.argv
    
    print("📄 Extracting text from PDF...")
    raw_text = extract_text(re_extract=re_extract)
    lines = raw_text.split('\n')
    
    print("🔍 Parsing program...")
    sessions = parse_program(lines)
    
    print(f"  Sessions: {len(sessions)}")
    print(f"  Papers: {sum(len(s['papers']) for s in sessions)}")
    
    print("📝 Building data.json...")
    data = build_data_json(sessions)
    
    with open(DATA_PATH, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    
    print(f"✅ data.json written!")
    print(f"   Sessions: {data['total_sessions']}")
    print(f"   Papers: {data['total_papers']}")
    print(f"   Participants: {data['total_participants']}")
    
    # Validation check
    if data['total_papers'] < 200:
        print(f"⚠️  Low paper count ({data['total_papers']}) — expected ~350 for 4-day conference")
        print(f"   Check for parsing issues in the session content")


if __name__ == '__main__':
    main()
