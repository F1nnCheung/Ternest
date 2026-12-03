param([Parameter(Mandatory=$true)][ValidateRange(1,65535)][int]$Port, [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Token)
$ErrorActionPreference = 'Stop'
$client = New-Object System.Net.Sockets.TcpClient
$client.Connect('127.0.0.1', $Port)
$stream = $client.GetStream()
$encoding = New-Object System.Text.UTF8Encoding($false)
$writer = New-Object System.IO.StreamWriter($stream, $encoding)
$writer.AutoFlush = $true
$reader = New-Object System.IO.StreamReader($stream, $encoding)
$directory = $null
$engine = $null
$install = $null
$management = $null
$managementWriter = $null
$stopEvent = $null
$serviceName = $null
$tunnelName = $null
$executable = $null
$protocol = $null
$ready = $false
$stopping = $false
$failedCleanup = $false
$reportedExit = $false

function Send-Message($message) {
  try { $writer.WriteLine(($message | ConvertTo-Json -Compress -Depth 6)) } catch {}
}
function Output-Line([string]$text) { Send-Message @{ type = 'output'; data = "$text`r`n" } }
function Quote-Argument([string]$value) { return '"' + $value.Replace('\', '\\').Replace('"', '\"') + '"' }
function Run-Engine([string[]]$arguments) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $executable
  $info.Arguments = ($arguments | ForEach-Object {
    if ($_ -match '["\r\n]') { throw 'Invalid engine argument' }
    '"' + $_ + '"'
  }) -join ' '
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  return [System.Diagnostics.Process]::Start($info)
}
function Cleanup-Network {
  if ($protocol -eq 'wireguard' -and $serviceName) {
    if ($install -and -not $install.HasExited -and -not $install.WaitForExit(12000)) { return $false }
    $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if ($service) {
      $remove = Run-Engine @('/uninstalltunnelservice', $tunnelName)
      if (-not $remove.WaitForExit(12000)) { return $false }
      if ($remove.ExitCode -ne 0) { return $false }
    }
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
      if (-not (Get-Service -Name $serviceName -ErrorAction SilentlyContinue)) { return $true }
      Start-Sleep -Milliseconds 100
    }
    return $false
  }
  if ($engine -and -not $engine.HasExited) {
    if ($stopEvent) { [void]$stopEvent.Set() }
    if ($managementWriter) { try { $managementWriter.WriteLine('signal SIGTERM') } catch {} }
    if (-not $engine.WaitForExit(12000)) { return $false }
  }
  return $true
}
function Remove-Secrets {
  if ($directory -and (Test-Path -LiteralPath $directory)) { Remove-Item -LiteralPath $directory -Recurse -Force }
}
function Stop-Session([bool]$success) {
  try { $cleaned = Cleanup-Network } catch { $cleaned = $false }
  if (-not $cleaned) {
    $script:failedCleanup = $true
    Send-Message @{ type = 'cleanup-failed' }
    return $false
  }
  try { Remove-Secrets } catch { Output-Line 'VPN temporary profile cleanup failed'; $success = $false }
  Send-Message @{ type = 'exit'; ok = $success }
  $script:reportedExit = $true
  return $true
}

try {
  Send-Message @{ type = 'hello'; token = $Token }
  $start = $reader.ReadLine() | ConvertFrom-Json
  if ($start.type -eq 'stop') { Send-Message @{ type = 'exit'; ok = $true }; $reportedExit = $true; return }
  if ($start.type -ne 'start' -or $start.protocol -notin @('ovpn', 'wireguard') -or $start.config.Length -gt 1048576) { throw 'Invalid session request' }
  $protocol = $start.protocol
  $executable = [string]$start.executable
  $roots = @($env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)}, 'C:\Program Files') | Where-Object { $_ } | Select-Object -Unique
  $relative = if ($protocol -eq 'wireguard') { 'WireGuard\wireguard.exe' } else { 'OpenVPN\bin\openvpn.exe' }
  $allowed = @($roots | ForEach-Object { [System.IO.Path]::GetFullPath((Join-Path $_ $relative)) })
  if ($allowed -notcontains [System.IO.Path]::GetFullPath($executable) -or -not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'Unsupported connection engine location' }
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator authorization required' }
  $directory = Join-Path ([System.IO.Path]::GetTempPath()) ('ternest-vpn-' + [guid]::NewGuid().ToString('N'))
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($identity.User, (New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')), (New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))) {
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    [void]$acl.AddAccessRule($rule)
  }
  [void][System.IO.Directory]::CreateDirectory($directory, $acl)
  $tunnelName = 'tn' + [guid]::NewGuid().ToString('N').Substring(0, 16)
  $configuration = Join-Path $directory ($tunnelName + '.conf')
  [System.IO.File]::WriteAllText($configuration, $start.config, $encoding)
  $start.config = $null
  if ($protocol -eq 'wireguard') {
    $serviceName = 'WireGuardTunnel$' + $tunnelName
    $install = Run-Engine @('/installtunnelservice', $configuration)
    if (-not $install.WaitForExit(20000) -or $install.ExitCode -ne 0) { throw 'Tunnel service installation failed' }
    $serviceDeadline = [DateTime]::UtcNow.AddSeconds(30)
  } else {
    $managementToken = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
    $passwordFile = Join-Path $directory 'management.auth'
    [System.IO.File]::WriteAllText($passwordFile, $managementToken + "`n", $encoding)
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $managementPort = $listener.LocalEndpoint.Port
    $listener.Stop()
    $eventName = 'Local\TernestVpn' + [guid]::NewGuid().ToString('N')
    $stopEvent = New-Object System.Threading.EventWaitHandle($false, [System.Threading.EventResetMode]::ManualReset, $eventName)
    $engine = Run-Engine @('--config', $configuration, '--management', '127.0.0.1', [string]$managementPort, $passwordFile, '--management-query-passwords', '--management-hold', '--management-forget-disconnect', '--service', $eventName, '0', '--log', 'NUL')
    $managementBuffer = ''
    $managementReady = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
  }
  $buffer = New-Object byte[] 65536
  $controlTask = $reader.ReadLineAsync()
  while ($true) {
    if ($controlTask.IsCompleted) {
      $controlLine = $controlTask.GetAwaiter().GetResult()
      $control = if ($null -eq $controlLine) { @{ type = 'stop' } } else { $controlLine | ConvertFrom-Json }
      if ($control.type -eq 'stop') { $stopping = $true; if (Stop-Session $true) { break } }
      elseif ($control.type -eq 'credential' -and $managementReady -and $control.kind -in @('username', 'password') -and $control.realm -match '^[A-Za-z][A-Za-z0-9 -]{0,63}$' -and $control.value.Length -le 4096 -and $control.value -notmatch '[\x00-\x1f\x7f]') {
        $managementWriter.WriteLine($control.kind + ' ' + (Quote-Argument $control.realm) + ' ' + (Quote-Argument $control.value))
        $control.value = $null
      }
      $controlTask = $reader.ReadLineAsync()
    }
    if ($stopping) { Start-Sleep -Milliseconds 100; continue }
    if ($protocol -eq 'wireguard') {
      $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
      if ($ready -and (-not $service -or $service.Status -eq 'Stopped')) { throw 'Tunnel service stopped unexpectedly' }
      if (-not $ready -and $service.Status -eq 'Running') { $ready = $true; Send-Message @{ type = 'ready' }; Output-Line 'Local tunnel enabled; peer handshake not confirmed.' }
      if (-not $ready -and [DateTime]::UtcNow -gt $serviceDeadline) { throw 'Tunnel service startup timed out' }
    } else {
      if ($engine.HasExited) {
        Output-Line ('Connection engine exited with code ' + $engine.ExitCode)
        if (Stop-Session ($engine.ExitCode -eq 0)) { break }
        $stopping = $true
        continue
      }
      if (-not $management) {
        try {
          $candidate = New-Object System.Net.Sockets.TcpClient
          $attempt = $candidate.ConnectAsync('127.0.0.1', $managementPort)
          if ($attempt.Wait(100) -and $candidate.Connected) {
            $management = $candidate
            $managementStream = $management.GetStream()
            $managementWriter = New-Object System.IO.StreamWriter($managementStream, $encoding)
            $managementWriter.AutoFlush = $true
            $managementWriter.WriteLine($managementToken)
          } else { $candidate.Close() }
        } catch { if ($candidate) { $candidate.Close() } }
        if (-not $management -and [DateTime]::UtcNow -gt $deadline) { throw 'Connection engine control channel timed out' }
      }
      if ($management -and $managementStream.DataAvailable) {
        $count = $managementStream.Read($buffer, 0, $buffer.Length)
        if ($count -le 0) { throw 'Connection engine control channel closed' }
        $managementBuffer += $encoding.GetString($buffer, 0, $count)
        if ($managementBuffer.Length -gt 131072) { throw 'Connection engine output exceeded limit' }
        while ($managementBuffer.Contains("`n")) {
          $offset = $managementBuffer.IndexOf("`n")
          $line = $managementBuffer.Substring(0, $offset).TrimEnd("`r")
          $managementBuffer = $managementBuffer.Substring($offset + 1)
          if (-not $managementReady -and $line -match 'SUCCESS: password is correct') {
            $managementReady = $true
            $managementWriter.WriteLine('state on')
            $managementWriter.WriteLine('log on all')
            $managementWriter.WriteLine('hold release')
          } elseif ($line -match '^>PASSWORD:Need ''([A-Za-z][A-Za-z0-9 -]{0,63})'' (username/password|username|password)$') {
            $realm = $Matches[1]
            $kind = $Matches[2]
            if ($kind.StartsWith('username')) { Send-Message @{ type = 'prompt'; kind = 'username'; realm = $realm } }
            if ($kind.EndsWith('password')) { Send-Message @{ type = 'prompt'; kind = 'password'; realm = $realm } }
          } elseif ($line -match '^>PASSWORD:Need ') { throw 'Interactive challenge is not supported by this profile' }
          elseif ($line -match '^>STATE:\d+,CONNECTED,') { $ready = $true; Send-Message @{ type = 'ready' } }
          elseif ($line -match '^>STATE:\d+,RECONNECTING,') { $ready = $false; Send-Message @{ type = 'connecting' } }
          elseif ($line -match '^>PASSWORD:Verification Failed:') { Output-Line 'AUTH_FAILED' }
          elseif ($line -match '^>LOG:[^,]*,[^,]*,(.*)$') {
            $text = $Matches[1]
            if ($text -notmatch 'MANAGEMENT: CMD') { Output-Line $text }
          }
          elseif ($line -match 'ERROR: bad password') { throw 'Connection engine authentication failed' }
        }
      }
      if (-not $managementReady -and [DateTime]::UtcNow -gt $deadline) { throw 'Connection engine authentication timed out' }
    }
    Start-Sleep -Milliseconds 50
  }
} catch {
  Output-Line ('Windows VPN session failed: ' + $_.Exception.Message)
  while (-not (Stop-Session $false)) {
    try { if ($null -eq $reader.ReadLine()) { Start-Sleep -Seconds 2 } } catch { Start-Sleep -Seconds 2 }
  }
} finally {
  if (-not $reportedExit) { [void](Stop-Session $false) }
  if ($management) { $management.Close() }
  if ($stopEvent) { $stopEvent.Dispose() }
  $client.Close()
}
