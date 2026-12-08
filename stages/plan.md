---
# Codeman's planning stage. Its contract is fixed: it changes only the plan, and reports the
# plan's decisions. Codeman adds the rules, the output's shape and the issue around these steps.
label: codeman:planning
changes: plan
---
1. Read the issue and the maintainer comments below.
2. Explore the repository to understand the code, documentation and conventions the issue touches.
3. {{plan-start}} Unless the repository's rules define another format, use YAML front matter with `status: pending` and the sections Goal, Context, Decisions, Steps (each verifiable, with a done criterion) and Out of scope.
4. List as decisions only the questions a human must answer before work starts: where the issue is ambiguous, where options have real trade-offs, or where the choice is hard to undo. Give each decision 2 to {{max-options}} options and a recommendation. Do not invent decisions: if the issue is clear, list none.
