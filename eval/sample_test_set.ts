// Draws a reproducible random sample of reviews for a held-out test set.
// Excludes every review used while building or tuning the classifier:
//   - the early 200-review batch the gold set came from (scripts/classified_reviews.csv)
//   - the Westwood batch the prompt was iterated on (exports/classified_reviews.csv,
//     or everything in classified_reviews when reading from the database)
// Read-only: writes eval/test_set_v1.json, never the database.
//
// Usage: npx tsx eval/sample_test_set.ts [n=50] [seed=vindicated-test-v1] [--local]
//   --local  sample from raw_reviews.csv instead of Supabase (its review_id column is empty,
//            so used reviews are excluded by matching text)
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { Pool } from 'pg';
import { parse } from 'csv-parse/sync';
import 'dotenv/config';

const args = process.argv.slice(2);
const local = args.includes('--local');
const [nArg, seedArg] = args.filter(a => a !== '--local');
const N = parseInt(nArg ?? '50', 10);
const SEED = seedArg ?? 'vindicated-test-v1';

const root = path.join(__dirname, '..');
const readCsv = (file: string) => parse(fs.readFileSync(path.join(root, file)), { columns: true, bom: true }) as any[];
const norm = (s: string) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const hash = (s: string) => crypto.createHash('md5').update(s + SEED).digest('hex');

async function fromDatabase(earlyIds: number[]) {
    const pool = new Pool({ connectionString: process.env.DB_CONN_STRING });
    try {
        const { rows } = await pool.query(`
            SELECT r.review_id, r.place_id, d.name AS dealership_name, r.rating, r.text
            FROM raw_reviews r
            JOIN raw_dealerships d USING (place_id)
            WHERE r.text IS NOT NULL AND btrim(r.text) <> ''
              AND r.review_id <> ALL($1::int[])
              AND NOT EXISTS (SELECT 1 FROM classified_reviews c WHERE c.review_id = r.review_id)
            ORDER BY md5(r.review_id::text || $2)
            LIMIT $3
        `, [earlyIds, SEED, N]);
        return rows;
    } finally {
        await pool.end();
    }
}

function fromLocalCsv() {
    const used = new Set([
        ...readCsv('scripts/classified_reviews.csv').map(r => norm(r.original_text)),
        ...readCsv('exports/classified_reviews.csv').map(r => norm(r.text)),
    ]);
    const seen = new Set<string>();
    const pool = readCsv('raw_reviews.csv').filter(r => {
        const t = norm(r.text);
        if (!t || used.has(t) || seen.has(t)) return false;
        seen.add(t);
        return true;
    });
    return pool
        .map(r => ({ key: hash(norm(r.text)), row: r }))
        .sort((a, b) => a.key.localeCompare(b.key))
        .slice(0, N)
        .map(({ key, row }, i) => ({
            test_id: `T${String(i + 1).padStart(2, '0')}`,
            text_hash: key.slice(0, 12),
            place_id: row.place_id,
            rating: Number(row.rating),
            text: row.text,
        }));
}

async function main() {
    const earlyIds = readCsv('scripts/classified_reviews.csv').map(r => parseInt(r.review_id, 10));
    const reviews = local ? fromLocalCsv() : await fromDatabase(earlyIds);
    const out = path.join(__dirname, 'test_set_v1.json');
    fs.writeFileSync(out, JSON.stringify({
        seed: SEED,
        source: local ? 'raw_reviews.csv (text-matched exclusion)' : 'Supabase raw_reviews',
        n: reviews.length,
        reviews,
    }, null, 2));
    console.log(`Wrote ${reviews.length} reviews to ${out}`);
}
main().catch(e => { console.error(e.message); process.exit(1); });
