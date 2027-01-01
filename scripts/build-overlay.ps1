$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$framework = Split-Path -Parent $compiler
$wpf = Join-Path $framework 'WPF'
$source = Join-Path $root 'desktop-src\Overlay.cs'
$output = Join-Path $root 'desktop\dsh-runner-overlay.exe'
$temp = "$output.$PID.tmp"
New-Item -ItemType Directory -Path (Split-Path -Parent $output) -Force | Out-Null
try {
  & $compiler /nologo /target:winexe /optimize+ /out:$temp `
    /reference:"$framework\System.dll" /reference:"$framework\System.Core.dll" /reference:"$framework\System.Drawing.dll" `
    /reference:"$wpf\WindowsBase.dll" /reference:"$wpf\PresentationCore.dll" /reference:"$wpf\PresentationFramework.dll" `
    /reference:"$framework\System.Xaml.dll" /reference:"$framework\System.Web.Extensions.dll" /reference:"$framework\System.Web.dll" `
    "$source"
  if ($LASTEXITCODE -ne 0) { throw "csc failed: $LASTEXITCODE" }
  Move-Item -LiteralPath $temp -Destination $output -Force
  $h = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Output "desktop/dsh-runner-overlay.exe SHA256 $h"
} finally {
  if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }
}
