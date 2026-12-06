param(
    [Parameter(Mandatory)] [ValidateSet('Consultar','Preparar','Instalar')] [string]$Accion,
    [string]$CarpetaDatos,
    [string]$Version
)

$ErrorActionPreference='Stop'
$repositorio='ricardo-ali/maqueta-visor-web'
$actual=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'VERSION')).Trim()
$archivos=@('PlantaMinima.html','Abrir-PlantaMinima.ps1','Abrir-PlantaMinima.vbs','Abrir-PlantaMinima.cmd',
    'Actualizar-PlantaMinima.ps1','configuracion.json','README.md','VERSION','LICENSE','LICENSE-LUCIDE',
    'patrones/arena.jpg','patrones/asfalto.jpg','patrones/bosque.jpg','patrones/desierto-patagonia.jpg',
    'patrones/grava.jpg','patrones/hormigon.jpg','patrones/pasto.jpg','patrones/piedra-partida.jpg',
    'patrones/FUENTES.json','patrones/LICENCIA-CC0.txt')

function Proxima-Version {
    try {
        $release=Invoke-RestMethod -Uri "https://api.github.com/repos/$repositorio/releases/latest" -UserAgent 'PlantaMinima-Web' -Headers @{Accept='application/vnd.github+json'} -TimeoutSec 15
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return $null }
        throw
    }
    if ($release.draft -or $release.prerelease -or $release.tag_name -cnotmatch '^v(\d+\.\d+\.\d+)$') { return $null }
    $versionTag=$Matches[1]
    if ([version]$versionTag -le [version]$actual) { return $null }
    $name="PlantaMinima-Web-$versionTag.zip"
    $asset=@($release.assets | Where-Object { $_.name -ceq $name })
    $url="https://github.com/$repositorio/releases/download/v$versionTag/$name"
    if($asset.Count -ne 1 -or $asset[0].browser_download_url -cne $url -or $asset[0].size -lt 1024 -or $asset[0].size -gt 24MB -or
        $asset[0].digest -cnotmatch '^sha256:([a-f0-9]{64})$'){throw 'La publicación no tiene un paquete verificable de Planta Mínima Web.'}
    return @{version=$versionTag; url=$url; hash=$Matches[1]; size=[long]$asset[0].size}
}

if ($Accion -eq 'Consultar') {
    $release=Proxima-Version
    return @{ current=$actual; version=$release.version }
}
if(Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git')){throw 'Instalá el paquete ZIP en una carpeta aparte para aplicar actualizaciones.'}
if($Version -cnotmatch '^\d+\.\d+\.\d+$' -or [version]$Version -le [version]$actual){throw 'La versión solicitada no es válida.'}
if(!$CarpetaDatos){throw 'Falta la carpeta de usuario.'}
$destino=[IO.Path]::GetFullPath($PSScriptRoot)
$registros=Join-Path $CarpetaDatos 'Web\Actualizaciones'
[IO.Directory]::CreateDirectory($registros)|Out-Null
$id=[Guid]::NewGuid().ToString('N')
$paquete=Join-Path $registros "$Version.zip"
$sello=Join-Path $registros "$Version.sha256"

if($Accion -eq 'Preparar'){
    $release=Proxima-Version
    if($release.version -cne $Version){throw 'GitHub ya ofrece otra versión. Volvé a buscar actualizaciones.'}
    $archivo=Join-Path $registros "$id.download"
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $release.url -UserAgent 'PlantaMinima-Web' -OutFile $archivo -TimeoutSec 60
        if((Get-Item -LiteralPath $archivo).Length -ne $release.size -or (Get-FileHash -LiteralPath $archivo -Algorithm SHA256).Hash -ine $release.hash){
            throw 'El paquete descargado no coincide con la publicación.'
        }
        if([IO.File]::Exists($paquete)){[IO.File]::Replace($archivo,$paquete,[NullString]::Value)}
        else{[IO.File]::Move($archivo,$paquete)}
        [IO.File]::WriteAllText($sello,$release.hash)
        return @{prepared=$Version}
    } finally {if([IO.File]::Exists($archivo)){[IO.File]::Delete($archivo)}}
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$hash=[IO.File]::ReadAllText($sello)
if($hash -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $paquete -Algorithm SHA256).Hash -ine $hash){
    throw 'La descarga preparada no pasa el control de integridad.'
}
$zip=[IO.Compression.ZipFile]::OpenRead($paquete)
$reemplazados=[Collections.Generic.List[object]]::new()
try {
    $entradas=@{}
    $total=[long]0
    foreach($entrada in $zip.Entries){
        $name=$entrada.FullName.Replace('\','/')
        if($name -ceq 'patrones/'){continue}
        $total+=$entrada.Length
        if($name -cnotin $archivos -or $entradas.ContainsKey($name) -or $entrada.Length -lt 1 -or $total -gt 32MB){throw 'El paquete contiene un archivo inesperado.'}
        $entradas[$name]=$entrada
    }
    if($entradas.Count -ne $archivos.Count){throw 'El paquete de actualización está incompleto.'}
    function Texto([string]$nombre) {
        $lector=[IO.StreamReader]::new($entradas[$nombre].Open())
        try { return $lector.ReadToEnd() } finally {$lector.Dispose()}
    }
    if((Texto 'VERSION').Trim() -cne $Version -or (Texto 'PlantaMinima.html') -cnotmatch ('id="startupTitle">[^<]* '+[regex]::Escape($Version)+'<')){
        throw 'La versión interna del paquete no coincide.'
    }
    foreach($nombre in 'Abrir-PlantaMinima.ps1','Actualizar-PlantaMinima.ps1'){
        $tokens=$null; $errores=$null
        [Management.Automation.Language.Parser]::ParseInput((Texto $nombre),[ref]$tokens,[ref]$errores)|Out-Null
        if($errores){throw 'El paquete tiene un lanzador inválido.'}
    }
    foreach($name in $archivos){
        $ruta=Join-Path $destino $name
        $padre=[IO.FileInfo]::new($ruta).Directory
        if(!$padre.Exists -or ($padre.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'No se puede actualizar la carpeta de la aplicación.'}
        $anterior=[IO.FileInfo]::new($ruta)
        if($anterior.Exists -and ($anterior.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Hay un enlace en la instalación.'}
        $temporal="$ruta.$id.tmp"
        try {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entradas[$name],$temporal,$false)
            $backup=if($anterior.Exists){"$ruta.$id.bak"}else{$null}
            if($backup){[IO.File]::Replace($temporal,$ruta,$backup)}
            else{[IO.File]::Move($temporal,$ruta)}
            $reemplazados.Add(@{path=$ruta; backup=$backup})
        } finally {if([IO.File]::Exists($temporal)){[IO.File]::Delete($temporal)}}
    }
    $puerto=Get-Random -Minimum 51000 -Maximum 55000
    $clave=[Guid]::NewGuid().ToString('N')
    $prueba=Start-Job -ArgumentList (Join-Path $destino 'Abrir-PlantaMinima.ps1'),$puerto,$clave,$CarpetaDatos -ScriptBlock {
        param($lanzador,$puerto,$clave,$datos)
        & $lanzador -Port $puerto -SessionKey $clave -UserDataDirectory $datos -ManagedSession -NoBrowser
    }
    try {
        $valido=$false
        $direccion="http://127.0.0.1:$puerto"
        $punto="$direccion/api/session/$([Guid]::NewGuid().ToString('N'))"
        for($i=0;$i -lt 30;$i++){
            if($prueba.State -cin @('Failed','Stopped','Completed')){break}
            try {
                $page=Invoke-WebRequest -UseBasicParsing -Uri $direccion -TimeoutSec 1
                $session=Invoke-WebRequest -UseBasicParsing -Uri $punto -Method Delete -Headers @{'X-PlantaMinima-Session'=$clave} -TimeoutSec 1
                if($session.StatusCode -eq 204 -and $page.Content -cmatch ('id="startupTitle">[^<]* '+[regex]::Escape($Version)+'<')){
                    $valido=$true;break
                }
            } catch {}
            Start-Sleep -Milliseconds 200
        }
        if(!$valido){throw 'El lanzador nuevo no inició correctamente. Se restauró la versión anterior.'}
    } finally {Remove-Job -Job $prueba -Force}
} catch {
    for($i=$reemplazados.Count-1;$i -ge 0;$i--){
        $point=$reemplazados[$i]
        if($point.backup){[IO.File]::Replace($point.backup,$point.path,[NullString]::Value)}
        else{[IO.File]::Delete($point.path)}
    }
    throw
} finally {$zip.Dispose()}

foreach($item in $reemplazados){if($item.backup){[IO.File]::Delete($item.backup)}}
[IO.File]::Delete($paquete)
[IO.File]::Delete($sello)
return @{installed=$Version}
