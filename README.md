# Module Builder

Practice for the digital SAT and PSAT with questions from the College Board question bank.

**Open it:** https://iamraging123.github.io/module-builder/

## How it works

1. In the [College Board question bank](https://satsuiteeducatorquestionbank.collegeboard.org/) (free, no account), select questions, press **Export**, choose **With correct answers and explanations**, and press **Download PDF**.
2. Open Module Builder and drop the PDF on the page, or press **Add questions**. Each question is cut out of the PDF along with its answer and explanation.
3. Study from five places:
   - **Get started**: step-by-step instructions, ticked off as you go, and how your progress is saved.
   - **Practice**: build your own module by section, difficulty, skill or history, as a timed test in the style of Bluebook or as a study session.
   - **Mistakes**: every question you got wrong. A miss comes back the next day, then 3 days later, and clears after two right answers in a row. After a miss you can note why (didn't know the rule, fell for a trap, misread, rushed, careless). A Section control narrows the page to Math or Reading and Writing.
   - **Skills**: every skill on the test, colored by your score adjusted for hardness, with buttons to drill one, and a progress chart of that score day by day, for everything or for one section, domain or skill. The adjusted score is the share of that part of your bank you'd be expected to get right, worked out from which questions you answered and how hard each ranks: a miss on an easy question costs more than a miss on a hard one, and a hard question answered right counts for more. The raw percent right is shown next to it.
   - **Question bank**: your files, plus backup and restore.

Math questions link to the Desmos calculator used on the test and include a formula reference. Questions cut from a PDF are white paper; **Blend images**, in the tools row of a session, recolours them to match the page, which matters most in dark mode.

## Difficulty ratings (optional)

`rate.py` has Claude read every question in your data folder once and score it 0 to 100 on the question alone: how many steps it takes, how abstract it is, whether the obvious first move is a trap, how dense the text is. It also names the one to three concepts each question tests. Nothing about your own answers goes into the score, so it stays the same however you do.

```powershell
pip install anthropic
python rate.py --limit 24 --sample   # try it on a spread of 24 first
python rate.py                       # rate everything still unrated
```

It works with either of two providers. With a Groq key (free at https://console.groq.com/keys) saved on one line in `data/groq-key.txt`, the script uses Qwen 3.8 27B on Groq's free tier: each question is stitched into a single image and sent three at a time, paced to the free tier's token limit, so it runs at roughly 20 questions per 8 minutes and costs nothing. With an Anthropic key from https://platform.claude.com/settings/keys in `data/anthropic-key.txt`, it uses Claude Opus 5.5 instead, which is faster and reads harder questions more carefully, at about half a cent per question. The Groq key wins when both files exist; `--provider anthropic` overrides. The `data` folder is never committed. Ratings are written into each question's record, so they travel in backups and through Google Drive sync, and the script also writes `data/ratings.json`: drop that file on the site anywhere else your bank lives (the GitHub Pages copy, another computer) and the ratings are applied to the matching questions there. If that other copy holds questions this folder doesn't, export everything from it (Question bank, Export everything) and run `python rate.py --backup that-file.jsonl`: the questions are rated from the backup without being added here, and go into `ratings.json` for you to drop back on that site.

In the app, hardness is shown as a rank rather than the raw score: each rated question is placed among the others in its section of your bank, so a tag of 95 means the question ranks above 95% of that section. Practice gets a **Hardness** filter (Top 40%, 30%, 20%, 10%, with counts) and a **Hardest first** order, every question row shows its rank and concepts, and Skills lists the questions ranked hardest in your bank. Ranking means the filter keeps working whichever model did the rating, since different models settle on different scales for the same rubric.

## Your data

The PDFs are read in your browser, and your questions, modules and results save by themselves after every answer, in your browser on your device. Another browser or computer won't see them, and a private window doesn't keep them.

To use them on more than one computer, press **Sign in** at the top of the sidebar (top right on phones). Your progress then syncs to a hidden app folder in your own Google Drive, which only you and Module Builder can see, and signing in with the same account elsewhere brings it over. Each Google account gets its own space in the browser, so people sharing a computer don't see each other's progress, and signing out offers to remove yours from that browser. The **Account** page shows the sync status and a log of what was downloaded and uploaded, and **Delete my data** removes the Drive copy. A session worked on from two computers keeps the answers from both. Google's sign-in lasts an hour; the app renews it quietly in the background where the browser allows that (Chrome and Edge), and otherwise the next click in the app opens a short Google window.

Without signing in, nothing is uploaded. Clearing your browsing data deletes your progress, so use **Export everything** or **Export results only** under **Question bank** now and then, and **Restore a backup** to bring it back or move to another computer.

This site does not include any test questions; you bring your own exports.

## Question sets in JSON

Besides PDFs, you can import your own question sets as a `.json` file with a `questions` list. Each question has `id`, `section`, `domain`, `skill`, `type` (`multiple_choice` or `student_produced`), `passage`, `prompt`, `choices` (`[{ "id": "A", "text": "..." }]`), `answer`, optional `accepted_answers`, and `explanation`. An optional `test` (`SAT`, `PSAT/NMSQT` or `PSAT 8/9`), on the set's `module` or on a question, says which test it is for. An optional `rules` list (`{ "id", "text" }`) is shown after each answer through a question's `rule_id`. A set becomes a study module as soon as it is imported, or a timed test module when its `module` has `"mode": "test"` and `"minutes"`. The full format, with the exact domain and skill names and tips for writing math in plain text, is in [docs/json-question-sets.md](docs/json-question-sets.md).

## Running it on your own computer

With Python 3 installed, double-click `Start Module Builder.bat` (or run `python server.py`). Data is then saved in a `data` folder next to the app instead of in the browser.

Module Builder is an independent study tool and is not affiliated with or endorsed by College Board. SAT, PSAT/NMSQT and Bluebook are trademarks of College Board.
