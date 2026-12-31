# Hands a command to the Mail plugin running inside Orca.
# Exit codes: 0 done, 1 failed, 3 plugin not running, 4 bad arguments, 5 still in progress.
# ASCII only: Windows PowerShell 5.1 misreads UTF-8 scripts that have no BOM.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
try { [Console]::OutputEncoding = $utf8 } catch { [Console]::Error.WriteLine("Output may be garbled: $($_.Exception.Message)") }
$base = $env:MAIL_ORCA_HOME
if (-not $base) { $base = Join-Path $HOME '.mail-orca' }
$link = Join-Path (Join-Path $base 'agent') 'link'
$off = 'The Mail plugin is not running. Ask the user to open Orca and enable the Mail plugin.'
function Stop-With([int]$code, [string]$text) { [Console]::Error.WriteLine($text); exit $code }
if (-not (Test-Path -LiteralPath $link)) { Stop-With 3 $off }
# The draft text comes from a UTF-8 file (--text-file) only, and goes last. Standard input is not read.
$words = New-Object System.Collections.Generic.List[string]
$text = $null
for ($i = 0; $i -lt $args.Count; $i++) {
  if ([string]$args[$i] -eq '--text-file') {
    $i++
    if ($i -ge $args.Count) { Stop-With 4 '--text-file needs a full path.' }
    try { $text = [IO.File]::ReadAllText([string]$args[$i], $utf8) } catch { Stop-With 4 "Cannot read the text file: $($_.Exception.GetBaseException().Message)" }
  } else { $words.Add([string]$args[$i]) }
}
if ($words.Count -gt 0 -and $words[0] -eq 'draft' -and -not $words.Contains('--help')) {
  if ($null -eq $text) { Stop-With 4 'Save the text to a file first, then give it with --text-file <full path>.' }
  $words.Add('--text'); $words.Add($text.Replace([string][char]0, ''))
}
$conf = [IO.File]::ReadAllText($link)
$url = [regex]::Match($conf, 'url = "(.+)"').Groups[1].Value
$pass = [regex]::Match($conf, 'Authorization: (.+)"').Groups[1].Value
$body = $utf8.GetBytes([string]::Join([string][char]0, $words.ToArray()))
try {
  $req = [Net.HttpWebRequest]::Create($url)
  $req.Method = 'POST'
  $req.Proxy = $null
  $req.Timeout = 90000
  $req.ContentType = 'application/octet-stream'
  $req.Headers['Authorization'] = $pass
  $out = $req.GetRequestStream(); $out.Write($body, 0, $body.Length); $out.Close()
  $res = $req.GetResponse()
} catch {
  $e = $_.Exception
  while ($e -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
  if ($e -and $e.Status -eq [Net.WebExceptionStatus]::Timeout) { Stop-With 1 'No answer for a long time. Try again later.' }
  if (-not $e -or -not $e.Response) { Stop-With 3 "$off ($($_.Exception.GetBaseException().Message))" }
  $res = $e.Response
}
$status = [int]$res.StatusCode
$reply = (New-Object IO.StreamReader($res.GetResponseStream(), $utf8)).ReadToEnd()
if ($status -eq 202) { [Console]::Out.WriteLine($reply); exit 5 }
if ($status -eq 400) { Stop-With 4 $reply }
if ($status -eq 503) { Stop-With 3 $reply }
if ($status -ne 200) { Stop-With 1 $reply }
[Console]::Out.WriteLine($reply)
exit 0
