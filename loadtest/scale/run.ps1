# AA2-T1: the scale report for one deployment profile. Runs the AA1
# production mix (k6/production_mix.js) at the profile's rated request rate
# and highest concurrency level for a steady window (60 minutes by default)
# on the seeded data (seed.ps1 -Profile <profile>), then writes
# docs/perf-history/scale-<profile>.json and .md: the machine fingerprint,
# the throughput, and p50/p95/p99 per SLO class against the profile's
# targets in observability/slo-catalogue.json.
#
# Passes (exit 0) when every class the mix measures is within its p95
# target and under 1% of requests failed. A class the mix does not exercise
# is listed as not measured, never as met.
#
#   pwsh -File loadtest/scale/run.ps1 -Profile solo
#
# The reference machine is whatever this runs on; the fingerprint names it.
# The owner approved GitHub's standard runner (4 vCPU, 16 GB) as the Solo
# reference machine; the larger profiles need a machine of their size.
param(
    [string]$Profile = "solo",
    [string]$Duration = "60m",
    # The highest of the profile's concurrency levels unless set.
    [int]$Level = 0,
    # Reads an existing k6 result instead of running the load (to rebuild a
    # report).
    [switch]$ReportOnly
)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot/../scripts/common.ps1"

$profiles = Get-Content (Join-Path $script:LoadtestDir "profiles.json") -Raw | ConvertFrom-Json
$spec = $profiles.$Profile
if ($null -eq $spec -or $Profile -like "_*") { throw "Unknown profile '$Profile'" }
if ($Level -le 0) { $Level = (@($spec.concurrency_levels) | Measure-Object -Maximum).Maximum }

$catalogue = Get-Content (Join-Path $script:RepoRoot "observability/slo-catalogue.json") -Raw | ConvertFrom-Json
$seedSummaryPath = Join-Path $script:ResultsDir "seed-$Profile.json"
if (-not (Test-Path $seedSummaryPath)) { throw "$seedSummaryPath not found: run seed.ps1 -Profile $Profile first." }
$seedSummary = Get-Content $seedSummaryPath -Raw | ConvertFrom-Json

$resultFile = Join-Path $script:ResultsDir "production_mix-$Profile-c$Level-primary.json"
if (-not $ReportOnly) {
    & (Join-Path $script:LoadtestDir "scripts/run-matrix.ps1") -Profile $Profile -Levels $Level -Duration $Duration
    if ($LASTEXITCODE -ne 0) { throw "run-matrix.ps1 failed ($LASTEXITCODE)" }
}
if (-not (Test-Path $resultFile)) { throw "$resultFile not found: the mix produced no summary." }
$k6 = Get-Content $resultFile -Raw | ConvertFrom-Json

function Get-Trend($name) {
    $m = $k6.metrics.$name
    if ($null -eq $m) { return $null }
    [ordered]@{
        p50_ms = [Math]::Round([double]$m.'p(50)', 1)
        p95_ms = [Math]::Round([double]$m.'p(95)', 1)
        p99_ms = [Math]::Round([double]$m.'p(99)', 1)
        max_ms = [Math]::Round([double]$m.max, 1)
    }
}

# Per SLO class, against the profile's targets.
$classes = @()
$missed = @()
foreach ($class in $catalogue.classes) {
    if ($class.kind -ne "http") { continue }
    $target = $class.targets.$Profile
    $measured = Get-Trend "http_req_duration{slo_class:$($class.id)}"
    $met = $null
    if ($null -ne $measured -and $null -ne $target -and $null -ne $target.p95_ms) {
        $met = $measured.p95_ms -le [double]$target.p95_ms
        if (-not $met) { $missed += $class.id }
    }
    $classes += [ordered]@{
        id       = $class.id
        name     = $class.name_en
        target   = $target
        measured = $measured
        met_p95  = $met
        note     = if ($class.id -eq "S6") { "measured with record creates (POST); the catalogue matches PATCH" } else { $null }
    }
}

$ops = [ordered]@{}
foreach ($op in @("read", "list", "query", "write", "search", "bulk")) {
    $ops[$op] = Get-Trend "http_req_duration{op:$op,phase:measure}"
}
$failedRate = [double]$k6.metrics.http_req_failed.value

# The machine, so a reader knows what the numbers were measured on.
function Get-Fingerprint {
    $fp = [ordered]@{}
    if ($script:IsWindowsHost) {
        $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
        $fp.cpu = $cpu.Name.Trim()
        $fp.logical_cpus = [int](Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors
        $fp.memory_gb = [Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
        $fp.os = (Get-CimInstance Win32_OperatingSystem).Caption
    } else {
        $fp.cpu = ((Get-Content /proc/cpuinfo | Where-Object { $_ -like "model name*" } | Select-Object -First 1) -split ":", 2)[1].Trim()
        $fp.logical_cpus = [int](& nproc)
        $memKb = [double](((Get-Content /proc/meminfo | Where-Object { $_ -like "MemTotal*" }) -split "\s+")[1])
        $fp.memory_gb = [Math]::Round($memKb / 1MB, 1)
        $fp.os = ((Get-Content /etc/os-release | Where-Object { $_ -like "PRETTY_NAME=*" }) -split "=", 2)[1].Trim('"')
        $fp.kernel = (& uname -r)
    }
    $fp.runner = if ($env:GITHUB_ACTIONS -eq "true") { "GitHub Actions $($env:RUNNER_OS) runner ($($env:ImageOS) $($env:ImageVersion))" } else { "local" }
    $fp.postgres = ("$(docker exec loadtest-postgres-loadtest-1 psql -U postgres -t -A -c 'SHOW server_version' 2>$null)").Trim()
    $fp.commit = ("$(git -C $script:RepoRoot rev-parse HEAD)").Trim()
    if (Test-Path $script:ServerExe) { $fp.binary_sha256 = (Get-FileHash -Algorithm SHA256 $script:ServerExe).Hash.ToLowerInvariant() }
    $fp
}

$ok = ($missed.Count -eq 0) -and ($failedRate -lt 0.01)
$report = [ordered]@{
    task        = "AA2-T1"
    profile     = $Profile
    date        = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd")
    ok          = $ok
    machine     = Get-Fingerprint
    profile_spec = [ordered]@{
        reference_machine = $spec.machine
        records_per_entity = $spec.records_per_entity
        users = $spec.users
        roles = $spec.roles
    }
    seeded      = $seedSummary
    load        = [ordered]@{
        mix              = "production_mix"
        rate_rps         = $spec.rated_rps
        max_vus          = $Level
        duration         = $Duration
        requests         = [int64]$k6.metrics.http_reqs.count
        achieved_rps     = [Math]::Round([double]$k6.metrics.http_reqs.rate, 1)
        failed_rate      = [Math]::Round($failedRate, 5)
    }
    classes     = $classes
    operations  = $ops
    missed_p95  = $missed
}

$historyDir = Join-Path $script:RepoRoot "docs/perf-history"
New-Item -ItemType Directory -Force -Path $historyDir | Out-Null
$jsonPath = Join-Path $historyDir "scale-$Profile.json"
[System.IO.File]::WriteAllText($jsonPath, ($report | ConvertTo-Json -Depth 8) + "`n", (New-Object System.Text.UTF8Encoding($false)))

$md = @(
    "# Scale report: $Profile profile ($($report.date))",
    "",
    "Roadmap AA2-T1. The AA1 production mix at $($spec.rated_rps) requests a second (up to $Level virtual users) for $Duration, on $($spec.records_per_entity) records and $($spec.users) users. Generated by ``loadtest/scale/run.ps1``; the data is in ``scale-$Profile.json``.",
    "",
    "**Result: $(if ($ok) { 'within budget' } else { 'NOT within budget' })**. $($report.load.requests) requests, $($report.load.achieved_rps) a second achieved, $([Math]::Round($failedRate * 100, 3))% failed.",
    "",
    "## Machine",
    "",
    "| | |",
    "|---|---|"
)
foreach ($kv in $report.machine.GetEnumerator()) { $md += "| $($kv.Key) | $($kv.Value) |" }
$md += @("", "## Latency per SLO class", "", "| Class | Target p95 | p50 | p95 | p99 | Within p95 |", "|---|---|---|---|---|---|")
foreach ($c in $classes) {
    $t = if ($null -ne $c.target -and $null -ne $c.target.p95_ms) { "$($c.target.p95_ms) ms" } else { "-" }
    if ($null -eq $c.measured) {
        $md += "| $($c.id) $($c.name) | $t | | | | not measured |"
    } else {
        $verdict = if ($c.met_p95) { "yes" } elseif ($null -eq $c.met_p95) { "no target" } else { "**no**" }
        $note = if ($c.note) { " ($($c.note))" } else { "" }
        $md += "| $($c.id) $($c.name)$note | $t | $($c.measured.p50_ms) | $($c.measured.p95_ms) | $($c.measured.p99_ms) | $verdict |"
    }
}
$md += @("", "## Per operation", "", "| Operation | p50 | p95 | p99 | max |", "|---|---|---|---|---|")
foreach ($kv in $ops.GetEnumerator()) {
    if ($null -ne $kv.Value) { $md += "| $($kv.Key) | $($kv.Value.p50_ms) | $($kv.Value.p95_ms) | $($kv.Value.p99_ms) | $($kv.Value.max_ms) |" }
}
[System.IO.File]::WriteAllText((Join-Path $historyDir "scale-$Profile.md"), ($md -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host ($md -join "`n")
if (-not $ok) {
    Write-Host "Not within budget: missed p95 in $($missed -join ', '); failed rate $failedRate."
    exit 1
}
exit 0
