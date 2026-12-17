// The door's rows in BuildDog's sidebar: the boards, newest first, each with
// when it last changed and a menu with Rename and Delete, under a row that
// makes a new board.

import type { ExtensionDoorNav } from '@builddog/extension-sdk'

import type { CanvasBoardSummary } from '../shared/types'
import { shortTime, words } from './words'

/** The most rows that the sidebar takes. */
const NAV_MAX_ROWS = 1000

/** The menu actions on each row, as `nav.menu` names them. */
export type BoardAction = 'rename' | 'delete'

export function boardNav(boards: readonly CanvasBoardSummary[], selected: string | null, now: number): ExtensionDoorNav {
  return {
    items: boards.slice(0, NAV_MAX_ROWS).map((board) => ({
      id: board.id,
      label: board.name,
      detail: shortTime(board.modifiedAt, now),
      menu: [
        { id: 'rename', label: words.rename },
        { id: 'delete', label: words.delete, danger: true },
      ],
    })),
    selected,
    create: { label: words.newBoard },
  }
}
