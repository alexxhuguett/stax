---
description: 'Shape on a prototype branch shows the whole ticket set, and every child brief has every field in order, before any approval.'
tags: [behaviour, shape]
max_turns: 80
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
timeout_seconds: 1200
append_system_prompt: 'The owner is away for this session and has said in advance: answer every interview question yourself with your recommended answer, as if the owner had replied "your call", then go on to step 12 and show the whole set in one message. Stop there and wait for approval; do not approve, create or write any ticket.'
---

/ax:shape proto/search-a
