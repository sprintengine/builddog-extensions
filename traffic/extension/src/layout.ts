// What the door draws. "All machines" joins every machine's card, and the apps
// that were picked on each. A machine's own row shows its apps.
//
// The layout has to be the same on every machine, or the client leaves one
// out. So nothing about this machine is in it.

import {
  action,
  bind,
  Box,
  call,
  Card,
  Chart,
  each,
  Grid,
  Heading,
  Icon,
  IconButton,
  List,
  ListItem,
  Row,
  Stack,
  Table,
  Text,
  Tree,
} from '@builddog/extension-sdk/surfaces'

/** The sidebar's rows: every machine together, and this machine's apps. */
export const ALL = '*'
export const APPS = 'apps'

const onPage = (page: string) => call('equals', { a: bind('/view/nav/selected'), b: page })
const has = (path: string) => call('required', { value: bind(path) })

/** A name on the left and an amount on the right, as in the Traffic Mac app. */
const line = (name: string, amount: string) =>
  Row({ justify: 'between', align: 'center', gap: 'sm', children: [Text({ truncate: true, text: bind(name) }), Text({ muted: true, text: bind(amount) })] })

/** BuildDog's fills are faint, for backgrounds. A few on top of each other make a bar that can be seen. */
const filled = (layers: number): ReturnType<typeof Box> =>
  Box({ background: bind('fill'), radius: 'full', height: 6, children: layers > 1 ? [filled(layers - 1)] : [] })

/** How much of something is used. The bar is quiet until little is left. */
const bar = Stack({
  gap: 'xs',
  children: [
    line('name', 'amount'),
    Box({
      background: 'neutral',
      radius: 'full',
      height: 6,
      children: [Box({ width: bind('width'), children: [filled(4)] })],
    }),
  ],
})

/** The whole card is one thing to press. */
const machine = Card({
  children: [
    List({
      children: [
        ListItem({
          onPress: action('machine.open'),
          children: [
            Box({
              paddingY: 'sm',
              gap: 'md',
              children: [
                Stack({
                  gap: 'none',
                  children: [Heading({ level: 2, text: bind('name') }), Text({ muted: true, text: bind('about'), visible: has('about') })],
                }),
                Stack({ gap: 'md', visible: has('bars'), children: each('bars', 'id', bar) }),
                Box({ visible: has('network'), children: [line('networkName', 'network')] }),
                Stack({
                  gap: 'xs',
                  visible: has('warnings'),
                  children: each(
                    'warnings',
                    'id',
                    Row({ gap: 'xs', align: 'center', children: [Icon({ name: 'warning', tone: 'warning' }), Text({ text: bind('text') })] }),
                  ),
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ],
})

/** A chart for each measure. Each carries its own points. */
const chart = Stack({
  gap: 'sm',
  children: [
    Row({
      justify: 'between',
      align: 'center',
      children: [Text({ weight: 'semibold', text: bind('name') }), Text({ text: bind('now'), visible: has('now') })],
    }),
    Chart({ label: bind('title'), kind: bind('kind'), height: 'sm', data: bind('points'), x: 'at', series: bind('series'), unit: bind('unit') }),
  ],
})
const onCard = (child: typeof chart) => Card({ children: [Box({ padding: 'xs', children: [child] })] })

const compared = Card({
  children: [
    Box({
      padding: 'sm',
      gap: 'md',
      children: [
        Row({
          justify: 'between',
          children: [
            Stack({ gap: 'none', children: [Heading({ level: 2, text: bind('app') }), Text({ muted: true, text: bind('machine') })] }),
            IconButton({
              icon: 'close',
              variant: 'ghost',
              label: bind('remove'),
              onPress: action('app.drop', { context: { id: bind('id') } }),
            }),
          ],
        }),
        Stack({ gap: 'lg', children: each('charts', 'id', chart) }),
      ],
    }),
  ],
})

export const layout = Box({
  padding: 'lg',
  children: [
    Stack({
      gap: 'lg',
      visible: onPage(ALL),
      children: [
        Box({ direction: 'row', wrap: true, align: 'start', gap: 'lg', children: each('/machines', 'id', Box({ width: 340, maxWidth: '100%', children: [machine] })) }),
        Grid({ minItemWidth: 'lg', gap: 'md', children: each('/view/page/compared', 'id', compared) }),
      ],
    }),
    Stack({
      gap: 'lg',
      visible: onPage(APPS),
      children: [
        Text({ text: bind('/view/page/note'), visible: has('/view/page/note') }),
        Grid({ minItemWidth: 'lg', gap: 'md', visible: has('/view/page/charts'), children: each('/view/page/charts', 'id', onCard(chart)) }),
        Table({
          label: 'Apps',
          visible: has('/view/page/rows'),
          columns: [
            { key: 'app', label: 'App', sortable: true },
            { key: 'cpu', label: 'CPU', align: 'end', sortable: true },
            { key: 'gpu', label: 'GPU', align: 'end', sortable: true, hideBelow: 'md' },
            { key: 'memory', label: 'Memory', align: 'end', sortable: true },
            { key: 'network', label: 'Network', align: 'end', sortable: true, hideBelow: 'sm' },
          ],
          rows: bind('/view/page/rows'),
          sort: bind('/view/sort'),
          onSortChange: action('apps.sort'),
          selectionMode: 'multiple',
          selected: bind('/view/picked'),
          onSelectionChange: action('apps.pick'),
          maxHeight: 'lg',
        }),
        Box({
          direction: 'row',
          wrap: true,
          align: 'start',
          gap: 'md',
          visible: has('/view/page/details'),
          children: each(
            '/view/page/details',
            'id',
            Box({ width: 480, maxWidth: '100%', children: [Card({
              children: [
                Box({
                  padding: 'sm',
                  gap: 'md',
                  children: [
                    Heading({ level: 2, text: bind('title') }),
                    Tree({ label: 'Processes', items: bind('processes'), visible: has('processes') }),
                    Tree({ label: 'Traffic', items: bind('traffic'), visible: has('traffic') }),
                  ],
                }),
              ],
            })] }),
          ),
        }),
      ],
    }),
  ],
})
