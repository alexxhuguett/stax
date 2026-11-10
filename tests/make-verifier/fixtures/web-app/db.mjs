// A stand-in test database for the make-verifier tests: one file per database name
// in the folder named by FIXTURE_DB_DIR (the tests set it), else the OS temp folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [action, name] = process.argv.slice(2);
if (!action || !name) {
  console.error('usage: node db.mjs create|migrate|drop <name>');
  process.exit(2);
}
const file = path.join(process.env.FIXTURE_DB_DIR || os.tmpdir(), `${name}.db`);

if (action === 'create') {
  if (fs.existsSync(file)) {
    console.error(`database ${name} already exists`);
    process.exit(1);
  }
  fs.writeFileSync(file, 'schema: 0\n');
} else if (action === 'migrate') {
  if (!fs.existsSync(file)) {
    console.error(`database ${name} does not exist`);
    process.exit(1);
  }
  fs.writeFileSync(file, 'schema: 1\n');
} else if (action === 'drop') {
  fs.rmSync(file, { force: true });
} else {
  console.error(`unknown action ${action}`);
  process.exit(2);
}
