# Traffic

Traffic shows what every app on your computers is doing. It opens from its
glyph on the app rail.

**All machines** has a card for each machine that has the extension: its
processor, graphics, memory, disks and network, and a warning when a disk is
almost full, memory is short or the processor stays busy. Press a machine's
name, or its Apps row in the sidebar, to see its apps.

**Apps** lists what each app uses, with charts of the last five minutes. Pick
an app to see its helpers, its windows and tabs, and what its traffic is for.
Pick up to three to draw them on the same charts. The apps that you pick on
each machine also stand side by side under All machines, so an app on one
machine can be compared with an app on another. Those charts don't share a
scale yet.

Install it on each machine that you want to see: in Settings, open Extensions,
choose the machine, and install Traffic there. Each machine measures itself,
and BuildDog puts them together. It measures only while someone has the page
open, and stops half a minute after the last one leaves.

It reads Macs with Apple silicon, Linux and Windows. Linux needs `python3`, and
its page has no GPU, because Linux has no one way to read it. Traffic asks for
no permissions, needs no admin rights, and never reads what your traffic
contains. Without admin rights, Linux and Windows don't say which app all of
the traffic belongs to, so the apps can add up to less than the machine.

## The programs that measure

The programs in `extension/bin` come from the
[Traffic Mac app](https://github.com/sprintengine/traffic), which shows the
same things in a window of its own, so it still works when BuildDog doesn't.
`traffic-log` measures a Mac, and `linux.py` and `windows.ps1` measure the
others. They were built from commit `c40baba5d0cc55f1fccb5c0fd679ec482a810ac2`.
To build them again from a checkout of that repository, on a Mac with Xcode's
command line tools:

```sh
scripts/build-reader.sh ../../traffic
```

It prints the commit that it built from. Write that commit here.

## Working on it

```sh
npm ci
npm run check   # types, lint, tests, and the extension as BuildDog loads it
npm run dev     # loads it into the BuildDog that is running, and again on every save
```
