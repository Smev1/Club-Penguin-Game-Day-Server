# Add the Club Penguin Game Day capture redirect to the Windows hosts file.
# Run as administrator:  powershell -ExecutionPolicy Bypass -File cpgd-server\set_hosts.ps1
# Remove it again:       powershell -ExecutionPolicy Bypass -File cpgd-server\set_hosts.ps1 -Remove
param([switch]$Remove)

$hosts = "$env:SystemRoot\System32\drivers\etc\hosts"
$ip = "127.0.0.1"
$names = @("naswii.nintendowifi.net", "console.clubpenguin.com")
$marker = "# CP Game Day capture server"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "Run this script as administrator." -ForegroundColor Red
    exit 1
}

$lines = @(Get-Content $hosts)
$changed = $false

foreach ($name in $names) {
    $re = "^\s*$([regex]::Escape($ip))\s+$([regex]::Escape($name))(\s|$)"
    $present = $lines | Where-Object { $_ -match $re }

    if ($Remove) {
        if ($present) {
            $lines = @($lines | Where-Object { $_ -notmatch $re -and $_ -ne $marker })
            $changed = $true
            Write-Host "Removed $name"
        }
    } else {
        if ($present) {
            Write-Host "$name is already redirected."
        } else {
            $lines += "$ip`t$name`t$marker"
            $changed = $true
            Write-Host "Added $name -> $ip"
        }
    }
}

if ($changed) {
    $backup = "$hosts.cpgd-backup"
    if (-not (Test-Path $backup)) { Copy-Item $hosts $backup }
    Set-Content -Path $hosts -Value $lines -Encoding ASCII
    Write-Host "Hosts file saved. Backup: $backup"
} else {
    Write-Host "Hosts file not changed."
}
