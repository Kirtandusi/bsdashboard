#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rusqlite::{params, Connection};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use sysinfo::{Components, Disks, Networks, System};
use tauri::{Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceInfo {
    hostname: String,
    os_name: String,
    os_version: String,
    kernel_version: String,
    uptime_seconds: u64,
    cpu_name: String,
    cpu_brand: String,
    cpu_frequency_mhz: u64,
    cpu_cores: usize,
    cpu_usage: f32,
    cores: Vec<CpuCoreInfo>,
    memory_total: u64,
    memory_used: u64,
    memory_available: u64,
    swap_total: u64,
    swap_used: u64,
    process_count: usize,
    processes: Vec<ProcessInfo>,
    disks: Vec<DiskInfo>,
    networks: Vec<NetworkInfo>,
    recording_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkInfo {
    name: String,
    received: u64,
    transmitted: u64,
    total_received: u64,
    total_transmitted: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnergyInfo {
    batteries: Vec<BatteryInfo>,
    battery_error: Option<String>,
    temperatures: Vec<TemperatureInfo>,
    recording_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatteryInfo {
    charge_percent: f32,
    state: String,
    health_percent: f32,
    temperature_c: Option<f32>,
    energy_wh: f32,
    energy_full_wh: f32,
    cycle_count: Option<u32>,
    vendor: Option<String>,
    model: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TemperatureInfo {
    label: String,
    temperature_c: f32,
    max_c: Option<f32>,
    critical_c: Option<f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSummary {
    id: i64,
    title: String,
    started_at: i64,
    ended_at: Option<i64>,
    sample_count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordedSample {
    sampled_at: i64,
    kind: String,
    snapshot: serde_json::Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingDetail {
    recording: RecordingSummary,
    total_system_samples: i64,
    samples: Vec<RecordedSample>,
    energy_samples: Vec<RecordedSample>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CpuCoreInfo {
    name: String,
    usage: f32,
    frequency_mhz: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessInfo {
    pid: u32,
    name: String,
    cpu_usage: f32,
    memory_usage: u64,
    virtual_memory: u64,
    status: String,
    parent_pid: Option<u32>,
    started_at: u64,
    executable: Option<String>,
    working_directory: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiskInfo {
    name: String,
    mount_point: String,
    file_system: String,
    total_space: u64,
    available_space: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectoryListing {
    path: String,
    parent_path: Option<String>,
    breadcrumbs: Vec<DirectoryBreadcrumb>,
    entries: Vec<DirectoryEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectoryBreadcrumb {
    name: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectoryEntry {
    name: String,
    path: String,
    is_directory: bool,
    is_symlink: bool,
    size: u64,
    modified_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectoryAnalysis {
    path: String,
    total_size: u64,
    scanned_entries: usize,
    inaccessible_directories: usize,
    truncated: bool,
    largest_files: Vec<LargestItem>,
    largest_folders: Vec<LargestItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LargestItem {
    name: String,
    path: String,
    size: u64,
}

struct ScanState {
    scanned_entries: usize,
    inaccessible_directories: usize,
    truncated: bool,
    largest_files: Vec<LargestItem>,
    largest_folders: Vec<LargestItem>,
}

#[tauri::command]
fn get_device_info(
    system: State<'_, Mutex<System>>,
    networks: State<'_, Mutex<Networks>>,
    database: State<'_, Mutex<Connection>>,
    active_recording: State<'_, Mutex<Option<i64>>>,
) -> Result<DeviceInfo, String> {
    let mut system = system
        .lock()
        .map_err(|error| format!("Could not read system information: {error}"))?;
    let mut networks = networks
        .lock()
        .map_err(|error| format!("Could not read network information: {error}"))?;

    system.refresh_cpu_all();
    system.refresh_memory();
    system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    networks.refresh(true);

    let cpu = system.cpus().first();
    let mut processes = system
        .processes()
        .iter()
        .map(|(pid, process)| ProcessInfo {
            pid: pid.as_u32(),
            name: process.name().to_string_lossy().into_owned(),
            cpu_usage: process.cpu_usage(),
            memory_usage: process.memory(),
            virtual_memory: process.virtual_memory(),
            status: format!("{:?}", process.status()),
            parent_pid: process.parent().map(|parent| parent.as_u32()),
            started_at: process.start_time(),
            executable: process
                .exe()
                .map(|path| path.to_string_lossy().into_owned()),
            working_directory: process
                .cwd()
                .map(|path| path.to_string_lossy().into_owned()),
        })
        .collect::<Vec<_>>();
    processes.sort_by(|left, right| right.cpu_usage.total_cmp(&left.cpu_usage));
    let process_count = processes.len();
    let cores = system
        .cpus()
        .iter()
        .map(|cpu| CpuCoreInfo {
            name: cpu.name().to_owned(),
            usage: cpu.cpu_usage(),
            frequency_mhz: cpu.frequency(),
        })
        .collect();

    let disks = Disks::new_with_refreshed_list()
        .iter()
        .map(|disk| DiskInfo {
            name: disk.name().to_string_lossy().into_owned(),
            mount_point: disk.mount_point().to_string_lossy().into_owned(),
            file_system: disk.file_system().to_string_lossy().into_owned(),
            total_space: disk.total_space(),
            available_space: disk.available_space(),
        })
        .collect();
    let network_interfaces = networks
        .iter()
        .map(|(name, network)| NetworkInfo {
            name: name.clone(),
            received: network.received(),
            transmitted: network.transmitted(),
            total_received: network.total_received(),
            total_transmitted: network.total_transmitted(),
        })
        .collect();

    let mut device = DeviceInfo {
        hostname: System::host_name().unwrap_or_else(|| "Unknown device".into()),
        os_name: System::name().unwrap_or_else(|| "Unknown OS".into()),
        os_version: System::long_os_version().unwrap_or_else(|| "Version unavailable".into()),
        kernel_version: System::kernel_version().unwrap_or_else(|| "Unavailable".into()),
        uptime_seconds: System::uptime(),
        cpu_name: cpu
            .map(|cpu| cpu.name().to_owned())
            .unwrap_or_else(|| "CPU unavailable".into()),
        cpu_brand: cpu
            .map(|cpu| cpu.brand().to_owned())
            .unwrap_or_else(|| "Unknown processor".into()),
        cpu_frequency_mhz: cpu.map(|cpu| cpu.frequency()).unwrap_or_default(),
        cpu_cores: system.cpus().len(),
        cpu_usage: system.global_cpu_usage(),
        cores,
        memory_total: system.total_memory(),
        memory_used: system.used_memory(),
        memory_available: system.available_memory(),
        swap_total: system.total_swap(),
        swap_used: system.used_swap(),
        process_count,
        processes,
        disks,
        networks: network_interfaces,
        recording_error: None,
    };
    if let Err(error) = persist_recording_sample(&database, &active_recording, "system", &device) {
        device.recording_error = Some(error);
    }
    Ok(device)
}

#[tauri::command]
fn get_energy_info(
    database: State<'_, Mutex<Connection>>,
    active_recording: State<'_, Mutex<Option<i64>>>,
) -> EnergyInfo {
    let battery_result = read_batteries();
    let (batteries, battery_error) = match battery_result {
        Ok(batteries) => (batteries, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    let temperatures = Components::new_with_refreshed_list()
        .iter()
        .filter_map(|component| {
            component
                .temperature()
                .filter(|temperature| temperature.is_finite())
                .map(|temperature| TemperatureInfo {
                    label: component.label().to_owned(),
                    temperature_c: temperature,
                    max_c: component.max().filter(|value| value.is_finite()),
                    critical_c: component.critical().filter(|value| value.is_finite()),
                })
        })
        .collect();

    let mut energy = EnergyInfo {
        batteries,
        battery_error,
        temperatures,
        recording_error: None,
    };
    if let Err(error) = persist_recording_sample(&database, &active_recording, "energy", &energy) {
        energy.recording_error = Some(error);
    }
    energy
}

fn read_batteries() -> Result<Vec<BatteryInfo>, String> {
    use battery::units::energy::watt_hour;
    use battery::units::ratio::percent;
    use battery::units::thermodynamic_temperature::degree_celsius;

    let manager = battery::Manager::new().map_err(|error| error.to_string())?;
    let batteries = manager.batteries().map_err(|error| error.to_string())?;
    batteries
        .map(|battery| {
            let battery = battery.map_err(|error| error.to_string())?;
            Ok(BatteryInfo {
                charge_percent: battery.state_of_charge().get::<percent>(),
                state: battery.state().to_string(),
                health_percent: battery.state_of_health().get::<percent>(),
                temperature_c: battery
                    .temperature()
                    .map(|temperature| temperature.get::<degree_celsius>()),
                energy_wh: battery.energy().get::<watt_hour>(),
                energy_full_wh: battery.energy_full().get::<watt_hour>(),
                cycle_count: battery.cycle_count(),
                vendor: battery.vendor().map(str::to_owned),
                model: battery.model().map(str::to_owned),
            })
        })
        .collect()
}

fn persist_recording_sample(
    database: &Mutex<Connection>,
    active_recording: &Mutex<Option<i64>>,
    kind: &str,
    snapshot: &impl Serialize,
) -> Result<(), String> {
    let active_recording = active_recording
        .lock()
        .map_err(|error| format!("Could not read recording state: {error}"))?;
    let Some(recording_id) = *active_recording else {
        return Ok(());
    };
    let sampled_at = now_millis()?;
    let snapshot = serde_json::to_string(snapshot)
        .map_err(|error| format!("Could not serialize recording sample: {error}"))?;
    let mut database = database
        .lock()
        .map_err(|error| format!("Could not write recording sample: {error}"))?;
    let transaction = database
        .transaction()
        .map_err(|error| format!("Could not begin recording sample write: {error}"))?;
    transaction
        .execute(
            "INSERT INTO recording_samples (recording_id, sampled_at, kind, snapshot_json) VALUES (?1, ?2, ?3, ?4)",
            params![recording_id, sampled_at, kind, snapshot],
        )
        .map_err(|error| format!("Could not save recording sample: {error}"))?;
    transaction
        .execute(
            "UPDATE recordings SET sample_count = sample_count + 1 WHERE id = ?1",
            params![recording_id],
        )
        .map_err(|error| format!("Could not update recording sample count: {error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("Could not commit recording sample: {error}"))?;
    Ok(())
}

fn now_millis() -> Result<i64, String> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("System clock is before the Unix epoch: {error}"))?
        .as_millis();
    i64::try_from(millis).map_err(|error| format!("System timestamp is out of range: {error}"))
}

#[tauri::command]
fn get_active_recording(
    database: State<'_, Mutex<Connection>>,
    active_recording: State<'_, Mutex<Option<i64>>>,
) -> Result<Option<RecordingSummary>, String> {
    let active_recording = active_recording
        .lock()
        .map_err(|error| format!("Could not read recording state: {error}"))?;
    let Some(recording_id) = *active_recording else {
        return Ok(None);
    };
    let database = database
        .lock()
        .map_err(|error| format!("Could not read recordings: {error}"))?;
    load_recording_summary(&database, recording_id).map(Some)
}

#[tauri::command]
fn start_recording(
    database: State<'_, Mutex<Connection>>,
    active_recording: State<'_, Mutex<Option<i64>>>,
) -> Result<RecordingSummary, String> {
    let mut active_recording = active_recording
        .lock()
        .map_err(|error| format!("Could not update recording state: {error}"))?;
    if active_recording.is_some() {
        return Err("A recording is already in progress.".into());
    }
    let started_at = now_millis()?;
    let database = database
        .lock()
        .map_err(|error| format!("Could not start recording: {error}"))?;
    database
        .execute(
            "INSERT INTO recordings (title, started_at) VALUES (?1, ?2)",
            params!["RoryMetrics recording", started_at],
        )
        .map_err(|error| format!("Could not start recording: {error}"))?;
    let recording_id = database.last_insert_rowid();
    *active_recording = Some(recording_id);
    load_recording_summary(&database, recording_id)
}

#[tauri::command]
fn stop_recording(
    database: State<'_, Mutex<Connection>>,
    active_recording: State<'_, Mutex<Option<i64>>>,
) -> Result<RecordingSummary, String> {
    let mut active_recording = active_recording
        .lock()
        .map_err(|error| format!("Could not update recording state: {error}"))?;
    let recording_id =
        (*active_recording).ok_or_else(|| "There is no active recording to stop.".to_string())?;
    let ended_at = now_millis()?;
    let database = database
        .lock()
        .map_err(|error| format!("Could not stop recording: {error}"))?;
    database
        .execute(
            "UPDATE recordings SET ended_at = ?1 WHERE id = ?2 AND ended_at IS NULL",
            params![ended_at, recording_id],
        )
        .map_err(|error| format!("Could not stop recording: {error}"))?;
    *active_recording = None;
    load_recording_summary(&database, recording_id)
}

#[tauri::command]
fn list_recordings(
    database: State<'_, Mutex<Connection>>,
) -> Result<Vec<RecordingSummary>, String> {
    let database = database
        .lock()
        .map_err(|error| format!("Could not read recordings: {error}"))?;
    let mut statement = database
        .prepare(
            "SELECT id, title, started_at, ended_at, sample_count FROM recordings ORDER BY started_at DESC",
        )
        .map_err(|error| format!("Could not read recordings: {error}"))?;
    let rows = statement
        .query_map([], recording_summary_from_row)
        .map_err(|error| format!("Could not read recordings: {error}"))?;
    rows.map(|row| row.map_err(|error| format!("Could not read a recording: {error}")))
        .collect()
}

#[tauri::command]
fn get_recording_detail(
    recording_id: i64,
    database: State<'_, Mutex<Connection>>,
) -> Result<RecordingDetail, String> {
    let database = database
        .lock()
        .map_err(|error| format!("Could not read recording details: {error}"))?;
    let recording = load_recording_summary(&database, recording_id)?;
    let samples = load_recording_samples(&database, recording_id, "system", 300)?;
    let energy_samples = load_recording_samples(&database, recording_id, "energy", 100)?;
    let total_system_samples = database
        .query_row(
            "SELECT COUNT(*) FROM recording_samples WHERE recording_id = ?1 AND kind = 'system'",
            params![recording_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("Could not count recording samples: {error}"))?;
    Ok(RecordingDetail {
        recording,
        total_system_samples,
        samples,
        energy_samples,
    })
}

fn recording_summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RecordingSummary> {
    Ok(RecordingSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        started_at: row.get(2)?,
        ended_at: row.get(3)?,
        sample_count: row.get(4)?,
    })
}

fn load_recording_summary(
    database: &Connection,
    recording_id: i64,
) -> Result<RecordingSummary, String> {
    database
        .query_row(
            "SELECT id, title, started_at, ended_at, sample_count FROM recordings WHERE id = ?1",
            params![recording_id],
            recording_summary_from_row,
        )
        .map_err(|error| format!("Could not read recording {recording_id}: {error}"))
}

fn load_recording_samples(
    database: &Connection,
    recording_id: i64,
    kind: &str,
    limit: i64,
) -> Result<Vec<RecordedSample>, String> {
    let mut statement = database
        .prepare(
            "SELECT sampled_at, kind, snapshot_json FROM recording_samples
             WHERE recording_id = ?1 AND kind = ?2 ORDER BY sampled_at DESC LIMIT ?3",
        )
        .map_err(|error| format!("Could not read recording samples: {error}"))?;
    let rows = statement
        .query_map(params![recording_id, kind, limit], |row| {
            let json: String = row.get(2)?;
            let snapshot = serde_json::from_str(&json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    2,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            Ok(RecordedSample {
                sampled_at: row.get(0)?,
                kind: row.get(1)?,
                snapshot,
            })
        })
        .map_err(|error| format!("Could not read recording samples: {error}"))?;
    let mut samples = rows
        .map(|row| row.map_err(|error| format!("Could not read a recording sample: {error}")))
        .collect::<Result<Vec<_>, _>>()?;
    samples.reverse();
    Ok(samples)
}

#[tauri::command]
fn export_recording(
    recording_id: i64,
    format: String,
    output_path: String,
    database: State<'_, Mutex<Connection>>,
    active_recording: State<'_, Mutex<Option<i64>>>,
) -> Result<(), String> {
    if *active_recording
        .lock()
        .map_err(|error| format!("Could not read recording state: {error}"))?
        == Some(recording_id)
    {
        return Err("Stop the recording before exporting it.".into());
    }
    let output_path = PathBuf::from(output_path);
    let extension = match format.as_str() {
        "csv" => "csv",
        "xlsx" => "xlsx",
        _ => return Err(format!("Unsupported recording export format: {format}")),
    };
    if !output_path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
    {
        return Err(format!("Choose a .{extension} file for this export."));
    }
    let samples = {
        let database = database
            .lock()
            .map_err(|error| format!("Could not read recording for export: {error}"))?;
        let _recording = load_recording_summary(&database, recording_id)?;
        load_all_recording_samples(&database, recording_id)?
    };
    match format.as_str() {
        "csv" => export_recording_csv(&output_path, &samples),
        "xlsx" => export_recording_xlsx(&output_path, &samples),
        _ => unreachable!(),
    }
}

fn load_all_recording_samples(
    database: &Connection,
    recording_id: i64,
) -> Result<Vec<RecordedSample>, String> {
    let mut statement = database
        .prepare(
            "SELECT sampled_at, kind, snapshot_json FROM recording_samples
             WHERE recording_id = ?1 ORDER BY sampled_at ASC",
        )
        .map_err(|error| format!("Could not read recording for export: {error}"))?;
    let rows = statement
        .query_map(params![recording_id], |row| {
            let json: String = row.get(2)?;
            let snapshot = serde_json::from_str(&json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    2,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            Ok(RecordedSample {
                sampled_at: row.get(0)?,
                kind: row.get(1)?,
                snapshot,
            })
        })
        .map_err(|error| format!("Could not read recording for export: {error}"))?;
    rows.map(|row| row.map_err(|error| format!("Could not read an export sample: {error}")))
        .collect()
}

const EXPORT_HEADERS: [&str; 25] = [
    "sampled_at_unix_ms",
    "record_type",
    "name",
    "pid",
    "status",
    "cpu_percent",
    "memory_bytes",
    "virtual_memory_bytes",
    "system_cpu_percent",
    "system_memory_used_bytes",
    "system_memory_total_bytes",
    "system_memory_available_bytes",
    "swap_used_bytes",
    "swap_total_bytes",
    "received_bytes",
    "sent_bytes",
    "total_received_bytes",
    "total_transmitted_bytes",
    "mount_point",
    "filesystem",
    "total_space_bytes",
    "available_space_bytes",
    "value",
    "unit",
    "details_json",
];

#[derive(Clone)]
enum ExportCell {
    Text(String),
    Number(f64),
}

fn recording_export_rows(samples: &[RecordedSample]) -> Vec<Vec<ExportCell>> {
    let mut output = Vec::new();
    for sample in samples {
        let snapshot = &sample.snapshot;
        if sample.kind == "system" {
            let mut row = export_row(sample.sampled_at, "system");
            set_number(&mut row, 8, snapshot["cpuUsage"].as_f64());
            set_number(&mut row, 9, snapshot["memoryUsed"].as_f64());
            set_number(&mut row, 10, snapshot["memoryTotal"].as_f64());
            set_number(&mut row, 11, snapshot["memoryAvailable"].as_f64());
            set_number(&mut row, 12, snapshot["swapUsed"].as_f64());
            set_number(&mut row, 13, snapshot["swapTotal"].as_f64());
            set_text(
                &mut row,
                24,
                serde_json::json!({
                    "hostname": snapshot["hostname"],
                    "osName": snapshot["osName"],
                    "osVersion": snapshot["osVersion"],
                    "cpuName": snapshot["cpuName"],
                    "cpuBrand": snapshot["cpuBrand"],
                    "cpuCores": snapshot["cpuCores"],
                    "uptimeSeconds": snapshot["uptimeSeconds"],
                    "kernelVersion": snapshot["kernelVersion"],
                })
                .to_string(),
            );
            output.push(row);
            if let Some(cores) = snapshot["cores"].as_array() {
                for core in cores {
                    let mut row = export_row(sample.sampled_at, "cpu_core");
                    set_text(&mut row, 2, json_text(&core["name"]));
                    set_number(&mut row, 5, core["usage"].as_f64());
                    set_text(
                        &mut row,
                        24,
                        serde_json::json!({ "frequencyMhz": core["frequencyMhz"] }).to_string(),
                    );
                    output.push(row);
                }
            }
            if let Some(processes) = snapshot["processes"].as_array() {
                for process in processes {
                    let mut row = export_row(sample.sampled_at, "process");
                    set_text(&mut row, 2, json_text(&process["name"]));
                    set_number(&mut row, 3, process["pid"].as_f64());
                    set_text(&mut row, 4, json_text(&process["status"]));
                    set_number(&mut row, 5, process["cpuUsage"].as_f64());
                    set_number(&mut row, 6, process["memoryUsage"].as_f64());
                    set_number(&mut row, 7, process["virtualMemory"].as_f64());
                    set_text(
                        &mut row,
                        24,
                        serde_json::json!({
                            "parentPid": process["parentPid"],
                            "startedAt": process["startedAt"],
                            "executable": process["executable"],
                            "workingDirectory": process["workingDirectory"],
                        })
                        .to_string(),
                    );
                    output.push(row);
                }
            }
            if let Some(networks) = snapshot["networks"].as_array() {
                for network in networks {
                    let mut row = export_row(sample.sampled_at, "network");
                    set_text(&mut row, 2, json_text(&network["name"]));
                    set_number(&mut row, 14, network["received"].as_f64());
                    set_number(&mut row, 15, network["transmitted"].as_f64());
                    set_number(&mut row, 16, network["totalReceived"].as_f64());
                    set_number(&mut row, 17, network["totalTransmitted"].as_f64());
                    output.push(row);
                }
            }
            if let Some(disks) = snapshot["disks"].as_array() {
                for disk in disks {
                    let mut row = export_row(sample.sampled_at, "storage");
                    set_text(&mut row, 2, json_text(&disk["name"]));
                    set_text(&mut row, 18, json_text(&disk["mountPoint"]));
                    set_text(&mut row, 19, json_text(&disk["fileSystem"]));
                    set_number(&mut row, 20, disk["totalSpace"].as_f64());
                    set_number(&mut row, 21, disk["availableSpace"].as_f64());
                    output.push(row);
                }
            }
        } else if sample.kind == "energy" {
            if let Some(batteries) = snapshot["batteries"].as_array() {
                for battery in batteries {
                    let mut row = export_row(sample.sampled_at, "battery");
                    set_text(
                        &mut row,
                        2,
                        battery["model"]
                            .as_str()
                            .or_else(|| battery["vendor"].as_str())
                            .unwrap_or("Battery")
                            .to_owned(),
                    );
                    set_text(&mut row, 4, json_text(&battery["state"]));
                    set_number(&mut row, 22, battery["chargePercent"].as_f64());
                    set_text(&mut row, 23, "%".into());
                    set_text(
                        &mut row,
                        24,
                        serde_json::json!({
                            "healthPercent": battery["healthPercent"],
                            "temperatureC": battery["temperatureC"],
                            "energyWh": battery["energyWh"],
                            "energyFullWh": battery["energyFullWh"],
                            "cycleCount": battery["cycleCount"],
                            "vendor": battery["vendor"],
                            "model": battery["model"],
                        })
                        .to_string(),
                    );
                    output.push(row);
                }
            }
            if let Some(temperatures) = snapshot["temperatures"].as_array() {
                for temperature in temperatures {
                    let mut row = export_row(sample.sampled_at, "temperature");
                    set_text(&mut row, 2, json_text(&temperature["label"]));
                    set_number(&mut row, 22, temperature["temperatureC"].as_f64());
                    set_text(&mut row, 23, "°C".into());
                    set_text(
                        &mut row,
                        24,
                        serde_json::json!({
                            "maxC": temperature["maxC"],
                            "criticalC": temperature["criticalC"],
                        })
                        .to_string(),
                    );
                    output.push(row);
                }
            }
        }
    }
    output
}

fn export_row(sampled_at: i64, kind: &str) -> Vec<ExportCell> {
    let mut row = vec![ExportCell::Text(String::new()); EXPORT_HEADERS.len()];
    set_number(&mut row, 0, Some(sampled_at as f64));
    set_text(&mut row, 1, kind.to_owned());
    row
}

fn set_text(row: &mut [ExportCell], index: usize, value: String) {
    row[index] = ExportCell::Text(value);
}

fn set_number(row: &mut [ExportCell], index: usize, value: Option<f64>) {
    if let Some(value) = value {
        row[index] = ExportCell::Number(value);
    }
}

fn json_text(value: &serde_json::Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn spreadsheet_safe_text(value: String) -> String {
    if matches!(
        value.trim_start().chars().next(),
        Some('=' | '+' | '-' | '@' | '\t' | '\r')
    ) {
        format!("'{value}")
    } else {
        value
    }
}

fn export_recording_csv(path: &Path, samples: &[RecordedSample]) -> Result<(), String> {
    let file = std::fs::File::create(path)
        .map_err(|error| format!("Could not create CSV export {}: {error}", path.display()))?;
    let mut writer = csv::Writer::from_writer(file);
    writer
        .write_record(EXPORT_HEADERS)
        .map_err(|error| format!("Could not write CSV headers: {error}"))?;
    for row in recording_export_rows(samples) {
        let cells = row.into_iter().map(|cell| match cell {
            ExportCell::Text(text) => spreadsheet_safe_text(text),
            ExportCell::Number(number) => number.to_string(),
        });
        writer
            .write_record(cells)
            .map_err(|error| format!("Could not write CSV data: {error}"))?;
    }
    writer
        .flush()
        .map_err(|error| format!("Could not finish CSV export: {error}"))?;
    Ok(())
}

fn export_recording_xlsx(path: &Path, samples: &[RecordedSample]) -> Result<(), String> {
    let mut workbook = rust_xlsxwriter::Workbook::new();
    let worksheet = workbook.add_worksheet();
    worksheet
        .set_name("Activity")
        .map_err(|error| format!("Could not prepare XLSX export: {error}"))?;
    for (column, header) in EXPORT_HEADERS.iter().enumerate() {
        worksheet
            .write_string(0, column as u16, *header)
            .map_err(|error| format!("Could not write XLSX header: {error}"))?;
    }
    for (row_index, row) in recording_export_rows(samples).iter().enumerate() {
        for (column, cell) in row.iter().enumerate() {
            let row_index = u32::try_from(row_index + 1)
                .map_err(|error| format!("Recording is too large to export: {error}"))?;
            match cell {
                ExportCell::Text(text) => worksheet.write_string(row_index, column as u16, text),
                ExportCell::Number(number) => {
                    worksheet.write_number(row_index, column as u16, *number)
                }
            }
            .map_err(|error| format!("Could not write XLSX data: {error}"))?;
        }
    }
    workbook
        .save(path)
        .map_err(|error| format!("Could not save XLSX export {}: {error}", path.display()))
}

#[tauri::command]
fn terminate_process(
    pid: u32,
    expected_name: String,
    expected_started_at: u64,
    system: State<'_, Mutex<System>>,
) -> Result<(), String> {
    if pid <= 1 || pid == std::process::id() {
        return Err("This process is protected from termination.".into());
    }
    let mut system = system
        .lock()
        .map_err(|error| format!("Could not access the process table: {error}"))?;
    system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let process = system
        .process(sysinfo::Pid::from_u32(pid))
        .ok_or_else(|| format!("Process {pid} is no longer running."))?;
    if process.name().to_string_lossy() != expected_name
        || process.start_time() != expected_started_at
    {
        return Err(format!(
            "Process {pid} changed since its details were opened. Refresh and review it again."
        ));
    }
    if !process.kill() {
        return Err(format!(
            "The operating system did not allow process {pid} to be terminated."
        ));
    }
    Ok(())
}

#[tauri::command]
fn list_directory(mount_point: String, path: String) -> Result<DirectoryListing, String> {
    let (root_path, current_path) = resolve_volume_directory(&mount_point, &path)?;

    let mut breadcrumbs = Vec::new();
    let mut breadcrumb_path = current_path.as_path();
    loop {
        breadcrumbs.push(DirectoryBreadcrumb {
            name: breadcrumb_path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| breadcrumb_path.display().to_string()),
            path: breadcrumb_path.to_string_lossy().into_owned(),
        });
        if breadcrumb_path == root_path {
            break;
        }
        breadcrumb_path = breadcrumb_path
            .parent()
            .filter(|parent| parent.starts_with(&root_path))
            .ok_or_else(|| "Could not resolve directory path within this volume.".to_string())?;
    }
    breadcrumbs.reverse();

    let parent_path = current_path
        .parent()
        .filter(|parent| parent.starts_with(&root_path))
        .filter(|parent| *parent != root_path)
        .map(|parent| parent.to_string_lossy().into_owned());

    let mut entries = Vec::new();
    let directory = fs::read_dir(&current_path)
        .map_err(|error| format!("Could not list {}: {error}", current_path.display()))?;
    for item in directory {
        let item = item.map_err(|error| {
            format!(
                "Could not read an entry in {}: {error}",
                current_path.display()
            )
        })?;
        let entry_path = item.path();
        let file_type = item
            .file_type()
            .map_err(|error| format!("Could not inspect {}: {error}", entry_path.display()))?;
        let is_symlink = file_type.is_symlink();
        let mut is_directory = file_type.is_dir();
        let mut resolved_path = entry_path.clone();
        let mut metadata = fs::symlink_metadata(&entry_path)
            .map_err(|error| format!("Could not inspect {}: {error}", entry_path.display()))?;

        if is_symlink {
            if let Ok(target_path) = fs::canonicalize(&entry_path) {
                if target_path.starts_with(&root_path) {
                    metadata = fs::metadata(&target_path).map_err(|error| {
                        format!("Could not inspect {}: {error}", entry_path.display())
                    })?;
                    is_directory = metadata.is_dir();
                    resolved_path = target_path;
                }
            }
        }

        let modified_at = metadata
            .modified()
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs());
        entries.push(DirectoryEntry {
            name: item.file_name().to_string_lossy().into_owned(),
            path: resolved_path.to_string_lossy().into_owned(),
            is_directory,
            is_symlink,
            size: metadata.len(),
            modified_at,
        });
    }

    Ok(DirectoryListing {
        path: current_path.to_string_lossy().into_owned(),
        parent_path,
        breadcrumbs,
        entries,
    })
}

fn resolve_volume_directory(mount_point: &str, path: &str) -> Result<(PathBuf, PathBuf), String> {
    let disks = Disks::new_with_refreshed_list();
    let root = disks
        .iter()
        .find(|disk| disk.mount_point().to_string_lossy() == mount_point)
        .ok_or_else(|| format!("Storage volume is no longer mounted: {mount_point}"))?;
    let root_path = fs::canonicalize(root.mount_point())
        .map_err(|error| format!("Could not access storage volume {mount_point}: {error}"))?;
    let requested_path = if path.is_empty() {
        root.mount_point().to_path_buf()
    } else {
        PathBuf::from(path)
    };
    let current_path = fs::canonicalize(&requested_path).map_err(|error| {
        format!(
            "Could not open directory {}: {error}",
            requested_path.display()
        )
    })?;
    if !current_path.starts_with(&root_path) {
        return Err("The requested directory is outside this storage volume.".into());
    }
    if !current_path.is_dir() {
        return Err(format!("Not a directory: {}", current_path.display()));
    }
    Ok((root_path, current_path))
}

#[tauri::command]
async fn analyze_directory(mount_point: String, path: String) -> Result<DirectoryAnalysis, String> {
    tauri::async_runtime::spawn_blocking(move || analyze_directory_sync(&mount_point, &path))
        .await
        .map_err(|error| format!("Directory analysis task failed: {error}"))?
}

fn analyze_directory_sync(mount_point: &str, path: &str) -> Result<DirectoryAnalysis, String> {
    let (_, root_path) = resolve_volume_directory(mount_point, path)?;
    let mut state = ScanState {
        scanned_entries: 0,
        inaccessible_directories: 0,
        truncated: false,
        largest_files: Vec::new(),
        largest_folders: Vec::new(),
    };
    let total_size = scan_directory(&root_path, 0, &mut state);
    Ok(DirectoryAnalysis {
        path: root_path.to_string_lossy().into_owned(),
        total_size,
        scanned_entries: state.scanned_entries,
        inaccessible_directories: state.inaccessible_directories,
        truncated: state.truncated,
        largest_files: state.largest_files,
        largest_folders: state.largest_folders,
    })
}

fn scan_directory(path: &Path, depth: usize, state: &mut ScanState) -> u64 {
    const ENTRY_LIMIT: usize = 100_000;
    const DEPTH_LIMIT: usize = 32;

    if depth >= DEPTH_LIMIT {
        state.truncated = true;
        return 0;
    }
    let directory = match fs::read_dir(path) {
        Ok(directory) => directory,
        Err(_) => {
            state.inaccessible_directories += 1;
            return 0;
        }
    };

    let mut total_size = 0u64;
    for entry in directory {
        if state.scanned_entries >= ENTRY_LIMIT {
            state.truncated = true;
            break;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => {
                state.inaccessible_directories += 1;
                continue;
            }
        };
        let entry_path = entry.path();
        let metadata = match fs::symlink_metadata(&entry_path) {
            Ok(metadata) => metadata,
            Err(_) => {
                state.inaccessible_directories += 1;
                continue;
            }
        };
        state.scanned_entries += 1;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            let size = scan_directory(&entry_path, depth + 1, state);
            total_size = total_size.saturating_add(size);
            push_largest(
                &mut state.largest_folders,
                LargestItem {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: entry_path.to_string_lossy().into_owned(),
                    size,
                },
            );
        } else if metadata.is_file() {
            let size = metadata.len();
            total_size = total_size.saturating_add(size);
            push_largest(
                &mut state.largest_files,
                LargestItem {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: entry_path.to_string_lossy().into_owned(),
                    size,
                },
            );
        }
    }
    total_size
}

fn push_largest(items: &mut Vec<LargestItem>, item: LargestItem) {
    items.push(item);
    items.sort_by(|left, right| right.size.cmp(&left.size));
    items.truncate(20);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(System::new_all()))
        .manage(Mutex::new(Networks::new_with_refreshed_list()))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;
            let database_path = data_dir.join("rorymetrics.sqlite3");
            let database = Connection::open(database_path)?;
            database.execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS recordings (
                     id INTEGER PRIMARY KEY,
                     title TEXT NOT NULL,
                     started_at INTEGER NOT NULL,
                     ended_at INTEGER,
                     sample_count INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE TABLE IF NOT EXISTS recording_samples (
                     id INTEGER PRIMARY KEY,
                     recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
                     sampled_at INTEGER NOT NULL,
                     kind TEXT NOT NULL,
                     snapshot_json TEXT NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS recording_samples_by_recording
                     ON recording_samples(recording_id, kind, sampled_at);",
            )?;
            let startup_time = now_millis().map_err(std::io::Error::other)?;
            database.execute(
                "UPDATE recordings SET ended_at = ?1 WHERE ended_at IS NULL",
                params![startup_time],
            )?;
            app.manage(Mutex::new(database));
            app.manage(Mutex::new(None::<i64>));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_device_info,
            get_energy_info,
            get_active_recording,
            start_recording,
            stop_recording,
            list_recordings,
            get_recording_detail,
            export_recording,
            terminate_process,
            list_directory,
            analyze_directory
        ])
        .run(tauri::generate_context!())
        .expect("error while running RoryMetrics");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_text_is_safe_to_open_in_spreadsheets() {
        assert_eq!(spreadsheet_safe_text("=SUM(A1:A2)".into()), "'=SUM(A1:A2)");
        assert_eq!(
            spreadsheet_safe_text(" process name".into()),
            " process name"
        );
    }

    #[test]
    fn export_rows_include_system_and_process_data() {
        let samples = [RecordedSample {
            sampled_at: 123,
            kind: "system".into(),
            snapshot: serde_json::json!({
                "cpuUsage": 12.5,
                "memoryUsed": 200,
                "memoryTotal": 1000,
                "memoryAvailable": 800,
                "swapUsed": 50,
                "swapTotal": 500,
                "hostname": "test-device",
                "processes": [{
                    "pid": 42,
                    "name": "worker",
                    "status": "Run",
                    "cpuUsage": 5.5,
                    "memoryUsage": 100,
                    "virtualMemory": 300,
                    "parentPid": 1,
                    "startedAt": 99,
                    "executable": "/usr/bin/worker",
                    "workingDirectory": "/tmp"
                }]
            }),
        }];

        let rows = recording_export_rows(&samples);
        assert_eq!(rows.len(), 2);
        assert!(matches!(&rows[0][8], ExportCell::Number(value) if *value == 12.5));
        assert!(matches!(&rows[1][2], ExportCell::Text(value) if value == "worker"));
        assert!(matches!(&rows[1][3], ExportCell::Number(value) if *value == 42.0));
    }
}
