import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Cpu,
  Download,
  Eye,
  File,
  FileSpreadsheet,
  Folder,
  HardDrive,
  BatteryCharging,
  Ban,
  Clipboard,
  LayoutDashboard,
  MemoryStick,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Thermometer,
  Wifi,
  X,
} from "lucide-react";

type DiskInfo = {
  name: string;
  mountPoint: string;
  fileSystem: string;
  totalSpace: number;
  availableSpace: number;
};

type DirectoryEntry = {
  name: string;
  path: string;
  isDirectory: boolean;
  isSymlink: boolean;
  size: number;
  modifiedAt: number | null;
};

type DirectoryBreadcrumb = {
  name: string;
  path: string;
};

type DirectoryListing = {
  path: string;
  parentPath: string | null;
  breadcrumbs: DirectoryBreadcrumb[];
  entries: DirectoryEntry[];
};

type LargestItem = {
  name: string;
  path: string;
  size: number;
};

type DirectoryAnalysis = {
  path: string;
  totalSize: number;
  scannedEntries: number;
  inaccessibleDirectories: number;
  truncated: boolean;
  largestFiles: LargestItem[];
  largestFolders: LargestItem[];
};

type ProcessInfo = {
  pid: number;
  name: string;
  cpuUsage: number;
  memoryUsage: number;
  virtualMemory: number;
  status: string;
  parentPid: number | null;
  startedAt: number;
  executable: string | null;
  workingDirectory: string | null;
};

type NetworkInfo = {
  name: string;
  received: number;
  transmitted: number;
  totalReceived: number;
  totalTransmitted: number;
};

type NetworkRate = {
  name: string;
  receivedPerSecond: number;
  transmittedPerSecond: number;
};

type NetworkHistoryPoint = {
  received: number;
  transmitted: number;
};

type BatteryInfo = {
  chargePercent: number;
  state: string;
  healthPercent: number;
  temperatureC: number | null;
  energyWh: number;
  energyFullWh: number;
  cycleCount: number | null;
  vendor: string | null;
  model: string | null;
};

type TemperatureInfo = {
  label: string;
  temperatureC: number;
  maxC: number | null;
  criticalC: number | null;
};

type EnergyInfo = {
  batteries: BatteryInfo[];
  batteryError: string | null;
  temperatures: TemperatureInfo[];
  recordingError: string | null;
};

type RecordingSummary = {
  id: number;
  title: string;
  startedAt: number;
  endedAt: number | null;
  sampleCount: number;
};

type RecordedSystemSample = {
  sampledAt: number;
  kind: "system";
  snapshot: DeviceInfo;
};

type RecordedEnergySample = {
  sampledAt: number;
  kind: "energy";
  snapshot: EnergyInfo;
};

type RecordingDetail = {
  recording: RecordingSummary;
  totalSystemSamples: number;
  samples: RecordedSystemSample[];
  energySamples: RecordedEnergySample[];
};

type CpuCoreInfo = {
  name: string;
  usage: number;
  frequencyMhz: number;
};

type DetailPanel = "cpu" | "memory" | "storage" | "device" | "preferences" | "process" | "volume";
type RefreshInterval = 1000 | 2500 | 5000;
type ProcessSort = "cpu" | "memory";
type DirectorySort = "name" | "size" | "modified";
type ColorTheme = "dark" | "light";

type DeviceInfo = {
  hostname: string;
  osName: string;
  osVersion: string;
  kernelVersion: string;
  uptimeSeconds: number;
  cpuName: string;
  cpuBrand: string;
  cpuFrequencyMhz: number;
  cpuCores: number;
  cpuUsage: number;
  cores: CpuCoreInfo[];
  memoryTotal: number;
  memoryUsed: number;
  memoryAvailable: number;
  swapTotal: number;
  swapUsed: number;
  processCount: number;
  processes: ProcessInfo[];
  disks: DiskInfo[];
  networks: NetworkInfo[];
  recordingError: string | null;
};

const bytesToGiB = (bytes: number) => bytes / 1024 ** 3;
const formatGiB = (bytes: number) => `${bytesToGiB(bytes).toFixed(1)} GB`;
const formatProcessMemory = (bytes: number) => bytes >= 1024 ** 3
  ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
  : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
const clampPercent = (value: number) => Math.max(0, Math.min(100, value));
const percentOf = (used: number, total: number) => total > 0 ? clampPercent((used / total) * 100) : 0;
const formatRate = (bytesPerSecond: number) => bytesPerSecond >= 1024 ** 2
  ? `${(bytesPerSecond / 1024 ** 2).toFixed(1)} MB/s`
  : bytesPerSecond >= 1024
    ? `${(bytesPerSecond / 1024).toFixed(1)} KB/s`
    : `${bytesPerSecond.toFixed(0)} B/s`;

function useSavedPreference<T>(name: string, fallback: T, decode: (stored: string) => T | null) {
  const key = `rorymetrics:${name}`;
  const [value, setValue] = useState<T>(() => {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : decode(stored) ?? fallback;
  });
  useEffect(() => {
    window.localStorage.setItem(key, String(value));
  }, [key, value]);
  return [value, setValue] as const;
}

function decodeRefreshInterval(value: string): RefreshInterval | null {
  if (value === "1000") return 1000;
  if (value === "2500") return 2500;
  if (value === "5000") return 5000;
  return null;
}

function decodeProcessSort(value: string): ProcessSort | null {
  return value === "cpu" || value === "memory" ? value : null;
}

function decodeDirectorySort(value: string): DirectorySort | null {
  return value === "name" || value === "size" || value === "modified" ? value : null;
}

function decodeTheme(value: string): ColorTheme | null {
  return value === "dark" || value === "light" ? value : null;
}

function formatUptime(seconds: number) {
  const totalSeconds = Math.floor(seconds);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m`;
  return `${totalSeconds}s`;
}

function formatRefreshTime(date: Date) {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
}

function formatRecordedAt(timestamp: number) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp));
}

function formatProcessStart(seconds: number) {
  return seconds
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(seconds * 1000))
    : "Unavailable";
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function formatModifiedAt(seconds: number | null) {
  return seconds
    ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(seconds * 1000))
    : "—";
}

function fuzzyScore(value: string, query: string): number | null {
  const text = value.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  let score = 0;
  let previousIndex = -2;
  for (const character of needle) {
    const index = text.indexOf(character, previousIndex + 1);
    if (index === -1) return null;
    score += index === previousIndex + 1 ? -1 : index - previousIndex;
    previousIndex = index;
  }
  return score + (text.startsWith(needle) ? -5 : 0);
}

function App() {
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [memoryHistory, setMemoryHistory] = useState<number[]>([]);
  const [networkHistory, setNetworkHistory] = useState<NetworkHistoryPoint[]>([]);
  const [networkRates, setNetworkRates] = useState<NetworkRate[]>([]);
  const [energy, setEnergy] = useState<EnergyInfo | null>(null);
  const [energyError, setEnergyError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [processQuery, setProcessQuery] = useState("");
  const [processSort, setProcessSort] = useSavedPreference<ProcessSort>("process-sort", "cpu", decodeProcessSort);
  const [directorySort, setDirectorySort] = useSavedPreference<DirectorySort>("directory-sort", "name", decodeDirectorySort);
  const [showHidden, setShowHidden] = useSavedPreference("show-hidden-files", true, (value) => value === "true" ? true : value === "false" ? false : null);
  const [theme, setTheme] = useSavedPreference<ColorTheme>("theme", "dark", decodeTheme);
  const [selectedProcess, setSelectedProcess] = useState<ProcessInfo | null>(null);
  const [selectedDisk, setSelectedDisk] = useState<DiskInfo | null>(null);
  const [refreshInterval, setRefreshInterval] = useSavedPreference<RefreshInterval>("refresh-interval", 2500, decodeRefreshInterval);
  const [detailPanel, setDetailPanel] = useState<DetailPanel | null>(null);
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [activeRecording, setActiveRecording] = useState<RecordingSummary | null>(null);
  const [selectedRecordingId, setSelectedRecordingId] = useState<number | null>(null);
  const [recordingDetail, setRecordingDetail] = useState<RecordingDetail | null>(null);
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const detailDialogRef = useRef<HTMLDivElement>(null);
  const closeDetailRef = useRef<HTMLButtonElement>(null);
  const refreshInFlight = useRef(false);
  const energyInFlight = useRef(false);
  const networkSample = useRef<{ at: number; totals: Map<string, { received: number; transmitted: number }> } | null>(null);

  const refreshRecordings = useCallback(async () => {
    try {
      const [savedRecordings, currentRecording] = await Promise.all([
        invoke<RecordingSummary[]>("list_recordings"),
        invoke<RecordingSummary | null>("get_active_recording"),
      ]);
      setRecordings(savedRecordings);
      setActiveRecording(currentRecording);
      setSelectedRecordingId((current) => current ?? savedRecordings[0]?.id ?? null);
      setRecordingError(null);
    } catch (reason) {
      setRecordingError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  const toggleRecording = useCallback(async () => {
    if (recordingBusy) return;
    setRecordingBusy(true);
    setRecordingError(null);
    try {
      const updated = await invoke<RecordingSummary>(activeRecording ? "stop_recording" : "start_recording");
      setActiveRecording(activeRecording ? null : updated);
      setSelectedRecordingId(updated.id);
      await refreshRecordings();
    } catch (reason) {
      setRecordingError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRecordingBusy(false);
    }
  }, [activeRecording, recordingBusy, refreshRecordings]);

  const exportRecording = useCallback(async (recording: RecordingSummary, format: "csv" | "xlsx") => {
    setExporting(true);
    setRecordingError(null);
    try {
      const outputPath = await save({
        title: `Export recording as ${format.toUpperCase()}`,
        defaultPath: `RoryMetrics-${recording.id}.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (!outputPath) return;
      await invoke("export_recording", { recordingId: recording.id, format, outputPath });
    } catch (reason) {
      setRecordingError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setExporting(false);
    }
  }, []);

  useEffect(() => {
    void refreshRecordings();
    const timer = window.setInterval(() => void refreshRecordings(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshRecordings]);

  useEffect(() => {
    if (selectedRecordingId === null) {
      setRecordingDetail(null);
      return;
    }
    let cancelled = false;
    setRecordingDetail(null);
    void invoke<RecordingDetail>("get_recording_detail", { recordingId: selectedRecordingId })
      .then((detail) => {
        if (!cancelled) setRecordingDetail(detail);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setRecordingError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => { cancelled = true; };
  }, [selectedRecordingId, recordings]);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    try {
      const current = await invoke<DeviceInfo>("get_device_info");
      setDevice(current);
      setCpuHistory((history) => [...history.slice(-27), clampPercent(current.cpuUsage)]);
      setMemoryHistory((history) => [...history.slice(-27), percentOf(current.memoryUsed, current.memoryTotal)]);
      const now = performance.now();
      const totals = new Map(current.networks.map((network) => [network.name, {
        received: network.totalReceived,
        transmitted: network.totalTransmitted,
      }]));
      const previous = networkSample.current;
      if (previous) {
        const elapsed = Math.max((now - previous.at) / 1000, 0.001);
        const rates = current.networks
          .filter((network) => !/^(lo\d*|loopback)/i.test(network.name))
          .map((network) => {
            const before = previous.totals.get(network.name);
            return {
              name: network.name,
              receivedPerSecond: before && network.totalReceived >= before.received
                ? (network.totalReceived - before.received) / elapsed
                : 0,
              transmittedPerSecond: before && network.totalTransmitted >= before.transmitted
                ? (network.totalTransmitted - before.transmitted) / elapsed
                : 0,
            };
          });
        setNetworkRates(rates);
        const received = rates.reduce((sum, item) => sum + item.receivedPerSecond, 0);
        const transmitted = rates.reduce((sum, item) => sum + item.transmittedPerSecond, 0);
        setNetworkHistory((history) => [...history.slice(-39), { received, transmitted }]);
      } else {
        setNetworkRates(current.networks
          .filter((network) => !/^(lo\d*|loopback)/i.test(network.name))
          .map((network) => ({ name: network.name, receivedPerSecond: 0, transmittedPerSecond: 0 })));
      }
      networkSample.current = { at: now, totals };
      setLastUpdated(new Date());
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
    }
  }, []);

  const refreshEnergy = useCallback(async () => {
    if (energyInFlight.current) return;
    energyInFlight.current = true;
    try {
      setEnergy(await invoke<EnergyInfo>("get_energy_info"));
      setEnergyError(null);
    } catch (reason) {
      setEnergyError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      energyInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), refreshInterval);
    return () => window.clearInterval(timer);
  }, [refresh, refreshInterval]);

  useEffect(() => {
    void refreshEnergy();
    const timer = window.setInterval(() => void refreshEnergy(), 30_000);
    return () => window.clearInterval(timer);
  }, [refreshEnergy]);

  useEffect(() => {
    if (!detailPanel) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDetailPanel(null);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = detailDialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.body.style.overflow = "hidden";
    closeDetailRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = "";
      previousFocus?.focus();
    };
  }, [detailPanel]);

  const memoryPercent = device ? percentOf(device.memoryUsed, device.memoryTotal) : 0;
  const primaryDisk = useMemo(
    () => device?.disks.reduce<DiskInfo | null>((largest, disk) => (!largest || disk.totalSpace > largest.totalSpace ? disk : largest), null),
    [device],
  );
  const diskPercent = primaryDisk ? percentOf(primaryDisk.totalSpace - primaryDisk.availableSpace, primaryDisk.totalSpace) : 0;
  const visibleProcesses = useMemo(() => {
    const query = processQuery.trim().toLocaleLowerCase();
    return [...(device?.processes ?? [])]
      .filter((process) => !query || process.name.toLocaleLowerCase().includes(query) || String(process.pid).includes(query))
      .sort((left, right) => processSort === "cpu"
        ? right.cpuUsage - left.cpuUsage
        : right.memoryUsage - left.memoryUsage);
  }, [device?.processes, processQuery, processSort]);
  const latestRecordedEnergy = recordingDetail?.energySamples[recordingDetail.energySamples.length - 1];

  return (
    <main className="app-shell" data-theme={theme}>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><Activity size={19} strokeWidth={2.5} /></div>
          <span>RoryMetrics</span>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav className="nav-list" aria-label="Main navigation">
          <a className="nav-item active" href="#overview"><LayoutDashboard size={17} /> Overview</a>
          <a className="nav-item" href="#hardware"><Cpu size={17} /> Hardware</a>
          <a className="nav-item" href="#storage"><HardDrive size={17} /> Storage</a>
          <a className="nav-item" href="#activity"><Activity size={17} /> Activity monitor</a>
          <a className="nav-item" href="#network"><Wifi size={17} /> Network</a>
          <a className="nav-item" href="#power"><BatteryCharging size={17} /> Power &amp; thermals</a>
          <a className="nav-item" href="#recordings"><Activity size={17} /> Recordings</a>
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-status"><span className="status-dot" />{device ? "All systems operational" : error ? "Device unavailable" : "Connecting to device"}</div>
          <button className="nav-item settings-button" type="button" onClick={() => setDetailPanel("preferences")}><Settings2 size={17} /> Preferences</button>
          <div className="profile">
            <div className="profile-avatar">R</div>
            <div><strong>Personal device</strong><small>Local dashboard</small></div>
            <ChevronDown size={15} className="profile-chevron" />
          </div>
        </div>
      </aside>

      <section className="main-panel" id="overview">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><strong>Overview</strong></div>
          <div className="topbar-actions">
            <div className="live-pill"><span className="status-dot" /> {device ? "LIVE" : "CONNECTING"}</div>
            <button className={`icon-button ${refreshing ? "spinning" : ""}`} onClick={() => void refresh()} aria-label="Refresh device information" title="Refresh now">
              <RefreshCw size={16} />
            </button>
            <button className="help-button" type="button" onClick={() => setDetailPanel("device")} aria-label="About RoryMetrics and this device"><CircleHelp size={17} /></button>
          </div>
        </header>

        <div className="content">
          <section className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line" /> YOUR SYSTEM AT A GLANCE</div>
              <h1>Device overview<span className="title-period">.</span></h1>
              <p>A real-time look under the hood.</p>
            </div>
            <div className="updated-label">{lastUpdated ? `UPDATED ${formatRefreshTime(lastUpdated)}` : "CONNECTING TO DEVICE"}</div>
          </section>

          {error && <div className="error-banner" role="alert">Couldn’t read device information: {error}</div>}
          {(device?.recordingError || energy?.recordingError || recordingError) && (
            <div className="recording-error" role="alert">
              Recording issue: {recordingError ?? device?.recordingError ?? energy?.recordingError}
            </div>
          )}

          <button className="hero-card hero-card-clickable" type="button" onClick={() => setDetailPanel("device")} aria-haspopup="dialog" aria-label="Show detailed information about this device">
            <div className="hero-glow" />
            <div className="hero-copy">
              <div className="device-kicker"><span className="device-icon"><Monitor size={14} /></span> THIS DEVICE</div>
              <h2>{device?.hostname ?? "Discovering your device…"}</h2>
              <p>{device ? `${device.osName} ${device.osVersion}` : "Connecting to your system"}</p>
              <div className="hero-badges">
                <span><span className="badge-dot" /> {device ? "Running smoothly" : error ? "Connection issue" : "Starting up"}</span>
                <span><ShieldCheck size={13} /> Private &amp; local</span>
              </div>
            </div>
            <div className="hero-art" aria-hidden="true">
              <div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" />
              <div className="hero-chip"><Activity size={39} strokeWidth={1.5} /></div>
              <div className="orbit-node node-one" /><div className="orbit-node node-two" /><div className="orbit-node node-three" />
            </div>
            <div className="hero-meta">
              <div><span>UPTIME</span><strong>{device ? formatUptime(device.uptimeSeconds) : "—"}</strong></div>
              <div><span>KERNEL</span><strong>{device?.kernelVersion ?? "—"}</strong></div>
            </div>
          </button>

          <section className="metrics-grid" aria-label="Live resource usage">
            <MetricCard
              icon={<Cpu size={17} />}
              label="PROCESSOR"
              value={device ? `${Math.round(device.cpuUsage)}%` : "—"}
              detail={device ? `${device.cpuCores} cores · ${device.cpuFrequencyMhz.toLocaleString()} MHz` : "Waiting for system"}
              percent={device ? device.cpuUsage : 0}
              tone="violet"
              history={cpuHistory}
              onClick={() => setDetailPanel("cpu")}
            />
            <MetricCard
              icon={<MemoryStick size={17} />}
              label="MEMORY"
              value={device ? `${Math.round(memoryPercent)}%` : "—"}
              detail={device ? `${formatGiB(device.memoryUsed)} of ${formatGiB(device.memoryTotal)} used` : "Waiting for system"}
              percent={memoryPercent}
              tone="blue"
              history={memoryHistory}
              onClick={() => setDetailPanel("memory")}
            />
            <MetricCard
              icon={<HardDrive size={17} />}
              label="PRIMARY STORAGE"
              value={primaryDisk ? `${Math.round(diskPercent)}%` : "—"}
              detail={primaryDisk ? `${formatGiB(primaryDisk.totalSpace - primaryDisk.availableSpace)} of ${formatGiB(primaryDisk.totalSpace)} used` : "No storage detected"}
              percent={diskPercent}
              tone="mint"
              onClick={() => setDetailPanel("storage")}
            />
          </section>
          {detailPanel && (
            <ResourceDetailsModal
              panel={detailPanel}
              device={device}
              primaryDisk={primaryDisk}
              dialogRef={detailDialogRef}
              closeButtonRef={closeDetailRef}
              refreshInterval={refreshInterval}
              onRefreshIntervalChange={setRefreshInterval}
              processSort={processSort}
              onProcessSortChange={setProcessSort}
              directorySort={directorySort}
              onDirectorySortChange={setDirectorySort}
              showHidden={showHidden}
              onShowHiddenChange={setShowHidden}
              theme={theme}
              onThemeChange={setTheme}
              process={selectedProcess}
              selectedDisk={selectedDisk}
              onRefresh={refresh}
              onClose={() => setDetailPanel(null)}
            />
          )}

          <div className="section-heading" id="hardware">
            <div><h3>System details</h3><p>The hardware and software powering your device.</p></div>
            <span className="details-tag"><span className="status-dot" /> LOCAL DATA</span>
          </div>

          <section className="details-grid">
            <article className="detail-card processor-card">
              <div className="card-heading"><span className="detail-icon violet"><Cpu size={17} /></span><span>PROCESSOR</span><ArrowUpRight size={15} className="card-arrow" /></div>
              <h4>{device?.cpuBrand ?? "Detecting processor…"}</h4>
              <p className="muted">{device?.cpuName ?? "System information will appear shortly"}</p>
              <div className="detail-footer"><span>{device?.cpuCores ?? "—"} logical cores</span><span>{device ? `${device.cpuFrequencyMhz.toLocaleString()} MHz` : "—"}</span></div>
            </article>
            <article className="detail-card os-card">
              <div className="card-heading"><span className="detail-icon blue"><Monitor size={17} /></span><span>OPERATING SYSTEM</span><ArrowUpRight size={15} className="card-arrow" /></div>
              <h4>{device?.osName ?? "Detecting operating system…"}</h4>
              <p className="muted">{device?.osVersion ?? "System information will appear shortly"}</p>
              <div className="detail-footer"><span>Kernel</span><span>{device?.kernelVersion ?? "—"}</span></div>
            </article>
          </section>
          <div className="section-heading network-heading" id="network">
            <div><h3>Network activity</h3><p>Live transfer rates across active interfaces.</p></div>
            <span className="volume-count"><span className="status-dot" /> LIVE</span>
          </div>
          <NetworkMonitor rates={networkRates} history={networkHistory} />

          <div className="section-heading power-heading" id="power">
            <div><h3>Power &amp; thermals</h3><p>Battery health and temperatures reported by your device.</p></div>
            <span className="volume-count">{energy?.batteries.length ?? 0} BATTERIES</span>
          </div>
          <section className="energy-grid">
            <article className="energy-card">
              <div className="card-heading"><span className="detail-icon mint"><BatteryCharging size={17} /></span><span>BATTERY</span></div>
              {energy?.batteries.length ? energy.batteries.map((battery, index) => (
                <div className="battery-item" key={`${battery.model ?? battery.vendor ?? "battery"}-${index}`}>
                  <div className="battery-main">
                    <strong>{battery.model || battery.vendor || `Battery ${index + 1}`}</strong>
                    <span>{battery.state} · {Math.round(battery.chargePercent)}%</span>
                  </div>
                  <div className="battery-track"><div style={{ width: `${clampPercent(battery.chargePercent)}%` }} /></div>
                  <div className="battery-meta">
                    <span>{battery.energyWh.toFixed(1)} / {battery.energyFullWh.toFixed(1)} Wh</span>
                    <span>{battery.cycleCount === null ? "Cycle count unavailable" : `${battery.cycleCount} cycles`}</span>
                  </div>
                  <div className="battery-meta">
                    <span>{battery.healthPercent.toFixed(0)}% health</span>
                    <span>{battery.temperatureC === null ? "Temperature unavailable" : `${battery.temperatureC.toFixed(1)}°C`}</span>
                  </div>
                </div>
              )) : (
                <p className="energy-empty">
                  {energy?.batteryError ? `Battery data unavailable: ${energy.batteryError}` : energy ? "No battery detected on this device." : "Reading battery information…"}
                </p>
              )}
              {energyError && <p className="energy-error" role="alert">Couldn’t load power information: {energyError}</p>}
            </article>
            <article className="energy-card">
              <div className="card-heading"><span className="detail-icon blue"><Thermometer size={17} /></span><span>TEMPERATURE SENSORS</span></div>
              {energy?.temperatures.length ? energy.temperatures.map((sensor) => (
                <div className="temperature-row" key={sensor.label}>
                  <span>{sensor.label}</span>
                  <strong>{sensor.temperatureC.toFixed(1)}°C</strong>
                  <small>{sensor.maxC === null ? "Max unavailable" : `Max ${sensor.maxC.toFixed(0)}°C`}</small>
                </div>
              )) : <p className="energy-empty">{energy ? "No temperature sensors reported by this device." : "Reading temperature sensors…"}</p>}
            </article>
          </section>

          <div className="section-heading storage-heading" id="storage">
            <div><h3>Storage</h3><p>Space across your mounted volumes.</p></div>
            <span className="volume-count">{device?.disks.length ?? 0} VOLUMES</span>
          </div>
          <section className="storage-card">
            {device?.disks.length ? device.disks.map((disk) => {
              const used = disk.totalSpace - disk.availableSpace;
              const percent = percentOf(used, disk.totalSpace);
              return (
                <button
                  className="volume-row volume-row-clickable"
                  type="button"
                  key={`${disk.mountPoint}-${disk.name}`}
                  aria-haspopup="dialog"
                  aria-label={`View storage details for ${disk.mountPoint || disk.name || "volume"}`}
                  onClick={() => {
                    setSelectedDisk(disk);
                    setDetailPanel("volume");
                  }}
                >
                  <div className="volume-icon"><HardDrive size={17} /></div>
                  <div className="volume-main">
                    <div className="volume-title"><strong>{disk.mountPoint || disk.name || "Volume"}</strong><span>{disk.fileSystem || "Local disk"}</span></div>
                    <div className="volume-track"><div className="volume-fill" style={{ width: `${percent}%` }} /></div>
                  </div>
                  <div className="volume-space"><strong>{formatGiB(used)} <span>/ {formatGiB(disk.totalSpace)}</span></strong><small>{formatGiB(disk.availableSpace)} available</small></div>
                </button>
              );
            }) : <div className="empty-storage"><HardDrive size={18} /> Storage volumes will appear here</div>}
          </section>

          <div className="section-heading activity-heading" id="activity">
            <div><h3>Activity monitor</h3><p>All running processes, refreshed every {refreshInterval === 1000 ? "1 second" : `${refreshInterval / 1000} seconds`}.</p></div>
            <span className="volume-count"><span className="status-dot" /> {device?.processCount ?? 0} PROCESSES</span>
          </div>
          <section className="process-card" aria-label="Running processes">
            <div className="process-toolbar">
              <label className="process-search">
                <Search size={14} />
                <input
                  type="search"
                  placeholder="Filter processes…"
                  value={processQuery}
                  onChange={(event) => setProcessQuery(event.target.value)}
                  aria-label="Filter processes by name or PID"
                />
              </label>
              <label className="process-sort">SORT BY
                <select value={processSort} onChange={(event) => setProcessSort(event.currentTarget.value === "memory" ? "memory" : "cpu")}>
                  <option value="cpu">CPU usage</option>
                  <option value="memory">Memory usage</option>
                </select>
              </label>
            </div>
            <div className="process-table-wrap">
              <table className="process-table">
                <thead>
                  <tr><th>PROCESS</th><th>PID</th><th>CPU</th><th>MEMORY</th><th>STATUS</th></tr>
                </thead>
                <tbody>
                  {visibleProcesses.map((process) => (
                    <tr key={process.pid}>
                      <td className="process-name">
                        <button
                          className="process-name-button"
                          type="button"
                          title={`View details for ${process.name || "process"} (PID ${process.pid})`}
                          aria-haspopup="dialog"
                          onClick={() => {
                            setSelectedProcess(process);
                            setDetailPanel("process");
                          }}
                        >
                          {process.name || "Unknown process"}
                        </button>
                      </td>
                      <td className="process-pid">{process.pid}</td>
                      <td>
                        <div className="process-cpu">
                          <span>{process.cpuUsage.toFixed(1)}%</span>
                          <span className="process-bar"><span style={{ width: `${clampPercent(process.cpuUsage)}%` }} /></span>
                        </div>
                      </td>
                      <td className="process-memory">
                        <strong>{formatProcessMemory(process.memoryUsage)}</strong>
                        <span>{percentOf(process.memoryUsage, device?.memoryTotal ?? 0).toFixed(1)}%</span>
                      </td>
                      <td><span className={`process-status ${process.status.toLowerCase()}`}>{process.status}</span></td>
                    </tr>
                  ))}
                  {!visibleProcesses.length && (
                    <tr><td className="process-empty" colSpan={5}>{device?.processes.length ? "No processes match your filter." : "Waiting for process information…"}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="process-footnote">
              <span>Showing {visibleProcesses.length} of {device?.processCount ?? 0} processes</span>
              <span>Sorted by {processSort === "cpu" ? "CPU usage" : "memory usage"}</span>
            </div>
          </section>

          <div className="section-heading recordings-heading" id="recordings">
            <div>
              <h3>Activity recordings</h3>
              <p>Save system, process, storage, network, battery, and thermal snapshots locally.</p>
            </div>
            <button
              className={`record-button ${activeRecording ? "recording" : ""}`}
              type="button"
              onClick={() => void toggleRecording()}
              disabled={recordingBusy}
            >
              {activeRecording ? <Pause size={14} /> : <Play size={14} />}
              {recordingBusy ? "Saving…" : activeRecording ? "Stop recording" : "Record activity"}
            </button>
          </div>
          <section className="recordings-card" aria-label="Activity recordings">
            <div className="recordings-list">
              <div className="recordings-list-heading">
                <strong>SAVED RECORDINGS</strong>
                <span>{recordings.length}</span>
              </div>
              {recordings.length ? recordings.map((recording) => (
                <button
                  type="button"
                  className={`recording-list-item ${selectedRecordingId === recording.id ? "selected" : ""}`}
                  key={recording.id}
                  onClick={() => setSelectedRecordingId(recording.id)}
                >
                  <span className={`recording-state-dot ${recording.endedAt === null ? "live" : ""}`} />
                  <span className="recording-list-copy">
                    <strong>{recording.title}</strong>
                    <small>{formatRecordedAt(recording.startedAt)}</small>
                    <small>{recording.sampleCount.toLocaleString()} samples · {formatUptime(Math.max(0, ((recording.endedAt ?? Date.now()) - recording.startedAt) / 1000))}</small>
                  </span>
                  <ChevronRight size={14} />
                </button>
              )) : (
                <div className="recordings-empty"><Activity size={18} /><span>No recordings yet. Start one to capture device activity.</span></div>
              )}
            </div>

            <div className="recording-detail">
              {recordingDetail ? (
                <>
                  <div className="recording-detail-header">
                    <div>
                      <span className={`recording-status ${recordingDetail.recording.endedAt === null ? "live" : ""}`}>
                        <span className="status-dot" /> {recordingDetail.recording.endedAt === null ? "RECORDING" : "SAVED"}
                      </span>
                      <h4>{recordingDetail.recording.title}</h4>
                      <p>{formatRecordedAt(recordingDetail.recording.startedAt)} · {recordingDetail.totalSystemSamples.toLocaleString()} system snapshots</p>
                    </div>
                    <div className="recording-export-actions">
                      <button
                        type="button"
                        disabled={exporting || recordingDetail.recording.endedAt === null}
                        onClick={() => void exportRecording(recordingDetail.recording, "csv")}
                        title="Export as CSV"
                      >
                        <Download size={13} /> CSV
                      </button>
                      <button
                        type="button"
                        disabled={exporting || recordingDetail.recording.endedAt === null}
                        onClick={() => void exportRecording(recordingDetail.recording, "xlsx")}
                        title="Export as Excel workbook"
                      >
                        <FileSpreadsheet size={13} /> XLSX
                      </button>
                    </div>
                  </div>
                  {recordingDetail.samples.length ? (
                    <>
                      <div className="recording-charts">
                        <RecordingMetric
                          label="CPU"
                          unit="%"
                          values={recordingDetail.samples.map((sample) => sample.snapshot.cpuUsage)}
                          color="#a995ff"
                        />
                        <RecordingMetric
                          label="MEMORY"
                          unit="%"
                          values={recordingDetail.samples.map((sample) => percentOf(sample.snapshot.memoryUsed, sample.snapshot.memoryTotal))}
                          color="#79b8ff"
                        />
                      </div>
                      <div className="recording-sample-meta">
                        <span><strong>{recordingDetail.samples.length}</strong> recent snapshots shown</span>
                        <span>Latest {formatRecordedAt(recordingDetail.samples[recordingDetail.samples.length - 1].sampledAt)}</span>
                      </div>
                      {latestRecordedEnergy && (
                        <div className="recorded-energy">
                          <div className="recorded-process-heading">
                            <strong>POWER &amp; THERMALS</strong>
                            <span>{formatRecordedAt(latestRecordedEnergy.sampledAt)}</span>
                          </div>
                          <div className="recorded-energy-values">
                            {latestRecordedEnergy.snapshot.batteries.map((battery, index) => (
                              <span key={`battery-${index}`}>
                                <BatteryCharging size={12} /> {battery.model || battery.vendor || `Battery ${index + 1}`} · {battery.chargePercent.toFixed(0)}%
                              </span>
                            ))}
                            {latestRecordedEnergy.snapshot.temperatures.map((sensor) => (
                              <span key={`temperature-${sensor.label}`}>
                                <Thermometer size={12} /> {sensor.label} · {sensor.temperatureC.toFixed(1)}°C
                              </span>
                            ))}
                            {!latestRecordedEnergy.snapshot.batteries.length && !latestRecordedEnergy.snapshot.temperatures.length && (
                              <span>No battery or temperature readings were reported.</span>
                            )}
                          </div>
                        </div>
                      )}
                      <div className="recorded-processes">
                        <div className="recorded-process-heading"><strong>PROCESS SNAPSHOT</strong><span>TOP CPU</span></div>
                        {[...(recordingDetail.samples[recordingDetail.samples.length - 1].snapshot.processes)]
                          .sort((left, right) => right.cpuUsage - left.cpuUsage)
                          .slice(0, 6)
                          .map((process) => (
                            <div className="recorded-process-row" key={`${process.pid}-${process.startedAt}`}>
                              <span>{process.name || "Unknown process"} <small>PID {process.pid}</small></span>
                              <strong>{process.cpuUsage.toFixed(1)}%</strong>
                              <span>{formatProcessMemory(process.memoryUsage)}</span>
                            </div>
                          ))}
                      </div>
                    </>
                  ) : <div className="recordings-empty detail-empty"><Activity size={18} /><span>Waiting for the first system snapshot…</span></div>}
                </>
              ) : recordings.length ? (
                <div className="recordings-empty detail-empty"><RefreshCw size={17} /> Loading recording details…</div>
              ) : (
                <div className="recordings-empty detail-empty"><Check size={18} /><span>Recordings remain on this device and can be exported whenever you need them.</span></div>
              )}
            </div>
          </section>

          <footer className="page-footer"><span><Wifi size={13} /> Running entirely on your device</span><span>RoryMetrics <b>·</b> No data leaves this machine</span></footer>
        </div>
      </section>
    </main>
  );
}

function MetricCard({
  icon,
  label,
  value,
  detail,
  percent,
  tone,
  history = [],
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail: string;
  percent: number;
  tone: string;
  history?: number[];
  onClick: () => void;
}) {
  const progress = clampPercent(percent);
  return (
    <button className="metric-card metric-card-clickable" type="button" onClick={onClick} aria-haspopup="dialog">
      <div className="metric-top">
        <span className={`metric-icon ${tone}`}>{icon}</span>
        <span className="metric-label">{label}</span>
        <span className="metric-live"><span className="status-dot" /> LIVE</span>
      </div>
      <div className="metric-value">{value}</div>
      <div className="metric-detail">{detail}</div>
      <div className="metric-bottom">
        <div className="progress-track"><div className={`progress-fill ${tone}`} style={{ width: `${progress}%` }} /></div>
        {history.length > 1 ? <Sparkline values={history} /> : <span className="metric-percent">{Math.round(progress)}%</span>}
      </div>
    </button>
  );
}

function RecordingMetric({ label, unit, values, color }: { label: string; unit: string; values: number[]; color: string }) {
  const maximum = Math.max(100, ...values);
  const points = values.map((value, index) => {
    const x = values.length < 2 ? 0 : (index / (values.length - 1)) * 100;
    const y = 31 - (clampPercent(value / maximum * 100) / 100) * 27;
    return `${x},${y}`;
  }).join(" ");
  const current = values[values.length - 1] ?? 0;
  const peak = Math.max(0, ...values);

  return (
    <article className="recording-metric">
      <div className="recording-metric-heading">
        <span>{label}</span>
        <strong>{current.toFixed(1)}{unit}</strong>
      </div>
      <svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-label={`${label} recorded over time`}>
        <polyline points={points} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="recording-metric-footer"><span>Peak {peak.toFixed(1)}{unit}</span><span>{values.length} samples</span></div>
    </article>
  );
}

function NetworkMonitor({ rates, history }: { rates: NetworkRate[]; history: NetworkHistoryPoint[] }) {
  const received = rates.reduce((sum, item) => sum + item.receivedPerSecond, 0);
  const transmitted = rates.reduce((sum, item) => sum + item.transmittedPerSecond, 0);
  const activeInterfaces = rates.filter((item) => item.receivedPerSecond > 0 || item.transmittedPerSecond > 0);

  return (
    <section className="network-card" aria-label="Network transfer activity">
      <div className="network-summary">
        <div className="network-stat"><span className="network-stat-icon incoming">↓</span><div><small>RECEIVING</small><strong>{formatRate(received)}</strong></div></div>
        <div className="network-stat"><span className="network-stat-icon outgoing">↑</span><div><small>SENDING</small><strong>{formatRate(transmitted)}</strong></div></div>
        <div className="network-chart">
          {history.length > 1 ? <NetworkSparkline history={history} /> : <span>Collecting rate samples…</span>}
          <div className="network-legend"><span>↓ Receive</span><span>↑ Send</span></div>
        </div>
      </div>
      <div className="network-interface-heading"><span>INTERFACE</span><span>RECEIVED</span><span>SENT</span></div>
      {rates.length ? rates.map((item) => (
        <div className="network-interface-row" key={item.name}>
          <span><span className="interface-dot" />{item.name}</span>
          <strong>{formatRate(item.receivedPerSecond)}</strong>
          <strong>{formatRate(item.transmittedPerSecond)}</strong>
        </div>
      )) : <div className="network-empty"><Wifi size={16} /> No network interfaces detected.</div>}
      {rates.length > 0 && activeInterfaces.length === 0 && <div className="network-idle">All interfaces currently idle.</div>}
    </section>
  );
}

function NetworkSparkline({ history }: { history: NetworkHistoryPoint[] }) {
  const maximum = Math.max(1, ...history.flatMap((point) => [point.received, point.transmitted]));
  const line = (key: keyof NetworkHistoryPoint) => history.map((point, index) => {
    const x = history.length === 1 ? 0 : (index / (history.length - 1)) * 100;
    const y = 28 - (point[key] / maximum) * 24;
    return `${x},${y}`;
  }).join(" ");

  return (
    <svg className="network-sparkline" viewBox="0 0 100 30" preserveAspectRatio="none" aria-label="Recent network transfer history">
      <polyline points={line("received")} fill="none" stroke="#77c9a5" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <polyline points={line("transmitted")} fill="none" stroke="#8da8ff" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function LargestItemsList({
  title,
  items,
  root,
  onOpen,
}: {
  title: string;
  items: LargestItem[];
  root: string;
  onOpen?: (path: string) => void;
}) {
  const maximum = Math.max(1, ...items.map((item) => item.size));
  const relativePath = (path: string) => path.slice(root.length).replace(/^[/\\]/, "") || path;

  return (
    <div className="largest-list">
      <h4>{title}</h4>
      {items.length ? items.map((item) => {
        const content = (
          <>
            <span className="largest-name" title={item.path}>{relativePath(item.path)}</span>
            <span className="largest-size">{formatFileSize(item.size)}</span>
            <span className="largest-bar"><span style={{ width: `${percentOf(item.size, maximum)}%` }} /></span>
          </>
        );
        return onOpen ? (
          <button type="button" className="largest-item largest-item-button" key={item.path} onClick={() => onOpen(item.path)}>{content}</button>
        ) : (
          <div className="largest-item" key={item.path}>{content}</div>
        );
      }) : <p className="largest-empty">No items found.</p>}
    </div>
  );
}

function DirectoryBrowser({
  disk,
  sortBy,
  onSortByChange,
  showHidden,
  onShowHiddenChange,
}: {
  disk: DiskInfo;
  sortBy: DirectorySort;
  onSortByChange: (sort: DirectorySort) => void;
  showHidden: boolean;
  onShowHiddenChange: (show: boolean) => void;
}) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [filter, setFilter] = useState("");
  const [directoriesOnly, setDirectoriesOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<DirectoryAnalysis | null>(null);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadDirectory = useCallback(async (path: string) => {
    setLoading(true);
    setShowAnalysis(false);
    try {
      const current = await invoke<DirectoryListing>("list_directory", {
        mountPoint: disk.mountPoint,
        path,
      });
      setListing(current);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [disk.mountPoint]);

  useEffect(() => {
    void loadDirectory(disk.mountPoint);
  }, [disk.mountPoint, loadDirectory]);

  useEffect(() => {
    const handleShortcuts = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditing = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable);
      if (event.key === "/" && !isEditing) {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === "Backspace" && !isEditing && listing?.parentPath) {
        event.preventDefault();
        void loadDirectory(listing.parentPath);
      }
    };
    window.addEventListener("keydown", handleShortcuts);
    return () => window.removeEventListener("keydown", handleShortcuts);
  }, [listing?.parentPath, loadDirectory]);

  const visibleEntries = useMemo(() => {
    const query = filter.trim();
    return (listing?.entries ?? [])
      .filter((entry) => showHidden || !entry.name.startsWith("."))
      .filter((entry) => !directoriesOnly || entry.isDirectory)
      .map((entry) => ({ entry, score: query ? fuzzyScore(entry.name, query) : 0 }))
      .filter((item) => item.score !== null)
      .sort((left, right) => {
        if (left.entry.isDirectory !== right.entry.isDirectory) return left.entry.isDirectory ? -1 : 1;
        if (query && left.score !== right.score) return (left.score ?? 0) - (right.score ?? 0);
        if (sortBy === "size") return right.entry.size - left.entry.size;
        if (sortBy === "modified") return (right.entry.modifiedAt ?? 0) - (left.entry.modifiedAt ?? 0);
        return left.entry.name.localeCompare(right.entry.name, undefined, { numeric: true, sensitivity: "base" });
      })
      .map(({ entry }) => entry);
  }, [directoriesOnly, filter, listing?.entries, showHidden, sortBy]);

  const analyzeCurrentDirectory = async () => {
    setAnalyzing(true);
    setAnalysisError(null);
    setAnalysis(null);
    setShowAnalysis(true);
    try {
      setAnalysis(await invoke<DirectoryAnalysis>("analyze_directory", {
        mountPoint: disk.mountPoint,
        path: listing?.path ?? disk.mountPoint,
      }));
    } catch (reason) {
      setAnalysisError(reason instanceof Error ? reason.message : String(reason));
      setAnalysis(null);
    } finally {
      setAnalyzing(false);
    }
  };

  const usedSpace = Math.max(0, disk.totalSpace - disk.availableSpace);
  const usage = percentOf(usedSpace, disk.totalSpace);

  return (
    <div className="directory-browser">
      <div className="browser-volume-summary">
        <span className="detail-icon mint"><HardDrive size={16} /></span>
        <div><strong>{disk.fileSystem || "Mounted volume"}</strong><small>{formatGiB(usedSpace)} used of {formatGiB(disk.totalSpace)}</small></div>
        <div className="browser-capacity"><div><span style={{ width: `${usage}%` }} /></div><small>{formatGiB(disk.availableSpace)} free</small></div>
      </div>
      <div className="browser-toolbar">
        <label className="process-search browser-search">
          <Search size={14} />
          <input
            ref={searchRef}
            autoFocus
            type="search"
            placeholder="Fuzzy find files and folders…  /"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            aria-label="Fuzzy search this directory"
          />
        </label>
        <label className="browser-sort">
          <span>SORT</span>
          <select value={sortBy} onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "name" || value === "size" || value === "modified") onSortByChange(value);
          }}>
            <option value="name">Name</option>
            <option value="size">Size</option>
            <option value="modified">Modified</option>
          </select>
        </label>
        <button className={`browser-scan ${analyzing ? "spinning" : ""}`} type="button" disabled={analyzing} onClick={() => void analyzeCurrentDirectory()} title="Find the largest folders and files">
          <Search size={13} /> {analyzing ? "Scanning…" : "Largest items"}
        </button>
      </div>
      <div className="browser-options">
        <button className={`browser-option ${showHidden ? "selected" : ""}`} type="button" aria-pressed={showHidden} onClick={() => onShowHiddenChange(!showHidden)}>
          <Eye size={13} /> Hidden files
        </button>
        <button className={`browser-option ${directoriesOnly ? "selected" : ""}`} type="button" aria-pressed={directoriesOnly} onClick={() => setDirectoriesOnly((value) => !value)}>
          <Folder size={13} /> Directories only
        </button>
        <span className="browser-count">{visibleEntries.length} ITEMS</span>
      </div>
      <div className="browser-navigation">
        <button className="browser-up" type="button" disabled={!listing?.parentPath || loading} onClick={() => listing?.parentPath && void loadDirectory(listing.parentPath)} title="Go up one directory (Backspace)">
          <ArrowLeft size={14} /> Up
        </button>
        <nav className="browser-breadcrumbs" aria-label="Directory path">
          {listing?.breadcrumbs.map((crumb, index) => (
            <span className="browser-crumb" key={crumb.path}>
              {index > 0 && <ChevronRight size={12} />}
              <button type="button" disabled={loading || index === listing.breadcrumbs.length - 1} onClick={() => void loadDirectory(crumb.path)}>{crumb.name}</button>
            </span>
          ))}
        </nav>
        <button className={`browser-reload ${loading ? "spinning" : ""}`} type="button" onClick={() => void loadDirectory(listing?.path ?? disk.mountPoint)} aria-label="Reload this directory" title="Reload directory">
          <RefreshCw size={14} />
        </button>
      </div>
      {showAnalysis && (
        <div className="largest-panel">
          <div className="largest-heading">
            <div><strong>Largest items</strong><small>{analysis ? `${analysis.scannedEntries.toLocaleString()} entries scanned` : "Analyzing this folder…"}</small></div>
            <button type="button" onClick={() => setShowAnalysis(false)} aria-label="Close largest items">×</button>
          </div>
          {analysisError ? <div className="browser-message browser-error" role="alert">{analysisError}</div> : analysis ? (
            <>
              {analysis.truncated && <p className="analysis-warning">Scan limit reached; sizes may be partial.</p>}
              {analysis.inaccessibleDirectories > 0 && <p className="analysis-warning">{analysis.inaccessibleDirectories} directories could not be read.</p>}
              <div className="largest-columns">
                <LargestItemsList title="FOLDERS" items={analysis.largestFolders} root={listing?.path ?? disk.mountPoint} onOpen={(path) => { setShowAnalysis(false); void loadDirectory(path); }} />
                <LargestItemsList title="FILES" items={analysis.largestFiles} root={listing?.path ?? disk.mountPoint} />
              </div>
              <div className="analysis-total">Scanned size: {formatFileSize(analysis.totalSize)}</div>
            </>
          ) : <div className="browser-message">{analyzing ? "Scanning folders and files…" : "No results yet."}</div>}
        </div>
      )}
      {!showAnalysis && <div className="browser-list" aria-busy={loading}>
        {error ? (
          <div className="browser-message browser-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => void loadDirectory(listing?.path ?? disk.mountPoint)}>Retry</button>
          </div>
        ) : !listing && loading ? (
          <div className="browser-message">Loading volume contents…</div>
        ) : visibleEntries.length ? visibleEntries.map((entry) => {
          const contents = (
            <>
              <span className={`browser-entry-icon ${entry.isDirectory ? "folder" : ""}`}>
                {entry.isDirectory ? <Folder size={15} /> : <File size={15} />}
              </span>
              <span className="browser-entry-name" title={entry.name}>{entry.name}</span>
              {entry.isSymlink && <span className="browser-entry-kind">LINK</span>}
              <span className="browser-entry-size">{entry.isDirectory ? "Folder" : formatFileSize(entry.size)}</span>
              <span className="browser-entry-modified">{formatModifiedAt(entry.modifiedAt)}</span>
              {entry.isDirectory && <ChevronRight size={14} className="browser-entry-chevron" />}
            </>
          );
          return entry.isDirectory ? (
            <button className="browser-entry browser-entry-button" type="button" key={entry.path} onClick={() => void loadDirectory(entry.path)}>{contents}</button>
          ) : (
            <div className="browser-entry browser-entry-file" key={entry.path}>{contents}</div>
          );
        }) : (
          <div className="browser-message">{filter ? "No files or folders match that search." : "This directory is empty."}</div>
        )}
      </div>}
      <div className="browser-footer"><span>Fuzzy search · Press / to filter · Backspace to go up</span><span>{listing?.path ?? disk.mountPoint}</span></div>
    </div>
  );
}

function ResourceDetailsModal({
  panel,
  device,
  primaryDisk,
  dialogRef,
  closeButtonRef,
  refreshInterval,
  onRefreshIntervalChange,
  processSort,
  onProcessSortChange,
  directorySort,
  onDirectorySortChange,
  showHidden,
  onShowHiddenChange,
  theme,
  onThemeChange,
  onClose,
  process,
  selectedDisk,
  onRefresh,
}: {
  panel: DetailPanel;
  device: DeviceInfo | null;
  primaryDisk: DiskInfo | null | undefined;
  dialogRef: React.RefObject<HTMLDivElement>;
  closeButtonRef: React.RefObject<HTMLButtonElement>;
  refreshInterval: RefreshInterval;
  onRefreshIntervalChange: (interval: RefreshInterval) => void;
  processSort: "cpu" | "memory";
  onProcessSortChange: (sort: "cpu" | "memory") => void;
  directorySort: DirectorySort;
  onDirectorySortChange: (sort: DirectorySort) => void;
  showHidden: boolean;
  onShowHiddenChange: (show: boolean) => void;
  theme: ColorTheme;
  onThemeChange: (theme: ColorTheme) => void;
  onClose: () => void;
  process: ProcessInfo | null;
  selectedDisk: DiskInfo | null;
  onRefresh: () => Promise<void>;
}) {
  const [confirmTerminate, setConfirmTerminate] = useState(false);
  const [terminating, setTerminating] = useState(false);
  const [processActionMessage, setProcessActionMessage] = useState<string | null>(null);
  const [processActionError, setProcessActionError] = useState<string | null>(null);

  const copyProcessValue = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setProcessActionMessage(`${label} copied to clipboard.`);
      setProcessActionError(null);
    } catch (reason) {
      setProcessActionError(`Could not copy ${label.toLowerCase()}: ${reason instanceof Error ? reason.message : String(reason)}`);
      setProcessActionMessage(null);
    }
  };

  const terminateSelectedProcess = async () => {
    if (!process) return;
    setTerminating(true);
    try {
      await invoke("terminate_process", {
        pid: process.pid,
        expectedName: process.name,
        expectedStartedAt: process.startedAt,
      });
      setProcessActionMessage(`${process.name} (PID ${process.pid}) was terminated.`);
      setProcessActionError(null);
      setConfirmTerminate(false);
      await onRefresh();
    } catch (reason) {
      setProcessActionError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setTerminating(false);
    }
  };

  const title = panel === "process"
    ? process?.name || "Process details"
    : panel === "volume"
      ? `Browse ${selectedDisk?.mountPoint || selectedDisk?.name || "volume"}`
      : {
    cpu: "Processor details",
    memory: "Memory details",
    storage: "Storage details",
    device: "This device",
    preferences: "Preferences",
      }[panel];
  const subtitle = panel === "process"
    ? `Process information · PID ${process?.pid ?? "—"}`
    : panel === "volume"
      ? "Capacity, filesystem, and mount information."
      : {
    cpu: "Per-core activity and processor information.",
    memory: "Physical memory and swap usage.",
    storage: "Capacity and filesystem information for mounted volumes.",
    device: "System identity, software, and hardware summary.",
    preferences: "Customize how RoryMetrics monitors this device.",
    volume: "Navigate folders, filter files, and inspect this volume.",
    process: "Process information.",
      }[panel];

  return (
    <div
      className="detail-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="detail-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="resource-dialog-title"
        tabIndex={-1}
      >
        <div className="detail-dialog-header">
          <div>
            <div className="eyebrow"><span className="eyebrow-line" /> {panel === "process" ? "LIVE PROCESS" : panel === "volume" ? "STORAGE BROWSER" : "DEVICE INFORMATION"}</div>
            <h2 id="resource-dialog-title">{title}</h2>
            <p>{subtitle}</p>
          </div>
          <button ref={closeButtonRef} className="dialog-close" type="button" onClick={onClose} aria-label="Close details">
            <X size={17} />
          </button>
        </div>

        {panel === "preferences" ? (
          <div className="dialog-content preferences-content">
            <label className="preference-row">
              <span><strong>Refresh interval</strong><small>How often live system and process data updates.</small></span>
              <select
                value={refreshInterval}
                onChange={(event) => {
                  const interval = Number(event.currentTarget.value);
                  if (interval === 1000 || interval === 2500 || interval === 5000) onRefreshIntervalChange(interval);
                }}
              >
                <option value={1000}>1 second</option>
                <option value={2500}>2.5 seconds</option>
                <option value={5000}>5 seconds</option>
              </select>
            </label>
            <label className="preference-row">
              <span><strong>Process list sorting</strong><small>Default order for the activity monitor.</small></span>
              <select value={processSort} onChange={(event) => onProcessSortChange(event.currentTarget.value === "memory" ? "memory" : "cpu")}>
                <option value="cpu">CPU usage</option>
                <option value="memory">Memory usage</option>
              </select>
            </label>
            <label className="preference-row">
              <span><strong>File browser sorting</strong><small>Default order in volume listings.</small></span>
              <select value={directorySort} onChange={(event) => {
                const value = event.currentTarget.value;
                if (value === "name" || value === "size" || value === "modified") onDirectorySortChange(value);
              }}>
                <option value="name">Name</option>
                <option value="size">Size</option>
                <option value="modified">Modified</option>
              </select>
            </label>
            <label className="preference-row">
              <span><strong>Show hidden files</strong><small>Include dotfiles in volume browsers.</small></span>
              <input className="preference-checkbox" type="checkbox" checked={showHidden} onChange={(event) => onShowHiddenChange(event.currentTarget.checked)} />
            </label>
            <label className="preference-row">
              <span><strong>Appearance</strong><small>Choose the dashboard color theme.</small></span>
              <select value={theme} onChange={(event) => onThemeChange(event.currentTarget.value === "light" ? "light" : "dark")}>
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </label>
            <p className="preferences-note">Changes are saved on this device.</p>
          </div>
        ) : panel === "process" && process ? (
          <div className="dialog-content">
            <div className="dialog-stat-grid">
              <DetailStat label="PROCESS ID" value={String(process.pid)} />
              <DetailStat label="STATUS" value={process.status} />
              <DetailStat label="CPU USAGE" value={`${process.cpuUsage.toFixed(1)}%`} />
              <DetailStat label="RESIDENT MEMORY" value={`${formatProcessMemory(process.memoryUsage)} · ${percentOf(process.memoryUsage, device?.memoryTotal ?? 0).toFixed(1)}%`} />
              <DetailStat label="VIRTUAL MEMORY" value={formatProcessMemory(process.virtualMemory)} />
              <DetailStat label="PARENT PROCESS" value={process.parentPid === null ? "Unavailable" : String(process.parentPid)} />
              <DetailStat label="STARTED" value={formatProcessStart(process.startedAt)} />
            </div>
            <ProcessPath label="EXECUTABLE" value={process.executable ?? "Not available"} />
            <ProcessPath label="WORKING DIRECTORY" value={process.workingDirectory ?? "Not available"} />
            <div className="process-actions">
              <button type="button" className="process-action-button" onClick={() => void copyProcessValue("PID", String(process.pid))}><Clipboard size={13} /> Copy PID</button>
              <button type="button" className="process-action-button" disabled={!process.executable} onClick={() => process.executable && void copyProcessValue("Executable path", process.executable)}><Clipboard size={13} /> Copy path</button>
              <button type="button" className="process-action-button danger" onClick={() => { setConfirmTerminate(true); setProcessActionError(null); setProcessActionMessage(null); }}><Ban size={13} /> End process</button>
            </div>
            {confirmTerminate && (
              <div className="process-confirmation" role="alert">
                <p>End <strong>{process.name}</strong> (PID {process.pid})? Unsaved work may be lost.</p>
                <div>
                  <button type="button" className="process-action-button" disabled={terminating} onClick={() => setConfirmTerminate(false)}>Cancel</button>
                  <button type="button" className="process-action-button danger" disabled={terminating} onClick={() => void terminateSelectedProcess()}>{terminating ? "Ending…" : "Confirm end"}</button>
                </div>
              </div>
            )}
            {processActionMessage && <p className="process-action-message" role="status">{processActionMessage}</p>}
            {processActionError && <p className="process-action-error" role="alert">{processActionError}</p>}
            <p className="process-detail-note">Process details are read locally. Command-line arguments are not collected.</p>
          </div>
        ) : panel === "process" ? (
          <div className="dialog-loading">Process details are no longer available.</div>
        ) : panel === "volume" && selectedDisk ? (
          <DirectoryBrowser
            disk={selectedDisk}
            sortBy={directorySort}
            onSortByChange={onDirectorySortChange}
            showHidden={showHidden}
            onShowHiddenChange={onShowHiddenChange}
          />
        ) : panel === "volume" ? (
          <div className="dialog-loading">Volume details are no longer available.</div>
        ) : !device ? (
          <div className="dialog-loading">Waiting for device information…</div>
        ) : panel === "device" ? (
          <div className="dialog-content">
            <div className="dialog-stat-grid device-stat-grid">
              <DetailStat label="DEVICE NAME" value={device.hostname} />
              <DetailStat label="OPERATING SYSTEM" value={device.osName} />
              <DetailStat label="OS VERSION" value={device.osVersion} />
              <DetailStat label="KERNEL" value={device.kernelVersion} />
              <DetailStat label="UPTIME" value={formatUptime(device.uptimeSeconds)} />
              <DetailStat label="PROCESSOR" value={device.cpuBrand} />
              <DetailStat label="MEMORY" value={`${formatGiB(device.memoryUsed)} / ${formatGiB(device.memoryTotal)}`} />
              <DetailStat label="LOGICAL CORES" value={String(device.cpuCores)} />
            </div>
            <div className="device-overview-footer">
              <span><Activity size={14} /> {device.processCount} running processes</span>
              <span><HardDrive size={14} /> {device.disks.length} mounted volumes</span>
            </div>
            <p className="device-privacy-note"><ShieldCheck size={14} /> This information is collected locally and stays on this device.</p>
          </div>
        ) : panel === "cpu" ? (
          <div className="dialog-content">
            <div className="dialog-stat-grid">
              <DetailStat label="PROCESSOR" value={device.cpuBrand} />
              <DetailStat label="CURRENT LOAD" value={`${device.cpuUsage.toFixed(1)}%`} />
              <DetailStat label="LOGICAL CORES" value={String(device.cpuCores)} />
              <DetailStat label="CURRENT FREQUENCY" value={`${device.cpuFrequencyMhz.toLocaleString()} MHz`} />
            </div>
            <div className="dialog-section-title"><h3>Core activity</h3><span>{device.cores.length} cores</span></div>
            <div className="core-list">
              {device.cores.map((core, index) => (
                <div className="core-row" key={`${core.name}-${index}`}>
                  <span className="core-name">{core.name || `Core ${index + 1}`}</span>
                  <span className="core-frequency">{core.frequencyMhz.toLocaleString()} MHz</span>
                  <div className="core-track"><div style={{ width: `${clampPercent(core.usage)}%` }} /></div>
                  <strong>{core.usage.toFixed(1)}%</strong>
                </div>
              ))}
            </div>
          </div>
        ) : panel === "memory" ? (
          <div className="dialog-content">
            <div className="memory-overview">
              <div className="memory-ring" style={{ "--usage": `${percentOf(device.memoryUsed, device.memoryTotal)}%` } as React.CSSProperties}>
                <div><strong>{Math.round(percentOf(device.memoryUsed, device.memoryTotal))}%</strong><span>IN USE</span></div>
              </div>
              <div className="memory-values">
                <DetailStat label="TOTAL MEMORY" value={formatGiB(device.memoryTotal)} />
                <DetailStat label="IN USE" value={formatGiB(device.memoryUsed)} />
                <DetailStat label="AVAILABLE" value={formatGiB(device.memoryAvailable)} />
              </div>
            </div>
            <div className="dialog-section-title"><h3>Swap memory</h3><span>{device.swapTotal ? `${percentOf(device.swapUsed, device.swapTotal).toFixed(1)}% used` : "Not available"}</span></div>
            <div className="swap-track"><div style={{ width: `${percentOf(device.swapUsed, device.swapTotal)}%` }} /></div>
            <div className="swap-labels"><span>{formatGiB(device.swapUsed)} used</span><span>{formatGiB(device.swapTotal)} total</span></div>
          </div>
        ) : (
          <div className="dialog-content storage-detail-list">
            {device.disks.length ? device.disks.map((disk) => {
              const used = Math.max(0, disk.totalSpace - disk.availableSpace);
              const percent = percentOf(used, disk.totalSpace);
              return (
                <article className="storage-detail-volume" key={`${disk.mountPoint}-${disk.name}`}>
                  <div className="storage-detail-heading">
                    <span className="detail-icon mint"><HardDrive size={17} /></span>
                    <div><strong>{disk.mountPoint || disk.name || "Volume"}</strong><small>{disk.name || disk.mountPoint}</small></div>
                    <b>{Math.round(percent)}% used</b>
                  </div>
                  <div className="storage-detail-track"><div style={{ width: `${percent}%` }} /></div>
                  <div className="storage-detail-meta">
                    <span>{formatGiB(used)} used of {formatGiB(disk.totalSpace)}</span>
                    <span>{formatGiB(disk.availableSpace)} available</span>
                  </div>
                  <div className="storage-detail-meta filesystem-row">
                    <span>Filesystem</span><span>{disk.fileSystem || "Unknown"}</span>
                  </div>
                </article>
              );
            }) : <div className="dialog-loading">No mounted volumes were found.</div>}
            {primaryDisk && <p className="storage-primary-note">Primary volume: {primaryDisk.mountPoint || primaryDisk.name}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function DetailStat({ label, value }: { label: string; value: string }) {
  return <div className="detail-stat"><span>{label}</span><strong title={value}>{value}</strong></div>;
}

function ProcessPath({ label, value }: { label: string; value: string }) {
  return (
    <div className="process-path">
      <span>{label}</span>
      <code title={value}>{value}</code>
    </div>
  );
}

function Sparkline({ values }: { values: number[] }) {
  const points = values.map((value, index) => {
    const x = values.length === 1 ? 0 : (index / (values.length - 1)) * 100;
    const y = 28 - (clampPercent(value) / 100) * 24;
    return `${x},${y}`;
  }).join(" ");
  return (
    <svg className="sparkline" viewBox="0 0 100 30" preserveAspectRatio="none" aria-label="Recent processor usage">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default App;
