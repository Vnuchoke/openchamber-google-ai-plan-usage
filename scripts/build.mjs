import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entryFile = path.join(rootDir, 'src', 'main.ts');
const outFile = path.join(rootDir, 'service', 'main.js');
const checkOnly = process.argv.includes('--check');

const result = await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  write: false,
  outfile: outFile,
  legalComments: 'none',
});

const built = result.outputFiles[0].contents;

if (checkOnly) {
  if (!fs.existsSync(outFile)) {
    console.error(`Missing bundle: ${outFile}. Run "npm run build".`);
    process.exit(1);
  }
  const existing = fs.readFileSync(outFile);
  if (!existing.equals(built)) {
    console.error(
      `Bundle ${path.relative(rootDir, outFile)} is out of date with src/. Run "npm run build".`,
    );
    process.exit(1);
  }
  console.log(`Bundle is up to date: ${path.relative(rootDir, outFile)}`);
} else {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, built);
  console.log(`Built ${path.relative(rootDir, outFile)} (${built.length} bytes)`);
}
