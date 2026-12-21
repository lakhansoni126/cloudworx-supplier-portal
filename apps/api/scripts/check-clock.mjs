// Domain time must come from clock.now(); fail if new Date() / Date.now() / performance.now() appear outside clock.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const bad = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.ts') && !p.endsWith('clock.ts') && /new Date\(\s*\)|Date\.now\(|performance\.now\(/.test(readFileSync(p, 'utf8'))) bad.push(p);
  }
};
walk('src');
if (bad.length) {
  console.error('Use clock.now() (or clock.realMs()) instead of new Date()/Date.now()/performance.now() in:\n' + bad.join('\n'));
  process.exit(1);
}
console.log('clock check ok');
