$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class TrafficReader {
    [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int kind, IntPtr data, int size, out int needed);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr data, int size, out int needed);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(byte[] status);
    [DllImport("iphlpapi.dll")] static extern int GetExtendedTcpTable(IntPtr table, ref int size, bool sort, int family, int kind, int reserved);
    [DllImport("iphlpapi.dll")] static extern int GetPerTcpConnectionEStats(byte[] row, int kind, IntPtr rw, int rwVersion, int rwSize, IntPtr ros, int rosVersion, int rosSize, byte[] rod, int rodVersion, int rodSize);
    [DllImport("iphlpapi.dll")] static extern int SetPerTcpConnectionEStats(byte[] row, int kind, byte[] rw, int version, int size, int offset);
    [DllImport("iphlpapi.dll")] static extern int GetPerTcp6ConnectionEStats(byte[] row, int kind, IntPtr rw, int rwVersion, int rwSize, IntPtr ros, int rosVersion, int rosSize, byte[] rod, int rodVersion, int rodSize);
    [DllImport("iphlpapi.dll")] static extern int SetPerTcp6ConnectionEStats(byte[] row, int kind, byte[] rw, int version, int size, int offset);
    [DllImport("iphlpapi.dll")] static extern int GetIfTable2(out IntPtr table);
    [DllImport("iphlpapi.dll")] static extern void FreeMibTable(IntPtr table);

    class Proc { public int Pid, Parent; public long Created, Time, Memory; public string Name; }
    class Known { public long Created; public string App, Label, Path; public List<string> Args; }

    static Dictionary<int, Known> known = new Dictionary<int, Known>();
    static Dictionary<string, string> titles = new Dictionary<string, string>();
    static Dictionary<string, long[]> seen = new Dictionary<string, long[]>();
    static Dictionary<int, long[]> totals = new Dictionary<int, long[]>();
    static string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows) + "\\";

    static List<Proc> Processes() {
        List<Proc> list = new List<Proc>();
        int size = 1 << 20, needed;
        IntPtr data = Marshal.AllocHGlobal(size);
        try {
            while (NtQuerySystemInformation(5, data, size, out needed) != 0) {
                Marshal.FreeHGlobal(data);
                data = IntPtr.Zero;
                if (size > (1 << 26)) return list;
                size *= 2;
                data = Marshal.AllocHGlobal(size);
            }
            IntPtr p = data;
            while (true) {
                int pid = (int)Marshal.ReadInt64(p, 80);
                if (pid != 0) {
                    Proc one = new Proc();
                    one.Pid = pid;
                    one.Parent = (int)Marshal.ReadInt64(p, 88);
                    one.Memory = Marshal.ReadInt64(p, 8);
                    one.Created = Marshal.ReadInt64(p, 32);
                    one.Time = Marshal.ReadInt64(p, 40) + Marshal.ReadInt64(p, 48);
                    int length = (ushort)Marshal.ReadInt16(p, 56);
                    one.Name = length == 0 ? "System" : Marshal.PtrToStringUni(Marshal.ReadIntPtr(p, 64), length / 2);
                    list.Add(one);
                }
                int next = Marshal.ReadInt32(p);
                if (next == 0) break;
                p = new IntPtr(p.ToInt64() + next);
            }
        } finally { if (data != IntPtr.Zero) Marshal.FreeHGlobal(data); }
        return list;
    }

    // The path, and only those arguments that name a process's job. The rest can hold secrets.
    static void Inspect(int pid, Known k) {
        k.Path = "";
        k.Args = new List<string>();
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return;
        try {
            StringBuilder path = new StringBuilder(2048);
            int size = path.Capacity;
            if (QueryFullProcessImageName(process, 0, path, ref size)) k.Path = path.ToString();
            int needed;
            NtQueryInformationProcess(process, 60, IntPtr.Zero, 0, out needed);
            if (needed <= 16 || needed > (1 << 20)) return;
            IntPtr data = Marshal.AllocHGlobal(needed);
            try {
                if (NtQueryInformationProcess(process, 60, data, needed, out needed) != 0) return;
                string line = Marshal.PtrToStringUni(Marshal.ReadIntPtr(data, 8), (ushort)Marshal.ReadInt16(data) / 2);
                foreach (string word in line.Split(' '))
                    if (word.StartsWith("--type=") || word.StartsWith("--utility-sub-type=") || word == "--extension-process") k.Args.Add(word);
            } finally { Marshal.FreeHGlobal(data); }
        } finally { CloseHandle(process); }
    }

    static string Title(string path, string name) {
        string title;
        if (titles.TryGetValue(path, out title)) return title;
        title = Path.GetFileNameWithoutExtension(name);
        try {
            string description = FileVersionInfo.GetVersionInfo(path).FileDescription;
            if (!String.IsNullOrEmpty(description) && description.Trim().Length > 0) title = description.Trim();
        } catch (Exception) { }
        titles[path] = title;
        return title;
    }

    static bool IsWindows(string path) { return path.Length == 0 || path.StartsWith(windows, StringComparison.OrdinalIgnoreCase); }

    static void Identify(List<Proc> list) {
        Dictionary<int, Proc> all = new Dictionary<int, Proc>();
        List<Proc> fresh = new List<Proc>();
        foreach (Proc p in list) all[p.Pid] = p;
        foreach (Proc p in list) {
            Known k;
            if (known.TryGetValue(p.Pid, out k) && k.Created == p.Created) continue;
            k = new Known();
            k.Created = p.Created;
            k.Label = p.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? p.Name.Substring(0, p.Name.Length - 4) : p.Name;
            Inspect(p.Pid, k);
            known[p.Pid] = k;
            fresh.Add(p);
        }
        foreach (Proc p in fresh) {
            // The app is the furthest parent that isn't a part of Windows.
            Known k = known[p.Pid];
            Proc at = p, top = null;
            for (int depth = 0; depth < 32; depth++) {
                Known a = known[at.Pid];
                if (String.Equals(a.Label, "sshd", StringComparison.OrdinalIgnoreCase)) { k.App = "SSH into this PC"; break; }
                if (!IsWindows(a.Path)) top = at;
                Proc parent;
                // A parent that is younger than its child is another process that got the same number.
                if (!all.TryGetValue(at.Parent, out parent) || parent.Created > at.Created || parent == at) break;
                at = parent;
            }
            if (k.App == null) k.App = top == null ? "Windows" : Title(known[top.Pid].Path, top.Name);
        }
        List<int> gone = new List<int>();
        foreach (int pid in known.Keys) if (!all.ContainsKey(pid)) gone.Add(pid);
        foreach (int pid in gone) { known.Remove(pid); totals.Remove(pid); }
    }

    static int Port(byte[] row, int at) { return (row[at] << 8) | row[at + 1]; }

    static void Tcp(int family, StringBuilder sockets, Dictionary<int, int> listening, HashSet<string> current) {
        bool six = family == 23;
        int size = 0, width = six ? 56 : 24, used = six ? 52 : 20;
        GetExtendedTcpTable(IntPtr.Zero, ref size, false, family, 5, 0);
        size += 8192;
        IntPtr table = Marshal.AllocHGlobal(size);
        try {
            if (GetExtendedTcpTable(table, ref size, false, family, 5, 0) != 0) return;
            int count = Marshal.ReadInt32(table);
            for (int i = 0; i < count; i++) {
                byte[] all = new byte[width], row = new byte[used];
                Marshal.Copy(new IntPtr(table.ToInt64() + 4 + (long)i * width), all, 0, width);
                int state, pid, lport, rport;
                string local, remote;
                if (six) {
                    // The calls for the counters want the state first, but this table has it near the end.
                    state = all[48];
                    pid = BitConverter.ToInt32(all, 52);
                    Array.Copy(all, 48, row, 0, 4);
                    Array.Copy(all, 0, row, 4, 48);
                    byte[] a = new byte[16], b = new byte[16];
                    Array.Copy(all, 0, a, 0, 16);
                    Array.Copy(all, 24, b, 0, 16);
                    local = new IPAddress(a).ToString();
                    remote = new IPAddress(b).ToString();
                    lport = Port(all, 20);
                    rport = Port(all, 44);
                } else {
                    state = all[0];
                    pid = BitConverter.ToInt32(all, 20);
                    Array.Copy(all, 0, row, 0, 20);
                    local = new IPAddress(BitConverter.ToUInt32(all, 4)).ToString();
                    remote = new IPAddress(BitConverter.ToUInt32(all, 12)).ToString();
                    lport = Port(all, 8);
                    rport = Port(all, 16);
                }
                if (state == 2) { listening[lport] = pid; continue; }
                if (state != 5 || !known.ContainsKey(pid)) continue;
                string key = local + " " + lport + " " + remote + " " + rport;
                current.Add(key);
                long[] before;
                if (!seen.TryGetValue(key, out before)) {
                    // Windows counts a connection's bytes only once it is asked to, which needs admin rights.
                    byte[] on = new byte[] { 1 };
                    int result = six ? SetPerTcp6ConnectionEStats(row, 1, on, 0, 1, 0) : SetPerTcpConnectionEStats(row, 1, on, 0, 1, 0);
                    before = new long[] { 0, 0, result };
                    seen[key] = before;
                }
                if (before[2] != 0) continue;
                byte[] data = new byte[96];
                int got = six ? GetPerTcp6ConnectionEStats(row, 1, IntPtr.Zero, 0, 0, IntPtr.Zero, 0, 0, data, 0, 96)
                              : GetPerTcpConnectionEStats(row, 1, IntPtr.Zero, 0, 0, IntPtr.Zero, 0, 0, data, 0, 96);
                if (got != 0) continue;
                long up = BitConverter.ToInt64(data, 0), down = BitConverter.ToInt64(data, 16);
                long[] total;
                if (!totals.TryGetValue(pid, out total)) { total = new long[] { 0, 0 }; totals[pid] = total; }
                total[0] += Math.Max(0, down - before[0]);
                total[1] += Math.Max(0, up - before[1]);
                before[0] = down;
                before[1] = up;
                if (sockets.Length > 0) sockets.Append(',');
                sockets.Append("{\"pid\":").Append(pid).Append(six ? ",\"proto\":\"tcp6\"" : ",\"proto\":\"tcp4\"")
                    .Append(",\"local\":").Append(Quote(local)).Append(",\"lport\":").Append(lport)
                    .Append(",\"remote\":").Append(Quote(remote)).Append(",\"rport\":").Append(rport)
                    .Append(",\"down\":").Append(down).Append(",\"up\":").Append(up).Append('}');
            }
        } finally { Marshal.FreeHGlobal(table); }
    }

    // Real network cards only. A tunnel's traffic passes through them too.
    static long[] Network() {
        long[] sum = new long[] { 0, 0 };
        IntPtr table;
        if (GetIfTable2(out table) != 0) return sum;
        int count = Marshal.ReadInt32(table);
        for (int i = 0; i < count; i++) {
            IntPtr row = new IntPtr(table.ToInt64() + 8 + (long)i * 1352);
            if ((Marshal.ReadByte(row, 1152) & 3) != 1) continue;
            sum[0] += Marshal.ReadInt64(row, 1208);
            sum[1] += Marshal.ReadInt64(row, 1280);
        }
        FreeMibTable(table);
        return sum;
    }

    static PerformanceCounterCategory gpu;
    static Dictionary<string, long> engines = new Dictionary<string, long>();
    static long gpuTime;

    // Each process's GPU time, and how busy the busiest part of the GPU is.
    static double Gpu(Dictionary<int, double> each) {
        if (gpu == null) return 0;
        Dictionary<string, long> now = new Dictionary<string, long>();
        Dictionary<string, double> busy = new Dictionary<string, double>();
        Dictionary<string, long> parts = new Dictionary<string, long>();
        try {
            InstanceDataCollection data = gpu.ReadCategory()["Running Time"];
            long time = Stopwatch.GetTimestamp();
            double elapsed = (time - gpuTime) / (double)Stopwatch.Frequency * 1e7;
            foreach (InstanceData one in data.Values) {
                // Named like "pid_1234_luid_0x0_0x1_phys_0_eng_0_engtype_3D".
                string name = one.InstanceName;
                if (!name.StartsWith("pid_")) continue;
                int end = name.IndexOf('_', 4);
                int pid = Int32.Parse(name.Substring(4, end - 4));
                string engine = name.Substring(end);
                long value = one.RawValue, old;
                now[name] = value;
                double seconds;
                each.TryGetValue(pid, out seconds);
                each[pid] = Math.Max(seconds, value / 1e7);
                if (gpuTime != 0 && engines.TryGetValue(name, out old) && value > old) {
                    double share;
                    busy.TryGetValue(engine, out share);
                    busy[engine] = share + (value - old) / elapsed;
                }
            }
            engines = now;
            gpuTime = time;
        } catch (Exception) { gpu = null; }
        double most = 0;
        foreach (double share in busy.Values) most = Math.Max(most, share);
        return Math.Min(1, most);
    }

    static string Quote(string text) {
        StringBuilder b = new StringBuilder("\"");
        foreach (char c in text) {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < ' ' || c > '~') b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    static string Number(double value) { return value.ToString("0.######", CultureInfo.InvariantCulture); }

    static long PageFile() {
        int needed;
        IntPtr data = Marshal.AllocHGlobal(4096);
        try {
            if (NtQuerySystemInformation(18, data, 4096, out needed) != 0 || needed == 0) return 0;
            return (long)(uint)Marshal.ReadInt32(data, 8) * Environment.SystemPageSize;
        } finally { Marshal.FreeHGlobal(data); }
    }

    static string Disks() {
        StringBuilder b = new StringBuilder();
        string home = Path.GetPathRoot(windows);
        foreach (DriveInfo d in DriveInfo.GetDrives()) {
            try {
                if (d.DriveType != DriveType.Fixed || !d.IsReady) continue;
                if (b.Length > 0) b.Append(',');
                b.Append("{\"name\":").Append(Quote(d.Name == home ? "Disk" : d.Name.TrimEnd('\\')))
                    .Append(",\"free\":").Append(d.AvailableFreeSpace).Append(",\"total\":").Append(d.TotalSize).Append('}');
            } catch (IOException) { }
        }
        return b.ToString();
    }

    // A normal exit waits for PowerShell, which is waiting for this reader, so it would never end.
    static void Stop() { Process.GetCurrentProcess().Kill(); }

    // Windows doesn't always say that the connection has gone. Traffic sends a line every
    // 10 seconds, so a long silence means that nobody is listening.
    static long heard = Stopwatch.GetTimestamp();

    static void WatchInput() {
        try { while (Console.In.ReadLine() != null) Interlocked.Exchange(ref heard, Stopwatch.GetTimestamp()); } catch (Exception) { }
        Stop();
    }

    public static void Run() {
        Thread input = new Thread(WatchInput);
        input.IsBackground = true;
        input.Start();
        StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 1 << 16);
        try { if (PerformanceCounterCategory.Exists("GPU Engine")) gpu = new PerformanceCounterCategory("GPU Engine"); } catch (Exception) { }
        string system = Environment.OSVersion.Version.Build >= 22000 ? "Windows 11" : "Windows 10";
        string disks = "";
        long idle0 = 0, all0 = 0;
        double cpu = 0;
        for (int turn = 0; ; turn++) {
            long begun = Stopwatch.GetTimestamp();
            if (begun - Interlocked.Read(ref heard) > 30 * Stopwatch.Frequency) Stop();
            List<Proc> list = Processes();
            Identify(list);
            long idle, kernel, user;
            GetSystemTimes(out idle, out kernel, out user);
            // Kernel time includes idle time.
            long all = kernel + user;
            if (all > all0) cpu = 1 - (idle - idle0) / (double)(all - all0);
            idle0 = idle;
            all0 = all;
            byte[] memory = new byte[64];
            memory[0] = 64;
            GlobalMemoryStatusEx(memory);
            long total = BitConverter.ToInt64(memory, 8), free = BitConverter.ToInt64(memory, 16);
            if (turn % 15 == 0) disks = Disks();

            StringBuilder sockets = new StringBuilder();
            Dictionary<int, int> listening = new Dictionary<int, int>();
            HashSet<string> current = new HashSet<string>();
            Tcp(2, sockets, listening, current);
            Tcp(23, sockets, listening, current);
            List<string> closed = new List<string>();
            foreach (string key in seen.Keys) if (!current.Contains(key)) closed.Add(key);
            foreach (string key in closed) seen.Remove(key);

            Dictionary<int, double> gpus = new Dictionary<int, double>();
            double busy = Gpu(gpus);
            long[] net = Network();
            StringBuilder b = new StringBuilder(1 << 16);
            b.Append("{\"cores\":").Append(Environment.ProcessorCount).Append(",\"memoryTotal\":").Append(total)
                .Append(",\"memoryUsed\":").Append(total - free).Append(",\"cpu\":").Append(Number(cpu)).Append(",\"gpu\":").Append(Number(busy))
                .Append(",\"net\":[").Append(net[0]).Append(',').Append(net[1]).Append("],\"names\":{},\"totals\":{");
            bool first = true;
            foreach (KeyValuePair<int, long[]> t in totals) {
                if (!first) b.Append(',');
                first = false;
                b.Append('"').Append(t.Key).Append("\":[").Append(t.Value[0]).Append(',').Append(t.Value[1]).Append(']');
            }
            b.Append("},\"sockets\":[").Append(sockets).Append("],\"listening\":{");
            first = true;
            foreach (KeyValuePair<int, int> l in listening) {
                if (!first) b.Append(',');
                first = false;
                b.Append('"').Append(l.Key).Append("\":").Append(l.Value);
            }
            b.Append("},\"health\":{\"system\":").Append(Quote(system)).Append(",\"uptime\":").Append(Number(GetTickCount64() / 1000.0))
                .Append(",\"swapUsed\":").Append(PageFile()).Append(",\"disks\":[").Append(disks).Append("],\"lowOnMemory\":")
                .Append(free < total / 20 ? "true" : "false").Append(",\"hot\":false},\"procs\":[");
            first = true;
            foreach (Proc p in list) {
                Known k = known[p.Pid];
                double seconds;
                gpus.TryGetValue(p.Pid, out seconds);
                if (!first) b.Append(',');
                first = false;
                b.Append("{\"pid\":").Append(p.Pid).Append(",\"app\":").Append(Quote(k.App)).Append(",\"label\":").Append(Quote(k.Label))
                    .Append(",\"seconds\":").Append(Number(p.Time / 1e7)).Append(",\"memory\":").Append(p.Memory)
                    .Append(",\"started\":").Append(Number(Math.Max(0, p.Created / 1e7 - 11644473600.0))).Append(",\"gpu\":").Append(Number(seconds));
                if (k.Args.Count > 0) {
                    b.Append(",\"args\":[");
                    for (int i = 0; i < k.Args.Count; i++) b.Append(i > 0 ? "," : "").Append(Quote(k.Args[i]));
                    b.Append(']');
                }
                b.Append('}');
            }
            b.Append("]}\n");
            try { output.Write(b.ToString()); output.Flush(); } catch (IOException) { Stop(); }
            double spent = (Stopwatch.GetTimestamp() - begun) * 1000.0 / Stopwatch.Frequency;
            Thread.Sleep((int)Math.Max(500, 2000 - spent));
        }
    }
}
'@
[TrafficReader]::Run()
