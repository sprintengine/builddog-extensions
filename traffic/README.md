# Traffic

Traffic shows what every app on your Macs is doing. It opens from its glyph on
the app rail.

**All machines** has a card for each Mac that has the extension: its
processor, graphics, memory, disks and network, and a warning when a disk is
almost full, memory is short or the processor stays busy. Press a machine's
name, or its Apps row in the sidebar, to see its apps.

**Apps** lists what each app uses, with charts of the last five minutes. Pick
an app to see its helpers, its windows and tabs, and what its traffic is for.
Pick up to three to draw them on the same charts. The apps that you pick on
each machine also stand side by side under All machines, so an app on one Mac
can be compared with an app on another. Those charts don't share a scale yet.

Install it on each Mac that you want to see: in Settings, open Extensions,
choose the machine, and install Traffic there. Each machine measures itself,
and BuildDog puts them together. It measures only while someone has the page
open, and stops half a minute after the last one leaves.

It reads Macs with Apple silicon. It asks for no permissions, needs no admin
rights, and never reads what your traffic contains.

## The program that measures

`extension/bin/traffic-log` comes from the
[Traffic Mac app](https://github.com/sprintengine/traffic), which shows the
same things in a window of its own, so it still works when BuildDog doesn't.
This copy was built from commit `35dccfc859448e16e687e7da839a19dc8cad5d15`. To
build it again from a checkout of that repository, on a Mac with Xcode's
command line tools:

```sh
scripts/build-reader.sh ../../traffic
```

It prints the commit that it built. Write that commit here.

## Working on it

```sh
npm ci
npm run check   # types, lint, tests, and the extension as BuildDog loads it
npm run dev     # loads it into the BuildDog that is running, and again on every save
```
