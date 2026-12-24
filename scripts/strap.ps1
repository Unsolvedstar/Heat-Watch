# This computer pretends to be a heart rate strap, to try Heat Watch with a real phone and no strap.
# Uses only what Windows has built in. One extra characteristic (PRACTICE in src/ble.js) tells the phone
# that it is practice, so nothing it sends can pass for a real person's readings.
# -Seconds N stops by itself after that long, for testing.
param([int]$Seconds = 0)
$ErrorActionPreference = 'Stop'

$standard = '-0000-1000-8000-00805f9b34fb'
$heartId = "0000180d$standard" # the standard heart rate service, as a real strap has it
$beatId = "00002a37$standard"
$placeId = "00002a38$standard"
$practiceId = '48656174-5761-7463-6800-707261637469' # the mark; while overheating it also sends a core temperature

$KINDS = @{ # name, beats per minute, core temperature
  '1' = @('resting', 68, 0); '2' = @('working', 118, 0); '3' = @('overheating', 168, 38.7); '4' = @('the strap has come loose', 0, 0)
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$gatt = 'Windows.Devices.Bluetooth.GenericAttributeProfile'
foreach ($name in 'GattServiceProvider', 'GattServiceProviderResult', 'GattServiceProviderAdvertisingParameters',
  'GattLocalCharacteristicParameters', 'GattLocalCharacteristicResult') {
  $null = Invoke-Expression "[$gatt.$name,Windows.Devices.Bluetooth,ContentType=WindowsRuntime]"
}
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Wait-Result($operation, $kind) {
  $task = $asTask.MakeGenericMethod(("$gatt.$kind" -as [type])).Invoke($null, @($operation))
  if (-not $task.Wait(8000)) { throw 'Bluetooth did not answer. Switch it off and on again, then try once more.' }
  if ($task.Result.Error -ne 'Success') { throw "Bluetooth is off or not available ($($task.Result.Error)). Switch it on in Windows Settings and try again." }
  $task.Result
}
function ConvertTo-Buffer([byte[]]$bytes) { , [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($bytes) }
# With bytes the phone can read that fixed value; without, the value is sent whenever there is a new one.
function Add-Source($uuid, [byte[]]$bytes) {
  $about = New-Object "$gatt.GattLocalCharacteristicParameters"
  $about.ReadProtectionLevel = 'Plain'
  if ($bytes) { $about.CharacteristicProperties = 'Read'; $about.StaticValue = ConvertTo-Buffer $bytes } else { $about.CharacteristicProperties = 'Notify' }
  (Wait-Result ($heart.Service.CreateCharacteristicAsync([Guid]$uuid, $about)) 'GattLocalCharacteristicResult').Characteristic
}

$heart = $null
try {
  $heart = (Wait-Result ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider]::CreateAsync([Guid]$heartId)) 'GattServiceProviderResult').ServiceProvider
  $beat = Add-Source $beatId
  $null = Add-Source $placeId (, 1) # on the chest
  $core = Add-Source $practiceId
  $how = New-Object "$gatt.GattServiceProviderAdvertisingParameters"
  $how.IsConnectable = $how.IsDiscoverable = $true
  $heart.StartAdvertising($how)
  # Windows says "Aborted" for a moment before it says "Started", so only the time decides.
  for ($i = 0; $i -lt 40 -and "$($heart.AdvertisementStatus)" -notlike 'Started*'; $i++) { Start-Sleep -Milliseconds 100 }
  if ("$($heart.AdvertisementStatus)" -notlike 'Started*') { throw "This computer's Bluetooth cannot act as a sensor ($($heart.AdvertisementStatus))." }

  Write-Host @"

  THIS COMPUTER IS NOW A PRACTICE HEART RATE STRAP

  1. In Heat Watch choose Crew, then Pair phone, and scan the code with the phone.
  2. On the phone choose Connect the strap, and pick  $env:COMPUTERNAME

  Then press a key in this window to pretend:

     1  resting     2  working     3  overheating     4  the strap comes loose     Q  stop

  Everything it sends is marked as practice.

"@
  $key = '1'
  $width = 0
  $began = Get-Date
  while (-not $Seconds -or ((Get-Date) - $began).TotalSeconds -lt $Seconds) {
    while (-not [Console]::IsInputRedirected -and [Console]::KeyAvailable) {
      $pressed = [Console]::ReadKey($true).KeyChar.ToString().ToUpper()
      if ($pressed -eq 'Q') { return }
      if ($KINDS.ContainsKey($pressed)) { $key = $pressed }
    }
    $what, $rate, $inside = $KINDS[$key]
    if ($rate) {
      $rate += Get-Random -Minimum -2 -Maximum 3
      $gap = [int](60 * 1024 / $rate) # time between beats, in 1/1024 s
      $packet = 0x16, $rate, ($gap -band 255), ($gap -shr 8) # flags: intervals follow, skin contact known and good
    } else {
      $packet = 0x04, 0 # skin contact known, and there is none
    }
    $listening = $beat.SubscribedClients.Count -gt 0
    if ($listening) { $null = $beat.NotifyValueAsync((ConvertTo-Buffer $packet)) }
    if ($inside -and $core.SubscribedClients.Count) {
      $c = [int]($inside * 100)
      $null = $core.NotifyValueAsync((ConvertTo-Buffer (0x04, ($c -band 255), ($c -shr 8), 4))) # greenTEG's format: core, quality
    }
    $line = "  Now: $what" + $(if ($rate) { ", $rate beats per minute" }) + $(if ($listening) { '. The phone is connected.' } else { '. Waiting for a phone.' })
    Write-Host ("`r" + $line.PadRight($width)) -NoNewline
    $width = $line.Length
    Start-Sleep -Milliseconds 1000
  }
} catch {
  Write-Host "`n  $($_.Exception.GetBaseException().Message)`n" -ForegroundColor Yellow
  exit 1
} finally {
  if ($heart -and "$($heart.AdvertisementStatus)" -like 'Started*') { $heart.StopAdvertising() }
  Write-Host ''
}
