# Intent graph

Intent graph is a BuildDog extension that shows what a chat's agent did and
why, as it happens. Open it in the pane beside a chat. Each step's title is
the agent's own words, and what it did is under them. Sub-agents branch off
and come back.

## Reading it

- **A step** is what the agent said, or thought, and the work that followed.
  A step with no words is named by its work, such as "Read 2 files". The icon
  is the kind of work that the step mostly did. When some of its calls failed,
  the line says how many. A failed call does not make the step a failure,
  because an agent often learns from one and carries on.
- **Your messages** are notes, each at the time that you sent it.
- **A sub-agent** is a branch that carries the name of its task. Its own steps
  are on the branch, and a sub-agent of its own branches off again.
- **A reply** is an item of its own at the end of a turn. A turn that failed
  or was stopped says so.

The panel opens at the newest step. **Show earlier** at the top reads earlier
turns. A panel draws at most 1,800 items at a time, so in a very long chat the
earlier ones take the place of the newest, and **Show the latest** brings the
newest back. In a chat of about 1,000 items or more, everybody who has the
panel open on that chat is taken to the same part when one of them presses
**Show earlier**.

Press a step to read all of its words, then the calls that it made, with their
files and the lines that changed. Open a call to read what went in and what
came out. An edit is shown as a diff when the agent's input allows it. Press a
message, a reply or a sub-agent to read its full text. Text that is too long
for the panel is cut, and the panel says so.

**Show in chat** takes the chat to the place where the open item happened.
**Quote** puts its words in the chat's message box as a quote, with a line of
what the agent did, for you to add to and send. It quotes only what you or an
agent wrote, and never what a tool gave back.

When a workspace has several chats, a list at the top chooses one. It starts
with the chat that you opened the panel beside. When BuildDog cannot tell which
one that is, it starts with the chat that was active most recently.

## Short titles

**Write short titles with a model** is a setting, and it is off until you turn
it on. It sends what the agent wrote before each finished step to the model
that you chose for text generation, which writes a short title. This uses some
of your plan. To use little of it, the extension:

- asks for up to 20 titles in one call,
- leaves out steps whose words are short already,
- keeps each title, so that no step is sent twice, and
- names only the chats that somebody has open in the panel.

When the model is busy, or its answer cannot be used, the agent's own words
stay as the title.

## Permissions

| Permission | Why |
| --- | --- |
| `conversation:read` | To read the steps, messages and replies of the chats in the workspace that the panel is open in |
| `settings:own` | To read the setting for short titles |
| `storage:own` | To keep the titles that a model wrote |
| `agents:generate` | To ask a model for short titles, only while the setting is on |

The extension follows a chat only while somebody has the panel open on it. It
sends nothing to a chat: a quote waits in the message box until you send it. A paired device sees the panel only when it is
allowed to read conversations.

It needs BuildDog 0.15.0 or newer. An older one is told so in the panel.

## Working on it

```sh
npm ci
npm run check   # the types, the lint, the tests and the extension itself
npm run dev     # loads extension/ into the running BuildDog and reloads it on every save
```

`AGENTS.md` describes how the source is laid out. `vendor/` holds the SDK that
the project is built against.
