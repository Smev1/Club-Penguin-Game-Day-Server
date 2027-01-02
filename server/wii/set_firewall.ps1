# Allow the Club Penguin Game Day server through Windows Firewall so a real
# Wii on the LAN can reach it (DNS on UDP 53, HTTP on TCP 80, diag TLS on TCP 443).
# Run as administrator:  powershell -ExecutionPolicy Bypass -File cpgd-server\set_firewall.ps1
# Remove the rules:      powershell -ExecutionPolicy Bypass -File cpgd-server\set_firewall.ps1 -Remove
param([switch]$Remove)

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "Run this script as administrator." -ForegroundColor Red
    exit 1
}

$rules = @(
    @{ Name = "CPGD Server - DNS (UDP 53)";  Protocol = "UDP"; Port = 53 },
    @{ Name = "CPGD Server - HTTP (TCP 80)"; Protocol = "TCP"; Port = 80 },
    @{ Name = "CPGD Server - HTTPS diag (TCP 443)"; Protocol = "TCP"; Port = 443 }
)

foreach ($r in $rules) {
    $existing = Get-NetFirewallRule -DisplayName $r.Name -ErrorAction SilentlyContinue
    if ($Remove) {
        if ($existing) {
            $existing | Remove-NetFirewallRule
            Write-Host "Removed: $($r.Name)"
        }
    } else {
        if (-not $existing) {
            New-NetFirewallRule -DisplayName $r.Name -Direction Inbound -Action Allow `
                -Protocol $r.Protocol -LocalPort $r.Port -Profile Any | Out-Null
            Write-Host "Added: $($r.Name)"
        } else {
            Write-Host "Already present: $($r.Name)"
        }
    }
}
