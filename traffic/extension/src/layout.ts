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
  Link,
  Progress,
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

const machine = Card({
  children: [
    Stack({
      gap: 'md',
      children: [
        Stack({
          gap: 'xs',
          children: [
            Heading({ level: 3, children: [Link({ text: bind('name'), onPress: action('machine.open') })] }),
            Text({ muted: true, text: bind('about'), visible: has('about') }),
          ],
        }),
        Stack({ gap: 'sm', visible: has('bars'), children: each('bars', 'id', Progress({ label: bind('label'), value: bind('value') })) }),
        Text({ muted: true, text: bind('network'), visible: has('network') }),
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
})

/** A chart for each measure. Each carries its own points. */
const chart = Stack({
  gap: 'xs',
  children: [
    Text({ weight: 'medium', text: bind('title') }),
    Chart({ label: bind('title'), kind: 'line', height: 'sm', data: bind('points'), x: 'at', series: bind('series'), unit: bind('unit') }),
  ],
})

const compared = Card({
  children: [
    Stack({
      gap: 'md',
      children: [
        Row({
          justify: 'between',
          align: 'center',
          children: [
            Stack({ gap: 'none', children: [Heading({ level: 3, text: bind('app') }), Text({ muted: true, text: bind('machine') })] }),
            IconButton({
              icon: 'close',
              variant: 'ghost',
              label: bind('remove'),
              onPress: action('app.drop', { context: { id: bind('id') } }),
            }),
          ],
        }),
        Stack({ gap: 'md', children: each('charts', 'id', chart) }),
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
        Grid({ minItemWidth: 'lg', gap: 'md', children: each('/machines', 'id', machine) }),
        Grid({ minItemWidth: 'lg', gap: 'md', children: each('/view/page/compared', 'id', compared) }),
      ],
    }),
    Stack({
      gap: 'lg',
      visible: onPage(APPS),
      children: [
        Text({ text: bind('/view/page/note'), visible: has('/view/page/note') }),
        Grid({ minItemWidth: 'md', gap: 'lg', visible: has('/view/page/charts'), children: each('/view/page/charts', 'id', chart) }),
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
        Grid({
          minItemWidth: 'lg',
          gap: 'lg',
          visible: has('/view/page/details'),
          children: each(
            '/view/page/details',
            'id',
            Stack({
              gap: 'md',
              children: [
                Heading({ level: 3, text: bind('title') }),
                Tree({ label: 'Processes', items: bind('processes'), visible: has('processes') }),
                Tree({ label: 'Traffic', items: bind('traffic'), visible: has('traffic') }),
              ],
            }),
          ),
        }),
      ],
    }),
  ],
})
