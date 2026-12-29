import json, os, re, shutil, subprocess, sys, threading, time

# Delete this copy straight away, so that nothing is left behind.
folder = os.path.dirname(os.path.abspath(sys.argv[0]))
if os.path.basename(folder).startswith("traffic-reader."):
    shutil.rmtree(folder, ignore_errors=True)

def watch_input():
    while sys.stdin.readline():
        pass
    os._exit(0)
threading.Thread(target=watch_input, daemon=True).start()

TICK, PAGE, CORES = os.sysconf("SC_CLK_TCK"), os.sysconf("SC_PAGE_SIZE"), os.cpu_count() or 1
OTHERS = -1

def text(path):
    try:
        with open(path, "rb") as f:
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""

def run(*command):
    try:
        return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, timeout=5).stdout.decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError):
        return ""

boot = float(next((l.split()[1] for l in text("/proc/stat").splitlines() if l.startswith("btime")), 0))
system = next((l.split("=", 1)[1].strip('"') for l in text("/etc/os-release").splitlines() if l.startswith("PRETTY_NAME=")), "Linux")
containers, known = {}, {}

def identify(pid, comm, parent):
    """The app that a process belongs to, and its own name."""
    args = [a for a in text(f"/proc/{pid}/cmdline").split("\0") if a]
    if not args:
        return "Linux", comm
    label = comm
    if re.match(r"(python|node|ruby|bun|deno|java|php|perl)", comm) and len(args) > 1:
        if args[1] == "-m" and len(args) > 2:
            label = f"{comm} {args[2]}"
        elif not args[1].startswith("-"):
            label = f"{comm} {os.path.basename(args[1])}"
    group = text(f"/proc/{pid}/cgroup")
    box = re.search(r"([0-9a-f]{64})", group)
    if box:
        short = box.group(1)[:12]
        return f"{containers.get(short, short)} (container)", label
    service = re.findall(r"/([^/]+)\.service", group)
    if service and not service[-1].startswith("user@"):
        return service[-1].replace("\\x2d", "-"), label
    return comm, label

def processes():
    found = []
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        stat = text(f"/proc/{name}/stat")
        end = stat.rfind(")")
        if end < 0:
            continue
        pid, comm, f = int(name), stat[stat.find("(") + 1:end], stat[end + 2:].split()
        begin = f[19]
        if known.get(pid, (None,))[0] != (begin, comm):
            known[pid] = ((begin, comm), identify(pid, comm, f[1]))
        size = text(f"/proc/{name}/statm").split()
        # Shared pages would be counted once for every process that uses them.
        memory = max(0, int(size[1]) - int(size[2])) * PAGE if len(size) > 2 else 0
        app, label = known[pid][1]
        found.append({"pid": pid, "app": app, "label": label, "seconds": (int(f[11]) + int(f[12])) / TICK,
                      "memory": memory, "started": boot + int(begin) / TICK})
    alive = {p["pid"] for p in found}
    for pid in [p for p in known if p not in alive]:
        del known[pid]
    return found

def endpoint(value):
    host, _, port = value.rpartition(":")
    host = host.strip("[]").split("%")[0]
    if host.startswith("::ffff:"):
        host = host[7:]
    return host, int(port) if port.isdigit() else 0

seen, totals = {}, {}

def sockets():
    rows, listening, current = [], {}, set()
    lines = run("ss", "-tinpaHO").splitlines()
    for line in lines:
        f = line.split()
        if len(f) < 5:
            continue
        (local, lport), (remote, rport) = endpoint(f[3]), endpoint(f[4])
        owner = re.search(r"pid=(\d+)", line)
        pid = int(owner.group(1)) if owner else OTHERS
        if f[0] == "LISTEN":
            listening[str(lport)] = pid
            continue
        down = re.search(r"bytes_received:(\d+)", line)
        up = re.search(r"bytes_acked:(\d+)", line) or re.search(r"bytes_sent:(\d+)", line)
        down, up = int(down.group(1)) if down else 0, int(up.group(1)) if up else 0
        key = (local, lport, remote, rport)
        current.add(key)
        before = seen.get(key, (0, 0))
        total = totals.setdefault(pid, [0, 0])
        total[0] += max(0, down - before[0])
        total[1] += max(0, up - before[1])
        seen[key] = (down, up)
        if down + up:
            rows.append({"pid": pid, "proto": "tcp6" if ":" in remote else "tcp4", "local": local, "lport": lport,
                         "remote": remote, "rport": rport, "down": down, "up": up})
    for key in [k for k in seen if k not in current]:
        del seen[key]
    return rows, listening

def network():
    down = up = 0
    for line in text("/proc/net/dev").splitlines()[2:]:
        name, _, values = line.partition(":")
        # Only real network cards. Traffic of containers and tunnels passes through them too.
        if os.path.exists(f"/sys/class/net/{name.strip()}/device"):
            v = values.split()
            down, up = down + int(v[0]), up + int(v[8])
    return [down, up]

def disks():
    found, devices = [], set()
    for line in text("/proc/mounts").splitlines():
        device, path, kind, options = line.split()[:4]
        if not device.startswith("/dev/") or device in devices or "ro" in options.split(",") or path.startswith("/boot"):
            continue
        try:
            s = os.statvfs(path)
        except OSError:
            continue
        devices.add(device)
        found.append({"name": "Disk" if path == "/" else path, "free": s.f_bavail * s.f_frsize, "total": s.f_blocks * s.f_frsize})
    return sorted(found, key=lambda d: d["name"] != "Disk")

def ticks():
    v = [int(x) for x in text("/proc/stat").split("\n", 1)[0].split()[1:9]]
    return sum(v) - v[3] - v[4], sum(v)

before, share, turn = ticks(), 0.0, 0
while True:
    begun = time.monotonic()
    if turn % 15 == 0:
        names = dict(l.split(" ", 1) for l in run("docker", "ps", "--format", "{{.ID}} {{.Names}}").splitlines() if " " in l)
        if names != containers:
            containers = names
            known.clear()
    rows, listening = sockets()
    found = processes()
    owners = {p["pid"]: [p["app"], p["label"]] for p in found}
    owners[OTHERS] = ["Other users' programs", "Not visible without admin rights"]
    for pid in [p for p in totals if p not in owners]:
        del totals[pid]
    rows = [r for r in rows if r["pid"] in owners]
    m = {l.split(":")[0]: int(l.split()[1]) * 1024 for l in text("/proc/meminfo").splitlines() if ":" in l}
    available = m.get("MemAvailable", 0)
    message = {
        "cores": CORES, "memoryTotal": m["MemTotal"], "memoryUsed": m["MemTotal"] - available, "net": network(),
        "names": {str(p): owners[p] for p in totals}, "totals": {str(p): t for p, t in totals.items()},
        "sockets": rows, "listening": listening,
        "health": {"system": system, "uptime": float(text("/proc/uptime").split()[0]), "swapUsed": m.get("SwapTotal", 0) - m.get("SwapFree", 0),
                   "disks": disks(), "lowOnMemory": available < m["MemTotal"] * 0.05, "hot": False},
    }
    now = ticks()
    if now[1] > before[1]:
        share = (now[0] - before[0]) / (now[1] - before[1])
    before = now
    message["procs"], message["cpu"] = found, share
    try:
        print(json.dumps(message, separators=(",", ":")), flush=True)
    except OSError:
        os._exit(0)
    turn += 1
    time.sleep(max(0.5, 2 - (time.monotonic() - begun)))
