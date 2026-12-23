# Intent graph

A panel beside a chat that answers two questions about its agent: which steps
is it taking, and what is it trying to do? The README explains how to read it;
this page is the short brief for an agent that works on the extension.

## What it does

- It draws a timeline of a chat's steps, live. The title is the agent's own
  words, and the work is the quiet line under it.
- Sub-agents are branches. The person's messages and the agent's replies are
  in their places in time.
- Pressing an item opens its full text, and a step's calls with what went in
  and what came out.
- A model can write shorter titles. That is off unless the person turns it on,
  because it uses some of their plan.

## What it needs from BuildDog

- The worker tier with a surface panel, the `Timeline` of catalogue 10, and
  the activity service's steps (`supports('activity-steps')`).

## Out of scope

- Judging which steps were dead ends. The data cannot tell, so none is drawn.
- Changing or steering the chat. The chat is beside the panel for that.
