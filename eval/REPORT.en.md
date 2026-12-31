# VINdicated review classifier: held-out test report

[中文版](REPORT.md)

Test date: 2026-12-12 · Tested: prompt `1.5.0` ([scripts/prompt.ts](../scripts/prompt.ts)) with `gpt-5.4-mini`

## Summary

On 50 reviews that were never used to tune the prompt, the classifier matched every category label on **47 (94%)**. On the simpler question of whether a review contains a complaint, it caught all 11 that do and raised no false alarms. This is the project's first held-out result.

It has three limits:
- Claude labeled the reviews. Ray checked all 50 labels before the model ran and settled the 4 disputed ones, but these are not independent human labels.
- Only 11 reviews contain a complaint, so results for single categories have almost no statistical meaning.
- OpenAI has retired `gpt-5-mini`, the model used for the pilot. This test covers its successor, `gpt-5.4-mini`.

## Test design

**Sample**
- Source: the local file `raw_reviews.csv`, which is not in the repository. Supabase was paused on the test day (it returned `tenant/user not found`), so the sample doesn't come from the database.
- Excluded: the early batch of 200 classified reviews (the source of the gold set) and the 443 Westwood reviews used to tune the prompt. The local CSV has no `review_id` values, so exclusion matched on review text. That left 312 reviews.
- Sampling: 50 of the 312, drawn at random with the fixed seed `vindicated-test-v1`, so the draw can be repeated.
- Makeup: 38 five-star, 1 four-star and 11 one-star reviews, from 37 dealerships.

**Labels**
- Rules: the category definitions and rules in the prompt, followed exactly.
- Blind: Claude finished labeling before the model ran.
- Check: Ray checked all 50 labels before the model ran.
- Disputes: Ray settled the 4 disputed reviews below.

| Review | Dispute | Decision |
|---|---|---|
| T20 | A positive four-star review mentions several unanswered attempts to book an appointment. Is that a minor gripe? | Label 7 |
| T25 | Promised callbacks never came. Is that 5, or only a paperwork problem? | Keep 5; labels are [3,5,7] |
| T45 | The customer didn't buy and wasn't charged, but met a $2,000 add-on fee that couldn't be removed | Label 1 (looser than the prompt's literal rule) |
| T48 | Staff implied the customers "didn't belong there". Is that discrimination based on perceived wealth? | Add 6; labels are [4,6,7] |

**Model**: `gpt-5.4-mini` at medium reasoning effort. Excerpts are checked the same way as in the production script: a quote that isn't in the review is dropped, and so is any category left without a quote.

## Overall results

| Metric | Result | 95% confidence interval (Wilson) |
|---|---|---|
| Exact match (every category right) | 47/50 = 94% | 84%–98% |
| Complaint detection, precision | 11/11 = 100% | 74%–100% |
| Complaint detection, recall | 11/11 = 100% | 74%–100% |
| Category labels, precision (micro) | 15/17 = 88% | 66%–97% |
| Category labels, recall (micro) | 15/17 = 88% | 66%–97% |

Complaint detection only asks whether a review got any category at all: TP 11, FP 0, FN 0, TN 39. It decides whether a dealership shows as clear, so it affects the map's tiers the most.

## Results by category

| Category | Labels | TP | FP | FN |
|---|---|---|---|---|
| 1 Price & Fee Surprises | 1 | 1 | 0 | 0 |
| 2 Vehicle & Inventory Misrepresentation | 4 | 4 | 0 | 0 |
| 3 Contract & Document Issues | 1 | 1 | 0 | 0 |
| 4 Pressure & Manipulation | 1 | 1 | 0 | 0 |
| 5 Post-Sale Neglect | 3 | 2 | 1 | 1 |
| 6 Discriminatory Treatment | 1 | 0 | 0 | 1 |
| 7 Poor Service Quality | 6 | 6 | 1 | 0 |
| 8 Other | 0 | 0 | 0 | 0 |

Categories 1, 3, 4 and 6 have one positive example each. Read those rows as single cases, not as accuracy rates.

## Mismatches

| Review | Label | Model | Assessment |
|---|---|---|---|
| T02 | [5] | [7] | Ambiguous. "Good luck trying to get a hold of someone" can be read as post-sale neglect (5) or poor service (7). The review doesn't say whether this was after a purchase. |
| T28 | [2] | [2,5] | Model error. Its quote for category 5, "Oscar never repaired it", is part of its quote for category 2, which breaks the rule that one excerpt can support only one category. |
| T48 | [4,6,7] | [4,7] | Model miss. "spoken to as if we didn't belong there" was filed under 7. Category 6 affects a dealership the most, so missing it is the most costly error. |

T45 deserves a note. By the prompt's literal rule, a customer who was never charged shouldn't get category 1. The model gave it category 1 anyway, which matches Ray's decision. The prompt's wording and the intended judgment differ, so the prompt should change to match the intent.

## Limitations

1. **The labeler is a language model.** Claude and the tested model may share biases, so agreement may run high.
2. **The sample is small.** Only 11 of the 50 reviews contain a complaint, and the confidence intervals are wide.
3. **This isn't the pilot's model.** The test covers `gpt-5.4-mini`, not `gpt-5-mini`.
4. **The source is limited.** The sample comes from an early local scrape (May 2026), not from the full set of about 13,000 reviews in the database.
5. **The production script doesn't run.** [scripts/classify_reviews.ts](../scripts/classify_reviews.ts) still names `gpt-5-mini` and now returns a 404.

## Suggested next steps

1. Have one or two people label these 50 reviews blind, measure how often they agree, and score the model again on the human labels.
2. Revise the category 1 rule in the prompt: decide whether it covers a customer who met a forced fee but didn't buy.
3. Add examples to category 6 of customers being made to feel unworthy or looked down on.
4. Once Supabase is back, grow the test set with keyword searches for the rare categories.
5. Switch the production script to `gpt-5.4-mini`.

## Reproducing the test

```bash
# Draw the sample (drop --local when the database is available)
npx tsx eval/sample_test_set.ts 50 vindicated-test-v1 --local

# Run the model and score it (cached predictions are reused; add --rerun to call the model again)
npx tsx eval/run_test.ts gpt-5.4-mini
```

| File | Contents |
|---|---|
| [sample_test_set.ts](sample_test_set.ts) | Sampling script |
| [test_set_v1.json](test_set_v1.json) | The 50 test reviews |
| [test_labels_v1.json](test_labels_v1.json) | Labels, with notes on reasons and disputes |
| [run_test.ts](run_test.ts) | Runs the model and scores it |
| [predictions_1.5.0-gpt-5.4-mini.json](predictions_1.5.0-gpt-5.4-mini.json) | Model output and quotes |
