# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Plugin skeleton: `ax` plugin manifest (`0.1.0-dev`) and a local `stax` marketplace.
- `docs/conventions.md`: the rules every skill, script, hook and test follows.
- `scripts/lib/yaml.mjs` and `scripts/lib/frontmatter.mjs`: readers for the stax YAML
  subset and for Markdown frontmatter.
- `scripts/check.mjs` (`npm run check`): runs every test and lints every skill.
- CI workflow that runs the check script on Node 22.
