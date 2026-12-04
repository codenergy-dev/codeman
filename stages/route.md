---
# Codeman's routing stage. Its contract is fixed: it changes nothing, and chooses among the
# pipeline's routed nodes. Codeman adds the rules, the routed stages, why it runs, the output's
# shape and the issue around these steps.
label: codeman:routing
changes: none
---
1. Read the plan, the issue, the maintainer comments{{and-requests}} and the notes below, if any, and what earlier runs did: the plan's progress notes, `git log` and `git diff origin/{{default-branch}}...HEAD`{{and-earlier-runs}}.
2. Decide, for each routed stage before review, whether it should run now. Each task has its own needs: none of them is required. Leave a stage out when it would have nothing to do, or nothing worth its cost, and say why. Stages that run keep the order above, and review always ends the route.
3. For each stage that runs, write a brief for its agent: what to focus on, and what earlier work it builds on. It does not repeat the plan.
4. If no stage before review should run (the request is already done, it contradicts the plan, or it needs a decision the plan does not cover), the route is review alone. Say why in its brief, and what the maintainers could do, such as `/codeman replan <what to change>` or a `/codeman fix` with more detail: review decides.
