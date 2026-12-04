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

The key is read from data/anthropic-key.txt (one line), else ANTHROPIC_API_KEY.
Questions go to Claude in batches of 8 from the same section, so scores are judged
against each other rather than one at a time.
"""
import argparse, base64, json, os, sys, time, threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import anthropic

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data'
LOG = DATA / 'ratings-log.jsonl'
MODEL = 'claude-opus-5-5'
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


def export(qs):
    # Everything rated so far: earlier entries in the file, then the data folder's, then this run's backup ratings.
    rated = load_ratings_file()
    rated.update({q['id']: q['rating'] for q in qs if q.get('rating')})
    rated.update(EXTRA)
    out = DATA / 'ratings.json'
    out.write_text(json.dumps({'kind': 'module-builder-ratings', 'exported': int(time.time() * 1000), 'ratings': rated}, ensure_ascii=False, indent=0), encoding='utf-8')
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
    ap.add_argument('--model', default=MODEL)
    ap.add_argument('--effort', default='high', choices=['low', 'medium', 'high', 'xhigh', 'max'])
    ap.add_argument('--yes', action='store_true', help='skip the confirmation')
    ap.add_argument('--export', action='store_true', help='only write data/ratings.json from the ratings already saved')
    ap.add_argument('--backup', default='', help='rate the questions in this "Export everything" .jsonl instead of the data folder')
    args = ap.parse_args()
    if args.export:
        return export(load_questions())

    client = anthropic.Anthropic(api_key=read_key(), max_retries=4)
    if args.backup:
        pool_qs = load_backup(args.backup)
        known = load_ratings_file()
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
    print(f'{len(qs)} questions in {len(batches)} requests to {args.model} (effort {args.effort}).')
    if not args.yes:
        if input('Go ahead? [y/N] ').strip().lower() != 'y':
            return

    total_cost = 0.0
    done = 0
    t0 = time.time()
    scores = []

    def run(batch):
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
            if resp is not None:
                total_cost += cost_of(resp.usage, args.model)
            for q, r in results:
                save(q, r, args.model)
                scores.append(r['score'])
                done += 1
                print(f"  {r['score']:3d}  {q.get('section', '')[:4]:4}  {q.get('skill', '')[:38]:38}  {', '.join(r['concepts'])}  | {r['why']}")
    mins = (time.time() - t0) / 60
    if scores:
        scores.sort()
        print(f'\nRated {done} of {len(qs)} in {mins:.1f} min. Cost ${total_cost:.2f}, ${total_cost / done:.4f} per question.')
        print(f'Scores: min {scores[0]}, median {scores[len(scores) // 2]}, max {scores[-1]}; '
              f'{sum(s >= 85 for s in scores)} at 85+, {sum(s >= 70 for s in scores)} at 70+.')
    else:
        print('Nothing was rated.')
    export(load_questions())


if __name__ == '__main__':
    main()
