// Runs the production classifier (prompt + model + excerpt check, same as
// scripts/classify_reviews.ts) on the held-out test set and scores it against the labels.
// Read-only toward the database: predictions go to eval/predictions_<version>.json.
//
// Usage: npx tsx eval/run_test.ts [model=gpt-5.4-mini] [--rerun]
//   Cached predictions are reused unless --rerun is given.
//   The production model, gpt-5-mini, has been retired by OpenAI; gpt-5.4-mini is its successor.
import * as fs from 'fs';
import * as path from 'path';
import 'dotenv/config';
import { ChatOpenAI } from '@langchain/openai';
import { reviewClassificationSchema, reviewPromptTemplate, systemInstructions } from '../scripts/prompt';

const MODEL = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'gpt-5.4-mini';
const classifierVersion = `1.5.0-${MODEL}`;
const testSet = JSON.parse(fs.readFileSync(path.join(__dirname, 'test_set_v1.json'), 'utf8'));
const labels = JSON.parse(fs.readFileSync(path.join(__dirname, 'test_labels_v1.json'), 'utf8')).labels;
const predPath = path.join(__dirname, `predictions_${classifierVersion}.json`);

type Pred = { categories: number[]; excerpts: { categoryId: number; excerpts: string[] }[] };

async function classifyAll(): Promise<Record<string, Pred>> {
    if (fs.existsSync(predPath) && !process.argv.includes('--rerun')) {
        console.log(`Using cached predictions in ${predPath}`);
        return JSON.parse(fs.readFileSync(predPath, 'utf8')).predictions;
    }
    if (!process.env.OPENAI_API_KEY) throw new Error('Missing OPENAI_API_KEY');
    const llm = new ChatOpenAI({
        model: MODEL,
        // reasoning models take an effort setting instead of temperature
        ...(MODEL.startsWith('gpt-5') ? { reasoning: { effort: 'medium' as const } } : { temperature: 0 }),
        apiKey: process.env.OPENAI_API_KEY,
    });
    const structured = llm.withStructuredOutput(reviewClassificationSchema, { name: 'review_classification' });
    const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

    const predictions: Record<string, Pred> = {};
    const queue = [...testSet.reviews];
    const worker = async () => {
        for (let r = queue.shift(); r; r = queue.shift()) {
            for (let attempt = 1; ; attempt++) {
                try {
                    const prompt = await reviewPromptTemplate.format({ systemInstructions, reviewText: r.text });
                    const out = await structured.invoke(prompt);
                    const text = normalize(r.text);
                    const excerpts = out.excerpts
                        .map(e => ({ ...e, excerpts: e.excerpts.filter(x => text.includes(normalize(x))) }))
                        .filter(e => e.excerpts.length > 0);
                    const categories = [...new Set(excerpts.map(e => e.categoryId))].sort((a, b) => a - b);
                    predictions[r.test_id] = { categories, excerpts };
                    console.log(`${r.test_id}: [${categories}]`);
                    break;
                } catch (err: any) {
                    if (err.status === 404 || err.status === 401) throw err;
                    if (attempt >= 3) { console.error(`${r.test_id} failed: ${err.message}`); break; }
                    await new Promise(res => setTimeout(res, 2000 * attempt));
                }
            }
        }
    };
    await Promise.all(Array.from({ length: 10 }, worker));
    const failed = testSet.reviews.length - Object.keys(predictions).length;
    if (failed) {
        console.error(`${failed} review(s) failed; not caching. Re-run to retry.`);
        return predictions;
    }
    fs.writeFileSync(predPath, JSON.stringify({ classifierVersion, runAt: new Date().toISOString(), predictions }, null, 2));
    return predictions;
}

// Wilson score interval for a proportion
function wilson(k: number, n: number, z = 1.96): [number, number] {
    if (n === 0) return [0, 0];
    const p = k / n, d = 1 + z * z / n;
    const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
    return [Math.max(0, c - h), Math.min(1, c + h)];
}
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const ratio = (k: number, n: number) => n ? `${k}/${n} = ${pct(k / n)} (95% CI ${wilson(k, n).map(pct).join('–')})` : 'n/a';

function score(pred: Record<string, Pred>) {
    const ids = Object.keys(labels).filter(id => pred[id]);
    const missing = Object.keys(labels).filter(id => !pred[id]);
    let exact = 0, tpAny = 0, fpAny = 0, fnAny = 0, tnAny = 0;
    const cat: Record<number, { tp: number; fp: number; fn: number }> = {};
    for (let c = 1; c <= 8; c++) cat[c] = { tp: 0, fp: 0, fn: 0 };
    const diffs: string[] = [];

    for (const id of ids) {
        const gold = new Set<number>(labels[id].categories), p = new Set<number>(pred[id].categories);
        const same = gold.size === p.size && [...gold].every(c => p.has(c));
        if (same) exact++;
        else diffs.push(`${id}  gold [${[...gold]}]  model [${[...p]}]`);
        if (gold.size && p.size) tpAny++; else if (!gold.size && p.size) fpAny++;
        else if (gold.size && !p.size) fnAny++; else tnAny++;
        for (let c = 1; c <= 8; c++) {
            if (gold.has(c) && p.has(c)) cat[c].tp++;
            else if (!gold.has(c) && p.has(c)) cat[c].fp++;
            else if (gold.has(c) && !p.has(c)) cat[c].fn++;
        }
    }
    const tp = Object.values(cat).reduce((s, x) => s + x.tp, 0);
    const fp = Object.values(cat).reduce((s, x) => s + x.fp, 0);
    const fn = Object.values(cat).reduce((s, x) => s + x.fn, 0);

    console.log(`\n=== ${classifierVersion} on ${ids.length} held-out reviews${missing.length ? ` (missing: ${missing})` : ''} ===`);
    console.log(`Exact match (all categories right): ${ratio(exact, ids.length)}`);
    console.log(`Complaint detection (any category): precision ${ratio(tpAny, tpAny + fpAny)}, recall ${ratio(tpAny, tpAny + fnAny)}`);
    console.log(`  TP ${tpAny}  FP ${fpAny}  FN ${fnAny}  TN ${tnAny}`);
    console.log(`Category labels (micro): precision ${ratio(tp, tp + fp)}, recall ${ratio(tp, tp + fn)}`);
    console.log('\nPer category (gold count / TP / FP / FN):');
    for (let c = 1; c <= 8; c++) {
        const x = cat[c];
        if (x.tp + x.fp + x.fn) console.log(`  ${c}: gold ${x.tp + x.fn}  TP ${x.tp}  FP ${x.fp}  FN ${x.fn}`);
    }
    console.log(`\nDisagreements (${diffs.length}):\n  ${diffs.join('\n  ')}`);
}

classifyAll().then(score).catch(e => { console.error(e.message); process.exit(1); });
