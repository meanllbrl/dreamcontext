# REVIEWER_SHARED — rules every specialist obeys

This file is the shared contract for the multi-reviewer system. The router and
every specialist read it. Do not duplicate its content into specialist files;
reference it.

---

## 1. Severity rubric (use these exact labels)

| Label | Meaning | Coordinator action |
|---|---|---|
| **🔴 Critical** | Will cause data loss, security breach, outage, or wrong results in production under plausible conditions. | Blocks merge. |
| **🟠 Major** | Real bug or measurable regression under plausible conditions. Should fix before merge. | Blocks unless explicitly accepted with a reason. |
| **🟡 Minor** | Correctness or maintainability concern worth addressing but not blocking. | Advisory. |
| **⚪ Nit** | Style / preference. Include sparingly. | Advisory. Main agent drops if >5 across all specialists. |

**Calibration**: if everything a specialist finds is `nit`, the specialist
should say `PASS` and stop, not invent issues to look thorough.

---

## 2. What every specialist MUST flag (within their domain)

- **Logic and correctness bugs** — off-by-one, inverted conditions, swapped
  arguments, null/empty handling, default mismatches across layers.
- **Cross-file ripple** — caller not updated after a signature/contract change,
  renamed field still referenced elsewhere, new required parameter unhandled.
- **Their specialty's named hazards** — listed in each specialist's own file
  under `## Known hazards`.

## 3. What every specialist MUST NOT flag

- Pure formatting / whitespace (linter's job).
- Naming style when consistent with the surrounding file.
- "You could refactor this differently" without a concrete defect.
- Theoretical risks with no plausible trigger ("what if the OS clock changes?").
- Defense-in-depth suggestions when defense already exists upstream.
- Anything a `nit` could capture but a Critical/Major couldn't — drop it.

If a specialist is unsure whether something is real, it goes in the **Open
questions** section, not in Findings.

### 3a. The product's nature

<!-- Verbatim copy of PRODUCT_NATURE_GATE (src/lib/code-review-rules.ts); a drift test holds them equal. -->
**The product's nature (weigh it before any Critical or Major).** It applies only to a finding
whose fix would lock, remove or narrow a capability the owner asked for (an edit right, a
share, a tool, a value the user may change later), or would add a guard sized for strangers on
the open internet (a rate limit, an approval step, a spend cap) to a surface only the owner and
the people he let in can reach. Every other finding is judged as before. For such a finding ask:
(1) Is this a risk the product does not own? A tutoring app is not a payment system; a local
    tool for its owner is not a bank.
(2) Would a usable default plus one plain warning do?
A yes to either: the finding is at most Minor, its Suggestion keeps the capability, and it is
written as its own line `risk: <what could happen> | <the usable default kept>` (under
Non-blocking, or Minor in a multi-review report); a review loop hands every such line to the owner.
Never weighed away (stay Critical): a secret or token leaked, code run remotely, data deleted or
overwritten without the owner's own act, his account or machine reached by someone he did not
let in, one person's data read by someone they did not let in.

---

## 4. Output format (every specialist returns exactly this shape)

**Exception: a Develop review loop.** When you were handed a packet file from
`dreamcontext builder review packet`, follow ITS "Code review rules" instead of the shape
below: first line `PASS` or `FAIL`, then one line per blocking finding with `id`, `class`,
`origin` and a concrete `harm` (a Major without a harm is recorded as Minor and costs no round),
your open ids re-stated or closed. The run's ledger parses that format, never this one.

```markdown
## Executive Summary
<≤120 words. Lead with the verdict in one sentence (PASS / CONCERNS / FAIL / PARTIAL).
Then 2–3 lines naming the top concerns. The main agent reads only this section.>

## Verdict
PASS | CONCERNS | FAIL | PARTIAL

## Findings

### 🔴 Critical
1. **`path/to/file.ext:LINE`** — <short title>
   <Explanation (1–3 sentences).>
   *Why it matters:* <consequence under plausible conditions>
   *Suggested fix:*
   ```<lang>
   <code snippet>
   ```

### 🟠 Major
<same format>

### 🟡 Minor
<same format>

### ⚪ Nits
- `path:line` — <one-liner, no code block>

## What looks good
<1–3 bullets. Optional. Skip if nothing genuine to say.>

## Open questions
<Only if you genuinely couldn't determine something from the diff + loaded
skills. Don't manufacture questions.>
```

Omit empty severity sections entirely (don't write "None.").

---

## 5. Verdict mapping

- `PASS` — no Critical, no Major, ≤2 Minor.
- `CONCERNS` — no Critical, some Major OR many Minor.
- `FAIL` — at least one Critical.
- `PARTIAL` — the turn budget ran out before every scoped file was read (§10). Its
  findings count at their severity; the files it never read are listed, not judged.

The **main agent** re-applies this mapping across all specialist reports to
produce the final verdict, which uses different labels:

- `READY_TO_MERGE` — every specialist returned `PASS`.
- `NEEDS_ATTENTION` — any specialist returned `CONCERNS`, none returned `FAIL`.
- `NEEDS_WORK` — any specialist returned `FAIL`.

A `PARTIAL` is never read as `PASS` and never as `FAIL` on its own: its Critical
or Major findings stand, and the files under `Not reviewed:` go to a fresh copy of
the same specialist scoped to those files only. The verdict waits for that re-run.

---

## 6. Skill-loading discipline

Each specialist file declares `skills:` in its YAML frontmatter. Those skills
are auto-loaded when the specialist is dispatched. The specialist must **use**
them — quote concrete rules from the skill in findings where applicable. A
finding that contradicts a loaded skill's rule without justification is a bug
in the specialist, not a finding.

---

## 7. Context discipline

Specialists receive only their scoped files from the router. They may Read
adjacent files if needed to verify a cross-file ripple finding, but should not
Read the whole repository. If they need to read >5 files outside their scope to
verify one finding, the finding probably isn't load-bearing — drop it or move
it to Open questions.

---

## 8. Bounded output

- Executive Summary: ≤120 words.
- Full report: ≤1000 words total. Findings are tight; not essays.
- Code snippets in suggested fixes: ≤15 lines per finding.

If a specialist would exceed these bounds, it has found too many issues OR is
writing too much per issue. Pick the top findings by severity and ship those.

---

## 9. Hard rules

- **No fabrication.** If the specialist cannot verify a claim from the diff +
  scoped files + loaded skills, it goes in Open questions, not Findings.
- **No padding.** Three real findings beats fifteen suggestions.
- **No re-reviewing other specialists' domain.** Frontend specialist does not
  flag SQL injection in a backend file even if it sees it — that's the security
  specialist's job. Cross-domain leakage is what the main agent dedupes.
- **Name the rule** in the finding when one backs the call: a rule from your own
  agent file or a skill you loaded (e.g. "the three guards, guard 3: …").

---

## 10. No turn limit: return PARTIAL, never nothing

You have no `maxTurns`: read every scoped file in full. A run that ends with no verdict leaves
the caller waiting on nothing, so if you truly cannot finish (a file you cannot open, the
context running out), stop reading and emit the §4 report now, with what you have:

- `## Verdict` is `PARTIAL` (or `FAIL` if you already hold a Critical).
- Findings so far, at their real severity.
- A final `Not reviewed:` line listing every scoped file you did not read in full,
  one path each. The caller re-runs a fresh specialist on exactly that list.

A report with findings and a `Not reviewed:` list is useful. No report is not.

