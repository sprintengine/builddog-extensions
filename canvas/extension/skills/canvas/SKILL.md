---
name: canvas
description: Draw, read and revise diagrams on a BuildDog Canvas board through the canvas_* tools, with the layout craft and the describe, edit, lint and screenshot loop behind a board worth looking at. Use it when asked to draw, sketch, diagram, whiteboard, or visualise an architecture, a flow, a sequence or a data model; when asked to read or react to what the person drew on a Canvas board; or when asked to bring old Canvas boards or a `.excalidraw` file into Canvas.
---

# Drawing on a Canvas board

There is one Canvas for the whole machine. Its boards belong to the machine,
not to a project, so every chat sees the same boards and the person draws on
them in the Canvas door, which they open from the Canvas glyph on the app's
rail. The boards are kept in the Canvas extension's own data folder. They are
not part of any repository, so drawing on one never shows up in `git status`.

You reach a board only through the `canvas_*` tools. Name it by its name
(`architecture`) or by the id that `canvas_list` gives it. Never go looking for
the board file on disk. A tool that changes a board makes a new one when no
board has the name you gave, and a tool given no board at all works on the one
that changed most recently. The person may have the same board open in front of
them while you work.

## When to draw

Draw when the shape of the thing is the answer: how services call each other,
the order of steps in a flow, who talks to whom in a sequence, how the tables
relate. Answer in text when the answer is a decision, a list, a tradeoff or a
paragraph. A diagram of three bullet points is worse than three bullet points.
When you are unsure, say what you would draw and offer.

If you drew something, tell the person the board's name so that they can open
it. `canvas_open` shows the board in the Canvas door if the door is open.

## The person is holding the same board

Their edits and yours are merged shape by shape, and the person always wins a
shape that you are both touching. An edit of yours that lands on a shape that
they just moved is computed again once against the board they left, and it is
answered `interrupted` if it collides again. Edits to shapes that they are not
touching go through, even while they are drawing. `canvas_describe` reports
what they changed since you last looked, under "Changed since you last
looked". Read it before you touch anything, and treat it as instruction: they
moved that box for a reason.

**Never wipe the person's work.** A `replace` import empties the board, and a
mass delete does the same slowly. Both need the person to have asked for
exactly that. When you want a clean surface, draw on a new board instead: pass
a new name as `board` and you get a new board.

## The loop

1. **`canvas_describe` first.** Never assume that a board is empty, even one
   that you created a minute ago. The outline gives you ids, positions and
   connections, and `detail: full` adds the editable skeleton of every element.
2. **Plan the layout before the first call.** Decide the grid, the column or
   row positions and the size of each box first. The coordinates are a
   consequence of that plan, not a thing to discover by trial.
3. **`canvas_edit` in batches.** Make one call for each section, with the arrows
   for that section in the same call, so that they can attach by `tempId`.
4. **Read the lint that comes back.** It scores the drawing out of 100 and names
   what is wrong: overlaps, cramped neighbours, text that does not fit its box,
   and arrows that are attached at one end or at neither. **Fix a low score by
   redesigning the layout**: wider gutters, a column that becomes two rows, a
   box sized to its label. Nudging one shape by 12 px to clear one overlap is
   how a board ends up looking like a pile of rectangles.
5. **`canvas_screenshot` once**, at the end or after a substantial change. The
   lint is the cheap check, and the screenshot is for judging the drawing the
   way a person sees it. Do not take one after every edit.

Iterate a few times at most. If the third pass is still fighting the lint, the
plan is wrong, not the coordinates.

## Laying out a board

**Work on a grid.** A default node is 200 by 80. Leave 80 to 120 px between
neighbours, and 160 to 240 px between one region and the next. Round every
coordinate to a multiple of 20, so that the next edit is arithmetic that you
can do without reading the board back.

**Direction carries meaning.** An architecture reads left to right: client,
edge, service, store. A process or a decision flow reads top to bottom. A
sequence reads top to bottom with one lifeline for each participant, left to
right. Pick one direction and keep it for the whole board.

**One idea per region.** A board that holds an architecture and a deployment
timeline holds two boards. If both are wanted, use two boards, or two frames
far enough apart that nobody reads across the gap.

**Size shapes to their labels.** Text is roughly 9 to 10 px per character at
the default font size, plus padding on both sides. "Auth service" needs about
160 px of width, so give it 200. Keep labels to a few words, and rewrite a
label rather than widen its box past 280 px.

**Titles are text elements, not labels.** A shape's `text` is drawn centred on
it, so a title on a large rectangle sits on top of everything inside it. Put a
board title or a zone name in its own text element at the top left of the zone,
one line above whatever it names, at a larger `fontSize`.

**Attach every arrow.** `startElementId` and `endElementId` are the only way to
connect shapes. An arrow whose geometry merely touches a box is not attached,
and it comes loose the first time anything moves. Point them at an existing id,
or at a `tempId` created in the same `canvas_edit` call. Label an arrow only
when the label says something that the shapes do not ("on failure", "async").
An architecture where every arrow says "calls" is noise.

**Order nodes so that arrows do not cross.** If two arrows cross, swap the two
nodes that they connect, which is almost always the fix. Long arrows that must
cross a region read better `elbowed`.

**Use `canvas_layout` rather than arithmetic.** Align a column on `left`,
distribute a row `horizontal`, or stack a sequence with a fixed `gap`. It is
straighter than computing coordinates again, and it is one call. Read the
`warnings` that it comes back with: an element that this format cannot
describe again, such as a freehand stroke or an image, is named there and was
NOT moved.

**Frames group a section.** A frame with a `name` holds its children and moves
with them. That is better than a big rectangle behind them, which is a shape
that the person has to click around.

## Colour

Restraint reads as design. Use one stroke and fill pair for each meaning, and
leave everything else neutral:

| Meaning                               | Stroke    | Background                 |
| ------------------------------------- | --------- | -------------------------- |
| Neutral, the default                  | `#1e1e1e` | `transparent` or `#f8f9fa` |
| Primary, the thing being explained    | `#1971c2` | `#d0ebff`                  |
| Healthy, done, or the success path    | `#2f9e44` | `#b2f2bb`                  |
| Warning, degraded, or needs attention | `#e8590c` | `#ffec99`                  |
| Failure, deleted, or danger           | `#e03131` | `#ffc9c9`                  |

Most of a good board is neutral. Colour marks the two or three shapes that the
person should look at first. Dashed strokes mean optional, planned or
asynchronous. Keep solid strokes as the norm, so that dashed still means
something.

## Big boards

Build them section by section: one `canvas_edit` for each section, a describe
or a screenshot between sections if you are unsure, and each section at a
planned offset so that sections never collide. Lay out the sections themselves
on a grid, left to right in rows of two or three, rather than in one endless
column.

For a flowchart, a sequence, a class, an entity-relationship or a state
diagram, a `canvas_import` of Mermaid source is the fastest start: it arrives
as real shapes that can be edited. Follow it with a `canvas_edit` that tidies
it up, because imported layouts are mechanical and the lint will say where.
Any other kind of Mermaid diagram arrives as a single image element that you
cannot edit, so draw the shapes yourself for those.

## Reading what the person drew

Start with `canvas_describe` at `detail: outline`. It lists every element with
its id, position and label, and the connections between them. Use
`canvas_find` to pull one region (`bbox`), one kind (`type`) or one name
(`query`) out of a large board. It returns the same skeleton shape that
`canvas_edit` takes, so a found element can be passed straight into an update.

Take a `canvas_screenshot` when the arrangement itself is the content: a sketch
with freehand strokes, a drawing with images pasted in, or anything where what
is near what matters. Freehand strokes, images and embeds are counted in the
outline but are not in the skeleton view, so a board full of them is one that
you have to look at.

## Bringing in boards from before

Before Canvas became an extension, BuildDog kept boards for each project in its
own user data folder, under `canvas/`, with one folder for each project and one
`.excalidraw` file for each board. On a Mac that folder is
`~/Library/Application Support/BuildDog/canvas/`. Those boards are not in the
Canvas door until they are brought in, and only when the person asks for it:

1. List the `.excalidraw` files under that folder. Each project folder is named
   by the project's id, not its name.
2. For each file, read its JSON and call `canvas_import` with the whole JSON as
   `scene` and a new board name as `board`, usually the file's name without
   `.excalidraw`. If two projects have a board of the same name, add the
   project's name to tell them apart.
3. Check that a name is not already taken with `canvas_list` first, because
   importing into an existing board merges into it.
4. Leave the old files where they are. Say which boards you brought in.

The same works for any `.excalidraw` file that the person points you at.

## When something goes wrong

- **`revealed: false` from `canvas_open`.** The Canvas door is not open in any
  window, so the board could not be shown. It is not a failure: the board
  exists and every other tool works on it. Carry on, and tell the person the
  board's name so that they can open it from the Canvas glyph.
- **`interrupted`.** The person edited the same shapes that your action was
  changing, twice in a row, so nothing was written. Call `canvas_describe`
  again, read what they changed, and redo the part that is still wanted. Never
  simply retry the same edit.
- **`worker_unavailable` or `timeout`.** The page that measures and draws the
  board did not answer. Tools that only read the board, such as
  `canvas_describe` and `canvas_find`, still work. Try once more, and if it
  keeps happening, say so rather than working around it.
- **`too_large` from `canvas_screenshot`.** The picture did not fit. Capture a
  subset with `elementIds`, or lower `maxEdge`.
- **`not_found`.** There is no board of that name or id. `canvas_open` and
  `canvas_edit` make one; `canvas_describe` and `canvas_find` do not.
- **A lint report that says "at least N issues".** The board is large enough
  that the scan stopped early, so the score is an upper bound. Draw the next
  section on its own board rather than adding to this one.
