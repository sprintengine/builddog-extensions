// The words that the canvas code says to agents and to the person, carried
// over from the app's copy file with the canvas code itself. The sections keep
// the app's names, so that the ported code reads them where it always did.

export const copy = {
  shared: { canvas: {
      // src/shared/canvas/lint.ts
      lint: {
        idAppearsTimesEveryMerge: (id: unknown, count: unknown) =>
          `Id ${id} appears ${count} times. Every merge and every binding resolves it to one element, so the others are unreachable.`,
        textNamesContainerWhichIs: (id: unknown, containerId: unknown) =>
          `Text ${id} names container ${containerId}, which is not on the board. The label floats free.`,
        bindsToButDoesNot: (id: unknown, targetId: unknown) =>
          `${id} binds to ${targetId}, but ${targetId} does not list it in boundElements. Dragging ${targetId} will leave the arrow behind.`,
        labelNamesContainerButDoes: (id: unknown, containerId: unknown) =>
          `Label ${id} names container ${containerId}, but ${containerId} does not list it. The label will not move with the shape.`,
        listsLabelButThatText: (id: unknown, boundId: unknown) =>
          `${id} lists label ${boundId}, but that text names a different container.`,
        listsInBoundElementsButIs: (id: unknown, boundId: unknown) =>
          `${id} lists ${boundId} in boundElements, but ${boundId} is not bound to it at either end.`,
        theLabelOnNeedsAbout: (containerId: unknown, estimatedWidth: unknown, width: unknown) =>
          `The label on ${containerId} needs about ${estimatedWidth}px but the shape is ${width}px wide. Widen the shape or shorten the label.`,
        theLabelOnNeedsAbout2: (containerId: unknown, estimatedHeight: unknown, height: unknown) =>
          `The label on ${containerId} needs about ${estimatedHeight}px of height but the shape is ${height}px tall.`,
        andOverlapMoveOneAside: (id: unknown, otherId: unknown) =>
          `${id} and ${otherId} overlap. Move one aside or make the containment deliberate by putting one fully inside the other.`,
        andArePxApartBelow: (id: unknown, otherId: unknown, gap: unknown, crampedGap: unknown) =>
          `${id} and ${otherId} are ${gap}px apart; below ${crampedGap}px they read as one shape.`,
        arrowIsPxLongBelow: (id: unknown, length: unknown, shortArrow: unknown) =>
          `Arrow ${id} is ${length}px long; below ${shortArrow}px its head and tail are hard to tell apart. Move the shapes further apart.`,
        theOfArrowSitsInside: (end: 'start' | 'end', id: unknown, shapeId: unknown) =>
          `The ${end} of arrow ${id} sits inside ${shapeId} without being bound to it. Bind it, or stop the arrow at the edge.`,
        arrowsAndBothLandOn: (id: unknown, otherId: unknown, targetId: unknown) =>
          `Arrows ${id} and ${otherId} both land on ${targetId} at the same point from the same side. Spread their focus so the fan reads.`,
        isBoundAtItsTo: (type: unknown, id: unknown, which: 'startBinding' | 'endBinding', target: unknown) =>
          `${type} ${id} is bound at its ${which === 'startBinding' ? 'start' : 'end'} to ${target}, which is not on the board. The end will not follow anything.`,
        thisBoardIsLargeEnough:
          'This board is large enough that the overlap, arrow-tip and fan-in checks stopped early. Lint a region of it by drawing the section on its own board, or reduce the number of elements.',
      },
      // src/shared/canvas/commit-checks.ts
      commitChecks: {
        thisCallCarriedNoBoard: 'This call carried no board.',
        thisCallNamedNoWorkspace: 'This call named no workspace.',
        aBoardPathMustBe: 'A board path must be a string.',
        thatIsNotABoard: 'That is not a board store.',
        aCommitMustCarryAn: 'A commit must carry an array of elements.',
        aBoardMayHoldAt: (max: unknown, count: unknown) =>
          `A board may hold at most ${max} elements; this one has ${count}.`,
        everyElementMustBeAn: 'Every element must be an object.',
        everyElementMustCarryAn: 'Every element must carry an id.',
        everyElementMustCarryA: 'Every element must carry a type.',
        elementHasNoVersionTo: (id: unknown) => `Element ${id} has no version to merge on.`,
        elementHasNoVersionNonceTo: (id: unknown) => `Element ${id} has no versionNonce to merge on.`,
        thisSceneCouldNotBe: 'This scene could not be serialized.',
        theDrawingItselfIsOver: (size: unknown, max: unknown) =>
          `The drawing itself is ${size}, over the ${max} a board may hold. Split it across two boards.`,
        theEmbeddedFileCouldNot: (id: unknown) => `The embedded file ${id} could not be serialized.`,
        theEmbeddedFileIsOver: (id: unknown, size: unknown, max: unknown) =>
          `The embedded file ${id} is ${size}, over the ${max} one image may be. Remove it, or bring in a smaller copy.`,
        theImagesOnThisBoard: (total: unknown, max: unknown) =>
          `The images on this board come to ${total}, over the ${max} a board may hold. Remove some of them.`,
        thisBoardComesToWith: (total: unknown, max: unknown) =>
          `This board comes to ${total} with its images, over the ${max} one board may hold. Split it, or remove an embedded image.`,
      },
      // src/shared/canvas/describe.ts
      describe: {
        elements: 'Elements',
        connections: 'Connections',
        groups: 'Groups',
        frames: 'Frames',
        boardElementS: (count: number, breakdown: string) =>
          `Board: ${count} element(s)${breakdown ? ` (${breakdown})` : ''}.`,
        boundsX: (x: unknown, y: unknown, width: unknown, height: unknown) => `Bounds: (${x},${y}) ${width}x${height}.`,
        boundsEmptyBoard: 'Bounds: empty board.',
        labelledOf: (labelled: unknown, visibleCount: unknown) => `Labelled: ${labelled} of ${visibleCount}.`,
        truncatedAt: (maxChars: number, elements: number, lines: number) =>
          `... truncated at ${maxChars} characters: ${elements} more element(s) and ${lines} more line(s) omitted. Narrow the read with canvas_find.`,
      },
      // src/shared/canvas/diff.ts
      diff: {
        addedIdAt: (type: unknown, name: unknown, x: unknown, y: unknown) => `Added ${type} ${name} at (${x},${y})`,
        andMoreChangeSRe: (count: unknown) => `... and ${count} more change(s). Re-read the board.`,
        removed: (name: string) => `Removed ${name}`,
        movedAndResized: (name: string, at: string, size: string) => `Moved ${name} to ${at} and resized to ${size}`,
        moved: (name: string, at: string) => `Moved ${name} to ${at}`,
        resized: (name: string, size: string) => `Resized ${name} to ${size}`,
        relabelled: (subject: string, label: string | null | undefined) =>
          `Relabelled ${subject} -> ${label ? `"${label}"` : '(no label)'}`,
      },
      // src/shared/canvas/paths.ts
      paths: {
        aBoardIdIsCanvas: (input: unknown) => `A board id is canvas://ws_…/<board>, from canvas_list: ${input}`,
        aBoardPathMustBe: 'A board path must be a string.',
        aBoardPathMustNot: 'A board path must not be empty.',
        aBoardPathMustNot2: 'A board path must not contain a NUL byte.',
        aBoardPathMustBe2: (input: unknown) => `A board path must be project-relative, not a drive path: ${input}`,
        aBoardPathMustBe3: (input: unknown) => `A board path must be project-relative, not absolute: ${input}`,
        aBoardPathMustNot3: (input: unknown) => `A board path must not climb out of the project: ${input}`,
        aBoardPathMustNot4: (segment: unknown, input: unknown) =>
          `A board path must not lead through ${segment}: ${input}`,
        aBoardPathMustName: 'A board path must name a file.',
        aBoardMustBeA: (extension: unknown, input: unknown) => `A board must be a ${extension} file: ${input}`,
      },
      // src/shared/canvas/scene-file.ts
      sceneFile: {
        theBoardFileIsNot: (message: unknown) => `The board file is not valid JSON: ${message}`,
        theBoardFileMustContain: 'The board file must contain a JSON object.',
        theBoardFileDeclaresType: (declaredType: unknown) =>
          `The board file declares type ${declaredType}, not a scene.`,
      },
      // src/shared/canvas/skeleton.ts
      skeleton: {
        mustBeAnObject: (label: unknown) => `${label} must be an object.`,
        hasAnUnknownFieldKnown: (label: unknown, key: unknown, join: unknown) =>
          `${label} has an unknown field "${key}". Known fields: ${join}.`,
        mustNotSetItIs: (label: unknown, key: unknown) =>
          `${label} must not set "${key}" — it is fixed for the element's life.`,
        isRequiredAndMustBe: (label: unknown, axis: unknown) =>
          `${label}.${axis} is required and must be a finite number.`,
        mustBeAString: (where: unknown) => `${where} must be a string.`,
        mustBeAStringOr: (where: unknown) => `${where} must be a string or null.`,
        mustBeTrueOrFalse: (where: unknown) => `${where} must be true or false.`,
        mustBeAFiniteNumber: (where: unknown) => `${where} must be a finite number.`,
        mustBeOneOf: (where: unknown, join: unknown) => `${where} must be one of ${join}.`,
        mustBeAnArrayOf: (where: unknown) => `${where} must be an array of ids.`,
        mustContainIdsOnly: (where: unknown) => `${where} must contain ids only.`,
        mustBeAnArrayOf2: (where: unknown) => `${where} must be an array of [x, y] pairs.`,
        mustBeAPairOf: (where: unknown, i: unknown) => `${where}[${i}] must be a pair of finite numbers.`,
        anEditMustBeAn: 'An edit must be an object.',
        anEditHasAnUnknown: (key: unknown) =>
          `An edit has an unknown field "${key}". Known fields: delete, update, create.`,
        editDeleteMustBeAn: 'edit.delete must be an array of ids.',
        deleteMustBeAnId: (i: unknown) => `delete[${i}] must be an id string.`,
        deleteNamesWhichIsNot: (i: unknown, id: unknown) => `delete[${i}] names ${id}, which is not on this board.`,
        editUpdateMustBeAn: 'edit.update must be an array of { id, set } entries.',
        mustBeAnObjectWith: (label: unknown) => `${label} must be an object with id and set.`,
        hasAnUnknownFieldKnown2: (label: unknown, key: unknown) =>
          `${label} has an unknown field "${key}". Known fields: id, set.`,
        idMustBeAnId: (label: unknown) => `${label}.id must be an id string.`,
        idNamesWhichIsNot: (label: unknown, id: unknown) => `${label}.id names ${id}, which is not on this board.`,
        setIsRequired: (label: unknown) => `${label}.set is required.`,
        editCreateMustBeAn: 'edit.create must be an array of elements.',
        tempIdIsUsedTwiceIn: (label: unknown, tempId: unknown) =>
          `${label}.tempId "${tempId}" is used twice in this edit.`,
        namesWhichIsNeitherOn: (label: unknown, field: unknown, value: unknown) =>
          `${label}.${field} names ${value}, which is neither on this board nor a tempId in this edit.`,
        childrenNamesWhichIsNeither: (label: unknown, i: unknown, child: unknown) =>
          `${label}.children[${i}] names ${child}, which is neither on this board nor a tempId in this edit.`,
        typeIsRequiredOneOf: (label: unknown, types: string) => `${label}.type is required, one of ${types}.`,
        anEditMayCreateAt: (max: number, count: number) =>
          `An edit may create at most ${max} elements; this one creates ${count}. Build the board section by section.`,
      },
    } },
  canvasWorker: {
    // src/renderer/src/canvasWorker/applyEdit.ts
    applyEdit: {
      cannotBeDeleted: (id: unknown) => `${id} is not on this board, so it cannot be deleted.`,
      cannotBeUpdated: (id: unknown) => `${id} is not on this board, so it cannot be updated.`,
      theLabelOnDidNotFit: (id: string, width: number, height: number, askedWidth: number, askedHeight: number) =>
        `The label on ${id} did not fit, so the shape grew to ${width}x${height} from ${askedWidth}x${askedHeight}. Shorten the text or ask for a bigger shape.`,
      wasAlreadyDeletedTheTombstone: (id: unknown) => `${id} was already deleted; the tombstone was left as it was.`,
      isDeletedTheUpdateTo: (id: unknown) => `${id} is deleted; the update to it was skipped.`,
      isAWhichThisFormat: (id: unknown, type: unknown) =>
        `${id} is a ${type}, which this format cannot re-describe; its geometry was left alone.`,
      aCreatedElementWasGiven: (id: unknown) =>
        `A created element was given an id already on the board (${id}); it was skipped.`,
      namesAsAChildWhich: (frame: unknown, child: unknown) =>
        `${frame} names ${child} as a child, which is not on this board; it was left out of the frame.`,
      theOfNamedWhichIs: (which: unknown, owner: unknown, ref: unknown) =>
        `The ${which} of ${owner} named ${ref}, which is not on this board; that end was left unfastened.`,
      theOfNamedWhichIs2: (which: unknown, owner: unknown, ref: unknown, type: unknown) =>
        `The ${which} of ${owner} named ${ref}, which is a ${type}; only a shape can hold an arrow.`,
      theEditorDidNotProduce: (id: unknown) =>
        `The editor did not produce an element for ${id}; it was left unchanged.`,
      wasBoundToWhichIs: (id: unknown, targetId: unknown) =>
        `${id} was bound to ${targetId}, which is not on the board; that end was unfastened.`,
    },
    // src/renderer/src/canvasWorker/handleRequest.ts
    handleRequest: {
      noneOfThoseElementsAre: 'None of those elements are on this board.',
    },
    // src/renderer/src/canvasWorker/layout.ts
    layout: {
      isNotOnThisBoard: (id: unknown) => `${id} is not on this board.`,
      aLayoutOperationNeedsAt: 'A layout operation needs at least one element to work on.',
      thoseElementsAreNotIn: 'Those elements are not in a group together.',
    },
    // src/renderer/src/canvasWorker/libraryBridge.ts
    libraryBridge: {
      aSceneMustBeAn: 'A scene must be an object or an array of elements.',
      aSceneMustCarryAn: 'A scene must carry an `elements` array.',
      thatSceneCouldNotBe: (reason: unknown) => `That scene could not be read: ${reason}`,
      thereIsNothingOnThis: 'There is nothing on this board to render.',
      theDiagramImporterCouldNot: (reason: unknown) => `The diagram importer could not be loaded: ${reason}`,
      thatDiagramDefinitionCouldNot: (reason: unknown) => `That diagram definition could not be parsed: ${reason}`,
    },
  },
  main: {
    canvas: { canvasService: {
        thePersonEditedTheSame: 'The person edited the same elements while this ran. Read the board again and retry.',
        createdUpdatedDeleted: (created: unknown, updated: unknown, deleted: unknown) =>
          `created ${created}, updated ${updated}, deleted ${deleted}`,
        overElementS: (op: unknown, count: unknown) => `${op} over ${count} element(s)`,
        importOfElementS: (mode: unknown, importedCount: unknown) => `${mode} import of ${importedCount} element(s)`,
        thisCallNamedNoWorkspace: 'This call named no workspace.',
        workspaceIsNotOpenOr: (workspaceId: unknown) =>
          `Workspace ${workspaceId} is not open, or has no project folder to keep boards in.`,
        boardsInsideAFolderOn:
          "Boards inside a folder on an SSH machine are not available yet. Name the board without a folder to keep it in this computer's board store.",
        workspaceHasNoBoardStore: (workspaceId: unknown, path: unknown) =>
          `Workspace ${workspaceId} has no board store to keep ${path} in.`,
        aBoardMustLiveInside: (path: unknown) => `A board must live inside the board store: ${path}`,
        aBoardMustLiveInside2: (path: unknown) => `A board must live inside the project: ${path}`,
        thatIsNotABoard: 'That is not a board store.',
        thisBuildDogCannotReachThe: 'This BuildDog cannot reach the boards of another project.',
        thereIsNoBoardStore: (store: unknown) => `There is no board store ${store} on this machine.`,
        theProjectOfIsNot: (store: unknown, path: unknown) =>
          `The project of ${store} is not known on this machine, so ${path} cannot be found.`,
        aBoardMustLiveInside3: (path: unknown) => `A board must live inside the folder of its id: ${path}`,
        theBoardFileCouldNot: 'The board file could not be read',
        thereIsNoBoardAt: (path: unknown) => `There is no board at ${path}.`,
        theCanvasServiceIsShutting: 'The canvas service is shutting down.',
        thereIsNoBoardA: (foreignStore: unknown) =>
          `There is no board ${foreignStore}. A board named by its id is never created.`,
        theFolderForCouldNot: (path: unknown) => `The folder for ${path} could not be created`,
        changedOnDiskWhileIt: (path: unknown) => `${path} changed on disk while it was being written.`,
        theBoardCouldNotBe: (path: unknown) => `The board ${path} could not be written`,
        hasBeenChangedOnDisk: (path: unknown) =>
          `${path} has been changed on disk into something this app cannot read, so nothing was written and that file is untouched. Fix or revert it and try again.`,
        theBoardCouldNotBe2: (path: unknown) =>
          `The board ${path} could not be written: it kept changing on disk. Read it again and retry.`,
        inProgress: 'in progress',
        textWasMeasuredWithA: (join: unknown) =>
          `Text was measured with a fallback font: the board's own ${join} did not load, so label sizes may be a little off. Restart the app if the text looks wrong.`,
        workspaceIsNotOpenOr2: (id: unknown) =>
          `Workspace ${id} is not open, or has no project folder to keep boards in.`,
        thisBuildDogCannotListThe: 'This BuildDog cannot list the boards of other projects.',
        thereIsNoBoardAt2: (path: unknown) =>
          `There is no board at ${path} inside its folder. A link that leads out of the folder is not followed for another device.`,
        couldNotBeChecked: (path: unknown) => `${path} could not be checked`,
        aLayoutNeedsAnOp: 'A layout needs an op and the elements to apply it to.',
        theseElementsAreNotOn: (join: unknown) => `These elements are not on this board: ${join}`,
        anImportTakesEitherA: 'An import takes either a mermaid definition or a scene, not both and not neither.',
        noneOfThoseElementsAre: 'None of those elements are on this board; there is nothing to capture.',
        theBoardIsEmptyThere: 'The board is empty; there is nothing to capture.',
        thisBoardDoesNotFit:
          'This board does not fit in one image at a readable size. Capture a frame or a selection instead.',
        theseAreTheMostRecent: (scanned: number) => `These are the most recent of more than ${scanned} boards.`,
        elementSOnTheBoard: (count: number) => `${count} element(s) on the board`,
      } },
    automation: { canvasTools: {
        xElementS: (name: unknown, width: unknown, height: unknown, mimeType: unknown, captured: unknown) =>
          `${name}: ${width}x${height} ${mimeType}, ${captured} element(s).`,
        lintScore: (score: number, truncated: boolean | undefined, total: number) =>
          `Lint: ${score}/100, ${truncated ? 'at least ' : ''}${total} issue(s).`,
        andMoreIssues: (truncated: boolean | undefined, omitted: number) =>
          `- ... and ${truncated ? 'at least ' : ''}${omitted} more issue(s).`,
        recentActionBy: (
          action: unknown,
          human: boolean,
          agentName: string | null | undefined,
          summary: unknown,
          status: unknown,
        ) => `- ${action} by ${human ? 'the person' : (agentName ?? 'an agent')}: ${summary} (${status})`,
        aDeletedProject: 'a deleted project',
        thisConnectionIsBoundTo: 'This connection is bound to its own workspace; drop `workspaceId`.',
        thisConnectionIsNotBound: 'This connection is not bound to a workspace; pass `workspaceId`.',
        workspaceIsNotKnownTo: (workspaceId: unknown) => `Workspace "${workspaceId}" is not known to the running app.`,
        thisProjectHasNoBoard: (name: unknown, shown: unknown, hidden: number) =>
          `This project has no board "${name}". Nothing was created, because another project has one: ${shown}${hidden > 0 ? ` and ${hidden} more` : ''}. To work on that board, name it by its id. To start a new board here, use another name.`,
        thereIsNoBoardAt: (path: unknown) =>
          `There is no board at ${path} yet. canvas_open creates it and shows it to the person, or canvas_edit creates it with your first shapes.`,
        scopeMustBeWorkspaceOr: '`scope` must be "workspace" or "machine".',
        noWindowIsShowingThis:
          'No window is showing this workspace, so the tab could not be revealed. The board is on disk and every other canvas tool works on it.',
        thisBoardIsTooLarge:
          'This board is too large to return in full. Read it in pieces with canvas_find, narrowed by a `bbox` region or by `type`.',
        changedSinceYouLastLooked: 'Changed since you last looked:',
        recentActions: 'Recent actions',
        bboxMustBeAnObject: '`bbox` must be an object with finite x, y, width and height.',
        giveAtLeastOneOf:
          'Give at least one of `query`, `type`, `bbox` or `ids` — this tool does not list a whole board. canvas_describe does that.',
        furtherMatchEsDidNot: (omitted: unknown) =>
          `${omitted} further match(es) did not fit in one answer. Narrow the search with a \`bbox\` region, a \`type\`, or a more specific \`query\`.`,
        furtherMatchEsWereNot: (omitted: unknown) =>
          `${omitted} further match(es) were not returned. Narrow the search with a bbox or a type.`,
        anEditMustNameAt: 'An edit must name at least one of `delete`, `update` or `create`.',
        opMustBeOneOf: (ops: unknown) => `\`op\` must be one of ${ops}.`,
        elementIdsMustBeAnArray: '`elementIds` must be an array of element ids.',
        giveExactlyOneOfMermaid: 'Give exactly one of `mermaid` or `scene`.',
        theCanvasExtensionIsDisabled:
          'The Canvas extension is disabled. Enable it in Settings → Extensions to use canvas tools.',
        theseAreTheMostRecently: (shown: number, total: number) =>
          `These are the ${shown} most recently changed of ${total} boards on this machine.`,
        theseAreTheMostRecently2: (shown: number) =>
          `These are the ${shown} most recently changed boards in this workspace; there may be more. Name a board directly with \`board\` if you do not see it.`,
      } },
  },
}
