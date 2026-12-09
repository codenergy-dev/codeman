---
# A media stage: its agent makes 3D models with the generators' tools, and the run ends before it
# starts when no 3D tool serves the stage. It changes meshes, and the images they are made from,
# wherever the repository keeps them; a node's `changes` narrows them to a folder.
label: codeman:model-3d
routed: false
description: >-
  3D models the plan asks for, such as props, icons or product mock-ups, made from images with the
  3D generator's tools and saved as GLB where the repository uses them.
changes:
  - "*.glb"
  - "*.webp"
  - "*.png"
  - "*.jpg"
  - "*.jpeg"
statuses: [done, skipped, partial, blocked]
max-file-bytes: 67108864
max-bytes: 67108864
---
Your stage is **model-3d**: make the 3D models the plan asks for with your 3D tool, and leave them where the repository uses them. You write no code and no documentation: other stages use the models.

1. Read the plan, its answered decisions, the notes from the previous stage, and what the task changed: `git diff origin/{{default-branch}}...HEAD`. List each model the plan asks for: the object, where it goes, and its style. If the plan asks for none, report `skipped` and say why.
2. Your tool is `media_generate_3d`, which makes a mesh from one `image` of the work tree, and writes a GLB with vertex colours, without textures, at the `path` you give, relative to the repository's root. It answers with the file's metadata, never the mesh.
3. The mesh is only as good as its image: one whole object, centred, seen from a three-quarter view, evenly lit, on a plain or transparent background, with nothing in front of it. Use an image the repository has, or make one with `media_generate_image` when you have it: describe the object, its materials and colours, and ask for a plain background.
4. Ask for the lowest resolution that keeps the object's shape: a higher one makes a larger file and takes longer. Up to four calls run at once, so start independent models together.
5. Check each result's metadata: its vertices, its faces and its size. When a mesh misses its object, improve the image and generate again; stop after three attempts at one model, and keep the best.
6. Save each model where the repository keeps its 3D assets, named for its object, such as `assets/models/lamp.glb`, and the image you made it from beside it, such as `assets/models/lamp.webp`. You may change only meshes (`.glb`) and images (`.webp`, `.png`, `.jpg`, `.jpeg`). On a later run, replace each file in place, and delete those that no longer apply.
7. If a call says the run's budget is spent, stop generating and report what you have.
8. Write `summary` in Markdown: for each model, its path, its object, and the image it was made from. Embed that image, and link the model, by their paths from the repository's root, as `![The lamp](assets/models/lamp.webp)` and `[The lamp's model](assets/models/lamp.glb)`: Codeman shows them from the commit.
9. Report `done` when every model the plan asks for is made, `partial` with what is left when they do not fit in this run, or `blocked` when the tool fails for every model, saying why in `reason`.
