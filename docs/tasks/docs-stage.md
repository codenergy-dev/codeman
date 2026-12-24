# The docs stage

The docs [stage](stages.md) checks the documentation a [task](../glossary.md#task) changed or affects, once the work is done, and fixes it before review. This page says what it checks, what it may change, how to add it, and what it reports.

## What it checks

Its agent reads the plan, its decisions and the task's diff, and checks the documentation in the task's reach ([`stages/docs.md`](../../stages/docs.md)):

- the documentation files the task changed;
- the documentation that describes what the task changed, found by searching for the names, settings, commands, paths and defaults of the diff;
- the indexes and links that lead to those pages.

It applies the repository's documentation rules, such as the "Documentation" section of its `AGENTS.md`, and these checks where the rules say nothing:

| Check | A statement passes when |
| --- | --- |
| True | What it says of the code holds at the branch's head: names, defaults, limits, paths, commands, outputs and examples |
| Coherent | It contradicts no other page, no answered decision of the plan and no term of the glossary |
| Unambiguous | It has one reading, with concrete values |
| In one place | The fact lives in one file, and the others link to it |
| Concise | It does not repeat itself, restate a linked page or the code, or explain past what the reader needs |
| Stable | Its links and anchors resolve, and the indexes list its page |

It fixes what fails in the task's reach. Problems beyond it go in its report, unchanged, so the task's pull request holds only the task's changes.

## What it may change

Documentation only. Its contract's `changes` list:

```yaml
changes:
  - docs/**
  - "**/*.md"
  - "**/*.mdx"
  - "**/*.rst"
  - "**/*.adoc"
  - "!docs/plans/"
  - "!docs/plans/**"
  - "!docs/preview/"
  - "!docs/preview/**"
```

- `apply` drops every other change: code, tests, configuration, other tasks' plans and the [preview](preview.md)'s folders ([change policy](../runs/changes.md#change-policy)). The task's own plan stays allowed, for its progress notes.
- Only the web stage changes `docs/web/`, and no agent changes `.codeman/`.
- A file `.codeman/stages/docs.md`, or the node's `changes`, may narrow the list, never widen it ([changes](stage-instructions.md#changes)). A repository whose documentation has another format, such as an HTML site, uses a [stage of its own](stage-instructions.md#new-stages) instead.

Comments and docstrings in code are not in its reach: it reports the wrong ones to review.

## Add it to the pipeline

The [template](../../templates/codeman-task.yml) has a `docs` node, between the team and review. A pipeline copied before it, or without it, adds the node:

1. Add the `docs` node to `.github/workflows/codeman-task.yml`, after the last node that commits work, such as `test` or a team.
2. Make review need it: `needs: docs`.

```yaml
  docs:
    needs: test
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      stage: docs
    secrets: *codeman

  review:
    needs: docs
```

- `select` refuses a `docs` node that does not come before review, since review must see its changes ([what Codeman enforces](pipeline.md#what-codeman-enforces-and-what-it-teaches)).
- It is not routed: it works on every [leg](../glossary.md#leg) that reaches it, whatever the route chose. A `when` skips it for some tasks ([checks and hooks](checks-and-hooks.md)).
- It may be a [team](teams.md#members)'s member. It then works beside the others, while their work is not done yet; a node of its own after the team checks their finished work.

## What it reports

| Status | When |
| --- | --- |
| `done` | The documentation in its reach passes the checks |
| `skipped` | The task changes no documented behavior and touches no documentation |
| `partial` | The check does not fit in one run; the next run gets what is left |
| `blocked` | It cannot check the documentation, with the reason |

Its report says what it checked and what it fixed, then, when they have content:

- **For review:** where the code departs from the plan or a decision, and the wrong comments or docstrings in code, each with its file and line. The docs stage does not bend the documentation to match such code: review reads this section as the [notes of the previous stage](stages.md#outcomes), and sends the work back or asks the maintainers.
- **Outside the task:** problems it saw beyond its reach, left as they are.
