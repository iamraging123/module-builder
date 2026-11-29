# Writing a question set for Module Builder

Module Builder (https://iamraging123.github.io/module-builder/) imports a `.json` file of questions you write yourself. Drop the file on the page, or press **Add questions**, and it becomes a module straight away. This page is the complete format, written so that a person or an AI assistant can produce a set without reading the app's code.

## The shape of the file

```json
{
  "module": {
    "id": "sat-math-m2-practice-a",
    "title": "SAT Math Module 2, Practice A",
    "test": "SAT",
    "mode": "test",
    "minutes": 35
  },
  "rules": [
    { "id": "r1", "text": "A short, reusable rule shown after any question that links to it." }
  ],
  "questions": [
    {
      "id": "1",
      "section": "Math",
      "domain": "Algebra",
      "skill": "Linear equations in two variables",
      "difficulty": "Medium",
      "type": "multiple_choice",
      "passage": "",
      "prompt": "The line y = 3x − 5 passes through the point (k, 7). What is the value of k?",
      "choices": [
        { "id": "A", "text": "2" },
        { "id": "B", "text": "4" },
        { "id": "C", "text": "12" },
        { "id": "D", "text": "16" }
      ],
      "answer": "B",
      "explanation": "Substitute: 7 = 3k − 5, so 3k = 12 and k = 4.",
      "rule_id": "r1"
    },
    {
      "id": "2",
      "section": "Math",
      "domain": "Advanced Math",
      "skill": "Nonlinear equations in one variable and systems of equations in two variables",
      "difficulty": "Hard",
      "type": "student_produced",
      "prompt": "If x² − 6x + 9 = 25 and x > 0, what is the value of x?",
      "answer": "8",
      "accepted_answers": ["8"],
      "explanation": "(x − 3)² = 25, so x − 3 = ±5 and x = 8 or x = −2. Only 8 is positive."
    }
  ]
}
```

## `module`

| Key | Required | Meaning |
|---|---|---|
| `id` | yes | Short slug, letters, digits, `-` and `_`. It prefixes every question id, so two sets with different ids never collide. |
| `title` | yes | The module's name in the app. |
| `test` | recommended | `SAT`, `PSAT/NMSQT` or `PSAT 8/9`. Lets the "Studying for" filter sort it. Can also be set per question. |
| `mode` | recommended | `test` makes a timed, Bluebook-style module graded at the end (answer sheet, mark for review, cross-out, timer). Anything else, or leaving it out, makes an untimed study session with instant feedback per question. |
| `minutes` | for `test` | Time limit. SAT Math modules are 35 minutes for 22 questions; Reading and Writing modules are 32 minutes for 27 questions. Left out, the app uses those rates. |

## `questions`

Each question needs:

| Key | Notes |
|---|---|
| `id` | Unique within the set. `"1"`, `"2"`… is fine. |
| `section` | `Math` or `Reading and Writing`. |
| `domain`, `skill` | Use the College Board names exactly as listed below; the Skills page groups by them. |
| `difficulty` | `Easy`, `Medium` or `Hard`. Optional but useful: Practice can filter by it. |
| `type` | `multiple_choice` or `student_produced`. |
| `passage` | Optional. Shown above the prompt, in its own block: a short text, a data table, a system of equations, a described figure. Line breaks are kept. |
| `prompt` | The question itself. Line breaks are kept. |
| `choices` | Multiple choice only: exactly four, ids `A` to `D`, each with `text`. |
| `answer` | Multiple choice: `A`, `B`, `C` or `D`. Student-produced: the number as a string. |
| `accepted_answers` | Student-produced only, optional. Every form that should count, as strings: `["0.75", "3/4"]`. Fractions and decimals that are numerically equal already match, and long decimals may be truncated or rounded to three places (2/3 accepts .666 and .667), so this is mostly for questions with more than one correct value. |
| `explanation` | Shown after the test is graded (or right after checking, in study mode). Explain why the answer is right and, for multiple choice, why each wrong choice is tempting. |
| `rule_id` | Optional link into `rules`; the rule is shown with the explanation. |
| `based_on` | Optional note shown above the question in small print, e.g. where the question came from. |
| `test` | Optional per-question override of the module's `test`. |

## Writing math without a formula engine

Questions are plain text. Use Unicode and simple notation and they render well:

- Exponents and roots: `x²`, `x³`, `xⁿ`, `√(2x + 1)`, `∛`. For other powers write `x^5`.
- Operators and symbols: `−` (minus sign, not a hyphen), `×`, `÷`, `±`, `≤`, `≥`, `≠`, `≈`, `π`, `°`, `∠`, `△`, `∥`, `⊥`, `|x|`.
- Fractions: `3/4`, `(x + 1)/(x − 2)`; spell out when clearer, "the fraction 2 over 5".
- Systems of equations: one per line in `passage`, e.g. `"2x + 3y = 12\nx − y = 1"`.
- Tables: lay them out with spaces in `passage`; it is shown in a block that keeps spacing and line breaks.
- Figures: describe them in words ("In the figure, triangle ABC is a right triangle with the right angle at B, AB = 6 and BC = 8."). The app cannot show images from a JSON set.
- Function notation and intervals are fine as typed: `f(x) = 2x² − 3`, `(−∞, 4]`.

Students have the Desmos calculator and a formula reference available from inside the app on every Math question, so write calculator-allowed questions as on the real test.

## Domains and skills (use these names exactly)

**Math**

- Algebra: Linear equations in one variable · Linear functions · Linear equations in two variables · Systems of two linear equations in two variables · Linear inequalities in one or two variables
- Advanced Math: Nonlinear functions · Nonlinear equations in one variable and systems of equations in two variables · Equivalent expressions
- Problem-Solving and Data Analysis: Ratios, rates, proportional relationships, and units · Percentages · One-variable data: Distributions and measures of center and spread · Two-variable data: Models and scatterplots · Probability and conditional probability · Inference from sample statistics and margin of error · Evaluating statistical claims: Observational studies and experiments
- Geometry and Trigonometry: Area and volume · Lines, angles, and triangles · Right triangles and trigonometry · Circles

**Reading and Writing**

- Information and Ideas: Central Ideas and Details · Command of Evidence · Inferences
- Craft and Structure: Words in Context · Text Structure and Purpose · Cross-Text Connections
- Expression of Ideas: Rhetorical Synthesis · Transitions
- Standard English Conventions: Boundaries · Form, Structure, and Sense

## What a real SAT Math Module 2 looks like

A faithful module has 22 questions in 35 minutes, about 16 to 17 multiple choice and 5 to 6 student-produced, in roughly this mix: Algebra 35%, Advanced Math 35%, Problem-Solving and Data Analysis 15%, Geometry and Trigonometry 15%. Module 2 is adaptive on the real test, so a "harder" Module 2 leans Medium and Hard with very few Easy questions, and an "easier" one leans Easy and Medium. Difficulty generally rises through the module. Student-produced answers must be numbers a student can type: integers, decimals or fractions, never expressions. Write original questions; College Board's questions are copyrighted and must not be copied.

## Checking the file before sharing it

- It must be valid JSON (no trailing commas, straight double quotes).
- Every multiple-choice question has exactly four choices and an `answer` of `A` to `D`; the import refuses the whole file otherwise and names the question.
- Every student-produced `answer` parses as a number (`8`, `-2.5`, `3/4`).
- Importing the same file again updates the questions in place and does not add a second module, so fixing a typo and re-importing is safe.
