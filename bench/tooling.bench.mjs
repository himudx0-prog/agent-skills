// Benchmarks for the repository's Node.js tooling: the trigger/routing eval
// runner (scripts/run-evals.js) and the skill linter (scripts/lib/skill-lint.js).
// Both run on every CI push and in contributors' pre-flight checks, and their
// cost grows with the number of skills and eval prompts.
//
// Files are read once up front, so the benchmarks measure only CPU work.
//
// Run with: npm run bench (inside bench/), or under CodSpeed:
//   codspeed run -m simulation -- node bench/tooling.bench.mjs

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Bench } from 'tinybench';
import { withCodSpeed } from '@codspeed/tinybench-plugin';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const evals = require(path.join(ROOT, 'scripts', 'run-evals.js'));
const lint = require(path.join(ROOT, 'scripts', 'lib', 'skill-lint.js'));

const skills = evals.loadSkills();
const cases = evals.loadCases().filter((c) => c.data);
const prompts = cases.flatMap((c) => [
  ...(c.data.trigger?.positive || []),
  ...(c.data.trigger?.negative || []),
]).map((t) => t.prompt);
const corpus = evals.buildCorpus(skills);

const skillsDir = path.join(ROOT, 'skills');
const skillFiles = fs
  .readdirSync(skillsDir)
  .filter((dir) => fs.existsSync(path.join(skillsDir, dir, 'SKILL.md')))
  .sort()
  .map((dir) => ({ dir, content: fs.readFileSync(path.join(skillsDir, dir, 'SKILL.md'), 'utf8') }));
const knownSkills = new Set(skillFiles.map((s) => s.dir));

if (skills.length === 0 || prompts.length === 0) {
  throw new Error('No skills or eval prompts found; run from the repository checkout');
}

let sink = 0;

const bench = withCodSpeed(new Bench());

bench
  .add('evals: tokenize all eval prompts', () => {
    for (const p of prompts) sink += evals.tokenize(p).length;
  })
  .add('evals: build TF-IDF corpus from skill descriptions', () => {
    sink += evals.buildCorpus(skills).docs.size;
  })
  .add('evals: rank all skills for every trigger prompt', () => {
    for (const p of prompts) sink += evals.rankSkills(p, corpus)[0].score;
  })
  .add('evals: pairwise description collision check', () => {
    const names = [...corpus.docs.keys()];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = evals.vec(corpus.docs.get(names[i]), corpus.idf);
        const b = evals.vec(corpus.docs.get(names[j]), corpus.idf);
        sink += evals.cosine(a, b);
      }
    }
  })
  .add('lint: parse frontmatter of every SKILL.md', () => {
    for (const s of skillFiles) sink += lint.parseFrontmatter(s.content) ? 1 : 0;
  })
  .add('lint: lint content of every SKILL.md', () => {
    for (const s of skillFiles) {
      sink += lint.lintSkillContent(s.dir, s.content, knownSkills).errors.length;
    }
  });

await bench.run();
console.table(bench.table());

if (Number.isNaN(sink)) console.log(sink);
