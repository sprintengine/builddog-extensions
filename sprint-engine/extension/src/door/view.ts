// The door's drawing: the bar along the top, the five lanes, the drawer with a
// task or the archive, and the two small dialogs. It draws the app's state
// (app.ts) again whenever that changes, and keeps what the person is typing:
// the fields are made once and only their values follow the state, and a
// field that has the focus is left alone.
//
// A card moves by drag and drop between and within lanes. It is drawn in its
// new place at once, and the worker's answer, or its refusal, comes back
// with the next read of the board. On a touch screen, where a card cannot be
// dragged, the drawer's lane picker moves it.

import { type DetailView, type DoorCard, type DoorLane, EVERY, type StartChoice } from '../contract'
import { LANE_TITLES, LANES, type Lane, LIMITS } from '../model'
import type { DoorApp, Drawer } from './app'
import { fillSelect, maker, onEnter } from './dom'
import { markdown } from './markdown'
import { EMPTY_LANE, fromLocalInput, localInput, shortSince, sinceWords, words } from './words'

const isLane = (value: string | undefined): value is Lane => (LANES as readonly string[]).includes(value ?? '')

export function createView(root: HTMLElement, app: DoorApp, now: () => number = Date.now) {
  const doc = root.ownerDocument
  const make = maker(doc)
  const { state } = app

  const agentName = (cli: string): string => state.agents.find((agent) => agent.id === cli)?.label ?? cli
  const modelName = (cli: string, model: string): string =>
    state.agents.find((agent) => agent.id === cli)?.models.find((each) => each.id === model)?.label ?? model
  const agentWords = (agent: { cli?: string; model?: string } | undefined): string =>
    agent?.cli ? (agent.model ? `${agentName(agent.cli)}, ${modelName(agent.cli, agent.model)}` : agentName(agent.cli)) : ''

  /** The agent runtimes as a picker lists them, with what is chosen now kept even when BuildDog does not list it. */
  const agentOptions = (chosen: string, none: string) => {
    const options = [{ value: '', label: none }, ...state.agents.map((agent) => ({ value: agent.id, label: agent.label }))]
    if (chosen && !options.some((option) => option.value === chosen)) options.push({ value: chosen, label: chosen })
    return options
  }
  const modelOptions = (cli: string, chosen: string) => {
    const models = state.agents.find((agent) => agent.id === cli)?.models ?? []
    const options = [{ value: '', label: words.defaultModel }, ...models.map((model) => ({ value: model.id, label: model.label }))]
    if (chosen && !options.some((option) => option.value === chosen)) options.push({ value: chosen, label: chosen })
    return options
  }

  /** Runs a press, with the control turned off until it is answered, so that a second press does not send it twice. */
  const pressing = async (control: HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, work: () => Promise<unknown>) => {
    if (control.disabled) return
    control.disabled = true
    try {
      await work()
    } finally {
      control.disabled = false
    }
  }

  // --- The bar along the top ----------------------------------------------------

  const addField = make('input', { class: 'se-input sb-add', attrs: { type: 'text', placeholder: words.addTask, 'aria-label': words.addTask, maxlength: String(LIMITS.title) } })
  const addProject = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.projectFor } })
  addProject.addEventListener('change', () => app.chooseAddProject(addProject.value))
  const addForm = make('div', { class: 'sb-add-form' }, addField, addProject)
  onEnter(addField, () => {
    void pressing(addField, async () => {
      if (await app.addTask(addField.value)) addField.value = ''
    }).then(() => addField.focus())
  })

  const noAgent = make('span', { class: 'se-muted', text: words.noBoardAgent })
  const boardCli = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.boardAgent } })
  const boardModel = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.boardAgent } })
  boardCli.addEventListener('change', () => void pressing(boardCli, () => app.setBoardAgent(boardCli.value, '')))
  boardModel.addEventListener('change', () => void pressing(boardModel, () => app.setBoardAgent(boardCli.value, boardModel.value)))
  const pickUp = make('input', { attrs: { type: 'checkbox', role: 'switch' } })
  const pickUpWords = make('span')
  pickUp.addEventListener('change', () => void pressing(pickUp, () => app.setPickUp(pickUp.checked)))
  const pickUpLabel = make('label', { class: 'sb-switch' }, pickUp, pickUpWords)
  const archiveButton = make('button', { class: 'se-button', text: words.archived, attrs: { type: 'button' } })
  archiveButton.addEventListener('click', () => void app.openArchive())

  const top = make('header', { class: 'sb-top' }, addForm, make('div', { class: 'sb-controls' }, noAgent, boardCli, boardModel, pickUpLabel, archiveButton))

  const drawTop = (): void => {
    const board = state.board
    const showingAll = (board?.filter ?? state.filter) === EVERY
    const projects = board?.filters.filter((row) => !row.feature && row.key !== EVERY) ?? []
    addProject.hidden = !showingAll
    fillSelect(make, addProject, projects.map((row) => ({ value: row.project, label: row.name })), state.addProject)
    const cannotAdd = showingAll && projects.length === 0
    addField.placeholder = cannotAdd ? words.noProjects : words.addTask
    addField.disabled = cannotAdd
    const settings = board?.settings
    const cli = settings?.cli ?? ''
    noAgent.hidden = !board || Boolean(cli)
    fillSelect(make, boardCli, agentOptions(cli, words.noAgent), cli)
    boardModel.hidden = !cli || modelOptions(cli, '').length < 2
    fillSelect(make, boardModel, modelOptions(cli, settings?.model ?? ''), settings?.model ?? '')
    pickUp.checked = settings?.pickUp ?? false
    pickUp.disabled = !cli
    pickUpWords.textContent = words.pickUp(settings?.maxAgents ?? 3)
  }

  // --- The lanes --------------------------------------------------------------------

  const lanes = make('main', { class: 'sb-lanes' })
  /** The card being dragged, while one is. The lanes are not drawn again meanwhile, so that the drag is not cut off. */
  let dragging: { id: string; from: Lane } | null = null
  let drawLater = false
  const marker = make('div', { class: 'sb-marker' })

  /** The mark of a card's pull request: a glyph, in the merged colour once it merged, with its number and state on hover. */
  const pullRequestMark = (pullRequest: { merged: boolean; label: string }): HTMLElement => {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('aria-hidden', 'true')
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM3.5 5v6M5 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM14 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM12.5 11V6.5a2 2 0 0 0-2-2H8m1.5-1.5L8 4.5 9.5 6')
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.3')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('stroke-linejoin', 'round')
    svg.append(path)
    const mark = make('span', { class: pullRequest.merged ? 'sb-pr sb-merged' : 'sb-pr', title: pullRequest.label, attrs: { role: 'img', 'aria-label': pullRequest.label } })
    mark.append(svg)
    return mark
  }

  const cardElement = (card: DoorCard, lane: Lane): HTMLElement => {
    const foot = make(
      'div',
      { class: 'sb-card-foot' },
      card.agent ? make('span', { class: card.working ? 'sb-agent sb-working' : 'sb-agent', text: agentWords(card.agent), ...(card.working ? { title: words.working } : {}) }) : null,
      card.pullRequest ? pullRequestMark(card.pullRequest) : null,
      card.text ? make('span', { class: 'sb-text', text: card.text }) : null,
      card.project ? make('span', { class: 'sb-project', text: card.project }) : null,
      card.mockup ? make('span', { class: 'sb-text', text: words.mockup }) : null,
      card.since !== undefined ? make('span', { class: 'sb-since', text: sinceWords(card.since, card.sinceFormat ?? 'duration', now()) }) : null,
    )
    const selected = state.drawer?.kind === 'task' && state.drawer.id === card.id
    const element = make(
      'article',
      { class: selected ? 'sb-card sb-selected' : 'sb-card', attrs: { draggable: 'true', tabindex: '0', role: 'button', 'data-id': card.id } },
      make('div', { class: 'sb-card-title', text: card.title }),
      card.line ? make('div', { class: 'sb-card-line', text: card.line }) : null,
      foot.childElementCount > 0 ? foot : null,
    )
    element.addEventListener('click', () => void app.openTask(card.id))
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        void app.openTask(card.id)
      }
    })
    element.addEventListener('dragstart', (event) => {
      dragging = { id: card.id, from: lane }
      event.dataTransfer?.setData('text/plain', card.id)
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
      element.classList.add('sb-dragging')
    })
    element.addEventListener('dragend', () => {
      element.classList.remove('sb-dragging')
      marker.remove()
      dragging = null
      if (drawLater) {
        drawLater = false
        draw()
      }
    })
    return element
  }

  /** The card that a drop at `y` lands before, among a lane's cards other than the one dragged; null for the end. */
  const cardAfter = (list: HTMLElement, y: number): HTMLElement | null => {
    for (const card of list.querySelectorAll<HTMLElement>('.sb-card')) {
      if (card.dataset.id === dragging?.id) continue
      const box = card.getBoundingClientRect()
      if (y < box.top + box.height / 2) return card
    }
    return null
  }

  const laneElement = (lane: DoorLane): HTMLElement => {
    const list = make('div', { class: 'sb-cards' })
    for (const card of lane.cards) list.append(cardElement(card, lane.id))
    if (lane.cards.length === 0) list.append(make('p', { class: 'sb-empty', text: EMPTY_LANE[lane.id] }))
    const hidden = lane.count - lane.cards.length
    if (hidden > 0) list.append(make('p', { class: 'sb-empty', text: `${hidden} more ${hidden === 1 ? 'task is' : 'tasks are'} not shown.` }))
    const section = make(
      'section',
      { class: 'sb-lane', attrs: { 'data-lane': lane.id, 'aria-label': LANE_TITLES[lane.id] } },
      make('h2', { class: 'sb-lane-title' }, make('span', { text: LANE_TITLES[lane.id] }), make('span', { class: 'sb-count', text: String(lane.count) })),
      list,
    )
    section.addEventListener('dragover', (event) => {
      if (!dragging) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      // Done keeps the newest first, so a card dropped there goes to its top.
      const before = lane.id === 'done' ? list.querySelector<HTMLElement>('.sb-card') : cardAfter(list, event.clientY)
      if (before) list.insertBefore(marker, before)
      else {
        const foot = list.querySelector('.sb-empty')
        if (foot) list.insertBefore(marker, foot)
        else list.append(marker)
      }
    })
    section.addEventListener('dragleave', (event) => {
      if (!section.contains(event.relatedTarget as Node | null)) marker.remove()
    })
    section.addEventListener('drop', (event) => {
      if (!dragging) return
      event.preventDefault()
      const { id, from } = dragging
      const next = marker.nextElementSibling as HTMLElement | null
      const before = next?.classList.contains('sb-card') ? next.dataset.id : undefined
      const cards = [...list.querySelectorAll<HTMLElement>('.sb-card')].filter((card) => card.dataset.id !== id)
      const after = before ? undefined : cards.at(-1)?.dataset.id
      const moved = list.ownerDocument.querySelector<HTMLElement>(`.sb-card[data-id="${CSS.escape(id)}"]`)
      if (moved) list.insertBefore(moved, marker)
      marker.remove()
      list.querySelector('.sb-empty:first-child')?.remove()
      void app.move(id, lane.id, before ? { before } : after ? { after } : {}, from)
    })
    return section
  }

  const drawLanes = (): void => {
    if (!state.board) {
      lanes.replaceChildren(make('p', { class: 'sb-note se-muted', text: state.failure || words.loading }))
      return
    }
    lanes.replaceChildren(...state.board.lanes.map(laneElement))
  }

  // --- The drawer -------------------------------------------------------------------

  const drawer = make('aside', { class: 'sb-drawer', hidden: true })
  /** The drawer that is drawn now, and the fields that belong to it. */
  let drawn: { of: Drawer; update: () => void } | null = null

  const taskPane = (open: Extract<Drawer, { kind: 'task' }>) => {
    const title = make('h2', { class: 'sb-drawer-title' })
    const close = make('button', { class: 'se-button sb-close', text: '×', title: words.close, attrs: { type: 'button', 'aria-label': words.close } })
    close.addEventListener('click', () => app.closeDrawer())
    const project = make('p', { class: 'se-muted sb-project-line' })

    const review = make('p', { class: 'sb-review' })
    const reply = make('textarea', { class: 'se-input', attrs: { rows: '3', placeholder: words.sendBackPlaceholder, 'aria-label': words.sendBack, maxlength: String(LIMITS.note) } })
    const doneButton = make('button', { class: 'se-button se-button--primary', text: words.done, attrs: { type: 'button' } })
    const sendButton = make('button', { class: 'se-button', text: words.sendBack, attrs: { type: 'button' } })
    doneButton.addEventListener('click', () => void pressing(doneButton, () => app.done(open.id)))
    sendButton.addEventListener('click', () =>
      void pressing(sendButton, async () => {
        if (await app.sendBack(open.id, reply.value)) reply.value = ''
      }),
    )
    const reviewBlock = make('div', { class: 'sb-stack' }, review, reply, make('div', { class: 'sb-row' }, doneButton, sendButton))
    const notice = make('p', { class: 'sb-notice' })

    const body = make('div', { class: 'sb-body' })
    const editTitle = make('input', { class: 'se-input', attrs: { type: 'text', 'aria-label': 'Title', maxlength: String(LIMITS.title) } })
    const editBody = make('textarea', { class: 'se-input sb-edit-body', attrs: { rows: '14', 'aria-label': 'Description' } })
    const saveButton = make('button', { class: 'se-button se-button--primary', text: words.save, attrs: { type: 'button' } })
    const cancelButton = make('button', { class: 'se-button', text: words.cancel, attrs: { type: 'button' } })
    saveButton.addEventListener('click', () => void pressing(saveButton, () => app.editSave(editTitle.value, editBody.value)))
    cancelButton.addEventListener('click', () => app.editCancel())
    const editBlock = make('div', { class: 'sb-stack' }, editTitle, editBody, make('div', { class: 'sb-row' }, saveButton, cancelButton))
    let editing = false

    const editButton = make('button', { class: 'se-button', text: words.edit, attrs: { type: 'button' } })
    const archiveTask = make('button', { class: 'se-button', text: words.archive, attrs: { type: 'button' } })
    const restoreButton = make('button', { class: 'se-button', text: words.restore, attrs: { type: 'button' } })
    const deleteButton = make('button', { class: 'se-button sb-danger', text: words.delete, attrs: { type: 'button' } })
    editButton.addEventListener('click', () => void pressing(editButton, () => app.editStart(open.id)))
    archiveTask.addEventListener('click', () => void pressing(archiveTask, () => app.archive(open.id, true)))
    restoreButton.addEventListener('click', () => void pressing(restoreButton, () => app.archive(open.id, false)))
    deleteButton.addEventListener('click', () => app.askDelete(open.id, open.detail?.title ?? open.id))
    const liveActions = make('div', { class: 'sb-row' }, editButton, archiveTask)
    const archivedActions = make('div', { class: 'sb-row' }, restoreButton, deleteButton)

    const lane = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.moveTo } })
    lane.addEventListener('change', () => {
      const to = lane.value
      const from = open.detail?.lane
      if (isLane(to) && to !== from) void pressing(lane, () => app.move(open.id, to, {}, from))
    })
    const start = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.startAt } })
    const startAt = make('input', { class: 'se-input', attrs: { type: 'datetime-local', 'aria-label': words.startAt } })
    start.addEventListener('change', () => void pressing(start, () => app.setStart(open.id, start.value as StartChoice)))
    startAt.addEventListener('change', () => {
      const at = fromLocalInput(startAt.value)
      if (at !== null) void pressing(startAt, () => app.setStart(open.id, 'at', at))
    })
    const startRow = make('div', { class: 'sb-row' }, start, startAt)

    const taskCli = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.taskAgent } })
    const taskModel = make('select', { class: 'se-input sb-select', attrs: { 'aria-label': words.taskAgent } })
    const boardAgent = make('button', { class: 'se-button', text: words.useBoardAgent, attrs: { type: 'button' } })
    taskCli.addEventListener('change', () => void pressing(taskCli, () => app.setTaskAgent(open.id, taskCli.value, '')))
    taskModel.addEventListener('change', () => void pressing(taskModel, () => app.setTaskAgent(open.id, taskCli.value, taskModel.value)))
    boardAgent.addEventListener('click', () => void pressing(boardAgent, () => app.setTaskAgent(open.id, '', '')))
    const agentRow = make('div', { class: 'sb-row' }, taskCli, taskModel, boardAgent)

    const links = make('ul', { class: 'sb-links' })
    const hiddenLinks = make('p', { class: 'se-muted' })
    const linkField = make('input', { class: 'se-input', attrs: { type: 'url', placeholder: words.addLink, 'aria-label': words.addLink, maxlength: String(LIMITS.url) } })
    const linkForm = make('div', { class: 'sb-link-form' }, linkField)
    onEnter(linkField, () => {
      void pressing(linkField, async () => {
        if (await app.link(open.id, linkField.value)) linkField.value = ''
      })
    })

    const noteField = make('textarea', { class: 'se-input', attrs: { rows: '2', placeholder: words.writeNote, 'aria-label': words.writeNote, maxlength: String(LIMITS.note) } })
    const noteButton = make('button', { class: 'se-button', text: words.addNote, attrs: { type: 'button' } })
    noteButton.addEventListener('click', () =>
      void pressing(noteButton, async () => {
        if (await app.note(open.id, noteField.value)) noteField.value = ''
      }),
    )
    const noteBlock = make('div', { class: 'sb-stack' }, noteField, make('div', { class: 'sb-row sb-end' }, noteButton))
    const notes = make('ol', { class: 'sb-notes' })
    const hiddenNotes = make('p', { class: 'se-muted' })

    const pane = make(
      'div',
      { class: 'sb-pane' },
      make('div', { class: 'sb-drawer-head' }, title, close),
      project,
      reviewBlock,
      notice,
      body,
      editBlock,
      liveActions,
      archivedActions,
      lane,
      startRow,
      agentRow,
      make('div', { class: 'sb-stack' }, links, hiddenLinks, linkForm),
      noteBlock,
      make('div', { class: 'sb-stack' }, notes, hiddenNotes),
    )

    const linkRow = (link: DetailView['links'][number]): HTMLElement => {
      const mark = link.agent ? agentWords(link.agent) : link.label
      const chat = link.chat
      const href = link.href
      // A chat comes forward in the window, and a web address opens in the browser. Any other address is only words.
      const text =
        chat || href
          ? make('button', { class: 'sb-link', text: link.text, attrs: { type: 'button' }, ...(href ? { title: href } : {}) })
          : make('span', { text: link.text })
      if (chat) text.addEventListener('click', () => void app.openChat(chat))
      else if (href) text.addEventListener('click', () => void app.openLink(href))
      return make('li', { class: `sb-link-row sb-${link.icon}` }, make('span', { class: 'se-muted sb-mark', text: mark }), text)
    }

    const update = (): void => {
      const detail = open.detail
      for (const element of [reviewBlock, notice, body, editBlock, liveActions, archivedActions, lane, startRow, agentRow, noteBlock]) element.hidden = true
      if (!detail) {
        title.textContent = words.loading
        project.textContent = ''
        links.replaceChildren()
        notes.replaceChildren()
        return
      }
      title.textContent = detail.title
      project.textContent = detail.project
      const nowEditing = open.edit !== null
      if (nowEditing && !editing && open.edit) {
        editTitle.value = open.edit.title
        editBody.value = open.edit.body
      }
      editing = nowEditing
      reviewBlock.hidden = !detail.inReview || editing
      review.hidden = !detail.hasReview
      review.textContent = detail.review
      notice.hidden = !open.notice
      notice.textContent = open.notice
      body.hidden = editing || !detail.hasBody
      if (!editing) {
        body.replaceChildren(
          markdown(make, detail.body),
          ...(detail.bodyCut ? [make('p', { class: 'se-muted', text: words.bodyCut })] : []),
        )
      }
      editBlock.hidden = !editing
      liveActions.hidden = !detail.live || editing
      archivedActions.hidden = !detail.archived
      lane.hidden = !detail.live
      fillSelect(make, lane, LANES.map((each) => ({ value: each, label: LANE_TITLES[each] })), detail.lane)
      startRow.hidden = !detail.showStart
      fillSelect(make, start, detail.startOptions, detail.start)
      startAt.hidden = detail.start !== 'at'
      startAt.min = localInput(detail.startMin)
      if (doc.activeElement !== startAt) startAt.value = detail.startAt !== undefined ? localInput(detail.startAt) : ''
      agentRow.hidden = !detail.live
      const cli = detail.agent.cli ?? ''
      fillSelect(make, taskCli, agentOptions(cli, words.noAgent), cli)
      taskModel.hidden = !cli || modelOptions(cli, '').length < 2
      fillSelect(make, taskModel, modelOptions(cli, detail.agent.model ?? ''), detail.agent.model ?? '')
      boardAgent.hidden = !detail.hasOwnAgent
      links.replaceChildren(...detail.links.map(linkRow))
      hiddenLinks.hidden = !detail.hiddenLinks
      hiddenLinks.textContent = detail.hiddenLinks
      linkForm.hidden = !detail.live
      noteBlock.hidden = false
      notes.replaceChildren(
        ...detail.notes.map((note) =>
          make(
            'li',
            { class: 'sb-note-row' },
            make('div', { class: 'sb-note-who' }, make('strong', { text: note.agent ? agentName(note.agent) : note.who }), make('span', { class: 'se-muted', text: shortSince(note.at, now()) })),
            make('div', { class: 'sb-note-text', text: note.text }),
          ),
        ),
      )
      hiddenNotes.hidden = !detail.hiddenNotes
      hiddenNotes.textContent = detail.hiddenNotes
    }
    return { pane, update }
  }

  const archivePane = (open: Extract<Drawer, { kind: 'archive' }>) => {
    const close = make('button', { class: 'se-button sb-close', text: '×', title: words.close, attrs: { type: 'button', 'aria-label': words.close } })
    close.addEventListener('click', () => app.closeDrawer())
    const list = make('ul', { class: 'sb-archive' })
    const more = make('p', { class: 'se-muted' })
    const pane = make('div', { class: 'sb-pane' }, make('div', { class: 'sb-drawer-head' }, make('h2', { class: 'sb-drawer-title', text: words.archived }), close), list, more)
    const update = (): void => {
      list.replaceChildren(
        ...open.rows.map((row) => {
          const button = make('button', { class: 'sb-archive-row', attrs: { type: 'button' } }, make('span', { text: row.title }), make('span', { class: 'se-muted', text: row.project }))
          button.addEventListener('click', () => void app.openTask(row.id))
          return make('li', {}, button)
        }),
      )
      more.textContent = open.more
      more.hidden = !open.more
    }
    return { pane, update }
  }

  const drawDrawer = (): void => {
    const open = state.drawer
    drawer.hidden = open === null
    if (!open) {
      drawn = null
      drawer.replaceChildren()
      return
    }
    if (drawn?.of !== open) {
      const made = open.kind === 'task' ? taskPane(open) : archivePane(open)
      drawer.replaceChildren(made.pane)
      drawn = { of: open, update: made.update }
    }
    drawn.update()
  }

  // --- The dialogs ------------------------------------------------------------------

  const scrim = make('div', { class: 'sb-scrim', hidden: true })
  scrim.addEventListener('click', (event) => {
    if (event.target === scrim) app.closeDialog()
  })
  let dialogOf: unknown = null

  const drawDialog = (): void => {
    const dialog = state.dialog
    scrim.hidden = dialog === null
    if (dialog === dialogOf) return
    dialogOf = dialog
    if (!dialog) {
      scrim.replaceChildren()
      return
    }
    const cancel = make('button', { class: 'se-button', text: dialog.kind === 'delete' ? words.keep : words.cancel, attrs: { type: 'button' } })
    cancel.addEventListener('click', () => app.closeDialog())
    if (dialog.kind === 'delete') {
      const confirm = make('button', { class: 'se-button sb-danger-solid', text: words.deleteConfirm, attrs: { type: 'button' } })
      confirm.addEventListener('click', () => void pressing(confirm, () => app.confirmDelete()))
      scrim.replaceChildren(
        make('div', { class: 'sb-dialog', attrs: { role: 'dialog', 'aria-modal': 'true' } }, make('h2', { text: words.deleteTitle }), make('p', { text: words.deleteWords(dialog.title) }), make('div', { class: 'sb-row sb-end' }, cancel, confirm)),
      )
      confirm.focus()
      return
    }
    const name = make('input', { class: 'se-input', attrs: { type: 'text', placeholder: words.featureName, 'aria-label': words.featureName, maxlength: String(LIMITS.featureName) } })
    const add = make('button', { class: 'se-button se-button--primary', text: words.addFeature, attrs: { type: 'button' } })
    const form = make('div', { class: 'sb-dialog', attrs: { role: 'dialog', 'aria-modal': 'true' } }, make('h2', { text: words.newFeature }), name, make('div', { class: 'sb-row sb-end' }, cancel, add))
    const addFeature = () => void pressing(add, () => app.addFeature(name.value))
    add.addEventListener('click', addFeature)
    onEnter(name, addFeature)
    scrim.replaceChildren(form)
    name.focus()
  }

  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    if (state.dialog) app.closeDialog()
    else if (state.drawer) app.closeDrawer()
  }
  doc.addEventListener('keydown', onKey)

  const frame = make('div', { class: 'sb' }, top, make('div', { class: 'sb-middle' }, lanes, drawer), scrim)
  root.append(frame)

  function draw(): void {
    drawTop()
    if (dragging) drawLater = true
    else drawLanes()
    drawDrawer()
    drawDialog()
  }

  draw()
  const unsubscribe = app.subscribe(draw)
  return {
    /** Whether the board has been drawn with its tasks, as opposed to its loading note. */
    drawn: () => state.board !== null,
    dispose(): void {
      unsubscribe()
      doc.removeEventListener('keydown', onKey)
      frame.remove()
    },
  }
}
