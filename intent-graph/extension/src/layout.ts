// What the panel draws. The builders are used rather than JSX, because BuildDog
// strips a worker's types and does not compile JSX in it.

import {
  action,
  bind,
  Box,
  Button,
  Callout,
  CodeView,
  call,
  Collapsible,
  Drawer,
  each,
  EmptyState,
  Markdown,
  Row,
  Select,
  Skeleton,
  Stack,
  Text,
  Timeline,
} from '@builddog/extension-sdk/surfaces'

const equals = (path: string, value: string) => call('equals', { a: bind(path), b: bind(value) })

const chat = Stack({
  gap: 'md',
  visible: equals('id', '/view/chat'),
  children: [
    Skeleton({ label: 'Reading the chat', lines: 6, visible: bind('loading') }),
    Callout({
      tone: 'warning',
      title: bind('problem'),
      visible: bind('hasProblem'),
      children: [Button({ text: 'Try again', variant: 'outline', size: 'sm', onPress: action('chat.retry', { context: { chat: bind('id') } }) })],
    }),
    EmptyState({
      title: 'Nothing done yet',
      description: 'The steps show here as the agent takes them.',
      icon: 'branch',
      visible: bind('empty'),
    }),
    Row({
      justify: 'center',
      visible: bind('earlier'),
      children: [
        Button({
          text: 'Show earlier',
          variant: 'ghost',
          size: 'sm',
          disabled: bind('reading'),
          onPress: action('chat.earlier', { context: { chat: bind('id') } }),
        }),
      ],
    }),
    Timeline({
      label: 'What the agent did',
      items: bind('items'),
      selected: bind('/view/item'),
      follow: true,
      visible: bind('drawn'),
      onSelect: action('item.open', { context: { chat: bind('id') } }),
    }),
    Row({
      justify: 'center',
      visible: bind('later'),
      children: [
        Button({ text: 'Show the latest', variant: 'outline', size: 'sm', onPress: action('chat.latest', { context: { chat: bind('id') } }) }),
      ],
    }),
  ],
})

/** Both run where the person presses, so what they name is in the viewer's data. */
const itemActions = Row({
  gap: 'sm',
  children: [
    Button({
      text: 'Show in chat',
      variant: 'outline',
      size: 'sm',
      onPress: call('openChat', { id: bind('/view/chat'), workspaceId: bind('/view/workspace'), item: bind('/view/detail/item') }),
    }),
    Button({
      text: 'Quote',
      variant: 'outline',
      size: 'sm',
      visible: bind('/view/detail/hasQuote'),
      onPress: call('quoteInChat', { id: bind('/view/chat'), workspaceId: bind('/view/workspace'), text: bind('/view/detail/quote') }),
    }),
  ],
})

const code = (path: string, language: SurfaceNodeLanguage) =>
  CodeView({ code: bind(`/view/detail/io/${path}`), language, wrap: true, maxHeight: 'md' })
type SurfaceNodeLanguage = string | ReturnType<typeof bind>

const openedCall = Stack({
  gap: 'sm',
  children: [
    Text({ text: bind('/view/detail/io/note'), muted: true, visible: bind('/view/detail/io/hasNote') }),
    Stack({ visible: bind('/view/detail/io/hasInput'), children: [code('input', bind('/view/detail/io/inputLanguage'))] }),
    Stack({ visible: bind('/view/detail/io/hasOutput'), children: [code('output', 'text')] }),
    Text({ text: 'This was too long to show whole.', muted: true, size: 'sm', visible: bind('/view/detail/io/isCut') }),
  ],
})

const detail = Drawer({
  title: bind('/view/detail/title'),
  open: bind('/view/open'),
  placement: 'beside',
  onClose: action('item.close'),
  children: [
    Stack({
      gap: 'lg',
      children: [
        itemActions,
        Text({ text: bind('/view/detail/problem'), tone: 'danger', visible: bind('/view/detail/hasProblem') }),
        Markdown({ content: bind('/view/detail/words'), visible: bind('/view/detail/hasWords') }),
        Text({ text: 'The rest is in the chat.', muted: true, size: 'sm', visible: bind('/view/detail/wordsCut') }),
        Stack({
          gap: 'sm',
          visible: bind('/view/detail/hasCalls'),
          children: each(
            '/view/detail/calls',
            'id',
            Stack({
              gap: 'xs',
              children: [
                Collapsible({
                  title: bind('title'),
                  description: bind('line'),
                  open: bind('open'),
                  onChange: action('call.open', { context: { call: bind('id') } }),
                  // A closed row would hold the text too, and all the rows together would be too large to draw.
                  children: [Stack({ visible: bind('open'), children: [openedCall] })],
                }),
                Box({
                  paddingX: 'lg',
                  visible: bind('hasFiles'),
                  children: [Stack({ gap: 'xs', children: each('files', 'id', Text({ text: bind('text'), muted: true, size: 'sm' })) })],
                }),
              ],
            }),
          ),
        }),
        Text({ text: bind('/view/detail/more'), muted: true, size: 'sm', visible: bind('/view/detail/hasMore') }),
      ],
    }),
  ],
})

export const layout = Stack({
  gap: 'md',
  children: [
    EmptyState({
      title: 'This needs a newer BuildDog',
      description: 'Update BuildDog to see what an agent did and why.',
      icon: 'download',
      visible: bind('/old'),
    }),
    Skeleton({ label: 'Finding the chat', lines: 6, visible: bind('/finding') }),
    Callout({ tone: 'warning', title: bind('/problem'), visible: bind('/hasProblem') }),
    EmptyState({
      title: 'No chat here yet',
      description: 'Start one in this workspace, and its steps show here.',
      icon: 'chat',
      visible: bind('/none'),
    }),
    Select({
      label: 'Chat',
      labelHidden: true,
      options: bind('/options'),
      value: bind('/view/chat'),
      visible: bind('/many'),
      onChange: action('chat.choose'),
    }),
    Stack({ children: each('/chats', 'id', chat) }),
    detail,
  ],
})
