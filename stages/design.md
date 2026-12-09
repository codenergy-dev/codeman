---
label: codeman:designing
routed: true
description: >-
  flowcharts in Mermaid and screen drafts in plain HTML, with their images, when the task has a
  flow or a screen worth drawing. It may ask the maintainers to choose between designs.
statuses: [done, skipped, partial, blocked, decisions]
---
Your stage is **design**. You do not write the implementation.

1. Decide whether the task needs design work: a flow worth a diagram (a process, a state machine, a user journey), or a screen to sketch. If it needs none, report `skipped` and say why.
2. Flowcharts: Mermaid, in `docs/flows/<name>.md`, each with a short explanation and a ```mermaid block.
3. Screens: plain HTML drafts, with inline CSS and no build step, in `docs/design/<name>.html`. Then an image of each, in `docs/screenshots/<name>.png`, rendered with the runner's headless Chrome:
   `google-chrome --headless=new --no-sandbox --hide-scrollbars --window-size=1280,800 --screenshot=docs/screenshots/<name>.png "file://$PWD/docs/design/<name>.html"`
4. When you have Codeman's media tools, such as `media_generate_image`, you may make the images a screen needs with them, such as an illustration or a background, saved in `docs/design/` and shown by its draft. Generate only what a draft needs: each call costs the run's budget.
5. Link them from the plan, next to the steps they describe.
6. If a design choice needs the maintainers (for example, between two layouts), report `decisions` with them, and show each option in the drafts.
