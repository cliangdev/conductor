---
name: conductor:prd
description: Write a PRD for a Conductor project. Researches the codebase, interviews you with multiple-choice questions until every decision is made, then writes, checks and submits the PRD. `import` turns an existing HTML page or claude.ai artifact into a PRD.
argument-hint: "[what to build] | import <claude.ai artifact URL or .html path>"
allowed-tools: Skill, mcp__conductor__*, AskUserQuestion, Agent, Task, Read, Write, Edit, Glob, Grep, WebSearch, Bash, Artifact
---

# /conductor:prd

Hand off to the `conductor-prd` skill: `Skill(skill: "conductor-prd", args: "$ARGUMENTS")`. It owns the whole flow; follow it from there.
