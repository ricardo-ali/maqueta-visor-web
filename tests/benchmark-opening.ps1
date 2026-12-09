param(
    [Parameter(Mandatory)][string]$Reference,
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][string]$ModelFolder,
    [string]$NavigationRoute,
    [string[]]$EquipmentUid,
    [ValidateRange(1, 4)][int]$Rounds = 1,
    [switch]$Warm,
    [switch]$BenchmarkBackground,
    [switch]$RequirePreparedVideo,
    [switch]$KeepReaderCache
)

$ErrorActionPreference = 'Stop'
$bank = Join-Path $PSScriptRoot 'check-browser.ps1'
$roots = @{
    A = (Resolve-Path -LiteralPath $Reference).ProviderPath
    B = (Resolve-Path -LiteralPath $Candidate).ProviderPath
}
$model = (Resolve-Path -LiteralPath $ModelFolder).ProviderPath

foreach ($round in 1..$Rounds) {
    foreach ($variant in 'A','B','B','A') {
        $key = [guid]::NewGuid().ToString('N')
        $data = Join-Path $env:TEMP "PlantaMinima-Opening-$key"
        $port = Get-Random -Minimum 53900 -Maximum 54799
        $address = "http://127.0.0.1:$port/"
        $script = Join-Path $roots[$variant] 'Abrir-PlantaMinima.ps1'
        $version = (Get-Content -LiteralPath (Join-Path $roots[$variant] 'VERSION') -Raw).Trim()
        $job = Start-Job -ScriptBlock {
            param($Reader, $Port, $Key, $Data)
            & $Reader -Port $Port -SessionKey $Key -NoBrowser -UserDataDirectory $Data
        } -ArgumentList $script,$port,$key,$data
        try {
            $deadline = [datetime]::UtcNow.AddSeconds(15)
            do {
                try { $ready = (Invoke-WebRequest -Uri $address -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 }
                catch { $ready = $false }
                if (!$ready) { Start-Sleep -Milliseconds 200 }
            } while (!$ready -and $job.State -in 'NotStarted','Running' -and [datetime]::UtcNow -lt $deadline)
            if (!$ready -or $job.State -ne 'Running') { throw "Falló el inicio controlado de $variant ($version)." }

            $modes = if ($Warm) { 'cold','warm' } else { 'cold' }
            foreach ($mode in $modes) {
                $options = @{
                    ViewerUrl = "$address#$key"
                    ModelFolder = $model
                    OpeningBenchmark = $true
                    BenchmarkBackground = [bool]$BenchmarkBackground
                    SkipGestureTests = $true
                    WaitCatalogPublication = [bool]($Warm -and $mode -eq 'cold')
                }
                if ($NavigationRoute) { $options.NavigationRoute = $NavigationRoute }
                if ($EquipmentUid) { $options.EquipmentUid = $EquipmentUid }
                if ($RequirePreparedVideo -and $mode -eq 'cold') { $options.RequirePreparedVideo = $true }
                $metrics = & $bank @options | ForEach-Object {
                    if ($_ -is [string] -and $_.StartsWith('{')) { ConvertFrom-Json -InputObject $_ }
                }
                if (!$metrics -or !$metrics[0].parts) { throw 'No se recibió un resultado comparable.' }
                [ordered]@{round=$round; variant=$variant; version=$version; mode=$mode; metrics=@($metrics)} |
                    ConvertTo-Json -Depth 10 -Compress
            }
        } finally {
            Stop-Job $job
            Remove-Job $job
            if (!$KeepReaderCache -and (Test-Path -LiteralPath $data -PathType Container)) {
                $resolved = Get-Item -LiteralPath $data
                $tempRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
                if ($resolved.Parent.FullName -eq $tempRoot -and $resolved.Name -ceq "PlantaMinima-Opening-$key" -and
                    !($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    Remove-Item -LiteralPath $resolved.FullName -Recurse -Force
                }
            }
        }
    }
}
