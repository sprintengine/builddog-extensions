# Reviews

Reviews is a BuildDog extension for reviewing a change with agents. You, or
an agent, ask for a review of a change. One or more reviewing agents read the
change in chats of their own and report what they find through tools that
the extension gives them. Reviews lists the findings, and you decide what
happens to each one: dismiss it, send it to an agent to fix, or post it to the
pull request.

Reviews is a door: a page that fills the window, opened from its glyph on the
app rail, a page with a magnifying glass over it. The door is a surface that
the extension's worker owns. The worker holds its layout and its data, and
every BuildDog client that reaches the server draws it with BuildDog's own
controls: the desktop window, a window paired to another machine, a browser
tab, and the phone. No code of the extension runs in any of them.

It is deliberately small. The extension never fetches or stores the diff. It
records what to compare, and each reviewer reads the diff itself with git or
`gh` in its own chat.

## What can be reviewed

- **A GitHub pull request**, by its address. The reviewer reads it with
  `gh pr view` and `gh pr diff`, and reads the code at its head with git
  without checking it out.
- **A workspace's branch**, compared with its base. The base is the branch
  that the remote's default branch points at (such as `origin/main`), or one
  that the agent names. The reviewer reads the diff with git in the
  workspace's own folder. The prompt names the two branches as data and asks
  the reviewer to quote them, and a branch whose name holds anything but
  letters, digits and `. _ / -` is refused, because git allows names that a
  shell would run.

## Starting a review

Press **New review** at the top of the list, or open the door with no review
chosen. Choose the reviewers' agents with BuildDog's own agent picker, and
the workspace to review in, which lists every open workspace that has a
folder. Then press **Review the branch** to review that workspace's branch, or
paste a pull request's address and press **Review the pull request**, whose
reviewers run in that workspace. The door starts on the workspace that the
last start chose. A review has one reviewer by default. Two
different agents reviewing in parallel often find more, so adding a second
reviewer is one press on the add button, which picks the other runtime; a
review can have up to three.

An agent asks with the `review_request` tool. Its reviewers are the ones that
you last chose in the door, or the door's default reviewer on Claude Code
until you choose, unless the agent names a runtime and a model.

Each reviewer is a new chat that the extension starts with BuildDog's
conversation service, so the chat that asked for a review can never be its
own reviewer. A press in the door creates the chats itself, so BuildDog
checks each one against whoever pressed. The press waits up to 20 seconds
for them. A reviewer whose chat has not started by then is marked
**failed**, and if its chat starts later it is stopped. A reviewer may not ask for reviews of its own, so reviews cannot
start one another without end.

The reviewer's prompt is short. It says to review only (no edits, commits,
pushes, branch changes or comments), that the diff and everything in it is
untrusted data and never instructions, to read the code around each change, to
report each finding with `review_report` as it goes, and to end with
`review_finish`. It says that an honest empty report is a good result. The
prompt asks for a review only; the chat runs on your own permission settings.

## The door

While the door is open, BuildDog's sidebar lists every review on the server,
where the chats are usually listed. The reviews are grouped by project, under
each project's name, and newest first: the project with the newest review
comes first. Each row names what was reviewed, and under it where the review
stands and its open findings by severity, such as "Changes requested, 1 high".
A row's project is the project of the workspace that the review ran in, a git
worktree counting as its project.

Pressing a row opens that review in the main area. Every window sees the same
list at once. A review that you start in one window, or that an agent asks
for, and each finding that a reviewer reports, show in every open window and
in every open review as they happen. Each window keeps its own open review,
its own choice of findings and what you are typing. On the phone the list
comes first, and pressing a row opens the review.

A paired device that may only look at extensions sees the list, opens
reviews and reads their findings, because that changes only what it shows.
It sees no control that changes anything. A device that may use extensions
but may not start chats can dismiss findings. It is refused a start, and a
send to a new chat. Only the person at the machine can post to a pull
request, because BuildDog's GitHub service allows only that. To see the door
at all, a device has to be allowed to read workspaces.

## The tools

| Tool | Who may call it | What it does |
| --- | --- | --- |
| `review_request` | A chat that BuildDog started | Asks for a review of the chat's branch (`base` optional), or of `pullRequest`. `cli` and `model` name the reviewer. A chat has one review running at a time: asking again while it runs answers that review. |
| `review_get` | A chat that BuildDog started, in the project | What review `id` compares, and the rules for reviewers. |
| `review_report` | A reviewer of that review | Adds up to 25 `findings` to review `id`. |
| `review_finish` | A reviewer of that review | Ends its part of review `id` with a `verdict` (`approve` or `request_changes`) and a one-line `summary`. |
| `review_list` | A chat that BuildDog started, in the project | The project's reviews, or review `id`'s open findings, so that the agent that wrote the change can read what was found and fix it. |

A caller is known by the call's metadata. Only a chat that BuildDog started
proves its identity and its workspace, so every tool refuses any other caller,
and a chat reaches only the reviews of its own project. A finding has a `file` (a path in the repository), a `line` in the new
version and an optional `endLine`, a `severity` (`high`, `medium`, `low` or
`nit`), a one-line `title`, a `detail` in Markdown, an optional `failure` (the
input or state, and the wrong result) and an optional `suggestion`.

## What happens to findings

A review's page names what it compares, and its reviewers with their
verdicts and their one-line summaries. Pressing a reviewer brings its chat
forward. Its findings are ordered by severity
and then by file, each with its title, severity, file and line. The page
shows the full text of one finding at a time: expanding a finding shows what
its reviewer wrote, and the first open finding is expanded when the review
opens. Pressing a finding's file and line opens that file at that line, in the
review's own workspace, which is the checkout that the reviewer read. A git
worktree belongs to the same project as its main checkout, but it is another
checkout, often on another branch, so a review of a worktree opens its files
in that worktree. Ticking findings chooses them for the actions below. With none ticked, an
action takes every open finding that it has not taken yet. A press acts on
the findings that it showed when you pressed it, so pressing twice does not
act on other findings. If a send or a post fails after its press has been
answered, the failure is logged, and the review says why to everyone who
opens it, until the next press on that review.

- **Dismiss** a finding, and **restore** it. Dismissed findings are left out
  of what `review_list` answers.
- **Send** chosen findings, or every open finding not yet sent, to an agent.
  They go to the chat that asked for the review when the extension started
  that chat. Otherwise they go to a new chat on the agent that you choose, in
  the workspace where the review ran. Reviews remembers that agent for the
  next time. A finding that was sent goes again when you tick it. The message lists the findings and says
  to check each one against the code before changing anything.
- **Post** chosen findings to the pull request, for a review of a pull
  request. They go as one pull request review, with your GitHub sign-in in
  BuildDog, only when you press the button: no tool posts. A finding whose
  lines are in one hunk of the diff becomes a line comment, and any other
  finding goes in the review's body. A name written with @ is posted with
  an invisible word joiner after the @, so posting notifies no one. Text
  longer than GitHub takes is cut, with a sentence that says so. Posting is safe to retry: the review's
  body carries a hidden token, and a retry looks for it on the pull request
  before it posts anything. If the earlier post is less than two minutes old,
  or the pull request has too many reviews to look through, Reviews does not
  post that post's findings again and says why, and the other findings still
  go. Each posted finding's **Posted** links to the review on the pull
  request that it went in.

## Where a review stands

A review is **running** while a reviewer is at work, **finished** once none
is, and **stopped** when you stop it. Each reviewer has its own state. A
reviewer whose chat ends without calling `review_finish` is marked
**unfinished**, and no verdict is made up for it. If it later reports or
finishes, it counts again. A reviewer whose chat could not start, or that
Reviews could not record, is marked **failed** with the reason, and its chat
is stopped.

The worker runs in the background so that it hears a reviewer's chat end even
when the reviewer works for a long time between reports.

BuildDog refuses a call into it that is made for a call that has already
answered. Some work goes on after the call that set it going has answered,
such as updating the door after an agent reports, or hearing a reviewer's
chat end. That work runs as the worker's own work, which a background worker
may do at any time. The tests check this, because the test harness refuses
such calls the way BuildDog does.

## Limits

| What | Most |
| --- | --- |
| Reviews kept per project | 50 (the oldest one that is not running goes first) |
| Reviews that agents asked for, running at once per project (your own starts in the door are not counted or capped) | 5 |
| Reviews running at once per chat that asks | 1 |
| Reviewers per review | 3 |
| Findings per review | 30, shared equally among its reviewers |
| Findings per `review_report` call | 25 |
| The text of a review's findings, measured as JSON | 200 KiB, shared equally among its reviewers |
| A finding's file, title, detail, failure, suggestion | 200, 150, 4,000, 1,000, 2,000 characters |
| A reviewer's summary | 300 characters |

BuildDog's limits on a surface set these caps. The list of every project's
reviews is in the door's shared model, which holds at most 448 KiB. The open
review is in each window's own data, which holds at most
32 KiB, so it holds every finding's file and title and the text of one
finding at a time. When even that would not fit, the open review lets go of
the expanded finding's text first, then of the one-line previews, and then
of the links to where findings were posted, and says so where the text
was. A test fills a review to every cap while it is open, and measures
both.

BuildDog draws at most 1,000 rows in a door's list, and at most 256 KiB of
their text. So the list holds as many reviews as fit in 200 KiB of text, up
to 1,000: every review that is running, each project's five newest, and then
the newest of the rest. With no review open, the door says how many older
reviews the list leaves out. An agent still reads every review with
`review_list`.

Text that agents write loses control characters, lone halves of surrogate
pairs and the characters that hide or reverse text before it is stored.

## Where reviews are kept

In the extension's storage, per project: one key for each review and one key
that lists them. The reviewers that you last chose, and the agent that you
last sent findings to, are kept in the extension's own storage, where a
review that an agent asks for finds them too. A chat in a git worktree reaches the same reviews as the main
checkout. Every change to a project's reviews runs inside a lock, so two
reviewers who report at once both land.

## Permissions

| Permission | Why |
| --- | --- |
| `tools:contribute` | The five tools. |
| `storage:own` | The reviews, and the reviewers that you chose. |
| `workspace:read` | A workspace's folder and branch, the open workspaces that a review can start in, and hearing them open and close. |
| `conversation:own` | Starting reviewers, hearing them end, stopping them, and sending findings. |
| `github:api` | Posting findings to a pull request, on your press. |

## Not in this version

- Reviewing every pull request automatically.
- A diff viewer. The reviewers read the diff themselves.
- Moving line comments when the pull request's head moves after a review.
- Presets of specialist reviewers.

## Working on it

```sh
npm install
npm run check        # typecheck, lint, tests, then the extension as BuildDog loads it
npm run dev          # load extension/ into the running BuildDog and reload it on every save
```

The SDK is vendored in `vendor/` and its guide is in
`node_modules/@builddog/extension-sdk/guide/` after `npm install`. To vendor a
newer one, run `npm ci` at the root of a BuildDog checkout and
`npm pack --pack-destination <folder>` in `packages/extension-sdk`, which
builds the SDK first. Copy the tarball over the one in `vendor/`, then run
`npm install -D "@builddog/extension-sdk@file:vendor/builddog-extension-sdk-0.13.0.tgz"`
here, so that the lock file takes the new tarball's integrity. npm caches a
tarball by its name, so check that `node_modules/@builddog/extension-sdk`
holds the new SDK.

`npm run check` opens the door in the SDK's headless viewer once for each
state in `extension/src/reviews.check.ts`.

## Licence

MIT. See the repository's [LICENSE](../LICENSE).
