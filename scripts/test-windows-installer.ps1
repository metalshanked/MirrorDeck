param(
    [Parameter(Mandatory = $true)][string]$Installer
)

$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Run this smoke test on Windows.' }

$setup = (Get-Item -LiteralPath $Installer).FullName
$setupInfo = [Diagnostics.FileVersionInfo]::GetVersionInfo($setup)
if ($setupInfo.ProductName -ne 'MirrorDeck') { throw 'Select a MirrorDeck setup executable.' }

$programs = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs'
$install = Join-Path $programs 'MirrorDeck'
$profile = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'MirrorDeck'
$startLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'MirrorDeck.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'MirrorDeck.lnk'
$app = Join-Path $install 'MirrorDeck.exe'
$adb = Join-Path $install 'resources\engine\adb.exe'
$uninstaller = Join-Path $install 'Uninstall MirrorDeck.exe'
$shell = New-Object -ComObject WScript.Shell

function Get-Registration {
    Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -match '^MirrorDeck(?:\s|$)' }
}

function Wait-For([scriptblock]$Condition, [string]$Failure) {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw $Failure
}

function Get-BundledAdb {
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess)
    Get-Process -Name adb -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $adb -and $_.Id -in $listeners }
}

function Assert-Clean {
    $remaining = @($install, $profile, $startLink, $desktopLink) | Where-Object { Test-Path -LiteralPath $_ }
    if ($remaining -or (Get-Registration) -or (Get-BundledAdb)) {
        throw "MirrorDeck is not clean. Remaining paths: $($remaining -join ', ')"
    }
}

function Install-MirrorDeck {
    Assert-Clean
    $setupProcess = Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -PassThru
    if (-not $setupProcess.WaitForExit(60000) -or $setupProcess.ExitCode -ne 0) { throw 'Setup failed.' }
    $registered = @(Get-Registration)
    if ($registered.Count -ne 1 -or $registered[0].DisplayVersion -ne $setupInfo.ProductVersion) {
        throw 'Expected one per-user registration for the tested version.'
    }
    foreach ($shortcut in @($startLink, $desktopLink)) {
        if (-not (Test-Path -LiteralPath $shortcut) -or $shell.CreateShortcut($shortcut).TargetPath -ne $app) {
            throw "Wrong or missing installer shortcut: $shortcut"
        }
    }
    $required = @($app, $adb, $uninstaller, (Join-Path $install 'resources\engine\scrcpy.exe'), (Join-Path $install 'resources\engine\scrcpy-server'))
    $required += @('FFmpeg-COPYING.LGPLv2.1', 'source\ffmpeg-9.0.2.tar.xz', 'source\scrcpy-source-v5.0.1.tar.gz') |
        ForEach-Object { Join-Path $install "resources\licenses\$_" }
    foreach ($file in $required) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Installed file is missing: $file" }
    }
}

function Uninstall-MirrorDeck {
    $registered = @(Get-Registration)
    $expected = '"{0}" /currentuser /S' -f $uninstaller
    if ($registered.Count -ne 1 -or $registered[0].QuietUninstallString -ne $expected) {
        throw 'The registered uninstaller does not match this disposable installation.'
    }
    foreach ($item in @($install, $profile)) {
        if (Test-Path -LiteralPath $item) {
            $path = Get-Item -LiteralPath $item
            if ($path.FullName -ne $item -or $path.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Unexpected test directory: $item"
            }
        }
    }
    $uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/currentuser','/S','--delete-app-data' -WindowStyle Hidden -PassThru
    if (-not $uninstall.WaitForExit(30000) -or $uninstall.ExitCode -ne 0) { throw 'The uninstaller did not finish.' }
    Wait-For { -not (Test-Path -LiteralPath $install) -and -not (Get-Registration) } 'Uninstall left the program directory or registration behind.'
    Assert-Clean
}

function Test-AppQuit([string]$LaunchPath) {
    $otherServers = @(Get-BundledAdb | Select-Object -ExpandProperty Id)
    Start-Process -FilePath $LaunchPath
    Wait-For {
        (Get-Process -Name MirrorDeck -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $app -and $_.MainWindowTitle -eq 'MirrorDeck' }) -and
        (Get-BundledAdb | Where-Object { $_.Id -notin $otherServers })
    } 'The installed app did not open its window and private ADB server.'
    $privateServer = Get-BundledAdb | Where-Object { $_.Id -notin $otherServers }
    $sockets = @(Get-NetTCPConnection -OwningProcess $privateServer.Id -State Listen)
    if (-not $sockets -or ($sockets | Where-Object { $_.LocalPort -eq 5037 -or $_.LocalAddress -notin '127.0.0.1','::1' })) {
        throw 'MirrorDeck ADB did not use a private loopback port.'
    }
    $window = Get-Process -Name MirrorDeck | Where-Object { $_.Path -eq $app -and $_.MainWindowTitle -eq 'MirrorDeck' }
    if (-not $window.CloseMainWindow() -or -not $window.WaitForExit(15000)) { throw 'MirrorDeck did not exit normally.' }
    Wait-For { -not (Get-BundledAdb | Where-Object { $_.Id -notin $otherServers }) } 'The private ADB server remained running after exit.'
    $remaining = @(Get-BundledAdb | Select-Object -ExpandProperty Id)
    if ($otherServers | Where-Object { $_ -notin $remaining }) { throw 'Closing MirrorDeck stopped a different ADB server.' }
}

Assert-Clean
if (Get-Process -Name MirrorDeck,scrcpy -ErrorAction SilentlyContinue) {
    throw 'Use a clean test machine with mirroring tools closed.'
}

Install-MirrorDeck
Test-AppQuit $startLink
Uninstall-MirrorDeck
Write-Output 'PASS: clean install, Start menu launch, normal quit, and full uninstall.'

if (Get-NetTCPConnection -LocalPort 5037 -State Listen -ErrorAction SilentlyContinue) {
    Write-Output 'SKIP: the default port is in use. The alternate-port orphan test will still run.'
} else {
    Install-MirrorDeck
    & $adb -L 'tcp:localhost:5037' start-server
    Wait-For { [bool](Get-BundledAdb) } 'The bundled ADB server did not start for the orphan test.'
    Uninstall-MirrorDeck
    Write-Output 'PASS: reinstall and uninstall with an orphaned bundled ADB server.'
}

Install-MirrorDeck
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$originalSocket = $env:ADB_SERVER_SOCKET
try {
    $env:ADB_SERVER_SOCKET = "tcp:localhost:$port"
    & $adb -L $env:ADB_SERVER_SOCKET start-server
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the alternate-port ADB server.' }
    Test-AppQuit $app
    Write-Output 'PASS: MirrorDeck closes its own server and leaves the other local ADB server running.'
} finally {
    $env:ADB_SERVER_SOCKET = $originalSocket
}
Uninstall-MirrorDeck
Write-Output 'PASS: uninstall cleans up alternate-port bundled ADB from a separate launch environment.'
