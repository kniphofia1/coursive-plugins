// Requires three explicit checkouts. Only this test process uses the overlays.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [main, dictionary, flashcards] = process.argv.slice(2).map(x => resolve(x));
if (!flashcards) throw Error('Pass the Coursive root, dictionary package and flashcards package');
const root = fileURLToPath(new URL('../', import.meta.url));
const app = join(main, 'app');
const daemon = join(main, 'daemon');
const work = mkdtempSync(join(tmpdir(), 'cc-import-'));
const env = { ...process.env, IMPORT_FIXTURE: work, DICT: dictionary, FLASH: flashcards, DRIVER: join(root, 'integration/actions.mjs') };
function run(cwd, command, ...args) {
  execFileSync(command, args, { cwd, env, stdio: 'inherit' });
}
function overlay(name, Replace) {
  const file = join(work, name + '.json');
  writeFileSync(file, JSON.stringify({ Replace }));
  return '-overlay=' + file;
}
try {
  const manifest = join(root, 'package.json');
  const entry = JSON.parse(readFileSync(manifest)).coursive.runtime[0].entry;
  const platform = (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform) + '-' + process.arch;
  const plugin = join(work, 'plugin');
  mkdirSync(join(plugin, 'bin'), { recursive: true });
  copyFileSync(manifest, join(plugin, 'package.json'));
  const transport = join(work, 'transport.go');
  writeFileSync(transport, 'package main\nimport "net/http"\nfunc init(){ http.DefaultTransport = fixture(sample) }\n');
  run(root, 'go', 'build', overlay('provider', {
    [join(root, 'fake_http.go')]: join(root, 'fixture_test.go'),
    [join(root, 'transport.go')]: transport,
  }), '-o', join(plugin, entry[platform]), '.');
  run(daemon, 'go', 'test', overlay('daemon', {
    [join(daemon, 'internal/server/english_import_test.go')]: join(root, 'integration/server.go.txt'),
  }), '-count=1', '-run', '^TestEnglishImport$', '-v', './internal/server');
  const test = join(work, 'import_test.dart');
  copyFileSync(join(root, 'integration/import.dart.txt'), test);
  run(app, 'flutter', 'test', '--no-pub', test);
} finally {
  rmSync(work, { recursive: true, force: true });
}
