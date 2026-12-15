# Fails when skima.exe imports the Visual C++ runtime DLLs. A clean Windows has no
# VC++ redistributable, so such an exe does not start there ("VCRUNTIME140.dll was
# not found"). rc.2 of 1.6.0 shipped like that.
param([string]$Exe = 'src-tauri\target\release\skima.exe')

$dumpbin = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * `
  -find 'VC\Tools\MSVC\**\bin\Hostx64\x64\dumpbin.exe' | Select-Object -First 1
if (-not $dumpbin) { throw 'dumpbin.exe not found' }
if (-not (Test-Path $Exe)) { throw "$Exe not found" }
$deps = & $dumpbin /nologo /dependents $Exe | Out-String
Write-Host $deps
if ($deps -notmatch '(?im)^\s+kernel32\.dll\s*$') { throw 'could not read the import table' }
if ($deps -match '(?im)^\s+(vcruntime|msvcp)\S*\.dll\s*$') { throw "skima.exe imports $($Matches[1])*.dll: the VC++ runtime is not linked statically" }
Write-Host 'skima.exe does not need the VC++ runtime.'
