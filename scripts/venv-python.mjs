// Runs the docs-service venv Python on Windows and POSIX: node scripts/venv-python.mjs <python args>
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const venv = path.resolve('services/docs/.venv');
const py = [path.join(venv, 'Scripts', 'python.exe'), path.join(venv, 'bin', 'python')].find(existsSync);
if (!py) {
  console.error('docs venv missing: cd services/docs && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt');
  process.exit(1);
}
spawn(py, process.argv.slice(2), { cwd: path.resolve('services/docs'), stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 1));
