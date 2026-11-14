[CmdletBinding()]
param(
    [ValidateSet('menu', 'enable', 'enable-web', 'web', 'switch-mode', 'change', 'refresh', 'disable', 'status', 'watchdog', 'youtube',
        'antigravity-patch', 'antigravity-rollback',
        'jewish-tokenizer', 'tokenizer-menu', 'tokenizer-enable', 'tokenizer-start', 'tokenizer-start-noroute',
        'tokenizer-stop', 'tokenizer-status', 'tokenizer-install', 'tokenizer-uninstall', 'tokenizer-rebuild',
        'tokenizer-route', 'tokenizer-unroute', 'tokenizer-toggle-routing',
        'model-unlocker', 'unlocker-menu', 'unlocker-enable', 'unlocker-disable', 'unlocker-start', 'unlocker-stop',
        'argon', 'argon-install', 'argon-uninstall', 'argon-start', 'argon-start-noroute', 'argon-standalone',
        'argon-stop', 'argon-status', 'argon-test', 'argon-clean', 'argon-enable-routing', 'argon-disable-routing',
        'argon-toggle-routing', 'argon-accounts', 'argon-cookie', 'argon-account', 'argon-menu',
        'gateway-start', 'gateway-start-noroute')]
    [string]$Action = 'menu',
    [switch]$NoRouting,
    [switch]$SkipRouting,
    [switch]$WebOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:TransportVersion = '2.0.11'
$script:TaskName = 'geminUp'
$script:WatchdogTaskName = 'geminUp Watchdog'
$script:ListenPort = 8877
$script:InstallRoot = Join-Path $env:ProgramData 'geminUp'
$script:ExecutablePath = Join-Path $script:InstallRoot 'geminUp.exe'
$script:ControllerPath = Join-Path $script:InstallRoot 'geminUp-controller.ps1'
$script:ConfigPath = Join-Path $script:InstallRoot 'config.json'
$script:StatePath = Join-Path $script:InstallRoot 'state.json'
$script:PidPath = Join-Path $script:InstallRoot 'transport.pid'
$script:LogPath = Join-Path $script:InstallRoot 'transport.log'
$script:WatchdogStatePath = Join-Path $script:InstallRoot 'watchdog-state.json'
$script:SourcePath = Join-Path $PSScriptRoot 'transport\GeminUp.cs'
$script:DomainPath = Join-Path $PSScriptRoot 'transport\domains.txt'
$script:YouTubeDomainPath = Join-Path $PSScriptRoot 'transport\youtube-domains.txt'
$script:UpdateModulePath = Join-Path $PSScriptRoot 'update\GeminUp.Update.psm1'
$script:InternetSettingsPath = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$script:InternetSettingsPolicyPath = 'HKLM:\Software\Policies\Microsoft\Windows\CurrentVersion\Internet Settings'
$script:FirefoxPolicyPath = 'HKLM:\Software\Policies\Mozilla\Firefox'
$script:FirefoxProxyPolicyPath = Join-Path $script:FirefoxPolicyPath 'Proxy'
$script:DotNet48InstallerUri = 'https://go.microsoft.com/fwlink/?linkid=2088631'
$script:AntigravityPatchFrom = [Text.Encoding]::ASCII.GetBytes('ineligible')
$script:AntigravityPatchTo = [Text.Encoding]::ASCII.GetBytes('inexigible')
$script:AntigravityPatchFileNames = @(
    'agy.exe',
    'language_server.exe',
    'language_server_windows_x64.exe'
)
$script:ArgonTaskName = 'geminUp Argon Gateway'
$script:ArgonListenPort = 8150
$script:ArgonDir = Join-Path $script:InstallRoot 'argon'
$script:ArgonSourceDir = Join-Path $PSScriptRoot 'src\argon'
$script:ArgonGatewayScript = Join-Path $script:ArgonDir 'gateway.js'
$script:ArgonAccountsPath = Join-Path $script:ArgonDir 'accounts.json'
$script:ArgonPidPath = Join-Path $script:ArgonDir 'argon.pid'
$script:ArgonLogPath = Join-Path $script:ArgonDir 'argon.log'
$script:ArgonErrLogPath = Join-Path $script:ArgonDir 'argon.err.log'
$script:ArgonFixedApiKey = 'sk-geminup-argon-local-access-key'
$script:ArgonVersion = 'v2.0.0'

function Write-TransportLog {
    param(
        [ValidateSet('INFO', 'OK', 'WARN', 'ERROR')]
        [string]$Level,
        [string]$Message
    )

    $color = switch ($Level) {
        'OK' { 'Green' }
        'WARN' { 'Yellow' }
        'ERROR' { 'Red' }
        default { 'Cyan' }
    }
    Write-Host ('[{0}] {1}' -f $Level, $Message) -ForegroundColor $color
}

function Write-TransportFileLog {
    param(
        [ValidateSet('INFO', 'OK', 'WARN', 'ERROR')]
        [string]$Level,
        [string]$Message
    )

    try {
        Initialize-InstallDirectory
        $line = '{0:o} [{1}] {2}{3}' -f [DateTime]::UtcNow, $Level, $Message, [Environment]::NewLine
        [IO.File]::AppendAllText($script:LogPath, $line, [Text.UTF8Encoding]::new($false))
    }
    catch {
        Write-Warning "Cannot append to transport.log: $($_.Exception.Message)"
    }
}

function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-Administrator {
    if (-not (Test-IsAdministrator)) {
        throw 'Run geminUp.bat and approve the administrator prompt.'
    }
}

function Assert-SupportedWindows {
    $version = [Environment]::OSVersion.Version
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or $version.Major -lt 10) {
        throw 'geminUp supports standard desktop editions of Windows 10 and Windows 11 only.'
    }
}

function Initialize-InstallDirectory {
    if (-not (Test-Path -LiteralPath $script:InstallRoot)) {
        New-Item -ItemType Directory -Path $script:InstallRoot -Force | Out-Null
    }

    $security = [Security.AccessControl.DirectorySecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $propagation = [Security.AccessControl.PropagationFlags]::None
    foreach ($sidValue in @('S-1-5-18', 'S-1-5-32-544')) {
        $sid = [Security.Principal.SecurityIdentifier]::new($sidValue)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new(
            $sid, [Security.AccessControl.FileSystemRights]::FullControl,
            $inheritance, $propagation, [Security.AccessControl.AccessControlType]::Allow)
        $security.AddAccessRule($rule)
    }

    $usersSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    $usersRule = [Security.AccessControl.FileSystemAccessRule]::new(
        $usersSid, [Security.AccessControl.FileSystemRights]::ReadAndExecute,
        $inheritance, $propagation, [Security.AccessControl.AccessControlType]::Allow)
    $security.AddAccessRule($usersRule)

    Set-Acl -LiteralPath $script:InstallRoot -AclObject $security

    Get-ChildItem -LiteralPath $script:InstallRoot -File -ErrorAction SilentlyContinue | ForEach-Object {
        try {
            $fileAcl = Get-Acl -LiteralPath $_.FullName
            $fileAcl.SetAccessRuleProtection($false, $false)
            Set-Acl -LiteralPath $_.FullName -AclObject $fileAcl
        }
        catch {
            # Ignore transient locks
        }
    }
}

function Save-JsonFile {
    param(
        [string]$Path,
        [object]$Value
    )

    $directory = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $directory)) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }
    $json = $Value | ConvertTo-Json -Depth 10
    Set-Content -LiteralPath $Path -Value $json -Encoding utf8
}

function Read-JsonFile {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        return $null
    }
    try {
        return Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json
    }
    catch {
        throw "Cannot read '$Path': $($_.Exception.Message)"
    }
}

function Find-CSharpCompiler {
    $candidates = @(
        (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
        (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) {
            return $candidate
        }
    }
    return $null
}

function Install-DotNetFramework48 {
    Write-TransportLog WARN '.NET Framework 4.8 compiler is missing.'
    $confirmation = Read-Host 'Download and install the official Microsoft .NET Framework 4.8 package? [y/N]'
    if ($confirmation -notmatch '^(?i:y|yes)$') {
        throw '.NET Framework installation was declined.'
    }

    $installerPath = Join-Path $env:TEMP 'geminUp-dotnet48-installer.exe'
    try {
        Write-TransportLog INFO 'Downloading .NET Framework 4.8 from Microsoft...'
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $script:DotNet48InstallerUri -OutFile $installerPath `
            -UseBasicParsing -TimeoutSec 300 -ErrorAction Stop
        $signature = Get-AuthenticodeSignature -LiteralPath $installerPath
        if ($signature.Status -ne [Management.Automation.SignatureStatus]::Valid -or
            $null -eq $signature.SignerCertificate -or
            $signature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
            throw 'Downloaded .NET installer does not have a valid Microsoft digital signature.'
        }

        Write-TransportLog INFO 'Installing .NET Framework 4.8...'
        $installer = Start-Process -FilePath $installerPath -ArgumentList '/q', '/norestart' `
            -Wait -PassThru -WindowStyle Hidden
        if ($installer.ExitCode -eq 3010) {
            throw '.NET Framework 4.8 was installed. Restart Windows, then run geminUp.bat again.'
        }
        if ($installer.ExitCode -ne 0) {
            throw ".NET Framework installer exited with code $($installer.ExitCode)."
        }
        Write-TransportLog OK '.NET Framework 4.8 installation completed.'
    }
    finally {
        if (Test-Path -LiteralPath $installerPath) {
            Remove-Item -LiteralPath $installerPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Get-CSharpCompiler {
    $compiler = Find-CSharpCompiler
    if ($null -ne $compiler) {
        return $compiler
    }
    Install-DotNetFramework48
    $compiler = Find-CSharpCompiler
    if ($null -eq $compiler) {
        throw 'The .NET Framework compiler is still missing. Repair the Windows .NET Framework component and retry.'
    }
    return $compiler
}

function Build-TransportExecutable {
    param([switch]$Force)

    if (-not (Test-Path -LiteralPath $script:SourcePath)) {
        throw "Transport source is missing: $script:SourcePath"
    }
    Initialize-InstallDirectory

    $requiresBuild = $Force -or -not (Test-Path -LiteralPath $script:ExecutablePath)
    if (-not $requiresBuild) {
        $requiresBuild = (Get-Item -LiteralPath $script:SourcePath).LastWriteTimeUtc -gt
            (Get-Item -LiteralPath $script:ExecutablePath).LastWriteTimeUtc
    }
    if (-not $requiresBuild) {
        return
    }

    $compiler = Get-CSharpCompiler
    $temporaryExe = Join-Path $script:InstallRoot 'geminUp.build.exe'
    if (Test-Path -LiteralPath $temporaryExe) {
        Remove-Item -LiteralPath $temporaryExe -Force
    }
    Write-TransportLog INFO 'Building the self-contained Windows transport...'
    & $compiler /nologo /target:exe /optimize+ /platform:anycpu "/out:$temporaryExe" `
        /reference:System.Web.Extensions.dll /reference:System.Security.dll $script:SourcePath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $temporaryExe)) {
        throw "C# compiler failed with exit code $LASTEXITCODE."
    }
    if (Test-Path -LiteralPath $script:ExecutablePath) {
        Unregister-TransportTask
        Stop-TransportProcess
        Remove-Item -LiteralPath $script:ExecutablePath -Force
    }
    Move-Item -LiteralPath $temporaryExe -Destination $script:ExecutablePath
    Write-TransportLog OK "Transport built: $script:ExecutablePath"
}

function Test-YouTubeRoutingEnabled {
    param([AllowNull()][object]$State)

    return $null -ne $State -and
        $State.PSObject.Properties.Name -contains 'YouTubeEnabled' -and
        [bool]$State.YouTubeEnabled
}

function Test-WebOnlyRoutingEnabled {
    param([AllowNull()][object]$State)

    return $null -ne $State -and
        $State.PSObject.Properties.Name -contains 'WebOnly' -and
        [bool]$State.WebOnly
}

function New-EffectiveDomainFile {
    param([bool]$YouTubeEnabled)

    if (-not $YouTubeEnabled) {
        return $script:DomainPath
    }
    if (-not (Test-Path -LiteralPath $script:YouTubeDomainPath)) {
        throw "YouTube routing file is missing: $script:YouTubeDomainPath"
    }

    Initialize-InstallDirectory
    $temporaryPath = Join-Path $script:InstallRoot ('domains-{0}.tmp' -f [Guid]::NewGuid().ToString('N'))
    try {
        $lines = @(
            Get-Content -LiteralPath $script:DomainPath -Encoding utf8
            Get-Content -LiteralPath $script:YouTubeDomainPath -Encoding utf8
        )
        [IO.File]::WriteAllLines($temporaryPath, [string[]]$lines, [Text.UTF8Encoding]::new($false))
        return $temporaryPath
    }
    catch {
        if (Test-Path -LiteralPath $temporaryPath) {
            Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue
        }
        throw
    }
}

function Invoke-SecureProxyConfiguration {
    param([bool]$YouTubeEnabled = $false)

    $secureProxy = Read-Host 'SOCKS5 (host:port:user:password)' -AsSecureString
    $pointer = [IntPtr]::Zero
    $plainProxy = $null
    $inputBytes = $null
    $effectiveDomainPath = $null
    try {
        $effectiveDomainPath = New-EffectiveDomainFile -YouTubeEnabled $YouTubeEnabled
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureProxy)
        $plainProxy = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        $startInfo = [Diagnostics.ProcessStartInfo]::new()
        $startInfo.FileName = $script:ExecutablePath
        $startInfo.Arguments = 'configure --config "{0}" --domains "{1}"' -f `
            $script:ConfigPath.Replace('"', '\"'), $effectiveDomainPath.Replace('"', '\"')
        $startInfo.UseShellExecute = $false
        $startInfo.CreateNoWindow = $true
        $startInfo.RedirectStandardInput = $true
        $startInfo.RedirectStandardOutput = $true
        $startInfo.RedirectStandardError = $true
        if ($startInfo.PSObject.Properties.Name -contains 'StandardOutputEncoding') {
            $startInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
        }
        if ($startInfo.PSObject.Properties.Name -contains 'StandardErrorEncoding') {
            $startInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
        }
        $process = [Diagnostics.Process]::new()
        $process.StartInfo = $startInfo
        if (-not $process.Start()) {
            throw 'Cannot start the transport configurator.'
        }
        $inputBytes = [Text.UTF8Encoding]::new($false).GetBytes($plainProxy + "`n")
        $process.StandardInput.BaseStream.Write($inputBytes, 0, $inputBytes.Length)
        $process.StandardInput.BaseStream.Flush()
        $process.StandardInput.Close()
        $output = $process.StandardOutput.ReadToEnd()
        $errorOutput = $process.StandardError.ReadToEnd()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) {
            $message = if ([string]::IsNullOrWhiteSpace($errorOutput)) { 'Unknown SOCKS5 validation error.' } else { $errorOutput.Trim() }
            if ($message.StartsWith('ERROR: ', [StringComparison]::OrdinalIgnoreCase)) {
                $message = $message.Substring(7).Trim()
            }
            throw $message
        }
        Write-TransportLog OK $output.Trim()
    }
    finally {
        $plainProxy = $null
        if ($null -ne $inputBytes) {
            [Array]::Clear($inputBytes, 0, $inputBytes.Length)
        }
        if ($pointer -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        }
        if ($null -ne $effectiveDomainPath -and
            -not [string]::Equals($effectiveDomainPath, $script:DomainPath, [StringComparison]::OrdinalIgnoreCase) -and
            (Test-Path -LiteralPath $effectiveDomainPath)) {
            Remove-Item -LiteralPath $effectiveDomainPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-DomainConfigurationRefresh {
    param([bool]$YouTubeEnabled = $false)

    $effectiveDomainPath = New-EffectiveDomainFile -YouTubeEnabled $YouTubeEnabled
    try {
        $output = & $script:ExecutablePath refresh-domains --config $script:ConfigPath --domains $effectiveDomainPath 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "Cannot refresh protected domains: $($output -join [Environment]::NewLine)"
        }
        Write-TransportLog OK ($output -join ' ')
    }
    finally {
        if (-not [string]::Equals($effectiveDomainPath, $script:DomainPath, [StringComparison]::OrdinalIgnoreCase) -and
            (Test-Path -LiteralPath $effectiveDomainPath)) {
            Remove-Item -LiteralPath $effectiveDomainPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Get-RegistryValueBackup {
    param(
        [string]$Path,
        [string]$Name
    )

    if (-not (Test-Path -LiteralPath $Path)) {
        return [PSCustomObject]@{ Path = $Path; Name = $Name; Exists = $false; Kind = ''; Value = $null }
    }
    $key = Get-Item -LiteralPath $Path
    if ($key.GetValueNames() -notcontains $Name) {
        return [PSCustomObject]@{ Path = $Path; Name = $Name; Exists = $false; Kind = ''; Value = $null }
    }
    return [PSCustomObject]@{
        Path = $Path
        Name = $Name
        Exists = $true
        Kind = $key.GetValueKind($Name).ToString()
        Value = $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    }
}

function Restore-RegistryValue {
    param([object]$Backup)

    if ($Backup.Exists) {
        if (-not (Test-Path -LiteralPath $Backup.Path)) {
            New-Item -Path $Backup.Path -Force | Out-Null
        }
        $propertyType = switch ([string]$Backup.Kind) {
            'DWord' { 'DWord' }
            'QWord' { 'QWord' }
            'ExpandString' { 'ExpandString' }
            'MultiString' { 'MultiString' }
            'Binary' { 'Binary' }
            default { 'String' }
        }
        New-ItemProperty -LiteralPath $Backup.Path -Name $Backup.Name -Value $Backup.Value `
            -PropertyType $propertyType -Force | Out-Null
    }
    elseif (Test-Path -LiteralPath $Backup.Path) {
        Remove-ItemProperty -LiteralPath $Backup.Path -Name $Backup.Name -ErrorAction SilentlyContinue
    }
}

function Set-FirefoxMachinePolicies {
    param([object]$PreferencesBackup)

    foreach ($path in @($script:FirefoxPolicyPath, $script:FirefoxProxyPolicyPath)) {
        if (-not (Test-Path -LiteralPath $path)) {
            New-Item -Path $path -Force | Out-Null
        }
    }
    New-ItemProperty -LiteralPath $script:FirefoxProxyPolicyPath -Name 'Mode' `
        -Value 'system' -PropertyType String -Force | Out-Null
    New-ItemProperty -LiteralPath $script:FirefoxProxyPolicyPath -Name 'Locked' `
        -Value 1 -PropertyType DWord -Force | Out-Null

    $preferences = [PSCustomObject]@{}
    if ($PreferencesBackup.Exists) {
        $raw = if ($PreferencesBackup.Value -is [array]) {
            [string]::Join([Environment]::NewLine, [string[]]$PreferencesBackup.Value)
        }
        else {
            [string]$PreferencesBackup.Value
        }
        try {
            $preferences = $raw | ConvertFrom-Json
            if ($null -eq $preferences) {
                throw 'JSON value is empty.'
            }
        }
        catch {
            throw "Existing Firefox Preferences policy is not valid JSON: $($_.Exception.Message)"
        }
    }
    $webrtcPolicy = [PSCustomObject]@{ Value = $false; Status = 'locked' }
    $preferences | Add-Member -NotePropertyName 'media.peerconnection.enabled' `
        -NotePropertyValue $webrtcPolicy -Force
    $json = $preferences | ConvertTo-Json -Depth 20
    New-ItemProperty -LiteralPath $script:FirefoxPolicyPath -Name 'Preferences' `
        -Value ([string[]]($json -split "`r?`n")) -PropertyType MultiString -Force | Out-Null
}

function New-TransportState {
    $registryBackups = @()
    foreach ($name in @('ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL')) {
        $registryBackups += Get-RegistryValueBackup -Path $script:InternetSettingsPath -Name $name
    }
    $registryBackups += Get-RegistryValueBackup -Path $script:InternetSettingsPolicyPath -Name 'ProxySettingsPerUser'

    $policyBackups = @()
    $policyPaths = @(
        'HKLM:\Software\Policies\Google\Chrome',
        'HKLM:\Software\Policies\Microsoft\Edge',
        'HKLM:\Software\Policies\BraveSoftware\Brave'
    )
    foreach ($path in $policyPaths) {
        foreach ($name in @('WebRtcIPHandlingPolicy', 'QuicAllowed')) {
            $policyBackups += Get-RegistryValueBackup -Path $path -Name $name
        }
    }
    $policyBackups += Get-RegistryValueBackup -Path $script:FirefoxProxyPolicyPath -Name 'Mode'
    $policyBackups += Get-RegistryValueBackup -Path $script:FirefoxProxyPolicyPath -Name 'Locked'
    $policyBackups += Get-RegistryValueBackup -Path $script:FirefoxPolicyPath -Name 'Preferences'

    return [PSCustomObject]@{
        Version = 4
        InstalledAtUtc = [DateTime]::UtcNow.ToString('o')
        WebOnly = $false
        YouTubeEnabled = $false
        RegistryBackups = $registryBackups
        PolicyBackups = $policyBackups
        ShortcutOwnerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        AntigravityShortcutBackups = @()
    }
}

function Notify-InternetSettingsChanged {
    if (-not ('GeminUp.NativeMethods' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace GeminUp {
    public static class NativeMethods {
        [DllImport("wininet.dll", SetLastError=true)]
        public static extern bool InternetSetOption(IntPtr hInternet, int option, IntPtr buffer, int length);
    }
}
"@
    }
    [GeminUp.NativeMethods]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null
    [GeminUp.NativeMethods]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null
}

function Set-SystemProxyAndPolicies {
    param([object]$State)

    foreach ($path in @($script:InternetSettingsPath, $script:InternetSettingsPolicyPath)) {
        if (-not (Test-Path -LiteralPath $path)) {
            New-Item -Path $path -Force | Out-Null
        }
    }
    New-ItemProperty -LiteralPath $script:InternetSettingsPolicyPath -Name 'ProxySettingsPerUser' `
        -Value 0 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -LiteralPath $script:InternetSettingsPath -Name 'ProxyEnable' -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -LiteralPath $script:InternetSettingsPath -Name 'ProxyServer' `
        -Value ('127.0.0.1:{0}' -f $script:ListenPort) -PropertyType String -Force | Out-Null
    New-ItemProperty -LiteralPath $script:InternetSettingsPath -Name 'ProxyOverride' `
        -Value '<local>;localhost;127.*' -PropertyType String -Force | Out-Null
    Remove-ItemProperty -LiteralPath $script:InternetSettingsPath -Name 'AutoConfigURL' -ErrorAction SilentlyContinue

    foreach ($path in @(
            'HKLM:\Software\Policies\Google\Chrome',
            'HKLM:\Software\Policies\Microsoft\Edge',
            'HKLM:\Software\Policies\BraveSoftware\Brave')) {
        if (-not (Test-Path -LiteralPath $path)) {
            New-Item -Path $path -Force | Out-Null
        }
        New-ItemProperty -LiteralPath $path -Name 'WebRtcIPHandlingPolicy' `
            -Value 'disable_non_proxied_udp' -PropertyType String -Force | Out-Null
        New-ItemProperty -LiteralPath $path -Name 'QuicAllowed' -Value 0 -PropertyType DWord -Force | Out-Null
    }

    $preferencesBackup = @($State.PolicyBackups | Where-Object {
            $_.Path -eq $script:FirefoxPolicyPath -and $_.Name -eq 'Preferences'
        })
    if ($preferencesBackup.Count -ne 1) {
        throw 'Firefox Preferences policy backup is missing from install state.'
    }
    Set-FirefoxMachinePolicies -PreferencesBackup $preferencesBackup[0]
    Notify-InternetSettingsChanged
    Write-TransportLog OK "Machine proxy points to 127.0.0.1:$script:ListenPort; non-proxied WebRTC and QUIC are disabled."
}

function Restore-SystemProxyAndPolicies {
    param([object]$State)

    foreach ($backup in @($State.RegistryBackups)) {
        Restore-RegistryValue -Backup $backup
    }
    foreach ($backup in @($State.PolicyBackups)) {
        Restore-RegistryValue -Backup $backup
    }
    Notify-InternetSettingsChanged
    Write-TransportLog OK 'Previous machine proxy and browser policy settings restored.'
}

function Get-AntigravityExecutablePath {
    $candidates = @()
    $running = Get-CimInstance Win32_Process -Filter "Name='Antigravity.exe'" -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -ne $running -and -not [string]::IsNullOrWhiteSpace($running.ExecutablePath)) {
        $candidates += [string]$running.ExecutablePath
    }
    $candidates += Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'

    foreach ($candidate in @($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            continue
        }
        $file = Get-Item -LiteralPath $candidate
        if ($file.Name -ne 'Antigravity.exe' -or $file.VersionInfo.CompanyName -ne 'Google') {
            Write-TransportLog WARN "Ignoring unexpected Antigravity candidate: $candidate"
            continue
        }
        return $file.FullName
    }
    return $null
}

function Get-AntigravityShortcutBackups {
    param([string]$AntigravityPath)

    $roots = @(
        [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory),
        [Environment]::GetFolderPath([Environment+SpecialFolder]::StartMenu),
        (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and (Test-Path -LiteralPath $_) } |
        Select-Object -Unique

    $shell = New-Object -ComObject WScript.Shell
    try {
        $backups = @()
        foreach ($shortcutPath in @($roots | ForEach-Object {
                    Get-ChildItem -LiteralPath $_ -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue
                } | Select-Object -ExpandProperty FullName -Unique)) {
            $shortcut = $shell.CreateShortcut($shortcutPath)
            if (-not [string]::Equals($shortcut.TargetPath, $AntigravityPath,
                    [StringComparison]::OrdinalIgnoreCase)) {
                continue
            }
            $backups += [PSCustomObject]@{
                Path = $shortcutPath
                Exists = $true
                TargetPath = [string]$shortcut.TargetPath
                Arguments = [string]$shortcut.Arguments
                WorkingDirectory = [string]$shortcut.WorkingDirectory
                IconLocation = [string]$shortcut.IconLocation
                Description = [string]$shortcut.Description
                WindowStyle = [int]$shortcut.WindowStyle
                Hotkey = [string]$shortcut.Hotkey
            }
        }

        if ($backups.Count -eq 0) {
            $programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
            if ([string]::IsNullOrWhiteSpace($programs)) {
                throw 'Cannot locate the current user Start Menu Programs directory.'
            }
            $backups += [PSCustomObject]@{
                Path = Join-Path $programs 'Antigravity (geminUp).lnk'
                Exists = $false
                TargetPath = $AntigravityPath
                Arguments = ''
                WorkingDirectory = Split-Path -Parent $AntigravityPath
                IconLocation = "$AntigravityPath,0"
                Description = 'Google Antigravity through geminUp'
                WindowStyle = 1
                Hotkey = ''
            }
        }
        return $backups
    }
    finally {
        if ($null -ne $shell) {
            [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) | Out-Null
        }
    }
}

function Get-AntigravityPatchRoots {
    $roots = New-Object System.Collections.Generic.List[string]
    foreach ($name in @('LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'USERPROFILE')) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { [void]$roots.Add($value) }
    }
    return @($roots | Select-Object -Unique)
}

function Get-AntigravityFastCandidates {
    param([string[]]$Roots = (Get-AntigravityPatchRoots))

    $relative = @(
        'Programs\antigravity\resources\bin\language_server.exe',
        'Programs\antigravity\resources\bin\language_server_windows_x64.exe',
        'Programs\antigravity\resources\bin\agy.exe',
        'Programs\Antigravity\resources\bin\language_server.exe',
        'Programs\Antigravity IDE\resources\bin\language_server.exe',
        'antigravity\resources\bin\language_server.exe',
        'Antigravity\resources\bin\language_server.exe',
        'agy\bin\agy.exe',
        'agy\bin\language_server.exe',
        'Antigravity\agy.exe',
        'Antigravity\language_server.exe',
        'Antigravity IDE\language_server.exe',
        'antigravity\language_server.exe',
        'scoop\apps\antigravity\current\resources\bin\language_server.exe',
        'scoop\apps\antigravity\current\agy.exe'
    )
    $paths = New-Object System.Collections.Generic.List[string]
    foreach ($root in @($Roots)) {
        if ([string]::IsNullOrWhiteSpace($root)) { continue }
        foreach ($tail in $relative) {
            [void]$paths.Add((Join-Path $root $tail))
        }
    }
    return @($paths | Select-Object -Unique)
}

function Get-AntigravityInstallDirs {
    $roots = New-Object System.Collections.Generic.List[string]
    $localAppData = [Environment]::GetEnvironmentVariable('LOCALAPPDATA')
    $programFiles = [Environment]::GetEnvironmentVariable('PROGRAMFILES')
    $programFilesX86 = [Environment]::GetEnvironmentVariable('PROGRAMFILES(X86)')
    $userProfile = [Environment]::GetEnvironmentVariable('USERPROFILE')

    foreach ($candidate in @(
            (Join-Path $localAppData 'Programs\antigravity'),
            (Join-Path $localAppData 'Programs\Antigravity'),
            (Join-Path $localAppData 'Programs\Antigravity IDE'),
            (Join-Path $localAppData 'antigravity'),
            (Join-Path $localAppData 'Antigravity'),
            (Join-Path $localAppData 'Antigravity IDE'),
            (Join-Path $localAppData 'agy'),
            (Join-Path $localAppData 'agy\bin'),
            (Join-Path $programFiles 'Antigravity'),
            (Join-Path $programFiles 'Antigravity IDE'),
            (Join-Path $programFiles 'antigravity'),
            (Join-Path $programFilesX86 'Antigravity'),
            (Join-Path $programFilesX86 'Antigravity IDE'),
            (Join-Path $programFilesX86 'antigravity'),
            (Join-Path $userProfile 'scoop\apps\antigravity\current'),
            (Join-Path $userProfile 'scoop\apps\antigravity')
        )) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Container)) {
            [void]$roots.Add($candidate)
        }
    }

    foreach ($parent in @($localAppData, $programFiles, $programFilesX86, (Join-Path $userProfile 'scoop\apps'))) {
        if (-not $parent -or -not (Test-Path -LiteralPath $parent)) { continue }
        try {
            Get-ChildItem -LiteralPath $parent -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                if ($_.Name -match '(?i)antigravity|^agy$') {
                    [void]$roots.Add($_.FullName)
                }
            }
        } catch {
            Write-Warning "Could not list '$parent': $($_.Exception.Message)"
        }
    }

    $programs = Join-Path $localAppData 'Programs'
    if ($programs -and (Test-Path -LiteralPath $programs)) {
        try {
            Get-ChildItem -LiteralPath $programs -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                if ($_.Name -match '(?i)antigravity|^agy$') {
                    [void]$roots.Add($_.FullName)
                }
            }
        } catch {
            Write-Warning "Could not list '$programs': $($_.Exception.Message)"
        }
    }

    return @($roots | Select-Object -Unique)
}

function Resolve-AntigravityPatchTargets {
    param(
        [Parameter(Mandatory = $true)][string]$InputPath,
        [switch]$Shallow
    )

    $cleaned = $InputPath.Trim().Trim('"').Trim("'")
    if ([string]::IsNullOrWhiteSpace($cleaned)) { return @() }
    if (-not (Test-Path -LiteralPath $cleaned)) {
        Write-Warning "Path does not exist: $cleaned"
        return @()
    }

    $item = Get-Item -LiteralPath $cleaned -Force
    $targets = New-Object System.Collections.Generic.List[System.IO.FileInfo]
    if (-not $item.PSIsContainer) {
        if ($script:AntigravityPatchFileNames -contains $item.Name) {
            [void]$targets.Add($item)
        } else {
            Write-Warning "Not an Antigravity patch target: $($item.Name). Expected agy.exe or language_server*.exe."
        }
        return @($targets)
    }

    if ($Shallow) {
        foreach ($relative in @(
                'resources\bin\language_server.exe',
                'resources\bin\language_server_windows_x64.exe',
                'resources\bin\agy.exe',
                'bin\language_server.exe',
                'bin\agy.exe',
                'language_server.exe',
                'language_server_windows_x64.exe',
                'agy.exe'
            )) {
            $candidate = Join-Path $item.FullName $relative
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                [void]$targets.Add((Get-Item -LiteralPath $candidate -Force))
            }
        }
        return @($targets)
    }

    Write-Host "  scanning $($item.FullName)" -ForegroundColor DarkCyan
    $pending = New-Object System.Collections.Generic.Queue[string]
    $pending.Enqueue($item.FullName)
    $listed = 0
    while ($pending.Count -gt 0) {
        $dir = $pending.Dequeue()
        $listed++
        if (($listed % 25) -eq 0) {
            Write-Host "  scanned folders: $listed" -ForegroundColor DarkGray
        }
        try {
            foreach ($child in @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) {
                if ($child.PSIsContainer) {
                    if ($child.Name -match '^(?i)(node_modules|\.git)$') { continue }
                    $pending.Enqueue($child.FullName)
                } elseif ($script:AntigravityPatchFileNames -contains $child.Name) {
                    [void]$targets.Add($child)
                }
            }
        } catch {
            Write-Warning "Could not list '$dir': $($_.Exception.Message)"
        }
    }
    return @($targets)
}

function Get-AntigravityPatchTargets {
    $targets = New-Object System.Collections.Generic.List[System.IO.FileInfo]
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

    Write-Host 'Looking for Antigravity binaries...' -ForegroundColor Cyan
    foreach ($path in @(Get-AntigravityFastCandidates)) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        if ($seen.Add($path)) {
            [void]$targets.Add((Get-Item -LiteralPath $path -Force))
        }
    }
    if ($targets.Count -gt 0) { return @($targets) }

    foreach ($dir in @(Get-AntigravityInstallDirs)) {
        foreach ($file in @(Resolve-AntigravityPatchTargets -InputPath $dir -Shallow)) {
            if ($seen.Add($file.FullName)) {
                [void]$targets.Add($file)
            }
        }
    }
    return @($targets)
}

function Read-AntigravityPatchTargets {
    while ($true) {
        Write-Host ''
        Write-Host 'Fast path: type the full path to agy.exe or language_server*.exe.' -ForegroundColor Yellow
        Write-Host 'Or type an install folder. Empty input cancels. Type scan <folder> to search it.' -ForegroundColor Yellow
        $answer = Read-Host 'Path'
        if ([string]::IsNullOrWhiteSpace($answer)) {
            Write-Warning 'Antigravity patch cancelled.'
            return @()
        }
        $scan = $answer.Trim() -match '^(?i)scan\s+(.+)$'
        $path = if ($scan) { $Matches[1] } else { $answer }
        $targets = @(Resolve-AntigravityPatchTargets -InputPath $path -Shallow:(-not $scan))
        if ($targets.Count -gt 0) { return $targets }
        Write-Warning 'No agy.exe or language_server*.exe found at that path.'
    }
}

function Find-AntigravityMarkerOffsets {
    param(
        [Parameter(Mandatory = $true)][byte[]]$Haystack,
        [Parameter(Mandatory = $true)][byte[]]$Needle
    )
    $found = New-Object System.Collections.Generic.List[int]
    if ($Needle.Length -eq 0 -or $Haystack.Length -lt $Needle.Length) { return @($found) }
    $offset = 0
    while ($offset -le ($Haystack.Length - $Needle.Length)) {
        $hit = [Array]::IndexOf($Haystack, $Needle[0], $offset)
        if ($hit -lt 0 -or $hit -gt ($Haystack.Length - $Needle.Length)) { break }
        $matched = $true
        for ($j = 1; $j -lt $Needle.Length; $j++) {
            if ($Haystack[$hit + $j] -ne $Needle[$j]) {
                $matched = $false
                break
            }
        }
        if ($matched) {
            [void]$found.Add($hit)
            $offset = $hit + $Needle.Length
        } else {
            $offset = $hit + 1
        }
    }
    return @($found)
}

function Set-AntigravityBinaryPatch {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][byte[]]$From,
        [Parameter(Mandatory = $true)][byte[]]$To
    )
    if ($From.Length -ne $To.Length) {
        throw "Antigravity patch markers have different lengths: $($From.Length) and $($To.Length)."
    }

    Write-Host "  reading $([IO.Path]::GetFileName($Path))..." -ForegroundColor DarkCyan
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $originalLength = $bytes.LongLength
    $hits = @(Find-AntigravityMarkerOffsets -Haystack $bytes -Needle $From)
    foreach ($hit in $hits) {
        [Buffer]::BlockCopy($To, 0, $bytes, $hit, $To.Length)
    }

    if ($hits.Count -eq 0) { return 0 }
    if ($bytes.LongLength -ne $originalLength) {
        throw "Patch would change the size of '$Path'. Write cancelled."
    }

    $backup = "$Path.bak"
    if (-not (Test-Path -LiteralPath $backup)) {
        Write-Host '  writing backup...' -ForegroundColor DarkCyan
        Copy-Item -LiteralPath $Path -Destination $backup -ErrorAction Stop
    }
    Write-Host '  writing patched file...' -ForegroundColor DarkCyan
    [System.IO.File]::WriteAllBytes($Path, $bytes)
    return $hits.Count
}

function Stop-AntigravityProcesses {
    $processNames = @('Antigravity', 'language_server', 'language_server_windows_x64', 'agy')
    $running = @(Get-Process -Name $processNames -ErrorAction SilentlyContinue)
    if ($running.Count -gt 0) {
        Write-Host "Closing $($running.Count) running Antigravity process(es) to release binary locks..." -ForegroundColor Cyan
        foreach ($proc in $running) {
            try {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                $proc.WaitForExit(3000) | Out-Null
            }
            catch {
                # Ignore processes that have already terminated
            }
        }
        Start-Sleep -Milliseconds 500
    }
}

function Invoke-AntigravityBinaryPatch {
    param([ValidateSet('Apply', 'Rollback')][string]$Direction = 'Apply')

    if ($script:AntigravityPatchFrom.Length -ne $script:AntigravityPatchTo.Length) {
        throw 'Antigravity patch markers must be the same length.'
    }
    # Assignment from an if-expression enumerates byte[] into Object[] on Windows PowerShell 5.1,
    # and Buffer.BlockCopy then rejects the source as a non-primitive array.
    $from = $script:AntigravityPatchTo
    $to = $script:AntigravityPatchFrom
    if ($Direction -eq 'Apply') {
        $from = $script:AntigravityPatchFrom
        $to = $script:AntigravityPatchTo
    }
    $label = if ($Direction -eq 'Apply') { 'Patch' } else { 'Rollback' }

    $targets = @(Get-AntigravityPatchTargets)
    if ($targets.Count -eq 0) {
        $targets = @(Read-AntigravityPatchTargets)
    }
    if ($targets.Count -eq 0) {
        return $false
    }

    Stop-AntigravityProcesses

    $changed = 0
    $index = 0
    foreach ($file in $targets) {
        $index++
        try {
            Write-Host ("[{0}/{1}] {2}" -f $index, $targets.Count, $file.FullName) -ForegroundColor Cyan
            Write-Host "  reading $($file.Name)..." -ForegroundColor DarkCyan
            $current = [System.IO.File]::ReadAllBytes($file.FullName)
            $already = @(Find-AntigravityMarkerOffsets -Haystack $current -Needle $to)
            if ($already.Count -gt 0) {
                Write-Host "  [OK] $($file.Name) is already in the requested state" -ForegroundColor Green
                continue
            }
            $pending = @(Find-AntigravityMarkerOffsets -Haystack $current -Needle $from)
            if ($pending.Count -eq 0) {
                Write-Warning "  $($file.FullName): marker not found, file skipped."
                continue
            }

            if ($from.Length -ne $to.Length) {
                throw 'Antigravity patch markers must be the same length.'
            }
            foreach ($hit in $pending) {
                [Buffer]::BlockCopy($to, 0, $current, $hit, $to.Length)
            }
            $backup = "$($file.FullName).bak"
            if (-not (Test-Path -LiteralPath $backup)) {
                Write-Host '  writing backup...' -ForegroundColor DarkCyan
                Copy-Item -LiteralPath $file.FullName -Destination $backup -ErrorAction Stop
            }
            Write-Host '  writing patched file...' -ForegroundColor DarkCyan
            $written = $false
            for ($attempt = 1; $attempt -le 3; $attempt++) {
                try {
                    [System.IO.File]::WriteAllBytes($file.FullName, $current)
                    $written = $true
                    break
                }
                catch [System.IO.IOException] {
                    if ($attempt -lt 3) {
                        Stop-AntigravityProcesses
                        Start-Sleep -Milliseconds 500
                    }
                    else {
                        throw
                    }
                }
            }
            if ($written) {
                $changed++
                Write-Host "  [OK] $($file.Name): replacements=$($pending.Count)" -ForegroundColor Green
            }
        } catch {
            Write-Warning "  $($file.FullName): $($_.Exception.Message)"
        }
    }

    # Also update app.asar router hook
    try {
        $asarChanged = Invoke-AntigravityAsarPatch -Direction $Direction
        if ($asarChanged) { $changed++ }
    } catch {
        Write-Warning "  app.asar: $($_.Exception.Message)"
    }

    if ($changed -eq 0) {
        Write-Host "$label did not change files (already applied, or the marker is missing)." -ForegroundColor DarkYellow
    } else {
        Write-Host "$label applied to $changed Antigravity file(s). File sizes were not changed." -ForegroundColor Green
    }
    return ($changed -gt 0)
}

function Invoke-AntigravityAsarPatch {
    param([ValidateSet('Apply', 'Rollback')][string]$Direction = 'Apply')

    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\resources\app.asar'),
        (Join-Path $env:ProgramFiles 'Antigravity\resources\app.asar')
    )
    $targetPath = $null
    foreach ($cand in $candidates) {
        if (Test-Path -LiteralPath $cand) {
            $targetPath = $cand
            break
        }
    }
    if (-not $targetPath) {
        Write-TransportLog WARN 'Antigravity app.asar not found.'
        return $false
    }

    # Marker set 1: Antigravity 2.31+ / 2.32+ (dist/lsDefaults.js base flags)
    $modernOriginal = ("// Every LS's base flags. No Electron imports: pure modules use this file.`n" +
        "Object.defineProperty(exports, `"`_`_esModule`", { value: true });`n" +
        "exports.LS_CLOUD_CODE_ENDPOINT = exports.LS_API_SERVER_URL = void 0;`n" +
        "exports.baseLsArgs = baseLsArgs;`n" +
        "exports.LS_API_SERVER_URL = 'https://generativelanguage.googleapis.com';`n" +
        "exports.LS_CLOUD_CODE_ENDPOINT = 'https://daily-cloudcode-pa.googleapis.com';")

    $modernCore = ("Object.defineProperty(exports, `"`_`_esModule`", { value: true });`n" +
        "exports.LS_CLOUD_CODE_ENDPOINT = exports.LS_API_SERVER_URL = void 0;`n" +
        "exports.baseLsArgs = baseLsArgs;`n" +
        "exports.LS_API_SERVER_URL = 'https://generativelanguage.googleapis.com';`n" +
        "exports.LS_CLOUD_CODE_ENDPOINT = process.env.ARGON_ENDPOINT || 'https://daily-cloudcode-pa.googleapis.com';")

    $commentPrefix = "// geminUp router"
    $padLen = $modernOriginal.Length - $modernCore.Length - $commentPrefix.Length - 1
    $modernPatched = ($commentPrefix + (' ' * $padLen) + "`n" + $modernCore)

    # Marker set 2: Legacy Antigravity 2.2x (dist/languageServer.js inline args)
    $legacyOriginal = "            '--cloud_code_endpoint',`n            'https://daily-cloudcode-pa.googleapis.com',`n            '--enable_sidecars',`n        ];`n        // Point the LS at the main process' host bridge server. The LS tolerates"
    $legacyPrefix = "            '--cloud_code_endpoint',`n            process.env.ARGON_ENDPOINT||'https://daily-cloudcode-pa.googleapis.com',`n            '--enable_sidecars',`n        ];`n        // geminUp router: "
    $legacyPatched = $legacyPrefix.PadRight($legacyOriginal.Length, ' ')

    $bytes = [System.IO.File]::ReadAllBytes($targetPath)
    $patchPairs = @(
        @{ Original = $modernOriginal; Patched = $modernPatched },
        @{ Original = $legacyOriginal; Patched = $legacyPatched }
    )

    $appliedAny = $false
    foreach ($pair in $patchPairs) {
        $from = if ($Direction -eq 'Apply') { $pair.Original } else { $pair.Patched }
        $to = if ($Direction -eq 'Apply') { $pair.Patched } else { $pair.Original }

        $fromBytes = [System.Text.Encoding]::UTF8.GetBytes($from)
        $toBytes = [System.Text.Encoding]::UTF8.GetBytes($to)

        $hits = @(Find-AntigravityMarkerOffsets -Haystack $bytes -Needle $fromBytes)
        if ($hits.Count -gt 0) {
            $backup = "${targetPath}.bak"
            if (-not (Test-Path -LiteralPath $backup)) {
                Write-Host '  writing app.asar backup...' -ForegroundColor DarkCyan
                Copy-Item -LiteralPath $targetPath -Destination $backup -ErrorAction Stop
            }

            foreach ($hit in $hits) {
                [Buffer]::BlockCopy($toBytes, 0, $bytes, $hit, $toBytes.Length)
            }

            [System.IO.File]::WriteAllBytes($targetPath, $bytes)
            Write-Host "  [OK] app.asar: patched Cloud Code router hook (replacements=$($hits.Count))" -ForegroundColor Green
            $appliedAny = $true
            break
        }

        $already = @(Find-AntigravityMarkerOffsets -Haystack $bytes -Needle $toBytes)
        if ($already.Count -gt 0) {
            Write-Host "  [OK] app.asar is already in the requested ($Direction) state" -ForegroundColor Green
            return $true
        }
    }

    if (-not $appliedAny) {
        Write-Warning "  ${targetPath}: Cloud Code endpoint marker not found, file skipped."
        return $false
    }
    return $true
}

function Get-SonnetRedirectState {
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    if (Test-Path -LiteralPath $cfgFile) {
        try {
            $data = Get-Content -LiteralPath $cfgFile -Raw -Encoding utf8 | ConvertFrom-Json
            return [bool]$data.redirectSonnetToArgon
        } catch { }
    }
    return $false
}

function Get-FlashRedirectState {
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    if (Test-Path -LiteralPath $cfgFile) {
        try {
            $data = Get-Content -LiteralPath $cfgFile -Raw -Encoding utf8 | ConvertFrom-Json
            if ($data.PSObject.Properties.Name -contains 'redirectFlashToPool') {
                return [bool]$data.redirectFlashToPool
            }
        } catch { }
    }
    return $false
}

function Get-VisionRedirectState {
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    if (Test-Path -LiteralPath $cfgFile) {
        try {
            $data = Get-Content -LiteralPath $cfgFile -Raw -Encoding utf8 | ConvertFrom-Json
            if ($data.PSObject.Properties.Name -contains 'passVisionToCloudCode') {
                return [bool]$data.passVisionToCloudCode
            }
        } catch { }
    }
    return $false
}

function Set-SonnetRedirectState {
    param([bool]$Enabled)
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    $currentFlash = Get-FlashRedirectState
    $currentVision = Get-VisionRedirectState
    $currentUnlockOnly = Get-ModelUnlockerOnlyState
    $obj = @{
        redirectSonnetToArgon = $Enabled
        redirectFlashToPool = $currentFlash
        passVisionToCloudCode = $currentVision
        targetModel = 'claude-sonnet-4-6'
        failClosed = $true
        unlockOnly = $currentUnlockOnly
        tokenizerEnabled = (-not $currentUnlockOnly)
        updatedAt = (Get-Date).ToString('o')
    }
    $json = ConvertTo-Json -InputObject $obj -Compress
    [System.IO.File]::WriteAllText($cfgFile, $json, [System.Text.Encoding]::UTF8)
    return $Enabled
}

function Set-FlashRedirectState {
    param([bool]$Enabled)
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    $currentSonnet = Get-SonnetRedirectState
    $currentVision = Get-VisionRedirectState
    $currentUnlockOnly = Get-ModelUnlockerOnlyState
    $obj = @{
        redirectSonnetToArgon = $currentSonnet
        redirectFlashToPool = $Enabled
        passVisionToCloudCode = $currentVision
        targetModel = 'claude-sonnet-4-6'
        failClosed = $true
        unlockOnly = $currentUnlockOnly
        tokenizerEnabled = (-not $currentUnlockOnly)
        updatedAt = (Get-Date).ToString('o')
    }
    $json = ConvertTo-Json -InputObject $obj -Compress
    [System.IO.File]::WriteAllText($cfgFile, $json, [System.Text.Encoding]::UTF8)
    return $Enabled
}

function Set-VisionRedirectState {
    param([bool]$Enabled)
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    $currentSonnet = Get-SonnetRedirectState
    $currentFlash = Get-FlashRedirectState
    $currentUnlockOnly = Get-ModelUnlockerOnlyState
    $obj = @{
        redirectSonnetToArgon = $currentSonnet
        redirectFlashToPool = $currentFlash
        passVisionToCloudCode = $Enabled
        targetModel = 'claude-sonnet-4-6'
        failClosed = $true
        unlockOnly = $currentUnlockOnly
        tokenizerEnabled = (-not $currentUnlockOnly)
        updatedAt = (Get-Date).ToString('o')
    }
    $json = ConvertTo-Json -InputObject $obj -Compress
    [System.IO.File]::WriteAllText($cfgFile, $json, [System.Text.Encoding]::UTF8)
    return $Enabled
}

function Get-ModelUnlockerOnlyState {
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    if (Test-Path -LiteralPath $cfgFile) {
        try {
            $data = Get-Content -LiteralPath $cfgFile -Raw -Encoding utf8 | ConvertFrom-Json
            if ($data.PSObject.Properties.Name -contains 'unlockOnly') {
                return [bool]$data.unlockOnly
            }
        } catch { }
    }
    return $false
}

function Set-ModelUnlockerConfig {
    param([bool]$UnlockOnly)
    $cfgFile = Join-Path $script:ArgonDir 'redirect-config.json'
    $currentSonnet = Get-SonnetRedirectState
    $currentFlash = Get-FlashRedirectState
    $currentVision = Get-VisionRedirectState
    $obj = @{
        redirectSonnetToArgon = $currentSonnet
        redirectFlashToPool = $currentFlash
        passVisionToCloudCode = $currentVision
        targetModel = 'claude-sonnet-4-6'
        failClosed = $true
        unlockOnly = $UnlockOnly
        tokenizerEnabled = (-not $UnlockOnly)
        updatedAt = (Get-Date).ToString('o')
    }
    $json = ConvertTo-Json -InputObject $obj -Compress
    $cfgDir = [System.IO.Path]::GetDirectoryName($cfgFile)
    if (-not (Test-Path -LiteralPath $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null }
    [System.IO.File]::WriteAllText($cfgFile, $json, [System.Text.Encoding]::UTF8)
    return $UnlockOnly
}

function Test-AntigravityBinaryPatchApplied {
    foreach ($path in @(Get-AntigravityFastCandidates)) {
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            try {
                $bytes = [System.IO.File]::ReadAllBytes($path)
                $hits = @(Find-AntigravityMarkerOffsets -Haystack $bytes -Needle $script:AntigravityPatchTo)
                if ($hits.Count -gt 0) { return $true }
            } catch { }
        }
    }
    return $false
}

function Broadcast-EnvironmentChange {
    try {
        $sig = @'
[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
'@
        $type = Add-Type -MemberDefinition $sig -Name ('Win32Env_' + [Guid]::NewGuid().ToString('N').Substring(0,8)) -Namespace 'geminUp' -PassThru -ErrorAction SilentlyContinue
        if ($type) {
            $result = [UIntPtr]::Zero
            [void]$type::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 3000, [ref]$result)
        }
    } catch { }
}

function Start-AntigravityIdeProcess {
    param([string]$ArgonEndpoint = $null)
    $exeCandidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'),
        (Join-Path $env:ProgramFiles 'Antigravity\Antigravity.exe')
    )
    $targetExe = $exeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $targetExe) {
        Write-Warning 'Antigravity.exe not found on disk.'
        return $false
    }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $targetExe
    $psi.WorkingDirectory = [System.IO.Path]::GetDirectoryName($targetExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $false
    $psi.RedirectStandardError = $false
    $psi.CreateNoWindow = $false
    
    if (-not [string]::IsNullOrWhiteSpace($ArgonEndpoint)) {
        $psi.EnvironmentVariables['ARGON_ENDPOINT'] = $ArgonEndpoint
    } else {
        $psi.EnvironmentVariables.Remove('ARGON_ENDPOINT')
    }

    try {
        [System.Diagnostics.Process]::Start($psi) | Out-Null
        return $true
    } catch {
        Write-Warning "Failed to start Antigravity IDE: $($_.Exception.Message)"
        return $false
    }
}

function Enable-ModelUnlocker {
    Set-ModelUnlockerConfig -UnlockOnly $true | Out-Null
    
    # 1. Sync latest gateway scripts if present
    if (Test-Path -LiteralPath $script:ArgonSourceDir) {
        Get-ChildItem -LiteralPath $script:ArgonSourceDir -Filter '*.js' | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $script:ArgonDir -Force
        }
    }

    # 2. Apply app.asar hook so process.env.ARGON_ENDPOINT is respected
    try {
        Invoke-AntigravityAsarPatch -Direction Apply | Out-Null
    } catch {
        Write-Warning "Failed to patch app.asar: $($_.Exception.Message)"
    }

    # 3. Set environment variables persistently and broadcast change
    $targetUrl = "http://127.0.0.1:$script:ArgonListenPort"
    [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $targetUrl, 'User')
    [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $targetUrl, 'Process')
    Set-ItemProperty -Path 'HKCU:\Environment' -Name 'ARGON_ENDPOINT' -Value $targetUrl -Type String -Force -ErrorAction SilentlyContinue
    Broadcast-EnvironmentChange

    # 4. Ensure Argon Gateway service is running and restarted with latest code
    $status = Get-ArgonBridgeStatus
    if ($status.Listening) {
        Stop-ArgonBridge
    }
    Start-ArgonBridge -SkipSonnetSync

    # 5. Check if Antigravity IDE is currently running
    $antigravityProcs = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)
    $runningLs = @(Get-Process -Name 'language_server' -ErrorAction SilentlyContinue)

    Write-TransportLog OK 'Gemini 4 Model Unlocker: ENABLED (Pure passthrough, zero compression).'
    Write-Host '  Prompts are passed 100% untouched directly to Google Cloud Code PA.' -ForegroundColor Green
    Write-Host '  Gemini 4 Hydrogen, Carbon, and Argon are unlocked as active buttons in the catalog.' -ForegroundColor Green

    if ($antigravityProcs.Count -gt 0) {
        Write-Host ''
        Write-Host '  [i] Перезапуск Antigravity IDE в фоновом режиме с ARGON_ENDPOINT...' -ForegroundColor Yellow
        Stop-AntigravityProcesses
        Start-Sleep -Seconds 1

        if (Start-AntigravityIdeProcess -ArgonEndpoint $targetUrl) {
            Write-Host '  [OK] Antigravity IDE успешно перезапущен с активным Model Unlocker.' -ForegroundColor Green
        }
    } elseif ($runningLs.Count -gt 0) {
        $runningLs | Stop-Process -Force -ErrorAction SilentlyContinue
        Write-Host '  Language server recycled to adopt Model Unlocker proxy.' -ForegroundColor DarkCyan
    }
}

function Disable-ModelUnlocker {
    Set-ModelUnlockerConfig -UnlockOnly $false | Out-Null
    
    # 1. Remove environment variables
    [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $null, 'User')
    [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $null, 'Process')
    Remove-ItemProperty -Path 'HKCU:\Environment' -Name 'ARGON_ENDPOINT' -ErrorAction SilentlyContinue
    Broadcast-EnvironmentChange

    # 2. Stop Argon Bridge if Jewish Tokenizer is not active
    $currentSonnet = Get-SonnetRedirectState
    if (-not $currentSonnet) {
        Stop-ArgonBridge
    }

    # 3. Automatically restart Antigravity IDE if running so it returns to direct cloud code
    $antigravityProcs = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)
    $runningLs = @(Get-Process -Name 'language_server' -ErrorAction SilentlyContinue)
    if ($antigravityProcs.Count -gt 0) {
        Write-Host ''
        Write-Host '  [i] Перезапуск Antigravity IDE для возврата к прямому Cloud Code...' -ForegroundColor Yellow
        Stop-AntigravityProcesses
        Start-Sleep -Seconds 1

        if (Start-AntigravityIdeProcess) {
            Write-Host '  [OK] Antigravity IDE перезапущен в штатном режиме.' -ForegroundColor Green
        }
    } elseif ($runningLs.Count -gt 0) {
        $runningLs | Stop-Process -Force -ErrorAction SilentlyContinue
        Write-Host '  Language server recycled to restore direct Google Cloud Code PA.' -ForegroundColor DarkCyan
    }

    Write-TransportLog OK 'Gemini 4 Model Unlocker: DISABLED (Direct to Google Cloud Code).'
}

function Switch-AntigravityVisionRouting {
    $current = Get-VisionRedirectState
    $newState = -not $current
    Set-VisionRedirectState -Enabled $newState | Out-Null
    Write-Host ''
    if ($newState) {
        Write-TransportLog OK 'Vision Mode: DIRECT CLOUD CODE MULTIMODAL.'
        Write-Host '  Requests with attached images are routed directly to Google Cloud Code for native pixel-level vision.' -ForegroundColor Green
    } else {
        $userDownloads = [IO.Path]::Combine($env:USERPROFILE, 'Downloads')
        Write-TransportLog OK "Vision Mode: LOCAL DISK BRIDGE ($userDownloads)."
        Write-Host '  Attached images are automatically saved to Downloads and injected with file paths for workspace tool inspection.' -ForegroundColor White
    }
    Write-Host ''
}

function Switch-AntigravityFlashRouting {
    $current = Get-FlashRedirectState
    $newState = -not $current
    Set-FlashRedirectState -Enabled $newState | Out-Null
    Write-Host ''
    if ($newState) {
        Write-TransportLog OK 'Gemini Flash -> Ultra-Quota Pool Redirection: ENABLED.'
        Write-Host '  All Flash requests in Antigravity are now routed through the rotating Ultra-Quota pool.' -ForegroundColor Green
    } else {
        Write-TransportLog OK 'Gemini Flash -> Ultra-Quota Pool Redirection: OPTIONAL (Dedicated model only).'
        Write-Host '  Standard Flash requests go direct to Cloud Code; dedicated "Gemini Flash (geminUp Ultra-Quota)" uses the pool.' -ForegroundColor White
    }
    Write-Host ''
}

function Set-AntigravityArgonRouting {
    param(
        [Parameter(Mandatory = $true)]
        [bool]$Enabled,
        [switch]$Silent
    )

    Set-SonnetRedirectState -Enabled $Enabled | Out-Null
    $targetUrl = "http://127.0.0.1:$script:ArgonListenPort"

    if ($Enabled) {
        # 1. Apply app.asar hook so process.env.ARGON_ENDPOINT is respected
        try {
            Invoke-AntigravityAsarPatch -Direction Apply | Out-Null
        } catch {
            if (-not $Silent) {
                Write-Warning "Failed to patch app.asar: $($_.Exception.Message)"
            }
        }

        # 2. Set environment variables
        [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $targetUrl, 'User')
        [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $targetUrl, 'Process')

        # 3. Ensure Argon Gateway service is running
        $status = Get-ArgonBridgeStatus
        if (-not $status.Listening) {
            Start-ArgonBridge -SkipSonnetSync
        }

        # 4. Automatically restart Antigravity IDE if running, otherwise recycle language_server
        $antigravityProcs = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)
        $runningLs = @(Get-Process -Name 'language_server' -ErrorAction SilentlyContinue)
        if ($antigravityProcs.Count -gt 0) {
            Write-Host '  Перезапуск Antigravity IDE для применения маршрутизации...' -ForegroundColor Yellow
            Stop-AntigravityProcesses
            Start-Sleep -Seconds 1
            Start-AntigravityIdeProcess -ArgonEndpoint $targetUrl | Out-Null
        } elseif ($runningLs.Count -gt 0) {
            $runningLs | Stop-Process -Force -ErrorAction SilentlyContinue
            if (-not $Silent) {
                Write-Host '  Language server recycled to adopt local Jewish Tokenizer proxy.' -ForegroundColor DarkCyan
            }
        }

        if (-not $Silent) {
            Write-Host ''
            Write-TransportLog OK 'Jewish Tokenizer (Antigravity Token Saver Proxy): ENABLED.'
            Write-Host '  All Antigravity requests are transparently routed through local Jewish Tokenizer.' -ForegroundColor Green
            Write-Host '  JIGIT Engine compresses oversized tool outputs and files into local capsules.' -ForegroundColor Green
            Write-Host '  Saves 60% - 90% prompt tokens on each request using native IDE credentials.' -ForegroundColor Green
            Write-Host '  Restart Antigravity IDE if language server does not restart automatically.' -ForegroundColor Yellow
            Write-Host ''
        }
    } else {
        # 1. Remove environment variables
        [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $null, 'User')
        [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $null, 'Process')
        Remove-ItemProperty -Path 'HKCU:\Environment' -Name 'ARGON_ENDPOINT' -ErrorAction SilentlyContinue

        # 2. Gently terminate running language_server.exe instances
        $runningLs = @(Get-Process -Name 'language_server' -ErrorAction SilentlyContinue)
        if ($runningLs.Count -gt 0) {
            $runningLs | Stop-Process -Force -ErrorAction SilentlyContinue
        }

        if (-not $Silent) {
            Write-Host ''
            Write-TransportLog OK 'Jewish Tokenizer (Antigravity Token Saver Proxy): DISABLED.'
            Write-Host '  Antigravity requests will go directly to Google Cloud backend without proxy.' -ForegroundColor White
            Write-Host '  Restart Antigravity IDE to complete the switch.' -ForegroundColor Yellow
            Write-Host ''
        }
    }
}

function Switch-AntigravityArgonRouting {
    $current = Get-SonnetRedirectState
    $routingEnv = [Environment]::GetEnvironmentVariable('ARGON_ENDPOINT', 'User')
    $currentlyActive = $current -or (-not [string]::IsNullOrWhiteSpace($routingEnv))
    $newState = -not $currentlyActive
    Set-AntigravityArgonRouting -Enabled $newState
}

function Set-AntigravityShortcutRouting {

    param([object]$State)

    $antigravityPath = Get-AntigravityExecutablePath
    if ([string]::IsNullOrWhiteSpace($antigravityPath)) {
        Write-TransportLog WARN 'Antigravity is not installed for the current user; no Antigravity shortcut was changed.'
        return
    }

    $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if (-not ($State.PSObject.Properties.Name -contains 'ShortcutOwnerSid')) {
        $State | Add-Member -NotePropertyName ShortcutOwnerSid -NotePropertyValue $ownerSid
    }
    if (-not [string]::Equals([string]$State.ShortcutOwnerSid, $ownerSid, [StringComparison]::Ordinal)) {
        throw 'Antigravity shortcut state belongs to another Windows user.'
    }
    if (-not ($State.PSObject.Properties.Name -contains 'AntigravityShortcutBackups') -or
        @($State.AntigravityShortcutBackups).Count -eq 0) {
        $backups = @(Get-AntigravityShortcutBackups -AntigravityPath $antigravityPath)
        $State | Add-Member -NotePropertyName AntigravityShortcutBackups -NotePropertyValue $backups -Force
        $State.Version = 4
        Save-JsonFile -Path $script:StatePath -Value $State
    }

    $shell = New-Object -ComObject WScript.Shell
    $changed = @()
    try {
        foreach ($backup in @($State.AntigravityShortcutBackups)) {
            $shortcutDirectory = Split-Path -Parent ([string]$backup.Path)
            if (-not (Test-Path -LiteralPath $shortcutDirectory)) {
                New-Item -ItemType Directory -Path $shortcutDirectory -Force | Out-Null
            }
            $argumentBytes = [Text.UTF8Encoding]::new($false).GetBytes([string]$backup.Arguments)
            try {
                $encodedArguments = [Convert]::ToBase64String($argumentBytes)
            }
            finally {
                [Array]::Clear($argumentBytes, 0, $argumentBytes.Length)
            }
            $shortcut = $shell.CreateShortcut([string]$backup.Path)
            $shortcut.TargetPath = $script:ExecutablePath
            $shortcut.Arguments = 'launch-antigravity --config "{0}" --target "{1}" --original-arguments "{2}"' -f `
                $script:ConfigPath.Replace('"', '\"'), ([string]$backup.TargetPath).Replace('"', '\"'), $encodedArguments
            $shortcut.WorkingDirectory = Split-Path -Parent ([string]$backup.TargetPath)
            $shortcut.IconLocation = if ([string]::IsNullOrWhiteSpace([string]$backup.IconLocation)) {
                "{0},0" -f [string]$backup.TargetPath
            } else { [string]$backup.IconLocation }
            $shortcut.Description = 'Google Antigravity through geminUp'
            $shortcut.WindowStyle = [int]$backup.WindowStyle
            if (-not [string]::IsNullOrWhiteSpace([string]$backup.Hotkey)) {
                $shortcut.Hotkey = [string]$backup.Hotkey
            }
            $shortcut.Save()
            $changed += [string]$backup.Path
        }
    }
    catch {
        Restore-AntigravityShortcuts -State $State -Paths $changed
        throw "Cannot configure Antigravity shortcuts: $($_.Exception.Message)"
    }
    finally {
        if ($null -ne $shell) {
            [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) | Out-Null
        }
    }
    Write-TransportLog OK "Antigravity launcher configured for $($changed.Count) shortcut(s); only its process tree receives proxy variables."
}

function Restore-AntigravityShortcuts {
    param(
        [object]$State,
        [string[]]$Paths = @()
    )

    if (-not ($State.PSObject.Properties.Name -contains 'AntigravityShortcutBackups')) {
        return
    }
    $pathFilter = @($Paths)
    $shell = New-Object -ComObject WScript.Shell
    try {
        foreach ($backup in @($State.AntigravityShortcutBackups)) {
            if ($pathFilter.Count -gt 0 -and $pathFilter -notcontains [string]$backup.Path) {
                continue
            }
            if (-not [bool]$backup.Exists) {
                if (Test-Path -LiteralPath ([string]$backup.Path)) {
                    $current = $shell.CreateShortcut([string]$backup.Path)
                    if ([string]::Equals($current.TargetPath, $script:ExecutablePath,
                            [StringComparison]::OrdinalIgnoreCase)) {
                        Remove-Item -LiteralPath ([string]$backup.Path) -Force
                    }
                }
                continue
            }
            if (Test-Path -LiteralPath ([string]$backup.Path)) {
                $current = $shell.CreateShortcut([string]$backup.Path)
                if (-not [string]::Equals($current.TargetPath, $script:ExecutablePath,
                        [StringComparison]::OrdinalIgnoreCase)) {
                    Write-TransportLog WARN "Shortcut changed after geminUp setup; leaving it untouched: $($backup.Path)"
                    continue
                }
            }
            $shortcut = $shell.CreateShortcut([string]$backup.Path)
            $shortcut.TargetPath = [string]$backup.TargetPath
            $shortcut.Arguments = [string]$backup.Arguments
            $shortcut.WorkingDirectory = [string]$backup.WorkingDirectory
            $shortcut.IconLocation = [string]$backup.IconLocation
            $shortcut.Description = [string]$backup.Description
            $shortcut.WindowStyle = [int]$backup.WindowStyle
            $shortcut.Hotkey = [string]$backup.Hotkey
            $shortcut.Save()
        }
    }
    finally {
        if ($null -ne $shell) {
            [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) | Out-Null
        }
    }
}

function Stop-TransportProcess {
    if (-not (Test-Path -LiteralPath $script:PidPath)) {
        return
    }
    try {
        $rawPid = Get-Content -LiteralPath $script:PidPath -Raw -Encoding utf8
        $transportPid = 0
        if (-not [int]::TryParse($rawPid.Trim(), [ref]$transportPid)) {
            throw 'PID file is malformed.'
        }
        $process = Get-Process -Id $transportPid -ErrorAction SilentlyContinue
        if ($null -ne $process) {
            $actualPath = $process.Path
            if (-not [string]::Equals($actualPath, $script:ExecutablePath, [StringComparison]::OrdinalIgnoreCase)) {
                Write-TransportLog WARN "Stale PID file points to another executable; PID $transportPid was not stopped."
                return
            }
            Stop-Process -Id $transportPid -Force -ErrorAction Stop
            $process.WaitForExit(5000) | Out-Null
            Write-TransportLog OK 'Background transport stopped.'
        }
    }
    finally {
        if (Test-Path -LiteralPath $script:PidPath) {
            Remove-Item -LiteralPath $script:PidPath -Force
        }
    }
}

function Start-TransportProcess {
    Stop-TransportProcess
    $arguments = @(
        'run', '--config', ('"{0}"' -f $script:ConfigPath),
        '--pid', ('"{0}"' -f $script:PidPath),
        '--log', ('"{0}"' -f $script:LogPath)
    )
    Start-Process -FilePath $script:ExecutablePath -ArgumentList $arguments -WindowStyle Hidden | Out-Null
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $client = [Net.Sockets.TcpClient]::new()
            $async = $client.BeginConnect('127.0.0.1', $script:ListenPort, $null, $null)
            if ($async.AsyncWaitHandle.WaitOne(250)) {
                $client.EndConnect($async)
                $async.AsyncWaitHandle.Close()
                $client.Close()
                Write-TransportLog OK 'Background transport is accepting local connections.'
                return
            }
            $async.AsyncWaitHandle.Close()
            $client.Close()
        }
        catch {
            Start-Sleep -Milliseconds 200
        }
    }
    throw 'Background transport did not start within 10 seconds. Check transport.log.'
}

function Test-TransportListener {
    param([int]$TimeoutMilliseconds = 500)

    $client = [Net.Sockets.TcpClient]::new()
    $async = $null
    try {
        $async = $client.BeginConnect('127.0.0.1', $script:ListenPort, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMilliseconds)) {
            return $false
        }
        $client.EndConnect($async)
        return $true
    }
    catch {
        return $false
    }
    finally {
        if ($null -ne $async) {
            $async.AsyncWaitHandle.Close()
        }
        $client.Close()
    }
}

function Show-FailOpenNotification {
    $message = 'geminUp stopped after an error. Previous Windows proxy settings were restored, so normal internet access remains available. Gemini proxy protection is OFF. Open geminUp to repair it.'
    $msgPath = Join-Path $env:WINDIR 'System32\msg.exe'
    if (-not (Test-Path -LiteralPath $msgPath -PathType Leaf)) {
        Write-TransportFileLog WARN 'Cannot notify the signed-in user because msg.exe is unavailable.'
        return
    }
    try {
        $notification = Start-Process -FilePath $msgPath -ArgumentList @('*', '/TIME:120', $message) `
            -WindowStyle Hidden -Wait -PassThru
        if ($notification.ExitCode -ne 0) {
            Write-TransportFileLog WARN "User notification exited with code $($notification.ExitCode)."
        }
    }
    catch {
        Write-TransportFileLog WARN "Cannot notify the signed-in user: $($_.Exception.Message)"
    }
}

function Invoke-TransportWatchdog {
    if (-not (Test-Path -LiteralPath $script:StatePath) -or
        -not (Test-Path -LiteralPath $script:ConfigPath) -or
        -not (Test-Path -LiteralPath $script:ExecutablePath)) {
        return
    }

    try {
        $settings = Get-Item -LiteralPath $script:InternetSettingsPath
        $proxyEnabled = [bool]$settings.GetValue('ProxyEnable', 0)
        $proxyServer = [string]$settings.GetValue('ProxyServer', '')
    }
    catch {
        Write-TransportFileLog ERROR "Watchdog cannot read Windows proxy settings: $($_.Exception.Message)"
        return
    }
    if (-not $proxyEnabled -or
        -not [string]::Equals($proxyServer, "127.0.0.1:$script:ListenPort", [StringComparison]::OrdinalIgnoreCase)) {
        return
    }
    if (Test-TransportListener) {
        Remove-Item -LiteralPath $script:WatchdogStatePath -Force -ErrorAction SilentlyContinue
        return
    }

    $previousFailures = 0
    if (Test-Path -LiteralPath $script:WatchdogStatePath) {
        try {
            $watchdogState = Read-JsonFile -Path $script:WatchdogStatePath
            if ($null -ne $watchdogState -and $watchdogState.PSObject.Properties.Name -contains 'ConsecutiveFailures') {
                $previousFailures = [Math]::Max(0, [int]$watchdogState.ConsecutiveFailures)
            }
        }
        catch {
            Write-TransportFileLog WARN "Ignoring damaged watchdog state: $($_.Exception.Message)"
        }
    }
    $failureCount = $previousFailures + 1
    Write-TransportFileLog WARN "Watchdog found no listener on 127.0.0.1:$script:ListenPort; recovery attempt $failureCount of 3."

    try {
        $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction Stop
        if ($task.State -eq 'Running') {
            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction Stop
        }
        Stop-TransportProcess
        Start-ScheduledTask -TaskName $script:TaskName -ErrorAction Stop
    }
    catch {
        Write-TransportFileLog ERROR "Watchdog could not restart transport: $($_.Exception.Message)"
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-TransportListener -TimeoutMilliseconds 250) {
            Remove-Item -LiteralPath $script:WatchdogStatePath -Force -ErrorAction SilentlyContinue
            Write-TransportFileLog OK 'Watchdog restarted the local transport successfully.'
            return
        }
        Start-Sleep -Milliseconds 250
    }

    Save-JsonFile -Path $script:WatchdogStatePath -Value ([PSCustomObject]@{
            ConsecutiveFailures = $failureCount
            FailOpen = $false
            UpdatedAtUtc = [DateTime]::UtcNow.ToString('o')
        })
    if ($failureCount -lt 3) {
        return
    }

    try {
        Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
        Stop-TransportProcess
        $state = Read-JsonFile -Path $script:StatePath
        if ($null -eq $state) {
            throw 'Install state is missing.'
        }
        Restore-AntigravityShortcuts -State $state
        Restore-SystemProxyAndPolicies -State $state
    }
    catch {
        Write-TransportFileLog ERROR "Cannot restore all previous proxy settings: $($_.Exception.Message)"
        try {
            New-ItemProperty -LiteralPath $script:InternetSettingsPath -Name 'ProxyEnable' `
                -Value 0 -PropertyType DWord -Force | Out-Null
            Notify-InternetSettingsChanged
        }
        catch {
            Write-TransportFileLog ERROR "Emergency proxy disable also failed: $($_.Exception.Message)"
            return
        }
    }

    Save-JsonFile -Path $script:WatchdogStatePath -Value ([PSCustomObject]@{
            ConsecutiveFailures = $failureCount
            FailOpen = $true
            UpdatedAtUtc = [DateTime]::UtcNow.ToString('o')
        })
    Write-TransportFileLog ERROR 'Transport recovery failed three times. Previous Windows proxy settings were restored; Gemini proxy protection is OFF.'
    Show-FailOpenNotification
}

function Register-TransportTask {
    Copy-Item -LiteralPath $PSCommandPath -Destination $script:ControllerPath -Force
    $taskAction = New-ScheduledTaskAction -Execute $script:ExecutablePath -Argument (
        'run --config "{0}" --pid "{1}" --log "{2}"' -f $script:ConfigPath, $script:PidPath, $script:LogPath)
    $triggers = @(
        New-ScheduledTaskTrigger -AtStartup
        New-ScheduledTaskTrigger -AtLogOn
    )
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) `
        -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $script:TaskName -Action $taskAction -Trigger $triggers `
        -Principal $principal -Settings $settings -Description 'Routes Gemini and Antigravity dependencies through a user-provided SOCKS5 proxy.' `
        -Force | Out-Null

    $powershellPath = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $watchdogAction = New-ScheduledTaskAction -Execute $powershellPath -Argument (
        '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Action watchdog' -f $script:ControllerPath)
    $watchdogTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
        -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
    $watchdogSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $script:WatchdogTaskName -Action $watchdogAction -Trigger $watchdogTrigger `
        -Principal $principal -Settings $watchdogSettings -Description 'Restarts geminUp or restores Windows proxy settings after repeated local transport failures.' `
        -Force | Out-Null
    Write-TransportLog OK 'Machine-wide startup, logon recovery and watchdog tasks registered under SYSTEM.'
}

function Unregister-TransportTask {
    foreach ($taskName in @($script:TaskName, $script:WatchdogTaskName)) {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        if ($null -ne $task) {
            Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        }
    }
    Write-TransportLog OK 'Autostart and watchdog tasks removed.'
}

function Test-LocalTransport {
    param([bool]$YouTubeEnabled = $false)

    $proxyUrl = 'http://127.0.0.1:{0}' -f $script:ListenPort
    $checks = @(
        [PSCustomObject]@{ Name = 'Direct route'; Uri = 'https://example.com/' },
        [PSCustomObject]@{ Name = 'Gemini SOCKS route'; Uri = 'https://gemini.google.com/' }
    )
    if ($YouTubeEnabled) {
        $checks += [PSCustomObject]@{ Name = 'YouTube SOCKS route'; Uri = 'https://www.youtube.com/' }
    }
    foreach ($check in $checks) {
        try {
            $response = Invoke-WebRequest -Uri $check.Uri -Proxy $proxyUrl -Method Head -TimeoutSec 20 `
                -UseBasicParsing -MaximumRedirection 0 -ErrorAction Stop
            Write-TransportLog OK "$($check.Name) answered with HTTP $([int]$response.StatusCode)."
        }
        catch {
            $status = $null
            if ($_.Exception.Response) {
                $status = [int]$_.Exception.Response.StatusCode
            }
            if ($status -ge 300 -and $status -lt 500) {
                Write-TransportLog OK "$($check.Name) answered with HTTP $status."
            }
            else {
                throw "$($check.Name) failed: $($_.Exception.Message)"
            }
        }
    }
}

function Get-TransportProcess {
    if (-not (Test-Path -LiteralPath $script:PidPath)) {
        return $null
    }
    $rawPid = Get-Content -LiteralPath $script:PidPath -Raw -Encoding utf8
    $transportPid = 0
    if (-not [int]::TryParse($rawPid.Trim(), [ref]$transportPid)) {
        return $null
    }
    $process = Get-Process -Id $transportPid -ErrorAction SilentlyContinue
    if ($null -eq $process) {
        return $null
    }
    try {
        if (-not [string]::Equals($process.Path, $script:ExecutablePath, [StringComparison]::OrdinalIgnoreCase)) {
            return $null
        }
    }
    catch {
        return $null
    }
    return $process
}

function Show-TransportStatus {
    $installed = Test-Path -LiteralPath $script:StatePath
    $configured = Test-Path -LiteralPath $script:ConfigPath
    $process = Get-TransportProcess
    $proxyEnabled = $false
    $proxyServer = ''
    try {
        $settings = Get-Item -LiteralPath $script:InternetSettingsPath
        $proxyEnabled = [bool]$settings.GetValue('ProxyEnable', 0)
        $proxyServer = [string]$settings.GetValue('ProxyServer', '')
    }
    catch {
        Write-TransportLog WARN "Cannot read machine proxy state: $($_.Exception.Message)"
    }

    Write-Host ''
    Write-Host 'geminUp' -ForegroundColor Green
    Write-Host '  Developer Blog: https://t.me/iqsklad20' -ForegroundColor Magenta
    Write-Host ('  Version:       {0}' -f $script:TransportVersion)
    Write-Host ('  Installed:     {0}' -f $installed)
    Write-Host ('  SOCKS stored:  {0}' -f $configured)
    Write-Host ('  Process:       {0}' -f $(if ($null -ne $process) { "running (PID $($process.Id))" } else { 'stopped' }))
    Write-Host ('  Machine proxy: {0} {1}' -f $proxyEnabled, $proxyServer)
    $failOpen = $false
    if (Test-Path -LiteralPath $script:WatchdogStatePath) {
        try {
            $watchdogState = Read-JsonFile -Path $script:WatchdogStatePath
            $failOpen = $null -ne $watchdogState -and
                $watchdogState.PSObject.Properties.Name -contains 'FailOpen' -and [bool]$watchdogState.FailOpen
        }
        catch {
            Write-TransportLog WARN "Cannot read watchdog state: $($_.Exception.Message)"
        }
    }
    Write-Host ('  Fail-safe:     {0}' -f $(if ($failOpen) { 'OPEN - proxy protection is OFF' } else { 'armed' }))
        $state = Read-JsonFile -Path $script:StatePath
    $youtubeEnabled = Test-YouTubeRoutingEnabled -State $state
    $webOnly = Test-WebOnlyRoutingEnabled -State $state
    $shortcutCount = if ($null -ne $state -and
        $state.PSObject.Properties.Name -contains 'AntigravityShortcutBackups') {
        @($state.AntigravityShortcutBackups).Count
    } else { 0 }
    Write-Host ('  Mode:          {0}' -f $(if ($webOnly) { 'Web only (Google sites)' } else { 'Full (Web + Antigravity)' }))
    Write-Host ('  Antigravity:   {0}' -f $(if ($webOnly) { 'untouched (Web-only mode)' } elseif ($shortcutCount -gt 0) { "$shortcutCount managed shortcut(s)" } else { 'not process-routed' }))
    Write-Host ('  YouTube:       {0}' -f $(if ($youtubeEnabled) { 'enabled' } else { 'disabled' }))
    $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
    Write-Host ('  Autostart:     {0}' -f ($null -ne $task))
    $argonStatus = Get-ArgonBridgeStatus
    if ($argonStatus.Installed -or $argonStatus.Listening) {
        $argonLabel = if ($argonStatus.Listening) { "running (PID $($argonStatus.Pid))" } else { 'stopped' }
        Write-Host ('  Jewish Tokenizer: {0} on port {1}' -f $argonLabel, $script:ArgonListenPort)
    }
}

function Enable-Transport {
    [CmdletBinding()]
    param(
        [switch]$WebOnly,
        [switch]$ReuseExistingConfig
    )
    Assert-SupportedWindows
    Assert-Administrator
    $hadConfig = Test-Path -LiteralPath $script:ConfigPath
    $oldConfigBytes = if ($hadConfig) { [IO.File]::ReadAllBytes($script:ConfigPath) } else { $null }
    $state = Read-JsonFile -Path $script:StatePath
    $youtubeEnabled = Test-YouTubeRoutingEnabled -State $state
    try {
        Build-TransportExecutable
        if (-not ($ReuseExistingConfig -and $hadConfig)) {
            Invoke-SecureProxyConfiguration -YouTubeEnabled $youtubeEnabled
        } else {
            Invoke-DomainConfigurationRefresh -YouTubeEnabled $youtubeEnabled
        }
        if ($null -eq $state) {
            $state = New-TransportState
        }
        $state | Add-Member -NotePropertyName 'WebOnly' -NotePropertyValue ([bool]$WebOnly) -Force
        Save-JsonFile -Path $script:StatePath -Value $state
        Set-SystemProxyAndPolicies -State $state
        Register-TransportTask
        Start-TransportProcess
        Test-LocalTransport -YouTubeEnabled $youtubeEnabled
        if ($WebOnly) {
            if ($null -ne $state -and $state.PSObject.Properties.Name -contains 'AntigravityShortcutBackups' -and @($state.AntigravityShortcutBackups).Count -gt 0) {
                Restore-AntigravityShortcuts -State $state
                $state.AntigravityShortcutBackups = @()
            }
            Write-TransportLog INFO 'Web-only mode active: Antigravity binary patching and shortcut routing skipped.'
        } else {
            Set-AntigravityShortcutRouting -State $state
            Invoke-AntigravityBinaryPatch -Direction Apply | Out-Null
        }
        Save-JsonFile -Path $script:StatePath -Value $state
        Remove-Item -LiteralPath $script:WatchdogStatePath -Force -ErrorAction SilentlyContinue
        Write-Host ''
        Write-Host '========================================' -ForegroundColor Green
        if ($WebOnly) {
            Write-Host '  SUCCESSFUL: geminUp is enabled (Web only)' -ForegroundColor Green
        } else {
            Write-Host '  SUCCESSFUL: geminUp is enabled' -ForegroundColor Green
        }
        Write-Host '========================================' -ForegroundColor Green
        Write-TransportLog OK 'Restart open browsers to drop old direct connections.'
    }
    catch {
        $failure = $_.Exception.Message
        try {
            Stop-TransportProcess
            if ($null -ne $oldConfigBytes) {
                [IO.File]::WriteAllBytes($script:ConfigPath, $oldConfigBytes)
            }
            if ($null -ne $state) {
                if (-not $WebOnly) {
                    Restore-AntigravityShortcuts -State $state
                    Invoke-AntigravityBinaryPatch -Direction Rollback | Out-Null
                }
                Restore-SystemProxyAndPolicies -State $state
            }
            Unregister-TransportTask
        }
        catch {
            Write-TransportLog WARN "Rollback encountered an issue: $($_.Exception.Message)"
        }
        throw $failure
    }
}
function Refresh-Transport {
    [CmdletBinding()]
    param(
        [switch]$WebOnly
    )
    Assert-SupportedWindows
    Assert-Administrator
    if (-not (Test-Path -LiteralPath $script:ConfigPath) -or
        -not (Test-Path -LiteralPath $script:StatePath)) {
        throw 'geminUp is not configured yet. Use menu option 1 first.'
    }

    $state = Read-JsonFile -Path $script:StatePath
    $isWebOnly = if ($PSBoundParameters.ContainsKey('WebOnly')) {
        [bool]$WebOnly
    } else {
        Test-WebOnlyRoutingEnabled -State $state
    }
    $state | Add-Member -NotePropertyName 'WebOnly' -NotePropertyValue $isWebOnly -Force
    $youtubeEnabled = Test-YouTubeRoutingEnabled -State $state
    try {
        Stop-TransportProcess
        Build-TransportExecutable -Force
        Invoke-DomainConfigurationRefresh -YouTubeEnabled $youtubeEnabled
        Set-SystemProxyAndPolicies -State $state
        Register-TransportTask
        Start-TransportProcess
        Test-LocalTransport -YouTubeEnabled $youtubeEnabled
        if ($isWebOnly) {
            if ($null -ne $state -and $state.PSObject.Properties.Name -contains 'AntigravityShortcutBackups' -and @($state.AntigravityShortcutBackups).Count -gt 0) {
                Restore-AntigravityShortcuts -State $state
                $state.AntigravityShortcutBackups = @()
            }
            Write-TransportLog INFO 'Web-only mode active: Antigravity binary patching and shortcut routing skipped.'
        } else {
            Set-AntigravityShortcutRouting -State $state
            Invoke-AntigravityBinaryPatch -Direction Apply | Out-Null
        }
        Save-JsonFile -Path $script:StatePath -Value $state
        Remove-Item -LiteralPath $script:WatchdogStatePath -Force -ErrorAction SilentlyContinue
        Write-Host ''
        Write-Host '========================================' -ForegroundColor Green
        if ($isWebOnly) {
            Write-Host '  SUCCESSFUL: geminUp was refreshed (Web only)' -ForegroundColor Green
        } else {
            Write-Host '  SUCCESSFUL: geminUp was refreshed' -ForegroundColor Green
        }
        Write-Host '========================================' -ForegroundColor Green
        Write-TransportLog OK 'Fully exit and reopen Antigravity and open browsers to use the refreshed transport.'
    }
    catch {
        $failure = $_.Exception.Message
        try {
            if ((Test-Path -LiteralPath $script:ExecutablePath) -and
                (Test-Path -LiteralPath $script:ConfigPath)) {
                Register-TransportTask
                Start-TransportProcess
                Write-TransportLog WARN 'Transport was restarted after the refresh failure.'
            }
        }
        catch {
            Write-TransportLog ERROR "Refresh recovery also failed: $($_.Exception.Message)"
        }
        throw $failure
    }
}

function Switch-RoutingMode {
    Assert-SupportedWindows
    Assert-Administrator
    if (-not (Test-Path -LiteralPath $script:ConfigPath) -or
        -not (Test-Path -LiteralPath $script:StatePath)) {
        throw 'geminUp is not configured yet. Use menu option 1 or 2 first.'
    }

    $state = Read-JsonFile -Path $script:StatePath
    $wasWebOnly = Test-WebOnlyRoutingEnabled -State $state
    $newWebOnly = -not $wasWebOnly
    Refresh-Transport -WebOnly:$newWebOnly
}
function Update-AndRefreshTransport {
    Assert-SupportedWindows
    Assert-Administrator
    if (-not (Test-Path -LiteralPath $script:ConfigPath) -or
        -not (Test-Path -LiteralPath $script:StatePath)) {
        throw 'geminUp is not configured yet. Use menu option 1 first.'
    }

    try {
        if (-not (Test-Path -LiteralPath $script:UpdateModulePath -PathType Leaf)) {
            throw "Update module is missing: $script:UpdateModulePath"
        }
        Import-Module -Name $script:UpdateModulePath -Force
        Write-TransportLog INFO 'Checking GitHub for the latest verified geminUp release...'
        $release = Get-GeminUpLatestVerifiedRelease
    }
    catch {
        Write-TransportLog WARN "GitHub update was not applied: $($_.Exception.Message)"
        Write-TransportLog WARN 'Rebuilding and restarting geminUp from the current local files.'
        Refresh-Transport
        return
    }

    $currentVersion = [Version]$script:TransportVersion
    if ($release.Version -le $currentVersion) {
        if ($release.Version -lt $currentVersion) {
            Write-TransportLog WARN (
                "Latest GitHub release $($release.Version) is older than local version $currentVersion; downgrade blocked.")
        }
        else {
            Write-TransportLog INFO "geminUp $currentVersion is already the latest release."
        }
        Refresh-Transport
        return
    }

    Write-TransportLog OK (
        "Verified geminUp $($release.Version) downloaded to $($release.ReleaseRoot)")
    $powershellPath = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    & $powershellPath -NoLogo -NoProfile -ExecutionPolicy Bypass `
        -File $release.ControllerPath -Action refresh
    if ($LASTEXITCODE -ne 0) {
        throw "Downloaded geminUp $($release.Version) failed to apply (exit code $LASTEXITCODE)."
    }
}

function Switch-YouTubeRouting {
    Assert-SupportedWindows
    Assert-Administrator
    if (-not (Test-Path -LiteralPath $script:ConfigPath) -or
        -not (Test-Path -LiteralPath $script:StatePath)) {
        throw 'geminUp is not configured yet. Use menu option 1 first.'
    }

    $state = Read-JsonFile -Path $script:StatePath
    $wasEnabled = Test-YouTubeRoutingEnabled -State $state
    $enable = -not $wasEnabled
    $oldConfigBytes = [IO.File]::ReadAllBytes($script:ConfigPath)
    $oldStateBytes = [IO.File]::ReadAllBytes($script:StatePath)
    try {
        $state.Version = 4
        $state | Add-Member -NotePropertyName 'YouTubeEnabled' -NotePropertyValue $enable -Force
        Invoke-DomainConfigurationRefresh -YouTubeEnabled $enable
        Start-TransportProcess
        Test-LocalTransport -YouTubeEnabled $enable
        Save-JsonFile -Path $script:StatePath -Value $state
        Remove-Item -LiteralPath $script:WatchdogStatePath -Force -ErrorAction SilentlyContinue
        Write-TransportLog OK ('YouTube routing is now {0}. Restart open browsers to drop old connections.' -f `
            $(if ($enable) { 'enabled' } else { 'disabled' }))
    }
    catch {
        $failure = $_.Exception.Message
        try {
            [IO.File]::WriteAllBytes($script:ConfigPath, $oldConfigBytes)
            [IO.File]::WriteAllBytes($script:StatePath, $oldStateBytes)
            Start-TransportProcess
            Write-TransportLog WARN 'Previous YouTube routing state restored.'
        }
        catch {
            Write-TransportLog ERROR "YouTube routing rollback also failed: $($_.Exception.Message)"
        }
        throw $failure
    }
}

function Disable-Transport {
    Assert-SupportedWindows
    Assert-Administrator
    Stop-TransportProcess
    Unregister-TransportTask
    $state = Read-JsonFile -Path $script:StatePath
    if ($null -ne $state) {
        Restore-AntigravityShortcuts -State $state
        Restore-SystemProxyAndPolicies -State $state
        Remove-Item -LiteralPath $script:StatePath -Force
    }
    else {
        Write-TransportLog WARN 'Install state is missing; existing Windows proxy settings were not modified.'
    }
    if (Test-Path -LiteralPath $script:ConfigPath) {
        Remove-Item -LiteralPath $script:ConfigPath -Force
    }
    Remove-Item -LiteralPath $script:WatchdogStatePath -Force -ErrorAction SilentlyContinue
    Write-TransportLog OK 'geminUp disabled. Encrypted SOCKS5 credentials removed.'
}

function Initialize-ArgonDirectory {
    if (-not (Test-Path -LiteralPath $script:ArgonDir)) {
        New-Item -ItemType Directory -Path $script:ArgonDir -Force | Out-Null
    }
}

function Test-ArgonListener {
    param([int]$TimeoutMilliseconds = 500)

    $client = [Net.Sockets.TcpClient]::new()
    $async = $null
    try {
        $async = $client.BeginConnect('127.0.0.1', $script:ArgonListenPort, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMilliseconds)) {
            return $false
        }
        $client.EndConnect($async)
        return $true
    }
    catch {
        return $false
    }
    finally {
        if ($null -ne $async) {
            $async.AsyncWaitHandle.Close()
        }
        $client.Close()
    }
}

function Install-PortableNode {
    [CmdletBinding()]
    param()

    $targetDir = Join-Path $script:InstallRoot 'bin'
    if (-not (Test-Path -LiteralPath $targetDir)) {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    }
    $targetExe = Join-Path $targetDir 'node.exe'
    if (Test-Path -LiteralPath $targetExe) {
        return $targetExe
    }

    Write-TransportLog INFO 'Node.js runtime was not found on this system.'
    Write-Host '  Auto-downloading portable Node.js runtime from nodejs.org...' -ForegroundColor Cyan
    Write-Host '  Source: https://nodejs.org/dist/latest-v20.x/win-x64/node.exe' -ForegroundColor DarkGray

    $uri = 'https://nodejs.org/dist/latest-v20.x/win-x64/node.exe'
    $tmpExe = "$targetExe.tmp"

    try {
        $webClient = New-Object System.Net.WebClient
        if (Test-TransportListener -TimeoutMilliseconds 250) {
            $webClient.Proxy = New-Object System.Net.WebProxy("http://127.0.0.1:$script:ListenPort")
        }
        $webClient.Headers.Add('User-Agent', 'geminUp-Bootstrap/1.5')
        $webClient.DownloadFile($uri, $tmpExe)
        Move-Item -LiteralPath $tmpExe -Destination $targetExe -Force
        Write-TransportLog OK "Portable Node.js successfully installed: $targetExe"
        return $targetExe
    }
    catch {
        if (Test-Path -LiteralPath $tmpExe) { Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue }
        throw "Failed to download portable Node.js runtime: $($_.Exception.Message). Please install Node.js manually from https://nodejs.org."
    }
}

function Get-NodeExecutable {
    param([switch]$AutoInstall)

    $commonPaths = @(
        (Join-Path $script:InstallRoot 'bin\node.exe'),
        (Join-Path $script:ArgonDir 'node.exe'),
        "$env:ProgramFiles\nodejs\node.exe",
        "${env:ProgramFiles(x86)}\nodejs\node.exe",
        "$env:LOCALAPPDATA\Programs\node\node.exe"
    )
    foreach ($p in $commonPaths) {
        if (Test-Path -LiteralPath $p) { return $p }
    }

    $nodeCmd = Get-Command 'node' -ErrorAction SilentlyContinue
    if ($null -ne $nodeCmd -and -not [string]::IsNullOrWhiteSpace($nodeCmd.Source)) {
        return $nodeCmd.Source
    }

    if ($AutoInstall) {
        return (Install-PortableNode)
    }

    return $null
}

function Sync-ArgonEngineFiles {
    Initialize-ArgonDirectory
    $srcDir = $script:ArgonSourceDir
    if (-not (Test-Path -LiteralPath $srcDir)) {
        $srcDir = Join-Path $script:InstallRoot 'src\argon'
    }
    if (Test-Path -LiteralPath $srcDir) {
        Get-ChildItem -LiteralPath $srcDir -Filter '*.js' | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $script:ArgonDir -Force
        }
    }

    # Synchronize sibling engine directories: context and local
    $srcParent = Split-Path -Parent $srcDir
    foreach ($sub in @('context', 'local')) {
        $subSrc = Join-Path $srcParent $sub
        if (Test-Path -LiteralPath $subSrc) {
            $subDst = Join-Path $script:InstallRoot $sub
            if (-not (Test-Path -LiteralPath $subDst)) {
                New-Item -ItemType Directory -Path $subDst -Force | Out-Null
            }
            Get-ChildItem -LiteralPath $subSrc -Filter '*.js' | ForEach-Object {
                Copy-Item -LiteralPath $_.FullName -Destination $subDst -Force
            }
        }
    }
}

function Get-ArgonBridgeStatus {
    $listening = Test-ArgonListener -TimeoutMilliseconds 300
    $running = $false
    $pidValue = 0

    if (Test-Path -LiteralPath $script:ArgonPidPath) {
        $rawPid = Get-Content -LiteralPath $script:ArgonPidPath -Raw -Encoding utf8 -ErrorAction SilentlyContinue
        if (-not [string]::IsNullOrWhiteSpace($rawPid) -and [int]::TryParse($rawPid.Trim(), [ref]$pidValue)) {
            $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
            if ($null -ne $proc -and -not $proc.HasExited) {
                $running = $true
            }
            else {
                $pidValue = 0
            }
        }
    }

    if (-not $running -and $listening) {
        $conn = Get-NetTCPConnection -LocalPort $script:ArgonListenPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $conn -and $conn.OwningProcess -gt 0) {
            $running = $true
            $pidValue = $conn.OwningProcess
            [IO.File]::WriteAllText($script:ArgonPidPath, $pidValue.ToString(), [Text.UTF8Encoding]::new($false))
        }
    }

    $poolStatus = $null
    if ($listening) {
        try {
            $poolStatus = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/status" -Method Get -TimeoutSec 2 -ErrorAction Stop
        }
        catch { }
    }

    $accountsCount = 0
    $activeAccountLabel = 'None'
    if ($null -ne $poolStatus) {
        if ($poolStatus.PSObject.Properties.Name -contains 'totalAccounts') {
            $accountsCount = [int]($poolStatus.totalAccounts)
        }
        if ($poolStatus.PSObject.Properties.Name -contains 'activeAccountLabel') {
            $activeAccountLabel = [string]($poolStatus.activeAccountLabel)
        }
    }

    return [PSCustomObject]@{
        Installed          = ($null -ne (Get-NodeExecutable))
        Running            = $running
        Listening          = $listening
        Pid                = $pidValue
        AccountsCount      = $accountsCount
        ActiveAccountLabel = $activeAccountLabel
        PoolStatus         = $poolStatus
    }
}

function Get-PlainSocksProxyUri {
    param([string]$ConfigPath = $script:ConfigPath)
    if (-not (Test-Path -LiteralPath $ConfigPath)) { return $null }
    try {
        Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
        $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding utf8 -ErrorAction Stop | ConvertFrom-Json
        if (-not $raw.ProtectedProxy) { return $null }
        $bytes = [Convert]::FromBase64String($raw.ProtectedProxy)
        $entropy = [Text.Encoding]::UTF8.GetBytes('geminUp.Config.v2')
        $dec = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::LocalMachine)
        $str = [Text.Encoding]::UTF8.GetString($dec)
        $parts = $str -split '\r?\n'
        if ($parts.Length -lt 2) { return $null }
        $hostVal = $parts[0]
        $portVal = [int]$parts[1]
        $userVal = if ($parts.Length -gt 2) { $parts[2] } else { '' }
        $passVal = if ($parts.Length -gt 3) { $parts[3] } else { '' }

        if (-not [string]::IsNullOrWhiteSpace($userVal)) {
            $uEnc = [Uri]::EscapeDataString($userVal)
            $pEnc = [Uri]::EscapeDataString($passVal)
            return "socks5://$($uEnc):$($pEnc)@$($hostVal):$($portVal)"
        }
        return "socks5://$($hostVal):$($portVal)"
    }
    catch {
        return $null
    }
}

function Start-ArgonBridge {
    param(
        [switch]$SkipSonnetSync,
        [switch]$NoRouting,
        [switch]$SkipRouting
    )

    $applyRouting = -not ($SkipSonnetSync -or $NoRouting -or $SkipRouting)
    Assert-SupportedWindows
    Assert-Administrator

    $nodeExe = Get-NodeExecutable -AutoInstall
    if ($null -eq $nodeExe) {
        throw 'Node.js is not installed and auto-download failed. Please install Node.js manually (https://nodejs.org).'
    }

    Sync-ArgonEngineFiles

    if (-not (Test-Path -LiteralPath $script:ArgonGatewayScript)) {
        $candidate = Join-Path $script:ArgonSourceDir 'gateway.js'
        if (Test-Path -LiteralPath $candidate) {
            $script:ArgonGatewayScript = $candidate
        }
        else {
            throw "Argon Gateway engine script not found at: $script:ArgonGatewayScript"
        }
    }

    $status = Get-ArgonBridgeStatus
    if ($status.Running -and $status.Listening) {
        Write-TransportLog OK "Argon Gateway is already running (PID: $($status.Pid))."
        if ($applyRouting) {
            Set-AntigravityArgonRouting -Enabled $true -Silent
            Write-TransportLog OK 'Auto-enabled Jewish Tokenizer Antigravity proxy routing.'
        } else {
            Set-AntigravityArgonRouting -Enabled $false -Silent
            Write-TransportLog OK 'Gateway running in standalone mode (Antigravity routing disabled / direct cloud ensured).'
        }
        return
    }

    Stop-ArgonBridge -Silent

    $socksUri = Get-PlainSocksProxyUri
    if (-not [string]::IsNullOrWhiteSpace($socksUri)) {
        $taskArguments = ('"{0}" --port {1} --host 127.0.0.1 --proxy "{2}"' -f $script:ArgonGatewayScript, $script:ArgonListenPort, $socksUri)
        Write-TransportLog INFO "Routing Jewish Tokenizer upstream directly via protected SOCKS5 tunnel."
    } else {
        $taskArguments = ('"{0}" --port {1} --host 127.0.0.1 --proxy http://127.0.0.1:{2}' -f $script:ArgonGatewayScript, $script:ArgonListenPort, $script:ListenPort)
        Write-TransportLog INFO "Routing Jewish Tokenizer upstream via local geminUp proxy (127.0.0.1:$script:ListenPort)."
    }

    # Cleanup legacy task if present
    Unregister-ScheduledTask -TaskName 'geminUp Argon Bridge' -Confirm:$false -ErrorAction SilentlyContinue | Out-Null

    try {
        $taskAction = New-ScheduledTaskAction -Execute $nodeExe -Argument $taskArguments -WorkingDirectory $script:ArgonDir
        $triggers = @(
            New-ScheduledTaskTrigger -AtStartup
            New-ScheduledTaskTrigger -AtLogOn
        )
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
            -MultipleInstances IgnoreNew -StartWhenAvailable
        Register-ScheduledTask -TaskName $script:ArgonTaskName -Action $taskAction -Trigger $triggers `
            -Principal $principal -Settings $settings -Description 'geminUp Jewish Tokenizer daemon (Antigravity Token Saver Proxy).' `
            -Force | Out-Null

        # Launch immediately as completely hidden background SYSTEM service (Session 0)
        Start-ScheduledTask -TaskName $script:ArgonTaskName
    }
    catch {
        Write-TransportLog WARN "Could not register scheduled task (SYSTEM): $($_.Exception.Message)"
        Write-TransportLog INFO "Launching Jewish Tokenizer as autonomous hidden background process..."
        $proc = Start-Process -FilePath $nodeExe -ArgumentList $taskArguments -WorkingDirectory $script:ArgonDir -WindowStyle Hidden -PassThru
        if ($null -ne $proc) {
            [IO.File]::WriteAllText($script:ArgonPidPath, $proc.Id.ToString(), [Text.UTF8Encoding]::new($false))
        }
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-ArgonListener -TimeoutMilliseconds 300) {
            $ready = $true
            break
        }
        Start-Sleep -Milliseconds 300
    }

    if (-not $ready) {
        Stop-ArgonBridge -Silent
        throw "Jewish Tokenizer service started, but listener did not respond on port $script:ArgonListenPort within 10 seconds."
    }

    $status = Get-ArgonBridgeStatus
    Write-TransportLog OK "Jewish Tokenizer started successfully as background proxy on http://127.0.0.1:$($script:ArgonListenPort) (PID: $($status.Pid))."

    if ($applyRouting) {
        Set-AntigravityArgonRouting -Enabled $true -Silent
        Write-TransportLog OK 'Auto-enabled Jewish Tokenizer Antigravity proxy routing.'
    } else {
        Set-AntigravityArgonRouting -Enabled $false -Silent
        Write-TransportLog OK 'Jewish Tokenizer Gateway is running in standalone mode (without Antigravity routing).'
        Write-Host "  Proxy listening on: http://127.0.0.1:$script:ArgonListenPort" -ForegroundColor Cyan
        Write-Host '  Antigravity IDE continues using direct Google Cloud Code PA.' -ForegroundColor Gray
    }
}

function Stop-ArgonBridge {
    param([switch]$Silent, [switch]$SkipSonnetSync)

    try {
        Unregister-ScheduledTask -TaskName $script:ArgonTaskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
    } catch { }

    $stoppedAny = $false
    if (Test-Path -LiteralPath $script:ArgonPidPath) {
        try {
            $rawPid = Get-Content -LiteralPath $script:ArgonPidPath -Raw -Encoding utf8
            $pidValue = 0
            if ([int]::TryParse($rawPid.Trim(), [ref]$pidValue)) {
                $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
                if ($null -ne $proc -and -not $proc.HasExited) {
                    $proc.Kill()
                    $proc.WaitForExit(3000) | Out-Null
                    $stoppedAny = $true
                }
            }
        }
        catch { }
        finally {
            Remove-Item -LiteralPath $script:ArgonPidPath -Force -ErrorAction SilentlyContinue
        }
    }

    $conn = Get-NetTCPConnection -LocalPort $script:ArgonListenPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $conn -and $conn.OwningProcess -gt 0) {
        try {
            $p = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
            if ($null -ne $p) {
                $p.Kill()
                $p.WaitForExit(2000) | Out-Null
                $stoppedAny = $true
            }
        } catch { }
    }

    $lingering = @(Get-Process -Name 'gemini-web2api' -ErrorAction SilentlyContinue)
    foreach ($p in $lingering) {
        try {
            $p.Kill()
            $p.WaitForExit(2000) | Out-Null
            $stoppedAny = $true
        } catch { }
    }

    if (-not $SkipSonnetSync) {
        Set-AntigravityArgonRouting -Enabled $false -Silent
    }

    if (-not $Silent) {
        if ($stoppedAny) {
            Write-TransportLog OK 'Jewish Tokenizer process stopped.'
        } else {
            Write-TransportLog INFO 'Jewish Tokenizer is not running.'
        }
        if (-not $SkipSonnetSync) {
            Write-TransportLog OK 'Auto-disabled Jewish Tokenizer Antigravity proxy routing.'
        }
    }
}

<# =========================================================================
   [ARGON PIPELINE: DISABLED] Google account pool and cookie management.
   Replaced by Jewish Tokenizer (JIGIT Context Compression Proxy).
   =========================================================================
function Add-ArgonAccount {
    Assert-SupportedWindows
    Assert-Administrator

    Write-Host ''
    Write-Host '==================================================' -ForegroundColor Cyan
    Write-Host '  Add Google Account to Gemini 4 Argon Pool' -ForegroundColor Cyan
    Write-Host '==================================================' -ForegroundColor Cyan
    Write-Host '1. In browser, log in to gemini.google.com with your Google account.' -ForegroundColor Yellow
    Write-Host '2. Export cookies via "cookies.txt" extension (Netscape HTTP Cookie format):' -ForegroundColor Yellow
    Write-Host '   https://github.com/hrdl-github/cookies-txt' -ForegroundColor Cyan
    Write-Host '   (Alternatively: DevTools F12 -> Network -> F5 -> Copy Request Header "Cookie")' -ForegroundColor DarkGray
    Write-Host '   (Required items: __Secure-1PSID, SAPISID, SID, etc.)' -ForegroundColor DarkGray
    Write-Host ''
    Write-Host 'How would you like to provide the cookie?' -ForegroundColor Cyan
    Write-Host '  1. Read directly from Windows Clipboard (Recommended - avoids console buffer limits)'
    Write-Host '  2. Read from file (cookies.txt Netscape format, or storage.json)'
    Write-Host '  3. Paste manually'
    Write-Host ''

    $choice = Read-Host 'Select 1-3 [Default: 1]'
    if ([string]::IsNullOrWhiteSpace($choice)) { $choice = '1' }

    $cookie = ''
    switch ($choice) {
        '1' {
            try {
                $cookie = Get-Clipboard -Raw -ErrorAction Stop
            } catch {
                Write-TransportLog ERROR "Cannot read clipboard: $($_.Exception.Message)"
                return
            }
            if ([string]::IsNullOrWhiteSpace($cookie)) {
                Write-TransportLog WARN 'Clipboard is empty. Copy the cookie first and try again.'
                return
            }
            Write-TransportLog OK "Read $($cookie.Length) characters from clipboard."
            break
        }
        '2' {
            $inputPath = Read-Host 'Enter full path to cookie / storage file'
            if ([string]::IsNullOrWhiteSpace($inputPath)) {
                Write-TransportLog WARN 'No path entered. Operation cancelled.'
                return
            }
            $cleanPath = $inputPath.Trim().Trim([char]34).Trim([char]39).Trim()
            if (-not (Test-Path -LiteralPath $cleanPath)) {
                Write-TransportLog WARN "File not found: $cleanPath"
                return
            }
            if (-not (Test-Path -LiteralPath $cleanPath -PathType Leaf)) {
                Write-TransportLog WARN "Path is a directory, not a file! Please specify the file itself (e.g. $cleanPath\cookies.txt)."
                return
            }
            try {
                $cookie = [System.IO.File]::ReadAllText($cleanPath, [System.Text.Encoding]::UTF8)
            } catch {
                Write-TransportLog ERROR "Cannot read file: $($_.Exception.Message)"
                return
            }
            break
        }
        '3' {
            $cookie = Read-Host 'Paste Cookie'
            break
        }
        default {
            Write-TransportLog WARN 'Invalid choice.'
            return
        }
    }

    if ([string]::IsNullOrWhiteSpace($cookie)) {
        Write-TransportLog WARN 'Cookie content is empty. Operation cancelled.'
        return
    }

    $cookie = $cookie.Trim()

    $label = Read-Host 'Enter a friendly label for this account [e.g. Work Pro, Backup 1]'
    if ([string]::IsNullOrWhiteSpace($label)) {
        $label = 'Google Account ' + (Get-Date).ToString('HH:mm:ss')
    }

    # Ensure Gateway is running
    $status = Get-ArgonBridgeStatus
    if (-not $status.Listening) {
        Write-TransportLog INFO 'Starting Argon Gateway daemon...'
        Start-ArgonBridge
    }

    $parsedJson = $null
    try {
        if ($cookie.Trim().StartsWith('{') -or $cookie.Trim().StartsWith('[')) {
            $parsedJson = ConvertFrom-Json -InputObject $cookie -ErrorAction SilentlyContinue
        }
    } catch { }

    $bodyObj = @{
        label  = $label
        cookie = if ($null -ne $parsedJson) { $parsedJson } else { $cookie }
    }
    $json = ConvertTo-Json -InputObject $bodyObj -Depth 10 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)

    try {
        Write-TransportLog INFO 'Verifying account session & quotas with Google servers...'
        $addResp = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/accounts" `
            -Method Post -Body $bytes -ContentType 'application/json' -TimeoutSec 25 -ErrorAction Stop

        Write-TransportLog OK "Account registered successfully! ID: $($addResp.id) | Label: $($addResp.label)"

        # Inspect Quotas
        if ($null -ne $addResp.quota -and ($addResp.quota.PSObject.Properties.Name -contains 'items')) {
            Write-Host ''
            Write-Host '--- Account Quota Diagnostics ---' -ForegroundColor Green
            $agentItems = @($addResp.quota.items | Where-Object { $_.action -eq 12 })
            $chatItems = @($addResp.quota.items | Where-Object { $_.action -eq 2 })

            if ($agentItems.Count -gt 0) {
                foreach ($q in $agentItems) {
                    $used = [math]::Round([double]$q.usedPercent, 1)
                    Write-Host "  Antigravity Quota: $($q.label) -> Used: $used% (Status: $($q.status))" -ForegroundColor Cyan
                }
            }
            else {
                Write-Host '  Antigravity Quota: Unlimited / Standard agent allocation' -ForegroundColor Cyan
            }

            if ($chatItems.Count -gt 0) {
                foreach ($q in $chatItems) {
                    $used = [math]::Round([double]$q.usedPercent, 1)
                    Write-Host "  Web Chat Quota:    $($q.label) -> Used: $used% (Status: $($q.status))" -ForegroundColor DarkGray
                }
            }
            Write-Host '---------------------------------' -ForegroundColor Green
        }
    }
    catch {
        $serverDetail = ''
        if ($_.Exception.Response) {
            try {
                $sr = [IO.StreamReader]::new($_.Exception.Response.GetResponseStream(), [Text.Encoding]::UTF8)
                $serverDetail = $sr.ReadToEnd()
            } catch { }
        }
        $msg = $_.Exception.Message
        if (-not [string]::IsNullOrWhiteSpace($serverDetail)) {
            $msg += " | Details: $serverDetail"
        }
        Write-TransportLog ERROR "Failed to register account: $msg"
    }
}

function Set-ArgonCookie {
    # Alias for Add-ArgonAccount to preserve backward-compatibility with CLI actions
    Add-ArgonAccount
}

function Format-QuotaProgressBar {
    param([int]$UsedPercent)
    $clamped = [Math]::Max(0, [Math]::Min(100, $UsedPercent))
    $filled = [Math]::Round($clamped / 10)
    $empty = 10 - $filled
    $bar = ('#' * $filled) + ('-' * $empty)
    return "[$bar] $clamped%"
}

function Show-ArgonAccounts {
    $status = Get-ArgonBridgeStatus
    $poolData = $null

    if ($status.Listening) {
        try {
            $poolData = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/status" -Method Get -TimeoutSec 5 -ErrorAction Stop
        } catch { }
    }

    if ($null -eq $poolData -and (Test-Path -LiteralPath $script:ArgonAccountsPath)) {
        try {
            $fileRaw = Get-Content -LiteralPath $script:ArgonAccountsPath -Raw -Encoding utf8 | ConvertFrom-Json
            $poolData = [PSCustomObject]@{
                totalAccounts = $fileRaw.accounts.Count
                activeAccountId = $fileRaw.activeAccountId
                accounts = $fileRaw.accounts
            }
        } catch { }
    }

    if ($null -eq $poolData) {
        Write-TransportLog WARN 'Argon Gateway is not running and no accounts file found. Start it or add accounts.'
        return
    }

    try {
        Write-Host ''
        Write-Host '==================================================' -ForegroundColor Cyan
        Write-Host '           Argon Gateway Account Pool             ' -ForegroundColor Cyan
        Write-Host '  Developer Blog: https://t.me/iqsklad20          ' -ForegroundColor Magenta
        Write-Host '==================================================' -ForegroundColor Cyan
        $gwRunText = if ($status.Listening) { "RUNNING (PID: $($status.Pid))" } else { "STANDBY (Engine offline)" }
        $gwColor = if ($status.Listening) { 'Green' } else { 'Yellow' }
        Write-Host "Gateway Status: $gwRunText" -ForegroundColor $gwColor

        Write-Host "Total Accounts: $($poolData.totalAccounts) | Active ID: $($poolData.activeAccountId)" -ForegroundColor White

        if ($poolData.PSObject.Properties.Name -contains 'keepAlive' -and $null -ne $poolData.keepAlive) {
            $ka = $poolData.keepAlive
            $cdText = if ($ka.cooldownRemainingSec -gt 0) { "cooldown active: $($ka.cooldownRemainingSec)s" } else { 'ready' }
            Write-Host "Auto Health Keeper: 24h Idle Schedule | 5m Cooldown ($cdText) | Due: $($ka.dueCount)" -ForegroundColor DarkCyan
            if (-not [string]::IsNullOrWhiteSpace($ka.lastRequestSentAt)) {
                Write-Host "Last Health Ping Sent: $($ka.lastRequestSentAt)" -ForegroundColor DarkGray
            }
            if ($null -ne $ka.recentEvents -and @($ka.recentEvents).Count -gt 0 -and $null -ne $ka.recentEvents[0].downtimeMinutes) {
                Write-Host "Uptime Tracking:       Last PC downtime was $($ka.recentEvents[0].downtimeMinutes) min (Resumed: $($ka.recentEvents[0].resumedAt))" -ForegroundColor DarkGray
            }
        }
        Write-Host ''

        if ($poolData.accounts.Count -eq 0) {
            Write-Host '  No accounts configured. Add one via option 2.' -ForegroundColor Yellow
            return
        }

        $index = 1
        foreach ($acc in $poolData.accounts) {
            $isActive = ($acc.id -eq $poolData.activeAccountId)
            $prefix = if ($isActive) { '[ACTIVE] ' } else { ' [STANDBY]' }
            $color = if ($isActive) { 'Green' } else { 'White' }

            Write-Host "#$index $prefix $($acc.label) [ID: $($acc.id)]" -ForegroundColor $color
            $index++
            $served = if ($acc.PSObject.Properties.Name -contains 'requestsServed') { $acc.requestsServed } else { 0 }
            $mCount = if ($acc.PSObject.Properties.Name -contains 'modelsCount') { $acc.modelsCount } elseif ($acc.availableModels) { @($acc.availableModels).Count } else { 0 }
            Write-Host "         Status: $($acc.status) | Models: $mCount | Requests Handled: $served" -ForegroundColor DarkGray

            if ($null -ne $acc.quota -and ($acc.quota.PSObject.Properties.Name -contains 'items')) {
                $agentQuota = @($acc.quota.items | Where-Object { $_.PSObject.Properties.Name -contains 'action' -and $_.action -eq 12 } | Select-Object -First 1)
                $chatQuota = @($acc.quota.items | Where-Object { $_.PSObject.Properties.Name -contains 'action' -and $_.action -eq 2 } | Select-Object -First 1)

                if ($agentQuota.Count -gt 0) {
                    $item = $agentQuota[0]
                    $props = $item.PSObject.Properties.Name
                    $used = if ($props -contains 'usedPercent') { [int]$item.usedPercent } else { 0 }
                    $bar = Format-QuotaProgressBar -UsedPercent $used
                    $reset = if ($props -contains 'resetAt' -and $item.resetAt) { "(Resets: $($item.resetAt))" } else { '' }
                    $remText = if ($props -contains 'remaining' -and $props -contains 'limit' -and $null -ne $item.remaining -and $null -ne $item.limit) {
                        "$($item.remaining)/$($item.limit) rem"
                    } else {
                        "$used% used"
                    }
                    $statusText = if ($props -contains 'status') { $item.status } else { 'available' }
                    Write-Host "         Antigravity Agent Mode (action: 12): $bar $statusText ($remText) $reset" -ForegroundColor Cyan
                } else {
                    Write-Host "         Antigravity Agent Mode (action: 12): [----------] 0% available (2400/2400 rem)" -ForegroundColor Cyan
                }

                if ($chatQuota.Count -gt 0) {
                    $cItem = $chatQuota[0]
                    $cProps = $cItem.PSObject.Properties.Name
                    $cUsed = if ($cProps -contains 'usedPercent') { [int]$cItem.usedPercent } else { 0 }
                    $cBar = Format-QuotaProgressBar -UsedPercent $cUsed
                    $cRem = if ($cProps -contains 'remaining' -and $cProps -contains 'limit' -and $null -ne $cItem.remaining -and $null -ne $cItem.limit) {
                        "$($cItem.remaining)/$($cItem.limit) rem"
                    } else {
                        "$cUsed% used"
                    }
                    $cStatusText = if ($cProps -contains 'status') { $cItem.status } else { 'available' }
                    Write-Host "         Web Chat Limit (action: 2):          $cBar $cStatusText ($cRem)" -ForegroundColor DarkYellow
                }
            } else {
                Write-Host "         Antigravity Agent Mode (action: 12): [----------] 0% available (2400/2400 rem)" -ForegroundColor Cyan
            }
            if (-not [string]::IsNullOrWhiteSpace($acc.lastKeepAliveAt)) {
                Write-Host "         Last Heartbeat Keep-Alive:          $($acc.lastKeepAliveAt)" -ForegroundColor DarkGray
            }
            Write-Host ''
        }
    }
    catch {
        Write-TransportLog ERROR "Failed to fetch account pool: $($_.Exception.Message)"
    }
}

function Remove-ArgonAccount {
    $status = Get-ArgonBridgeStatus
    if (-not $status.Listening) {
        Write-TransportLog WARN 'Argon Gateway is not running. Start it first.'
        return
    }

    try {
        $poolData = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/status" -Method Get -TimeoutSec 5 -ErrorAction Stop
        if ($poolData.accounts.Count -eq 0) {
            Write-TransportLog WARN 'No accounts found in pool.'
            return
        }

        Write-Host ''
        Write-Host '==================================================' -ForegroundColor Cyan
        Write-Host '              Remove Account from Pool            ' -ForegroundColor Cyan
        Write-Host '==================================================' -ForegroundColor Cyan
        $idx = 1
        foreach ($acc in $poolData.accounts) {
            Write-Host "  $idx. $($acc.label) [ID: $($acc.id)] ($($acc.status))" -ForegroundColor White
            $idx++
        }
        Write-Host ''
        Write-Host '  A. Remove ALL accounts' -ForegroundColor Red
        Write-Host '  0. Cancel' -ForegroundColor DarkGray
        Write-Host ''

        $inputChoice = Read-Host "Select account number to remove (1-$($poolData.accounts.Count)), A for all, or 0 to cancel"
        if ([string]::IsNullOrWhiteSpace($inputChoice) -or $inputChoice -eq '0') { return }

        if ($inputChoice.Trim().ToUpperInvariant() -eq 'A') {
            foreach ($acc in $poolData.accounts) {
                Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/accounts/$($acc.id)" -Method Delete -TimeoutSec 5 -ErrorAction SilentlyContinue | Out-Null
            }
            Write-TransportLog OK 'All accounts have been removed from the pool.'
            return
        }

        $selectedNum = 0
        $targetId = $null
        if ([int]::TryParse($inputChoice.Trim(), [ref]$selectedNum) -and $selectedNum -ge 1 -and $selectedNum -le $poolData.accounts.Count) {
            $targetId = $poolData.accounts[$selectedNum - 1].id
        } else {
            # Check if user entered raw ID directly
            $match = @($poolData.accounts | Where-Object { $_.id -eq $inputChoice.Trim() })
            if ($match.Count -gt 0) {
                $targetId = $match[0].id
            }
        }

        if (-not $targetId) {
            Write-TransportLog WARN 'Invalid account selection.'
            return
        }

        $delResp = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/accounts/$targetId" -Method Delete -TimeoutSec 5 -ErrorAction Stop
        if ($delResp.ok -eq $true) {
            Write-TransportLog OK "Account $targetId removed from pool."
        } else {
            Write-TransportLog WARN 'Account not found or could not be removed.'
        }
    }
    catch {
        Write-TransportLog ERROR "Failed to remove account: $($_.Exception.Message)"
    }
}

function Invoke-ArgonKeepAlive {
    $status = Get-ArgonBridgeStatus
    if (-not $status.Listening) {
        Write-TransportLog WARN 'Argon Gateway is not running. Start it first.'
        return
    }

    Write-TransportLog INFO 'Sending session keep-alive heartbeat to all accounts in pool...'
    try {
        $res = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/admin/api/keepalive" `
            -Method Post -TimeoutSec 30 -ErrorAction Stop
        Write-TransportLog OK 'Keep-alive completed successfully! All cookies and quotas refreshed.'
        Show-ArgonAccounts
    }
    catch {
        Write-TransportLog ERROR "Keep-alive failed: $($_.Exception.Message)"
    }
}
========================================================================= #>

function Add-ArgonAccount {
    Write-TransportLog INFO "Google account cookies are no longer needed. Jewish Tokenizer operates directly via native Antigravity IDE authorization."
}

function Show-ArgonAccounts {
    Write-TransportLog INFO "Account pool is disabled. Jewish Tokenizer uses native Antigravity credentials."
}

function Remove-ArgonAccount {
    Write-TransportLog INFO "Account pool is disabled."
}

function Invoke-ArgonKeepAlive {
    Write-TransportLog INFO "Keep-alive is not needed in native Antigravity mode."
}

function Test-JewishTokenizer {
    $status = Get-ArgonBridgeStatus
    if (-not $status.Listening) {
        Write-TransportLog WARN 'Jewish Tokenizer is not running. Select Option 1 in the Tokenizer menu to start it.'
        return
    }

    Write-TransportLog INFO "Connecting to Jewish Tokenizer proxy at http://127.0.0.1:$($script:ArgonListenPort)..."
    try {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $healthResp = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:ArgonListenPort)/health" -Method Get -TimeoutSec 5 -ErrorAction Stop
        $sw.Stop()

        Write-Host ''
        Write-Host '--- Jewish Tokenizer Diagnostic ---' -ForegroundColor Green
        Write-Host "Proxy Name:    $($healthResp.name)" -ForegroundColor Cyan
        Write-Host "Version:       $($healthResp.version)" -ForegroundColor Cyan
        Write-Host "Mode:          $($healthResp.mode)" -ForegroundColor Cyan
        Write-Host "JIGIT Saver:   $(if ($healthResp.jigit.active) { 'ACTIVE (Context Compression On)' } else { 'INACTIVE' })" -ForegroundColor Green
        Write-Host "Latency:       $($sw.ElapsedMilliseconds) ms" -ForegroundColor Cyan

        $capsuleDir = Join-Path $script:ArgonDir 'capsules'
        $capsuleCount = if (Test-Path -LiteralPath $capsuleDir) { @(Get-ChildItem -LiteralPath $capsuleDir -Filter '*.json' -Recurse -File -ErrorAction SilentlyContinue).Count } else { 0 }
        Write-Host "Memory:        $capsuleCount capsule(s) stored on disk" -ForegroundColor Cyan
        Write-Host '-----------------------------------' -ForegroundColor Green

        Write-TransportLog OK "SUCCESS: Jewish Tokenizer is operational and ready to save 60-90% prompt tokens on Antigravity requests."
    }
    catch {
        Write-TransportLog ERROR "Tokenizer test failed: $($_.Exception.Message)"
    }
}

function Clean-JewishTokenizerCapsules {
    $capsuleDir = Join-Path $script:ArgonDir 'capsules'
    if (-not (Test-Path -LiteralPath $capsuleDir)) {
        Write-TransportLog INFO 'No capsules found.'
        return
    }
    $files = @(Get-ChildItem -LiteralPath $capsuleDir -Filter '*.json' -Recurse -ErrorAction SilentlyContinue)
    if ($files.Count -eq 0) {
        Write-TransportLog INFO 'No capsules found in memory.'
        return
    }
    Write-Host "Found $($files.Count) JIGIT memory capsule(s) on disk across all chat sessions." -ForegroundColor Cyan
    $confirm = Read-Host "Clean all $($files.Count) capsule file(s)? (y/N)"
    if ($confirm -eq 'y' -or $confirm -eq 'Y') {
        foreach ($f in $files) {
            Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue
        }
        $subdirs = @(Get-ChildItem -LiteralPath $capsuleDir -Directory -ErrorAction SilentlyContinue)
        foreach ($d in $subdirs) {
            Remove-Item -LiteralPath $d.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
        Write-TransportLog OK "Cleaned $($files.Count) capsule file(s)."
    } else {
        Write-TransportLog INFO 'Operation cancelled.'
    }
}

Set-Alias -Name Test-ArgonPipeline -Value Test-JewishTokenizer -ErrorAction SilentlyContinue

function Get-JewishTokenizerSavings {
    $statsFile = Join-Path $script:ArgonDir 'logs\cumulative_stats.json'
    $logFile = Join-Path $script:ArgonDir 'logs\compression.log'
    $default = @{ SavedTokens = 0; SavedTokenStr = '0'; ReductionPct = '0%'; SavedPercentage = '0%' }

    if (Test-Path -LiteralPath $statsFile) {
        try {
            $json = Get-Content -LiteralPath $statsFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue
            if ($json -and $json.totalSavedTokens) {
                $savedTok = [int64]$json.totalSavedTokens
                $pct = if ($json.overallReductionPct) { [string]$json.overallReductionPct } else { '0.0%' }
                $tokStr = $savedTok.ToString('N0')
                if ($savedTok -ge 1000000000) { $tokStr = ('{0:F2} B' -f ($savedTok / 1000000000)) }
                elseif ($savedTok -ge 1000000) { $tokStr = ('{0:F2} M' -f ($savedTok / 1000000)) }
                elseif ($savedTok -ge 1000) { $tokStr = ('{0:F1} k' -f ($savedTok / 1000)) }

                return @{
                    SavedTokens = $savedTok
                    SavedTokenStr = $tokStr
                    ReductionPct = $pct
                    SavedPercentage = $pct
                }
            }
        } catch {}
    }

    if (-not (Test-Path -LiteralPath $logFile)) { return $default }

    try {
        $nodeScript = @"
const fs = require('fs');
const file = '$($logFile.Replace('\', '\\'))';
try {
  const stats = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  const readBytes = Math.min(stats.size, 1048576);
  const buf = Buffer.alloc(readBytes);
  fs.readSync(fd, buf, 0, readBytes, stats.size - readBytes);
  fs.closeSync(fd);
  const lines = buf.toString('utf8').split('\n');
  let savedTok = 0, orig = 0, savedCh = 0;
  for (const l of lines) {
    if (l.startsWith('JSON:')) {
      try {
        const d = JSON.parse(l.slice(5));
        savedTok += d.savedTokens || 0;
        orig += d.originalChars || 0;
        savedCh += d.savedChars || 0;
      } catch {}
    }
  }
  const pct = orig > 0 ? ((savedCh / orig) * 100).toFixed(1) : '0';
  let tokStr = savedTok.toLocaleString();
  if (savedTok >= 1000000000) tokStr = (savedTok / 1000000000).toFixed(2) + ' B';
  else if (savedTok >= 1000000) tokStr = (savedTok / 1000000).toFixed(2) + ' M';
  else if (savedTok >= 1000) tokStr = (savedTok / 1000).toFixed(1) + ' k';
  console.log(JSON.stringify({ savedTok, tokStr, pct: pct + '%' }));
} catch (e) {
  console.log(JSON.stringify({ savedTok: 0, tokStr: '0', pct: '0%' }));
}
"@
        $nodeExe = Get-NodeExecutable
        if ($nodeExe) {
            $raw = & $nodeExe -e $nodeScript
            if ($raw) {
                $parsed = ConvertFrom-Json -InputObject $raw -ErrorAction SilentlyContinue
                if ($parsed) {
                    return @{
                        SavedTokens = [int64]$parsed.savedTok
                        SavedTokenStr = [string]$parsed.tokStr
                        ReductionPct = [string]$parsed.pct
                        SavedPercentage = [string]$parsed.pct
                    }
                }
            }
        }
    } catch {
        # Fallback to zero
    }

    return $default
}

function Show-JewishTokenizerMenu {
    while ($true) {
        Clear-Host
        $status = Get-ArgonBridgeStatus
        $statusLabel = if ($status.Listening) { "RUNNING (PID: $($status.Pid))" } else { 'STOPPED' }
        $statusColor = if ($status.Listening) { 'Green' } else { 'Yellow' }

        $routingEnv = [Environment]::GetEnvironmentVariable('ARGON_ENDPOINT', 'User')
        $hasEnv = (-not [string]::IsNullOrWhiteSpace($routingEnv))

        # Isolation: Routing is strictly coupled to live proxy status.
        # If proxy is stopped but registry env lingered, auto-purge orphaned route.
        if (-not $status.Listening -and $hasEnv -and (-not $isUnlockOnly)) {
            [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $null, 'User')
            [Environment]::SetEnvironmentVariable('ARGON_ENDPOINT', $null, 'Process')
            Remove-ItemProperty -Path 'HKCU:\Environment' -Name 'ARGON_ENDPOINT' -ErrorAction SilentlyContinue
            $hasEnv = $false
        }

        $isRouted = $status.Listening -and $hasEnv
        $routingLabel = if ($isRouted) { "ENABLED (http://127.0.0.1:$script:ArgonListenPort)" } else { 'DISABLED (Direct to Google Cloud Code)' }
        $routingColor = if ($isRouted) { 'Green' } else { 'DarkGray' }

        $capsuleDir = Join-Path $script:ArgonDir 'capsules'
        $capsuleCount = if (Test-Path -LiteralPath $capsuleDir) { @(Get-ChildItem -LiteralPath $capsuleDir -Filter '*.json' -Recurse -File -ErrorAction SilentlyContinue).Count } else { 0 }
        $socksUri = Get-PlainSocksProxyUri
        $transportRoute = if (-not [string]::IsNullOrWhiteSpace($socksUri)) { "Dedicated SOCKS5 (Direct upstream)" } elseif (Test-TransportListener -TimeoutMilliseconds 250) { "SOCKS5 (127.0.0.1:$script:ListenPort)" } else { 'Direct' }
        $savings = Get-JewishTokenizerSavings

        Write-Host '==================================================' -ForegroundColor Cyan
        Write-Host '  Jewish Tokenizer (Antigravity Token Saver Proxy)' -ForegroundColor Cyan
        Write-Host '  Developer Blog: https://t.me/iqsklad20          ' -ForegroundColor Magenta
        Write-Host '==================================================' -ForegroundColor Cyan
        Write-Host -NoNewline '  Tokenizer Proxy:    '
        Write-Host $statusLabel -ForegroundColor $statusColor
        Write-Host -NoNewline '  Antigravity Route:  '
        Write-Host $routingLabel -ForegroundColor $routingColor
        Write-Host '  Upstream Backend:   https://daily-cloudcode-pa.googleapis.com' -ForegroundColor White
        Write-Host "  Upstream Tunnel:    $transportRoute" -ForegroundColor White
        Write-Host '  Authorization:      100% Native IDE Credentials (Zero Google Cookies)' -ForegroundColor Green
        Write-Host "  JIGIT Capsules:     $capsuleCount active capsule(s) stored on disk" -ForegroundColor Cyan
        Write-Host "  Total Saved Tokens: $($savings.SavedTokenStr) tokens (-$($savings.ReductionPct))" -ForegroundColor Green
        Write-Host "  Proxy Endpoint:     http://127.0.0.1:$script:ArgonListenPort" -ForegroundColor DarkGray
        Write-Host ''
        Write-Host '  1. Start & Activate Jewish Tokenizer (Launch Proxy + Apply IDE Route)'
        Write-Host '  2. Start Proxy Only (Without Antigravity Routing / Standalone)'
        Write-Host '  3. Stop & Deactivate Jewish Tokenizer (Revert Antigravity to Direct Cloud)'
        Write-Host '  4. Toggle Antigravity Route Only (Enable / Disable Endpoint Hook)'
        Write-Host '  5. Test Tokenizer Compression & Health Check'
        Write-Host '  6. View / Clean JIGIT Memory Capsules'
        Write-Host '  0. Return to main menu'
        Write-Host ''

        $sub = Read-Host 'Select 0-6'
        try {
            switch ($sub) {
                '1' { Set-ModelUnlockerConfig -UnlockOnly $false | Out-Null; Start-ArgonBridge; Start-Sleep -Seconds 2; break }
                '2' { Set-ModelUnlockerConfig -UnlockOnly $false | Out-Null; Start-ArgonBridge -NoRouting; Start-Sleep -Seconds 2; break }
                '3' { Stop-ArgonBridge; Start-Sleep -Seconds 2; break }
                '4' { Switch-AntigravityArgonRouting; Start-Sleep -Seconds 2; break }
                '5' { Test-JewishTokenizer; Read-Host 'Press Enter to continue'; break }
                '6' { Clean-JewishTokenizerCapsules; Read-Host 'Press Enter to continue'; break }
                '0' { return }
                default { Write-TransportLog WARN 'Enter 0 through 6.'; Start-Sleep -Seconds 2; continue }
            }
        }
        catch {
            Write-TransportLog ERROR $_.Exception.Message
            Write-Host ''
            Write-Host '  Press Enter to return to menu...' -ForegroundColor Yellow
            [void][System.Console]::ReadLine()
        }
    }
}

function Show-ModelUnlockerMenu {
    while ($true) {
        Clear-Host
        $status = Get-ArgonBridgeStatus
        $statusLabel = if ($status.Listening) { "RUNNING (PID: $($status.Pid))" } else { 'STOPPED' }
        $statusColor = if ($status.Listening) { 'Green' } else { 'Yellow' }

        $routingEnv = [Environment]::GetEnvironmentVariable('ARGON_ENDPOINT', 'User')
        $hasEnv = (-not [string]::IsNullOrWhiteSpace($routingEnv))
        $isUnlockOnly = Get-ModelUnlockerOnlyState

        $isRouted = $status.Listening -and $hasEnv -and $isUnlockOnly
        $routingLabel = if ($isRouted) { "ENABLED (http://127.0.0.1:$script:ArgonListenPort)" } else { 'DISABLED' }
        $routingColor = if ($isRouted) { 'Green' } else { 'DarkGray' }

        Write-Host '==================================================' -ForegroundColor Cyan
        Write-Host '  Gemini 4 Model Unlocker (Native UI Activation)   ' -ForegroundColor Cyan
        Write-Host '  Unlocks: Gemini 4 Hydrogen, Carbon, Argon        ' -ForegroundColor Magenta
        Write-Host '==================================================' -ForegroundColor Cyan
        Write-Host -NoNewline '  Gateway Proxy:     '
        Write-Host $statusLabel -ForegroundColor $statusColor
        Write-Host -NoNewline '  Unlocker Route:    '
        Write-Host $routingLabel -ForegroundColor $routingColor
        Write-Host '  Mode:              Pure Model Unlocker (100% Raw Prompts, Zero Compression)' -ForegroundColor Green
        Write-Host '  Upstream Backend:  https://daily-cloudcode-pa.googleapis.com' -ForegroundColor White
        Write-Host "  Proxy Endpoint:    http://127.0.0.1:$script:ArgonListenPort" -ForegroundColor DarkGray
        Write-Host ''
        Write-Host '  1. Start & Activate Model Unlocker (Unlocks Gemini 4 in Antigravity UI)'
        Write-Host '  2. Stop & Deactivate Model Unlocker (Revert to direct Cloud Code)'
        Write-Host '  0. Return to main menu'
        Write-Host ''

        $sub = Read-Host 'Select 0-2'
        try {
            switch ($sub) {
                '1' { Enable-ModelUnlocker; Start-Sleep -Seconds 2; break }
                '2' { Disable-ModelUnlocker; Start-Sleep -Seconds 2; break }
                '0' { return }
                default { Write-TransportLog WARN 'Enter 0, 1 or 2.'; Start-Sleep -Seconds 2; continue }
            }
        }
        catch {
            Write-TransportLog ERROR $_.Exception.Message
            Write-Host ''
            Write-Host '  Press Enter to return to menu...' -ForegroundColor Yellow
            [void][System.Console]::ReadLine()
        }
    }
}

Set-Alias -Name Show-ArgonMenu -Value Show-JewishTokenizerMenu -ErrorAction SilentlyContinue
Set-Alias -Name Show-ArgonConnectionInfo -Value Show-JewishTokenizerMenu -ErrorAction SilentlyContinue
Set-Alias -Name Start-JewishTokenizer -Value Start-ArgonBridge -ErrorAction SilentlyContinue
Set-Alias -Name Stop-JewishTokenizer -Value Stop-ArgonBridge -ErrorAction SilentlyContinue
Set-Alias -Name Set-JewishTokenizerRouting -Value Set-AntigravityArgonRouting -ErrorAction SilentlyContinue
Set-Alias -Name Switch-JewishTokenizerRouting -Value Switch-AntigravityArgonRouting -ErrorAction SilentlyContinue

function Show-Menu {
    while ($true) {
        Clear-Host
        Show-TransportStatus
        Write-Host ''
        
        $state = Read-JsonFile -Path $script:StatePath
        $youtubeAction = if (Test-YouTubeRoutingEnabled -State $state) { 'ENABLED' } else { 'DISABLED' }
        $routingEnv = [Environment]::GetEnvironmentVariable('ARGON_ENDPOINT', 'User')
        $argonStatus = Get-ArgonBridgeStatus
        $isUnlockOnly = Get-ModelUnlockerOnlyState
        $isArgonActive = $argonStatus.Listening -and (-not [string]::IsNullOrWhiteSpace($routingEnv))
        $tokenizerTag = if ($isArgonActive -and (-not $isUnlockOnly)) { '[ACTIVE]' } else { '[OFF]' }
        $unlockerTag = if ($isArgonActive -and $isUnlockOnly) { '[ACTIVE]' } else { '[OFF]' }
        $patchApplied = Test-AntigravityBinaryPatchApplied
        $binaryPatchTag = if ($patchApplied) { '[APPLIED]' } else { '[NOT APPLIED]' }

        Write-Host '  --- [ 1. PROXY & NETWORK ] ----------------------------------' -ForegroundColor Cyan
        Write-Host '  1. Start full proxy (Web + Antigravity)                      '
        Write-Host '  2. Web-only mode (Google sites only, Antigravity unproxied)   '
        Write-Host '  3. Change SOCKS5 server / credentials                        '
        Write-Host '  4. Stop proxy and disable autostart                          '
        Write-Host "  5. Toggle YouTube routing [Status: $youtubeAction]"
        Write-Host ''
        Write-Host '  --- [ 2. ANTIGRAVITY & MODELS ] -----------------------------' -ForegroundColor Magenta
        Write-Host "  6. Unlock Gemini 4 models (Hydrogen, Carbon, Argon)        $unlockerTag"
        Write-Host "  7. Jewish Tokenizer (context compression & token savings)    $tokenizerTag"
        Write-Host "  8. Binary ineligible patch (regional bypass)                $binaryPatchTag"
        Write-Host ''
        Write-Host '  --- [ 3. SYSTEM ] -------------------------------------------' -ForegroundColor DarkGray
        Write-Host '  9. Check for geminUp updates'
        Write-Host '  0. Exit'
        Write-Host ''
        $selection = Read-Host 'Select option (0-9)'
        try {
            switch ($selection) {
                '1' {
                    if (Test-Path -LiteralPath $script:ConfigPath) {
                        Write-Host ''
                        Write-Host 'SOCKS5 proxy is already configured.' -ForegroundColor Cyan
                        Write-Host '  [1] Enable Full mode with existing SOCKS5 credentials (default)'
                        Write-Host '  [2] Enter new SOCKS5 server/credentials'
                        $reuseChoice = (Read-Host 'Choice (1/2, default 1)').Trim()
                        if ($reuseChoice -eq '2') {
                            Enable-Transport -WebOnly:$false
                        } else {
                            Enable-Transport -WebOnly:$false -ReuseExistingConfig
                        }
                    } else {
                        Enable-Transport -WebOnly:$false
                    }
                    break
                }
                { $_ -in '2', 'web', 'Web' } {
                    if (Test-Path -LiteralPath $script:ConfigPath) {
                        Write-Host ''
                        Write-Host 'SOCKS5 proxy is already configured.' -ForegroundColor Cyan
                        Write-Host '  [1] Enable Web-only mode with existing SOCKS5 credentials (default)'
                        Write-Host '  [2] Enter new SOCKS5 server/credentials'
                        $reuseChoice = (Read-Host 'Choice (1/2, default 1)').Trim()
                        if ($reuseChoice -eq '2') {
                            Enable-Transport -WebOnly:$true
                        } else {
                            Enable-Transport -WebOnly:$true -ReuseExistingConfig
                        }
                    } else {
                        Enable-Transport -WebOnly:$true
                    }
                    break
                }
                '3' {
                    $isWebOnly = Test-WebOnlyRoutingEnabled -State $state
                    Enable-Transport -WebOnly:$isWebOnly
                    break
                }
                '4' { Disable-Transport; break }
                '5' { Switch-YouTubeRouting; break }
                { $_ -in '6', '10', 'unlocker' } { Show-ModelUnlockerMenu; break }
                { $_ -in '7', 'tokenizer' } { Show-JewishTokenizerMenu; break }
                '8' {
                    if ($patchApplied) {
                        Write-Host ''
                        Write-Host 'Ineligible binary patch is already applied to Antigravity binaries.' -ForegroundColor Green
                        Write-Host '  [1] Rollback binary patch' -ForegroundColor Yellow
                        Write-Host '  [2] Re-apply binary patch' -ForegroundColor Cyan
                        Write-Host '  [0] Cancel'
                        $sub = Read-Host 'Choice (1/2/0, default 1)'
                        if ($sub -eq '2') {
                            Invoke-AntigravityBinaryPatch -Direction Apply | Out-Null
                        } elseif ($sub -ne '0') {
                            Invoke-AntigravityBinaryPatch -Direction Rollback | Out-Null
                        }
                    } else {
                        Invoke-AntigravityBinaryPatch -Direction Apply | Out-Null
                    }
                    Start-Sleep -Seconds 2
                    break
                }
                '9' { Update-AndRefreshTransport; break }
                { $_ -in '0', 'q', 'exit' } { return }
                default { Write-TransportLog WARN 'Enter a number between 0 and 9.'; Start-Sleep -Seconds 2; continue }
            }
        }
        catch {
            Write-TransportLog ERROR $_.Exception.Message
            Write-Host ''
            Write-Host '  Press Enter to return to menu...' -ForegroundColor Yellow
            [void][System.Console]::ReadLine()
        }
    }
}

try {
    switch ($Action) {
        'menu' {
            Show-Menu
        }
        'enable' {
            if ($WebOnly) {
                Enable-Transport -WebOnly
            } else {
                Enable-Transport
            }
        }
        'enable-web' {
            Enable-Transport -WebOnly
        }
        'web' {
            Enable-Transport -WebOnly
        }
        'switch-mode' {
            Switch-RoutingMode
        }
        'change' {
            $state = Read-JsonFile -Path $script:StatePath
            $isWebOnly = if ($WebOnly) { $true } else { Test-WebOnlyRoutingEnabled -State $state }
            Enable-Transport -WebOnly:$isWebOnly
        }
        'refresh' {
            if ($WebOnly) {
                Refresh-Transport -WebOnly
            } else {
                Refresh-Transport
            }
        }
        'disable' {
            Disable-Transport
        }
        'status' {
            Show-TransportStatus
        }
        'watchdog' {
            Invoke-TransportWatchdog
        }
        'youtube' {
            Switch-YouTubeRouting
        }
        'antigravity-patch' {
            Invoke-AntigravityBinaryPatch -Direction Apply | Out-Null
        }
        'antigravity-rollback' {
            Invoke-AntigravityBinaryPatch -Direction Rollback | Out-Null
        }
        { $_ -in @('jewish-tokenizer', 'argon', 'argon-menu', 'tokenizer-menu') } {
            Show-JewishTokenizerMenu
        }
        { $_ -in @('tokenizer-enable', 'argon-enable-routing', 'tokenizer-route') } {
            Set-AntigravityArgonRouting -Enabled
        }
        { $_ -in @('tokenizer-start', 'argon-start') } {
            if ($NoRouting -or $SkipRouting) {
                Start-ArgonBridge -NoRouting
            } else {
                Start-ArgonBridge
            }
        }
        { $_ -in @('tokenizer-start-noroute', 'argon-start-noroute', 'argon-standalone', 'gateway-start-noroute') } {
            Start-ArgonBridge -NoRouting
        }
        'gateway-start' {
            if ($NoRouting -or $SkipRouting) {
                Start-ArgonBridge -NoRouting
            } else {
                Start-ArgonBridge
            }
        }
        { $_ -in @('tokenizer-stop', 'argon-stop') } {
            Stop-ArgonBridge
        }
        { $_ -in @('tokenizer-status', 'argon-status') } {
            $status = Get-ArgonBridgeStatus
            $routingEnv = [Environment]::GetEnvironmentVariable('ARGON_ENDPOINT', 'User')
            $isRouted = $status.Listening -and (-not [string]::IsNullOrWhiteSpace($routingEnv))
            Write-Host ("Argon Gateway: " + $(if ($status.Listening) { "RUNNING (PID: $($status.Pid))" } else { "STOPPED" })) -ForegroundColor $(if ($status.Listening) { "Green" } else { "Yellow" })
            Write-Host ("Antigravity Route: " + $(if ($isRouted) { "ENABLED (http://127.0.0.1:$script:ArgonListenPort)" } else { "DISABLED (Direct to Google Cloud Code)" })) -ForegroundColor $(if ($isRouted) { "Green" } else { "DarkGray" })
        }
        { $_ -in @('tokenizer-install', 'argon-install') } {
            Install-ArgonGatewayScheduledTask
        }
        { $_ -in @('tokenizer-uninstall', 'argon-uninstall') } {
            Uninstall-ArgonGatewayScheduledTask
        }
        'tokenizer-rebuild' {
            Build-ArgonGatewayExecutable -Force
        }
        'argon-clean' {
            Stop-ArgonBridge
            Uninstall-ArgonGatewayScheduledTask
            Set-AntigravityArgonRouting -Enabled:$false
            Write-TransportLog OK 'Argon gateway uninstalled and routing disabled.'
        }
        { $_ -in @('tokenizer-unroute', 'argon-disable-routing') } {
            Set-AntigravityArgonRouting -Enabled:$false
        }
        { $_ -in @('tokenizer-toggle-routing', 'argon-toggle-routing') } {
            Switch-AntigravityArgonRouting
        }
        'argon-accounts' {
            Show-ArgonAccountsSummary
        }
        { $_ -in @('argon-cookie', 'argon-account') } {
            Register-ArgonAccountInteractive
        }
        'argon-test' {
            Test-ArgonGatewayRoute
        }
        { $_ -in @('model-unlocker', 'unlocker-menu') } {
            Show-ModelUnlockerMenu
        }
        { $_ -in @('unlocker-enable', 'unlocker-start') } {
            Enable-ModelUnlocker
        }
        { $_ -in @('unlocker-disable', 'unlocker-stop') } {
            Disable-ModelUnlocker
        }
    }
}
catch {
    Write-TransportLog ERROR $_.Exception.Message
    exit 1
}
