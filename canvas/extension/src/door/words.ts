// Every word that the door shows, in one place. The words on the sidebar's
// rows are the worker's too, so they are kept with the rows.

import { navWords } from '../shared/nav'

export const words = {
  ...navWords,
  cancel: 'Cancel',
  agent: 'Agent',
  anAgentIsDrawing: 'An agent is drawing on this board.',
  deleteQuestion: (name: string) => `Delete “${name}”? It cannot be brought back.`,
  didNotOpen: (message: string) => `The board did not open. ${message}`,
  listDidNotLoad: (message: string) => `The boards did not load. ${message}`,
}
