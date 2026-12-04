"""Rate every question in the bank for difficulty, 0 to 100, with Claude.

The score judges the question alone (steps, abstraction, traps, reading load), never the
student's record. Each question gets:  rating: { score, concepts, why, model, at }
written into data/questions/<id>/meta.json, with updatedAt bumped so the app notices
the change and syncs it like any other edit.

Usage:
  python rate.py --limit 24 --sample     # dry run: 24 questions spread across the bank
  python rate.py                         # everything still unrated
  python rate.py --rerate --section Math # rate again, one section
  python rate.py --export                # write data/ratings.json for the site to import
  python rate.py --backup my-backup.jsonl  # rate the questions in an "Export everything" backup instead

A backup from another copy of the bank (the GitHub Pages site, another computer) holds the
question images inside it, so its questions can be rated here without adding them to the
data folder: the ratings go only into data/ratings.json, to be dropped on that site.

The ratings file is how the ratings reach a copy of the bank that lives in a browser (the
GitHub Pages site, another computer): drop it on the site like a backup, and it applies the
rating to every question it knows by id and syncs it on through Google Drive.

Two providers:
  anthropic  Claude Opus 5.5, key in data/anthropic-key.txt (or ANTHROPIC_API_KEY); batches of 8, thinking on.
  groq       Qwen 3.8 27B on Groq's free tier, key in data/groq-key.txt (or GROQ_API_KEY); the model takes at
             most 3 images per request, so each question is stitched into one image and sent 3 at a time,
             paced to the 8,000 tokens-per-minute limit. Slower and rougher, but free.
The provider defaults to groq when data/groq-key.txt exists, else anthropic; --provider overrides.
"""
import argparse, base64, io, json, os, re, sys, time, threading, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

try:
    import anthropic
except ImportError:
    anthropic = None

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data'
LOG = DATA / 'ratings-log.jsonl'
MODEL = 'claude-opus-5-5'
GROQ_MODEL = 'qwen/qwen3.8-27b'
GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions'
# $ per million tokens: input, cache write (1.25x), cache read, output
PRICE = {'claude-opus-5-5': (4, 5, 0.40, 20), 'claude-sonnet-5-5': (2, 2.5, 0.20, 10), 'claude-haiku-5-5': (0.10, 0.125, 0.01, 0.50)}

RUBRIC = """You rate digital SAT and PSAT questions for difficulty. You will get a batch of questions from one section, each as images (or text) with its College Board domain and skill. Give every question a score from 0 to 100, where 100 is the hardest, judged on the question alone. Nothing about any particular student matters.

Work each question yourself first, so you know how many genuine steps it takes and where the trap is. Then score it on this scale:

- 0 to 20: a warm-up. One step, direct recall or a single read-off. Questions 1 to 5 of a module.
- 21 to 40: routine. A standard procedure, two steps, little reading, nothing hidden.
- 41 to 60: mid-module. A standard concept with one twist, several steps, or careful reading of a dense text.
- 61 to 80: hard. Multi-step reasoning, a parameter or constant to reason about, an obvious first move that is a trap, unusual phrasing of a familiar idea, or two concepts combined. Questions 15 to 19 of the harder Math Module 2 or the equivalent in Reading and Writing.
- 81 to 95: the hardest on a real test. The last two or three questions of the harder Module 2: abstract or fully parameterised, needs a non-obvious insight, chains three or more concepts, or the distinction between choices is very subtle. Most students miss these.
- 96 to 100: beyond what the real test asks. Reserve for genuinely exceptional items.

What raises the score: the number of independent steps; abstraction (constants like k, "for all x", general statements instead of numbers); a trap in the obvious approach; needing to recognise which concept applies; heavy algebra that must be organised; for Reading and Writing, dense or technical text, subtle differences between choices, inference across sentences, and rare conventions.
What does not raise the score by itself: the question being long; the topic having an advanced-sounding name; the choices being numbers with many digits.

Spread the scores. Questions in one batch differ, and the scores must show it, so do not cluster everything near one value. All these questions were labelled Hard by College Board, which means the useful range is wide: a Hard label covers everything from a plain three-step problem (around 55) to a last-question killer (around 90).

For each question also give:
- concepts: 1 to 3 short lowercase tags naming the specific thing tested, as specific as you can ("vertex form of a parabola", "system with infinitely many solutions", "conditional probability from a two-way table", "transition: contrast", "subject-verb agreement across a modifier"). Not the domain name.
- why: one sentence, at most 25 words, on what makes it as hard or as easy as you scored it.

Return one rating per question, in the order given, using the exact id you were given."""

SCHEMA = {
    'type': 'object',
    'properties': {
        'ratings': {
            'type': 'array',
            'items': {
                'type': 'object',
                'properties': {
                    'id': {'type': 'string'},
                    'score': {'type': 'integer'},
                    'concepts': {'type': 'array', 'items': {'type': 'string'}},
                    'why': {'type': 'string'},
                },
                'required': ['id', 'score', 'concepts', 'why'],
                'additionalProperties': False,
            },
        }
    },
    'required': ['ratings'],
    'additionalProperties': False,
}


GROQ_SCHEMA = json.loads(json.dumps(SCHEMA))
_item = GROQ_SCHEMA['properties']['ratings']['items']
_item['properties'] = {'id': {'type': 'string'}, 'work': {'type': 'string'}, **{k: v for k, v in _item['properties'].items() if k != 'id'}}
_item['required'] = ['id', 'work', 'score', 'concepts', 'why']
GROQ_NOTE = """
Before scoring each question, write its "work" field: the solution in at most 60 words, counting the genuine steps and naming the trap if there is one. Then score. Answer in JSON only."""


def read_groq_key():
    f = DATA / 'groq-key.txt'
    if f.exists():
        k = f.read_text(encoding='utf-8').strip().strip('"').strip("'")
        if k:
            return k
    k = os.environ.get('GROQ_API_KEY', '').strip()
    if k:
        return k
    sys.exit(f'No key: put it on one line in {f}, or set GROQ_API_KEY.')


def read_key():
    f = DATA / 'anthropic-key.txt'
    if f.exists():
        k = f.read_text(encoding='utf-8').strip().strip('"').strip("'")
        if k:
            return k
    k = os.environ.get('ANTHROPIC_API_KEY', '').strip()
    if k:
        return k
    sys.exit(f'No key: put it on one line in {f}, or set ANTHROPIC_API_KEY.')


def load_backup(path):
    """Questions from an 'Export everything' backup: one JSON record per line, images as data URLs."""
    qs = []
    with open(path, encoding='utf-8') as f:
        head = json.loads(f.readline())
        if head.get('app') != 'module-builder':
            sys.exit(f'{path} is not a Module Builder backup.')
        for line in f:
            if not line.strip():
                continue
            rec = json.loads(line)
            if rec.get('t') != 'question':
                continue
            q = rec['v']
            q['_dir'] = None
            qs.append(q)
    return qs


def load_ratings_file():
    f = DATA / 'ratings.json'
    if not f.exists():
        return {}
    try:
        return json.loads(f.read_text(encoding='utf-8')).get('ratings', {})
    except ValueError:
        return {}


def load_questions():
    qs = []
    for f in sorted((DATA / 'questions').glob('*/meta.json')):
        try:
            q = json.loads(f.read_text(encoding='utf-8'))
        except ValueError:
            print(f'skipping unreadable {f}', file=sys.stderr)
            continue
        q['_dir'] = f.parent
        qs.append(q)
    return qs


def img_block(src):
    """src is a crop file path, or a data URL from a backup."""
    if isinstance(src, str):
        head, _, data = src.partition(',')
        media = head[5:].split(';')[0] or 'image/png'
        return {'type': 'image', 'source': {'type': 'base64', 'media_type': media, 'data': data}}
    data = base64.standard_b64encode(src.read_bytes()).decode('ascii')
    media = 'image/webp' if src.suffix == '.webp' else 'image/png'
    return {'type': 'image', 'source': {'type': 'base64', 'media_type': media, 'data': data}}


def crop(q, name):
    """The image for one part of a question: a file in its folder, or the data URL a backup carries."""
    if q.get('_dir') is None:
        part = q.get('choices', [])[int(name[1])] if name.startswith('c') else q.get(name)
        return part.get('data') if isinstance(part, dict) and part.get('data') else None
    for ext in ('.png', '.webp'):
        p = q['_dir'] / f'{name}{ext}'
        if p.exists():
            return p
    return None


def text_of(c):
    """A text question part, as the app stores it: { note, passage, text }."""
    if not c:
        return ''
    return '\n'.join(s for s in (c.get('passage'), c.get('text')) if s)


def question_blocks(n, q):
    """The content blocks that show one question to the model."""
    kind = 'student-produced response' if q.get('type') == 'spr' else 'multiple choice'
    head = f"Question {n}, id {q['id']}. {q.get('section', '')}, {q.get('domain', '')}, {q.get('skill', '')}. {kind}."
    blocks = [{'type': 'text', 'text': head}]
    if q.get('kind') == 'text':
        body = text_of(q.get('stem'))
        for L, c in zip('ABCD', q.get('choices') or []):
            body += f"\n({L}) {text_of(c)}"
        blocks.append({'type': 'text', 'text': body})
        return blocks
    stem = crop(q, 'stem')
    if not stem:
        return None
    blocks.append(img_block(stem))
    if q.get('type') == 'mc':
        for i, L in enumerate('ABCD'):
            p = crop(q, f'c{i}')
            if p:
                blocks.append({'type': 'text', 'text': f'Choice {L}:'})
                blocks.append(img_block(p))
    return blocks


def composite(q, max_w=1000):
    """One image per question for models that take few images: the stem, then each choice behind its letter."""
    from PIL import Image, ImageDraw, ImageFont
    def open_(src):
        return Image.open(io.BytesIO(base64.b64decode(src.partition(',')[2])) if isinstance(src, str) else src).convert('RGB')
    stem = crop(q, 'stem')
    if not stem:
        return None
    parts = [('', open_(stem))]
    if q.get('type') == 'mc':
        for i, L in enumerate('ABCD'):
            p = crop(q, f'c{i}')
            if p:
                parts.append((L, open_(p)))
    W = max(im.width for _, im in parts)
    label_w = 70 if len(parts) > 1 else 0
    font = ImageFont.load_default(size=34)
    gap = 18
    H = sum(im.height + gap for _, im in parts) + gap
    out = Image.new('RGB', (W + label_w, H), 'white')
    d = ImageDraw.Draw(out)
    y = gap
    for L, im in parts:
        if L:
            d.text((16, y - 2), L, fill='black', font=font)
        out.paste(im, (label_w, y))
        y += im.height + gap
    if out.width > max_w:
        out = out.resize((max_w, round(out.height * max_w / out.width)), Image.LANCZOS)
    buf = io.BytesIO()
    out.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


groq_lock = threading.Lock()
groq_wait_until = 0.0


def groq_post(body, key):
    """One chat completion on Groq, paced to the per-minute token limit and retried on 429 and 5xx."""
    global groq_wait_until
    attempt = 0
    while attempt < 8:
        attempt += 1
        with groq_lock:
            delay = groq_wait_until - time.time()
        if delay > 0:
            time.sleep(delay)
        req = urllib.request.Request(GROQ_URL, data=json.dumps(body).encode(), headers={
            'Authorization': f'Bearer {key}', 'Content-Type': 'application/json', 'User-Agent': 'module-builder-rate/1.0'})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                d = json.load(r)
                h = r.headers
            # Leave room for the next request: when fewer tokens remain than one request needs, wait for the reset.
            left = int(h.get('x-ratelimit-remaining-tokens') or 1e9)
            reset = h.get('x-ratelimit-reset-tokens') or ''
            if left < 5000:
                secs = sum(float(n) * {'m': 60, 's': 1, 'ms': 0.001}[u] for n, u in re.findall(r'(\d+(?:\.\d+)?)(ms|m|s)', reset)) or 60
                secs = min(secs, 300)
                with groq_lock:
                    groq_wait_until = max(groq_wait_until, time.time() + secs + 1)
            return d
        except urllib.error.HTTPError as e:
            text = e.read().decode('utf-8', 'replace')[:600]
            if e.code == 429 and 'per day' in text:
                # The free tier's daily budget is spent. Tokens come back on a rolling window, so wait as told
                # (plus a little) and try again for as long as it takes; this does not count as a failure.
                wait = float(e.headers.get('retry-after') or 60) + 5
                m = re.search(r'Used (\d+), Requested (\d+)', text)
                print(f'  daily token cap reached ({m.group(1) if m else "?"} used), waiting {wait:.0f}s', file=sys.stderr, flush=True)
                with groq_lock:
                    groq_wait_until = max(groq_wait_until, time.time() + wait)
                attempt -= 1
                continue
            if e.code == 429 or e.code >= 500:
                wait = min(600, float(e.headers.get('retry-after') or 0) or min(120, 20 * attempt))
                print(f'  HTTP {e.code}, waiting {wait:.0f}s: {text[:200]}', file=sys.stderr, flush=True)
                with groq_lock:
                    groq_wait_until = max(groq_wait_until, time.time() + wait)
                continue
            if e.code == 400 and 'response_format' in text and body.get('response_format', {}).get('type') == 'json_schema':
                body = {**body, 'response_format': {'type': 'json_object'}}
                continue
            raise RuntimeError(f'HTTP {e.code}: {text}')
        except (urllib.error.URLError, TimeoutError) as e:
            time.sleep(10 * attempt)
            err = e
    raise RuntimeError(f'gave up after retries: {err if "err" in dir() else "rate limited"}')


def rate_batch_groq(batch, args):
    content = []
    kept = []
    for i, q in enumerate(batch, 1):
        kind = 'student-produced response' if q.get('type') == 'spr' else 'multiple choice'
        head = f"Question {i}, id {q['id']}. {q.get('section', '')}, {q.get('domain', '')}, {q.get('skill', '')}. {kind}."
        if q.get('kind') == 'text':
            body = text_of(q.get('stem'))
            for L, c in zip('ABCD', q.get('choices') or []):
                body += f"\n({L}) {text_of(c)}"
            content += [{'type': 'text', 'text': head + '\n' + body}]
        else:
            png = composite(q)
            if png is None:
                print(f"  {q['id']}: no stem image, skipped", file=sys.stderr)
                continue
            content += [{'type': 'text', 'text': head}, {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')}}]
        kept.append(q)
    if not kept:
        return [], None
    content.append({'type': 'text', 'text': f'Rate these {len(kept)} questions. Answer in JSON.'})
    body = {'model': args.model, 'max_tokens': 6000, 'temperature': 0.2,
            'messages': [{'role': 'system', 'content': RUBRIC + GROQ_NOTE}, {'role': 'user', 'content': content}],
            'response_format': {'type': 'json_schema', 'json_schema': {'name': 'ratings', 'schema': GROQ_SCHEMA}}}
    d = groq_post(body, args.key)
    msg = d['choices'][0]['message']['content']
    try:
        ratings = json.loads(msg)['ratings']
    except (ValueError, KeyError, TypeError):
        m = re.search(r'\{.*\}', msg, re.S)
        ratings = json.loads(m.group(0))['ratings'] if m else []
    by_id = {str(r.get('id')): r for r in ratings}
    by_pos = len(ratings) == len(kept)
    out = []
    for i, q in enumerate(kept):
        r = ratings[i] if by_pos else by_id.get(q['id'])
        if not r or not isinstance(r.get('score'), (int, float)):
            print(f"  {q['id']}: no rating returned", file=sys.stderr)
            continue
        r.setdefault('concepts', [])
        r.setdefault('why', '')
        out.append((q, r))
    return out, d.get('usage')


def cost_of(usage, model):
    p = PRICE.get(model, PRICE[MODEL])
    return (usage.input_tokens * p[0] + (usage.cache_creation_input_tokens or 0) * p[1]
            + (usage.cache_read_input_tokens or 0) * p[2] + usage.output_tokens * p[3]) / 1e6


def rate_batch(client, batch, args):
    content = []
    kept = []
    for i, q in enumerate(batch, 1):
        b = question_blocks(i, q)
        if b is None:
            print(f"  {q['id']}: no stem image, skipped", file=sys.stderr)
            continue
        content.extend(b)
        kept.append(q)
    if not kept:
        return [], None
    content.append({'type': 'text', 'text': f'Rate these {len(kept)} questions.'})
    resp = client.beta.messages.create(
        model=args.model,
        max_tokens=16000,
        system=[{'type': 'text', 'text': RUBRIC, 'cache_control': {'type': 'ephemeral'}}],
        messages=[{'role': 'user', 'content': content}],
        output_config={'effort': args.effort, 'format': {'type': 'json_schema', 'schema': SCHEMA}},
        betas=['server-side-fallback-2026-07-01'],
        fallbacks='default',
    )
    if resp.stop_reason == 'refusal':
        d = resp.stop_details
        raise RuntimeError(f'refused: {d.category if d else "?"} {d.explanation if d else ""}')
    if resp.stop_reason != 'end_turn':
        raise RuntimeError(f'stopped early: {resp.stop_reason}')
    text = next(b.text for b in resp.content if b.type == 'text')
    ratings = json.loads(text)['ratings']
    by_id = {r['id']: r for r in ratings}
    # The model occasionally mis-copies an id; ratings come back in the order asked, so when the count
    # matches, position is the safer key.
    by_pos = len(ratings) == len(kept)
    out = []
    for i, q in enumerate(kept):
        r = ratings[i] if by_pos else by_id.get(q['id'])
        if not r:
            print(f"  {q['id']}: no rating returned", file=sys.stderr)
            continue
        out.append((q, r))
    return out, resp


write_lock = threading.Lock()
EXTRA = {}   # ratings of backup questions that are not in the data folder; they live only in data/ratings.json


def save(q, r, model):
    now = int(time.time() * 1000)
    rating = {'score': max(0, min(100, int(r['score']))), 'concepts': [c.strip() for c in r['concepts']][:3], 'why': r['why'].strip(), 'model': model, 'at': now}
    with write_lock:
        q['rating'] = rating
        if q.get('_dir') is None:
            EXTRA[q['id']] = rating
        else:
            meta_path = q['_dir'] / 'meta.json'
            meta = json.loads(meta_path.read_text(encoding='utf-8'))
            meta['rating'] = rating
            meta['updatedAt'] = now
            tmp = meta_path.with_suffix('.json.tmp')
            tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding='utf-8')
            os.replace(tmp, meta_path)
        with LOG.open('a', encoding='utf-8') as f:
            f.write(json.dumps({'id': q['id'], 'section': q.get('section'), 'skill': q.get('skill'), **rating}, ensure_ascii=False) + '\n')


def pick(qs, args):
    qs = [q for q in qs if not args.section or q.get('section') == args.section]
    if not args.rerate:
        qs = [q for q in qs if not q.get('rating')]
    qs.sort(key=lambda q: (q.get('section', ''), q.get('domain', ''), q.get('skill', ''), q['id']))
    if args.limit and len(qs) > args.limit:
        if args.sample:   # evenly spaced through the sorted list, so every section and most skills appear
            step = len(qs) / args.limit
            qs = [qs[int(i * step)] for i in range(args.limit)]
        else:
            qs = qs[:args.limit]
    return qs


def export(qs, quiet=False):
    # Everything rated so far: earlier entries in the file, then the data folder's, then this run's backup ratings.
    rated = load_ratings_file()
    rated.update({q['id']: q['rating'] for q in qs if q.get('rating')})
    rated.update(EXTRA)
    out = DATA / 'ratings.json'
    out.write_text(json.dumps({'kind': 'module-builder-ratings', 'exported': int(time.time() * 1000), 'ratings': rated}, ensure_ascii=False, indent=0), encoding='utf-8')
    if not quiet:
        print(f'{len(rated)} ratings written to {out}')


def main():
    # Windows consoles default to cp1252; ratings contain symbols like √ and −.
    for stream in (sys.stdout, sys.stderr):
        try: stream.reconfigure(encoding='utf-8', errors='replace')
        except (AttributeError, ValueError): pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--limit', type=int, default=0, help='rate at most this many questions')
    ap.add_argument('--sample', action='store_true', help='with --limit: spread the picks across sections and skills')
    ap.add_argument('--section', default='', help='Math or "Reading and Writing"')
    ap.add_argument('--rerate', action='store_true', help='rate questions that already have a rating')
    ap.add_argument('--batch', type=int, default=8, help='questions per request')
    ap.add_argument('--workers', type=int, default=2, help='requests in flight at once')
    ap.add_argument('--provider', choices=['anthropic', 'groq'], default='groq' if (DATA / 'groq-key.txt').exists() else 'anthropic')
    ap.add_argument('--model', default='')
    ap.add_argument('--effort', default='high', choices=['low', 'medium', 'high', 'xhigh', 'max'])
    ap.add_argument('--yes', action='store_true', help='skip the confirmation')
    ap.add_argument('--export', action='store_true', help='only write data/ratings.json from the ratings already saved')
    ap.add_argument('--backup', default='', help='rate the questions in this "Export everything" .jsonl instead of the data folder')
    args = ap.parse_args()
    if args.export:
        return export(load_questions())

    if args.provider == 'groq':
        args.key = read_groq_key()
        args.model = args.model or GROQ_MODEL
        args.batch = min(args.batch, 3)   # the model takes at most 3 images per request
        args.workers = 1                  # one request at a time keeps inside the per-minute token limit
        client = None
    else:
        if anthropic is None:
            sys.exit('pip install anthropic')
        args.model = args.model or MODEL
        client = anthropic.Anthropic(api_key=read_key(), max_retries=4)
    if args.backup:
        pool_qs = load_backup(args.backup)
        known = load_ratings_file()
        if LOG.exists():   # a run that stopped before exporting still left each rating in the log
            for line in LOG.read_text(encoding='utf-8').splitlines():
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if d.get('id') and d['id'] not in known and 'score' in d:
                    known[d['id']] = {k: v for k, v in d.items() if k not in ('id', 'section', 'skill')}
        for q in pool_qs:   # a rating already in ratings.json counts as done, so a rerun picks up where it stopped
            if not q.get('rating') and q['id'] in known:
                q['rating'] = known[q['id']]
        print(f'{len(pool_qs)} questions in the backup, {sum(1 for q in pool_qs if q.get("rating"))} already rated.')
    else:
        pool_qs = load_questions()
    qs = pick(pool_qs, args)
    if not qs:
        print('Nothing to rate.')
        return
    # Batches never mix sections: the rubric compares questions within a batch.
    batches = []
    for sec in sorted({q.get('section', '') for q in qs}):
        sec_qs = [q for q in qs if q.get('section', '') == sec]
        for i in range(0, len(sec_qs), args.batch):
            batches.append(sec_qs[i:i + args.batch])
    print(f'{len(qs)} questions in {len(batches)} requests to {args.model} on {args.provider}{"" if args.provider == "groq" else f" (effort {args.effort})"}.')
    if not args.yes:
        if input('Go ahead? [y/N] ').strip().lower() != 'y':
            return

    total_cost = 0.0
    done = 0
    t0 = time.time()
    scores = []

    def run(batch):
        if args.provider == 'groq':
            return rate_batch_groq(batch, args)
        for attempt in range(3):
            try:
                return rate_batch(client, batch, args)
            except (anthropic.RateLimitError, anthropic.APIConnectionError, anthropic.InternalServerError) as e:
                time.sleep(15 * (attempt + 1))
                err = e
            except (RuntimeError, ValueError, KeyError) as e:
                err = e
                if attempt == 2:
                    break
        raise err

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(run, b): b for b in batches}
        for fut in as_completed(futures):
            batch = futures[fut]
            try:
                results, resp = fut.result()
            except Exception as e:
                print(f"  batch {batch[0]['id']}..: failed, {type(e).__name__}: {e}", file=sys.stderr)
                continue
            if resp is not None and args.provider == 'anthropic':
                total_cost += cost_of(resp.usage, args.model)
            for q, r in results:
                save(q, r, args.model)
                scores.append(r['score'])
                done += 1
                print(f"  {r['score']:3d}  {q.get('section', '')[:4]:4}  {q.get('skill', '')[:38]:38}  {', '.join(r['concepts'])}  | {r['why']}", flush=True)
            if args.backup and results:
                export(pool_qs, quiet=True)
    mins = (time.time() - t0) / 60
    if scores:
        scores.sort()
        print(f'\nRated {done} of {len(qs)} in {mins:.1f} min.' + (f' Cost ${total_cost:.2f}, ${total_cost / done:.4f} per question.' if args.provider == 'anthropic' else ' (Groq free tier.)'))
        print(f'Scores: min {scores[0]}, median {scores[len(scores) // 2]}, max {scores[-1]}; '
              f'{sum(s >= 85 for s in scores)} at 85+, {sum(s >= 70 for s in scores)} at 70+.')
    else:
        print('Nothing was rated.')
    export(load_questions())


if __name__ == '__main__':
    main()
