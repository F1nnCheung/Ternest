$ErrorActionPreference = 'Stop'
$tokens = $null
$problems = $null
$helper = Join-Path $PSScriptRoot '../../lib/windows-vpn-session.ps1'
$syntax = [System.Management.Automation.Language.Parser]::ParseFile($helper, [ref]$tokens, [ref]$problems)
if ($problems.Count) { throw ($problems | Out-String) }
foreach ($definition in $syntax.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
  . ([scriptblock]::Create($definition.Extent.Text))
}
function Assert-True($value, $message) { if (-not $value) { throw $message } }
$messages = New-Object System.Collections.ArrayList
function Send-Message($message) { [void]$messages.Add($message) }
$directory = $null
$engine = $null
$managementWriter = $null
$stopEvent = $null
$install = $null
$serviceName = 'WireGuardTunnel$tn-test'
$tunnelName = 'tn-test'
$protocol = 'wireguard'
$servicePresent = $true
$uninstallExitCode = 1
$uninstallCalls = 0
function Get-Service { param($Name) if ($script:servicePresent) { return [pscustomobject]@{ Status = 'Running' } } }
function Run-Engine([string[]]$arguments) {
  Assert-True ($arguments.Count -eq 2 -and $arguments[0] -eq '/uninstalltunnelservice' -and $arguments[1] -eq 'tn-test') 'Unexpected engine command'
  $script:uninstallCalls++
  $process = [pscustomobject]@{ ExitCode = $script:uninstallExitCode }
  $process | Add-Member ScriptMethod WaitForExit { param($timeout) if ($this.ExitCode -eq 0) { $script:servicePresent = $false }; return $true }
  return $process
}
$reportedExit = $false
Assert-True (-not (Stop-Session $true)) 'Failed service cleanup claimed success'
Assert-True (-not $reportedExit) 'Failed cleanup sent an exit message'
Assert-True ($messages[-1].type -eq 'cleanup-failed') 'Missing cleanup failure status'
$uninstallExitCode = 0
Assert-True (Stop-Session $true) 'Service cleanup retry failed'
Assert-True $reportedExit 'Successful cleanup did not report exit'
Assert-True ($messages[-1].type -eq 'exit' -and $messages[-1].ok) 'Incorrect exit status'
Assert-True ($uninstallCalls -eq 2) 'Cleanup retry did not rerun uninstall'
$servicePresent = $true
$install = [pscustomobject]@{ HasExited = $false }
$install | Add-Member ScriptMethod WaitForExit { param($timeout) return $false }
Assert-True (-not (Cleanup-Network)) 'Pending service installation was treated as cleaned'
$install = $null
$protocol = 'ovpn'
$eventSet = 0
$stopEvent = New-Object PSObject
$stopEvent | Add-Member ScriptMethod Set { $script:eventSet++; return $true }
$engine = [pscustomobject]@{ HasExited = $false; CanExit = $false }
$engine | Add-Member ScriptMethod WaitForExit { param($timeout) return $this.CanExit }
Assert-True (-not (Cleanup-Network)) 'Running engine was treated as stopped'
Assert-True ($eventSet -eq 1) 'Exit event was not signaled'
$engine.CanExit = $true
Assert-True (Cleanup-Network) 'Stopped engine was not cleaned'
Assert-True ((Quote-Argument 'a"b\c') -eq '"a\"b\\c"') 'Management argument escaping failed'
Assert-True ((Quote-Argument 'Auth') -eq '"Auth"') 'Management realm escaping failed'
$cleanupBody = ${function:Cleanup-Network}
function Cleanup-Network { throw 'Simulated Windows API failure' }
$reportedExit = $false
Assert-True (-not (Stop-Session $true)) 'Cleanup exception claimed successful disconnect'
Assert-True (-not $reportedExit) 'Cleanup exception removed active state'
Set-Item Function:Cleanup-Network $cleanupBody
Write-Output 'Windows VPN helper parsing and simulated cleanup tests passed; no services, elevation or networking used'
