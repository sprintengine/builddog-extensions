# Sprint Engine

A task board for BuildDog that agents keep up to date themselves. The README
explains the board, the tools and the permissions; this page is the short
brief for an agent that works on the extension.

## What it does

- One board for the machine, with five lanes: Triage, Ready, In progress, In
  review and Done. Each task belongs to a project.
- The board is a door that fills the window, with a glyph on the app rail.
  BuildDog draws it with its own controls from what the worker sends.
  BuildDog's sidebar lists "All tasks", then each project's features under
  the project's name, with their progress. "All tasks" shows
  every project's tasks together, each card saying its project, and the door
  opens on what it showed last.
- The door runs in a desktop window, a browser tab and natively on the phone, and
  every change, an agent's included, reaches every open door at once. A card
  moves by drag, or by its drawer's lane list on a touch screen, and a task
  opens beside the list, or over it on a small screen, to be read and edited. Whatever the door does to a task,
  it does in that task's own project.
- Agents record their own work with seven `sprint_*` MCP tools, and a skill
  tells them when to use each one.
- When the board's setting is on, a task that enters Ready starts a chat for
  it, within a limit of agents at once, in a workspace of its own project. A
  project that has no workspace open gets one, so that every project's tasks
  start. Tasks can wait for a start time or
  for a plan limit to reset, and the same check starts both.
- Sending a task back from review sends the owner's note to the chat.
- A task moves to Done when its pull request merges, which BuildDog watches
  for it within its limits for one extension.
- A chat of the board's that a plan limit stopped is told to carry on once
  the limit resets.

## What it needs from BuildDog

- The worker tier, running in the background, with a surface door, MCP tools
  and a skill.
- `tools:contribute`, `storage:own`, `workspace:read`, `workspace:operate`,
  `conversation:own`, `pull-requests:read` and `limits:read`. The README says
  why each one is needed.

## Out of scope

- Specifications, roles, gates and breaking up tasks.
- A board of its own for each project. One board for the machine, with a
  filter by project, shows everything that the agents are doing in one place.
