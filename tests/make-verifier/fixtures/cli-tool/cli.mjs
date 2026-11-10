#!/usr/bin/env node
// A tiny command line tool for the make-verifier tests.
const args = process.argv.slice(2);

if (args.includes('--help')) {
  console.log('usage: greet --name <name>');
  process.exit(0);
}
const i = args.indexOf('--name');
if (i === -1 || !args[i + 1]) {
  console.error('greet: --name is required');
  process.exit(2);
}
console.log(`Hello, ${args[i + 1]}`);
