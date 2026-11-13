---
type: regex
pattern: 'state: approved\n[\s\S]*\n- 2026-01-02 approved \(by owner\)\n?$'
target: { source: file, path: work/tickets/ACME-1.md }
---
