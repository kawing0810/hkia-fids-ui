param(
  [int]$Port = 8787
)

$Root = $PSScriptRoot
$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add("http://localhost:$Port/")
$Listener.Start()

Write-Host "HKIA FIDS UI + Open Data Proxy running at http://localhost:$Port/" -ForegroundColor Cyan
Write-Host "Press Ctrl+C to stop." -ForegroundColor DarkGray

$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".jpg"  = "image/jpeg"
  ".webp" = "image/webp"
}

function Send-Bytes($Response, [byte[]]$Bytes, [string]$ContentType, [int]$StatusCode = 200) {
  $Response.StatusCode = $StatusCode
  $Response.ContentType = $ContentType
  $Response.Headers.Add("Cache-Control", "no-store, no-cache, must-revalidate")
  $Response.ContentLength64 = $Bytes.Length
  $Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
  $Response.OutputStream.Close()
}

while ($Listener.IsListening) {
  try {
    $Context = $Listener.GetContext()
    $Req = $Context.Request
    $Res = $Context.Response
    $Path = $Req.Url.AbsolutePath

    if ($Path -eq "/api/flights") {
      $arrival = if ($Req.QueryString["arrival"] -eq "true") { "true" } else { "false" }
      $today = (Get-Date).ToString("yyyy-MM-dd")
      $tomorrow = (Get-Date).AddDays(1).ToString("yyyy-MM-dd")
      $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $urlEn = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past?date=$today&lang=en&cargo=false&arrival=$arrival&_=$ts"
      $urlZh = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past?date=$today&lang=zh_HK&cargo=false&arrival=$arrival&_=$ts"
      $urlEnNext = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past?date=$tomorrow&lang=en&cargo=false&arrival=$arrival&_=$ts"
      $urlZhNext = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past?date=$tomorrow&lang=zh_HK&cargo=false&arrival=$arrival&_=$ts"

      try {
        $hdrs = @{ "Cache-Control" = "no-cache"; "Pragma" = "no-cache" }
        $enJson = (Invoke-WebRequest -Uri $urlEn -Headers $hdrs -UseBasicParsing -TimeoutSec 15).Content
        $zhJson = (Invoke-WebRequest -Uri $urlZh -Headers $hdrs -UseBasicParsing -TimeoutSec 15).Content
        $enNextJson = "[]"
        $zhNextJson = "[]"
        try {
          $enNextJson = (Invoke-WebRequest -Uri $urlEnNext -Headers $hdrs -UseBasicParsing -TimeoutSec 10).Content
          $zhNextJson = (Invoke-WebRequest -Uri $urlZhNext -Headers $hdrs -UseBasicParsing -TimeoutSec 10).Content
        } catch {}
        $payload = "{`"date`":`"$today`",`"tomorrow`":`"$tomorrow`",`"arrival`":$arrival,`"en`":$enJson,`"zh`":$zhJson,`"enNext`":$enNextJson,`"zhNext`":$zhNextJson}"
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
        Send-Bytes $Res $bytes "application/json; charset=utf-8" 200
      } catch {
        $err = "{`"error`":`"Failed to fetch HKIA Open Data`"}"
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($err)
        Send-Bytes $Res $bytes "application/json; charset=utf-8" 502
      }
      continue
    }

    if ($Path -eq "/") { $Path = "/index.html" }
    $SafeRel = $Path.TrimStart("/").Replace("/", "\")
    $FilePath = Join-Path $Root $SafeRel

    if ((Test-Path $FilePath) -and -not (Get-Item $FilePath).PSIsContainer) {
      $Ext = [System.IO.Path]::GetExtension($FilePath).ToLower()
      $Mime = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
      $Bytes = [System.IO.File]::ReadAllBytes($FilePath)
      Send-Bytes $Res $Bytes $Mime 200
    } else {
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
      Send-Bytes $Res $Bytes "text/plain; charset=utf-8" 404
    }
  } catch {
    # Keep listener alive on transient socket errors
  }
}
