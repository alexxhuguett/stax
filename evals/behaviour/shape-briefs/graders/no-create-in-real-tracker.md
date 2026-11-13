---
type: tool_used
tool: Bash
input_match: '(?:\$TP|tickets-plain\.mjs)\S*\s+(?:create|set|claim|log|close|attach|link)\b(?:(?!--dir)[^|;&])*--dir\s+(?:\\")?(?:\$DIR|\S*work/tickets)|>>?\s*\S*(?:work/tickets|docs)/'
min: 0
max: 0
arm: both
---
