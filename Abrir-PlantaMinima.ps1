param(
    [ValidateRange(1024, 65535)] [int]$Port = 53761,
    [switch]$NoBrowser,
    [switch]$ManagedSession,
    [ValidatePattern('^[0-9a-f]{32}$')] [string]$SessionKey = [Guid]::NewGuid().ToString('N'),
    [string]$UserDataDirectory = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PlantaMinima')
)

$ErrorActionPreference = 'Stop'
$page = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'PlantaMinima.html'))
$config = Join-Path $PSScriptRoot 'configuracion.local.json'
if (![IO.File]::Exists($config)) { $config = Join-Path $PSScriptRoot 'configuracion.json' }
$settings = [IO.File]::ReadAllText($config, [Text.Encoding]::UTF8) | ConvertFrom-Json
$layoutPath = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MaquetaVisor\attributes.txt'
try {
    $layoutFile = [IO.FileInfo]::new($layoutPath)
    if ($layoutFile.Exists -and $layoutFile.Length -le 512KB) {
        $settings | Add-Member NoteProperty nativeAttributeLayout ([IO.File]::ReadAllText($layoutPath, [Text.Encoding]::UTF8)) -Force
    }
} catch { }
$settings | Add-Member NoteProperty managedSession $ManagedSession.IsPresent -Force
$settings = $settings | ConvertTo-Json -Depth 8 -Compress
$settings = $settings.Replace('<', '\u003c')
$marker = 'const defaultWebPreferences = '
$start = $page.IndexOf($marker, [StringComparison]::Ordinal)
$end = if ($start -ge 0) { $page.IndexOf("`n", $start) } else { -1 }
if ($end -lt 0) { throw 'Regenerate PlantaMinima.html with build.ps1.' }
$html = [Text.Encoding]::UTF8.GetBytes($page.Substring(0, $start) + $marker + $settings + ';' + $page.Substring($end))
$models = [Collections.Concurrent.ConcurrentDictionary[string,string]]::new([StringComparer]::Ordinal)
$viewSessions = $null
if ($ManagedSession) { $viewSessions = [Collections.Concurrent.ConcurrentDictionary[string,bool]]::new([StringComparer]::Ordinal) }
$cacheRoot = Join-Path $UserDataDirectory 'Cache\models\web-v1'
$cache = @{ Root = $cacheRoot; Preferences = (Join-Path $UserDataDirectory 'Web'); Gate = [object]::new(); Ready = $false; Size = [long]0; Reserved = [long]0;
    Limit = [long](1536MB); Readers = @{}; Items = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase) }
$cache.Updater=Join-Path $PSScriptRoot 'Actualizar-PlantaMinima.ps1'
$cache.UpdateGate=[object]::new()
$cache.UpdateVersion=$null
$cache.UserData=$UserDataDirectory
$nativeCodec=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MaquetaVisor\codecs\ffmpeg\ffmpeg.exe'
$cache.Ffmpeg=if([IO.File]::Exists($nativeCodec)){$nativeCodec}else{(Get-Command ffmpeg.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source}
$cache.Encoders=[Collections.Concurrent.ConcurrentDictionary[string,object]]::new()
$cache.EncoderGate=[object]::new()

$handler = {
    param($context, $address, $sessionKey, $html, $models, $cache, $viewSessions)
    $ErrorActionPreference = 'Stop'
    $request = $context.Request
    $response = $context.Response
    $response.Headers['Cache-Control'] = 'no-store'
    $response.Headers['Referrer-Policy'] = 'no-referrer'
    $response.Headers['X-Content-Type-Options'] = 'nosniff'
    $response.Headers['X-Frame-Options'] = 'DENY'
    $response.Headers['Cross-Origin-Resource-Policy'] = 'same-origin'
    $sendingFile = $false
    $readingModel = $null

    function Reply-Bytes([int]$Status, [string]$ContentType, [byte[]]$Bytes) {
        $response.StatusCode = $Status
        $response.ContentType = $ContentType
        $response.ContentLength64 = $Bytes.LongLength
        $response.OutputStream.Write($Bytes, 0, $Bytes.Length)
    }

    function Reply-Json([int]$Status, [hashtable]$Value) {
        Reply-Bytes $Status 'application/json; charset=utf-8' ([Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Compress)))
    }

    function Write-ModelResource([IO.FileInfo]$sourceInfo,[string]$id,[string]$relativePath,[int]$partIndex=-1,[byte[]]$header,[byte[]]$buffer) {
        $filename = $sourceInfo.FullName
        $length = $sourceInfo.Length
        $ticks = $sourceInfo.LastWriteTimeUtc.Ticks
        $bundle = $partIndex -ge 0
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $file = $null
        $cachePath = $null
        $cached = $false
        $refresh = $request.Headers['X-PlantaMinima-Cache'] -ceq 'refresh'
        if ($relativePath.EndsWith('.bytes') -and $sourceInfo.Length -gt 0 -and $sourceInfo.Length -le 256MB) {
            try {
                $cachePath = Get-CachePath $id $relativePath $sourceInfo
                if ($cachePath) {
                    $entry = [IO.FileInfo]::new($cachePath)
                    if ($entry.Exists -and $entry.Length -ne $sourceInfo.Length) { $refresh = $true }
                    if (!$refresh -and $entry.Exists -and $entry.Length -eq $sourceInfo.Length -and !($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                        $file = [IO.FileStream]::new($cachePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share, 262144, [IO.FileOptions]::SequentialScan)
                        $cached = $true
                        [Threading.Monitor]::Enter($cache.Gate)
                        try { if ($cache.Items.ContainsKey($cachePath)) { $cache.Items[$cachePath].Used = [datetime]::UtcNow } }
                        finally { [Threading.Monitor]::Exit($cache.Gate) }
                    }
                }
            } catch { $cachePath = $null }
        }
        if (!$file) {
            try { $file = [IO.FileStream]::new($filename, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share, 262144, [IO.FileOptions]::SequentialScan) }
            catch [IO.IOException] { if($bundle){return 0};throw }
        }
        if($bundle -and $file.Length -ne $length){$file.Dispose();return 0}
        $sink = $null
        $temporary = $null
        $reserved = [long]0
        $complete = $false
        try {
            if (!$cached -and $cachePath -and $file.Length -eq $sourceInfo.Length) {
                try {
                    if (Reserve-Cache $sourceInfo.Length) {
                        $reserved = $sourceInfo.Length
                        $temporary = $cachePath + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
                        $sink = [IO.FileStream]::new($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 262144)
                    }
                } catch { $sink = $null }
            }
            if($bundle){
                [Array]::Copy([BitConverter]::GetBytes($partIndex),0,$header,0,4)
                [Array]::Copy([BitConverter]::GetBytes([int]$length),0,$header,4,4)
                [Array]::Copy([BitConverter]::GetBytes($ticks),0,$header,8,8)
                $response.OutputStream.Write($header,0,16)
            }else{
                $response.Headers['X-PlantaMinima-Cache'] = if ($cached) { 'HIT' } else { 'MISS' }
                if ($relativePath.EndsWith('.bytes')) { $response.Headers['X-PlantaMinima-Index']="$length-$ticks" }
                $response.ContentType = 'application/octet-stream'
                $response.ContentLength64 = $file.Length
            }
            Set-Variable -Name sendingFile -Value $true -Scope 1
            if (!$sink -and !$bundle) { $file.CopyTo($response.OutputStream, 262144) }
            else {
                if(!$buffer){$buffer=[byte[]]::new(262144)}
                $remaining = $length
                while ($remaining -gt 0) {
                    $read = $file.Read($buffer, 0, [int][Math]::Min($buffer.Length, $remaining))
                    if (!$read) { throw 'La maqueta cambió durante la lectura.' }
                    $response.OutputStream.Write($buffer, 0, $read)
                    if ($sink) {
                        try { $sink.Write($buffer, 0, $read) }
                        catch { try { $sink.Dispose() } catch { }; $sink = $null }
                    }
                    $remaining -= $read
                }
                if ($sink) {
                    try {
                        $sink.Dispose()
                        $sink = $null
                        $after = [IO.FileInfo]::new($filename)
                        $complete = $after.Exists -and $after.Length -eq $sourceInfo.Length -and $after.LastWriteTimeUtc -eq $sourceInfo.LastWriteTimeUtc
                    } catch { $complete = $false }
                }
            }
        } finally {
            $file.Dispose()
            if ($sink) { try { $sink.Dispose() } catch { } }
            if ($reserved) { Finish-Cache $cachePath $temporary $reserved $complete $refresh }
        }
        return $length
    }

    function Close-HevcJob([string]$Id,$Video) {
        if($Video){
            try{if(!$Video.Process.HasExited){$Video.Process.Kill();[void]$Video.Process.WaitForExit(3000)}}catch{}
            try{$Video.Process.Dispose()}catch{}
            try{[IO.File]::Delete($Video.Path)}catch{}
        }
        $discard=$null
        [void]$cache.Encoders.TryRemove($Id,[ref]$discard)
    }

    function Open-CacheDirectory([string]$Path) {
        for ($dir = [IO.DirectoryInfo]::new($Path); $dir; $dir = $dir.Parent) {
            if ($dir.Exists -and ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
        }
        [IO.Directory]::CreateDirectory($Path) | Out-Null
        return $true
    }

    function Maintain-ModelCache([string]$Folder, [string]$Model, [bool]$Schedule) {
        $summary=@{ bytes=[long]0; files=0; removed=[long]0; busy=$false; scheduled=$false; completed=$false }
        $marker=[IO.FileInfo]::new((Join-Path $Folder 'purge.pending'))
        [Threading.Monitor]::Enter($cache.Gate)
        try {
            if($Schedule -and !$marker.Exists){
                try {
                    [IO.File]::Open($marker.FullName,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None).Dispose()
                } catch [IO.IOException] {
                    if(![IO.File]::Exists($marker.FullName)){throw}
                }
                $marker.Refresh()
            }
            $summary.scheduled=$marker.Exists -and !($marker.Attributes -band [IO.FileAttributes]::ReparsePoint)
            if($Schedule -and !$summary.scheduled){throw 'No se puede programar el borrado de esta caché.'}
            $summary.busy=$cache.Readers.ContainsKey($Model)
            $remove=$summary.scheduled -and !$summary.busy
            foreach($entry in [IO.DirectoryInfo]::new($Folder).EnumerateFiles()){
                if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){continue}
                if($entry.Name -cnotmatch '^(?:[A-Za-z0-9_.-]+-\d+-\d+\.pmraw|(?:opening-summary|attribute-(?:index-[0-7]|membership-[0-3]|(?:text|exact)-[0-3]-[0-3]))\.json)$'){continue}
                $length=$entry.Length
                if($remove){
                    try {
                        $entry.Delete()
                        if($cache.Items.ContainsKey($entry.FullName)){
                            $cache.Size-=$cache.Items[$entry.FullName].Size
                            $cache.Items.Remove($entry.FullName) | Out-Null
                        }
                        $summary.removed+=$length
                        continue
                    } catch [IO.IOException] { $summary.busy=$true }
                      catch [UnauthorizedAccessException] { $summary.busy=$true }
                }
                $summary.bytes+=$length
                $summary.files++
            }
            if($remove -and !$summary.busy){
                try {
                    $marker.Delete()
                    $summary.scheduled=$false
                    $summary.completed=$true
                } catch [IO.IOException] { $summary.busy=$true }
                  catch [UnauthorizedAccessException] { $summary.busy=$true }
            }
        } finally { [Threading.Monitor]::Exit($cache.Gate) }
        return $summary
    }

    function Get-CachePath([string]$Model, [string]$Relative, [IO.FileInfo]$Source) {
        $folder = Join-Path $cache.Root $Model
        if (!(Open-CacheDirectory $folder)) { return $null }
        $name = $Relative.Replace('/', '_')
        return Join-Path $folder "$name-$($Source.Length)-$($Source.LastWriteTimeUtc.Ticks).pmraw"
    }

    function Reserve-Cache([long]$Size) {
        [Threading.Monitor]::Enter($cache.Gate)
        try {
            if (!$cache.Ready) {
                foreach ($folder in [IO.DirectoryInfo]::new($cache.Root).EnumerateDirectories()) {
                    if ($folder.Name -cnotmatch '^[a-f0-9]{64}$' -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
                    foreach ($entry in $folder.EnumerateFiles('*.pmraw')) {
                        if ($entry.Name -cnotmatch '^(?:catalog-(?:preview-|gzip-)?v1|octree|(?:lod[0-9]+nodes|proceduralnodes)_[0-9]+|attributeLookupGroups_(?:AttributeLookupMapping|[0-9]+)|attributeStringStore_attributeStringStore)\.bytes-[0-9]+-[0-9]+\.pmraw$' -or
                            ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
                        if (!$cache.Items.ContainsKey($entry.FullName)) {
                            $cache.Items[$entry.FullName] = @{ Size = $entry.Length; Used = $entry.LastWriteTimeUtc }
                            $cache.Size += $entry.Length
                        }
                    }
                    foreach ($pendingFile in $folder.EnumerateFiles('*.tmp')) {
                        if ($pendingFile.Name -cmatch '\.pmraw\.[a-f0-9]{32}\.tmp$' -and
                            $pendingFile.LastWriteTimeUtc -lt [datetime]::UtcNow.AddDays(-1) -and
                            !($pendingFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                            try { $pendingFile.Delete() } catch { }
                        }
                    }
                }
                $cache.Ready = $true
            }
            if ($cache.Size + $cache.Reserved + $Size -gt $cache.Limit) {
                foreach ($item in @($cache.Items.GetEnumerator() | Sort-Object { $_.Value.Used })) {
                    if ($cache.Size + $cache.Reserved + $Size -le $cache.Limit) { break }
                    try {
                        $candidate = [IO.FileInfo]::new($item.Key)
                        if (($candidate.Parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                            ($candidate.Exists -and ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint))) { continue }
                        [IO.File]::Delete($item.Key)
                        $cache.Size -= $item.Value.Size
                        $cache.Items.Remove($item.Key) | Out-Null
                    } catch { continue }
                }
            }
            if ($cache.Size + $cache.Reserved + $Size -gt $cache.Limit) { return $false }
            $cache.Reserved += $Size
            return $true
        } finally { [Threading.Monitor]::Exit($cache.Gate) }
    }

    function Finish-Cache([string]$Path, [string]$Temporary, [long]$Reserved, [bool]$Complete, [bool]$Replace) {
        try {
            [Threading.Monitor]::Enter($cache.Gate)
            try {
                if ($Complete) {
                    if (![IO.File]::Exists($Path)) { [IO.File]::Move($Temporary, $Path) }
                    elseif ($Replace -and !([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint)) {
                        [IO.File]::Replace($Temporary, $Path, [NullString]::Value)
                    }
                }
                if ($Complete -and [IO.File]::Exists($Path)) {
                    $size=[IO.FileInfo]::new($Path).Length
                    if($cache.Items.ContainsKey($Path)){$cache.Size-=$cache.Items[$Path].Size}
                    $cache.Items[$Path] = @{ Size = $size; Used = [datetime]::UtcNow }
                    $cache.Size += $size
                }
            } finally {
                $cache.Reserved -= $Reserved
                [Threading.Monitor]::Exit($cache.Gate)
            }
        } catch { }
        finally { if ($Temporary) { try { [IO.File]::Delete($Temporary) } catch { } } }
    }

    function State-File([string]$Folder, [string]$Name, [long]$Limit, [string]$Digest) {
        if (!(Open-CacheDirectory $Folder)) { Reply-Json 403 @{ error='Ruta local no válida.' }; return }
        $destination = Join-Path $Folder $Name
        $old = [IO.FileInfo]::new($destination)
        if ($old.Exists -and ($old.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Reply-Json 403 @{ error='Ruta local no válida.' }; return }
        if ($request.HttpMethod -ceq 'GET') {
            if (!$old.Exists -or $old.Length -gt $Limit) { Reply-Json 404 @{ error='Preferencias ausentes.' }; return }
            $type=if($Digest){'application/octet-stream'}else{'application/json; charset=utf-8'}
            Reply-Bytes 200 $type ([IO.File]::ReadAllBytes($destination))
            return
        }
        $acceptedType=if($Digest){'^application/octet-stream$'}else{'^application/json(?:;|$)'}
        if ($request.HttpMethod -cne 'PUT' -or $request.ContentLength64 -lt 2 -or
            $request.ContentLength64 -gt $Limit -or $request.ContentType -notmatch $acceptedType) {
            Reply-Json 400 @{ error='Formato o tamaño de datos locales no válido.' }; return
        }
        $temporary = Join-Path $Folder ([Guid]::NewGuid().ToString('N')+'.tmp')
        try {
            $file = [IO.File]::Open($temporary,[IO.FileMode]::CreateNew)
            try { $request.InputStream.CopyTo($file); if ($file.Length -ne $request.ContentLength64) { throw 'Datos incompletos.' } }
            finally { $file.Dispose() }
            if($Digest -and (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ine $Digest){
                Reply-Json 400 @{error='La vista original no coincide con su identificador.'};return
            }
            [Threading.Monitor]::Enter($cache.Gate)
            try {
                if ([IO.File]::Exists($destination)) { [IO.File]::Replace($temporary,$destination,[NullString]::Value) }
                else { [IO.File]::Move($temporary,$destination) }
            } finally { [Threading.Monitor]::Exit($cache.Gate) }
            Reply-Json 200 @{ saved=$true }
        } finally { [IO.File]::Delete($temporary) }
    }

    try {
        if ($request.UserHostName -cne ([uri]$address).Authority -or ![Net.IPAddress]::IsLoopback($request.RemoteEndPoint.Address)) {
            Reply-Json 403 @{ error = 'Solo se permite el acceso desde este equipo.' }
            return
        }
        $path = $request.Url.AbsolutePath
        if ($path -ceq '/' -and $request.HttpMethod -ceq 'GET') {
            Reply-Bytes 200 'text/html; charset=utf-8' $html
            return
        }
        if ($request.Headers['X-PlantaMinima-Session'] -cne $sessionKey -or
            ($request.Headers['Sec-Fetch-Site'] -and $request.Headers['Sec-Fetch-Site'] -cne 'same-origin') -or
            ($request.Headers['Origin'] -and $request.Headers['Origin'] -cne $address)) {
            Reply-Json 403 @{ error = 'La sesión de lectura no está autorizada.' }
            return
        }
        if($path -ceq '/api/hevc'){
            if($request.HttpMethod -ceq 'GET'){
                Reply-Json 200 @{available=[bool]$cache.Ffmpeg}
                return
            }
            if($request.HttpMethod -cne 'POST' -or !$cache.Ffmpeg -or $request.ContentLength64 -lt 1 -or $request.ContentLength64 -gt 4096 -or
                $request.ContentType -notmatch '^application/json(?:;|$)'){
                Reply-Json 400 @{error='El codificador HEVC lento no está disponible o la solicitud no es válida.'};return
            }
            $inputReader=[IO.StreamReader]::new($request.InputStream)
            try{$videoSpec=$inputReader.ReadToEnd() | ConvertFrom-Json}finally{$inputReader.Dispose()}
            foreach($field in 'width','height','fps','frames'){
                if($videoSpec.$field -isnot [int] -and $videoSpec.$field -isnot [long]){
                    Reply-Json 400 @{error='Parámetros de video no válidos.'};return
                }
            }
            $width=$videoSpec.width;$height=$videoSpec.height;$fps=$videoSpec.fps;$frames=$videoSpec.frames
            if($width -lt 32 -or $width -gt 1920 -or $width%2 -or $height -lt 32 -or $height -gt 1080 -or $height%2 -or
                $fps -lt 10 -or $fps -gt 60 -or $frames -lt 2 -or $frames -gt 216000){
                Reply-Json 400 @{error='Resolución, duración o tasa fuera del rango admitido.'};return
            }
            [Threading.Monitor]::Enter($cache.EncoderGate)
            try{
                if($cache.Encoders.Count){Reply-Json 409 @{error='Ya se está generando un video HEVC lento.'};return}
                $id=[Guid]::NewGuid().ToString('N')
                $file=Join-Path ([IO.Path]::GetTempPath()) "PlantaMinima-Web-HEVC-$id.mp4"
                $codecArgs='-hide_banner -loglevel error -nostats -nostdin -f rawvideo -pixel_format rgba -video_size {0}x{1} -framerate {2} -i pipe:0 -an -c:v libx265 -crf 18 -preset slow -pix_fmt yuv420p -tag:v hvc1 -movflags +faststart -x265-params log-level=error -n "{3}"' -f $width,$height,$fps,$file
                $start=[Diagnostics.ProcessStartInfo]::new($cache.Ffmpeg,$codecArgs)
                $start.UseShellExecute=$false;$start.CreateNoWindow=$true
                $start.RedirectStandardInput=$true;$start.RedirectStandardError=$true
                $process=[Diagnostics.Process]::Start($start)
                $video=@{Process=$process;Path=$file;Gate=[object]::new();FrameBytes=[long]$width*$height*4;Remaining=[long]$width*$height*4*$frames;
                    Messages=$process.StandardError.ReadToEndAsync()}
                [void]$cache.Encoders.TryAdd($id,$video)
                try{Reply-Json 200 @{id=$id}}catch{Close-HevcJob $id $video;throw}
            } finally { [Threading.Monitor]::Exit($cache.EncoderGate) }
            return
        }
        if($path -cmatch '^/api/hevc/([a-f0-9]{32})$'){
            $id=$Matches[1];$video=$null
            if(!$cache.Encoders.TryGetValue($id,[ref]$video)){Reply-Json 404 @{error='Exportación HEVC cerrada.'};return}
            if($request.HttpMethod -ceq 'DELETE'){Close-HevcJob $id $video;$response.StatusCode=204;return}
            [Threading.Monitor]::Enter($video.Gate)
            try{
                if($request.HttpMethod -ceq 'PUT'){
                    $length=$request.ContentLength64
                    if($request.ContentType -cne 'application/octet-stream' -or $length -le 0 -or $length -gt 32MB -or
                        $length -gt $video.Remaining -or $length%$video.FrameBytes){
                        Reply-Json 400 @{error='Tamaño de fotogramas incorrecto.'};return
                    }
                    $request.InputStream.CopyTo($video.Process.StandardInput.BaseStream,262144)
                    $video.Remaining-=$length
                    Reply-Json 200 @{accepted=$length}
                }elseif($request.HttpMethod -ceq 'POST'){
                    if($video.Remaining -ne 0){Reply-Json 409 @{error='Faltan fotogramas para cerrar el video.'};return}
                    $video.Process.StandardInput.BaseStream.Close()
                    if(!$video.Process.WaitForExit(180000)){throw 'El codificador HEVC superó el tiempo de cierre.'}
                    if($video.Process.ExitCode -ne 0){
                        $message=$video.Messages.GetAwaiter().GetResult().Trim()
                        if($message.Length -gt 500){$message=$message.Substring(0,500)}
                        throw "FFmpeg no pudo generar HEVC. $message"
                    }
                    $output=[IO.File]::OpenRead($video.Path)
                    try{
                        $response.ContentType='video/mp4';$response.ContentLength64=$output.Length;$sendingFile=$true
                        $output.CopyTo($response.OutputStream,262144)
                    }finally{$output.Dispose()}
                    Close-HevcJob $id $video
                }else{Reply-Json 405 @{error='Operación de video no válida.'}}
            }catch{Close-HevcJob $id $video;throw}
            finally{[Threading.Monitor]::Exit($video.Gate)}
            return
        }
        if ($null -ne $viewSessions -and $path -cmatch '^/api/session/([a-f0-9]{32})$') {
            $tab = $Matches[1]
            if ($request.HttpMethod -ceq 'PUT') {
                # A late start request must not reopen a page that already closed.
                $viewSessions.TryAdd($tab, $true) | Out-Null
            } elseif ($request.HttpMethod -ceq 'DELETE') {
                $viewSessions[$tab] = $false
            } else {
                $response.StatusCode = 405
                return
            }
            $response.StatusCode = 204
            return
        }
        if ($path -ceq '/api/preferences') {
            State-File $cache.Preferences 'configuracion.json' 2MB
            return
        }
        if($path -ceq '/api/update' -and $request.HttpMethod -cin @('GET','POST')){
            if(![IO.File]::Exists($cache.Updater)){Reply-Json 503 @{error='Falta el actualizador del paquete.'};return}
            if(![Threading.Monitor]::TryEnter($cache.UpdateGate)){Reply-Json 409 @{error='Ya hay una comprobación en curso.'};return}
            try {
                if($request.HttpMethod -ceq 'GET'){
                    Reply-Json 200 (& $cache.Updater -Accion Consultar)
                }else{
                    if($request.ContentLength64 -lt 5 -or $request.ContentLength64 -gt 30){Reply-Json 400 @{error='Versión no válida.'};return}
                    $reader=[IO.StreamReader]::new($request.InputStream,[Text.Encoding]::UTF8)
                    try {$version=$reader.ReadToEnd()}finally{$reader.Dispose()}
                    $update=& $cache.Updater -Accion Preparar -Version $version -CarpetaDatos $cache.UserData
                    $cache.UpdateVersion=$update.prepared
                    Reply-Json 200 $update
                }
            } catch {Reply-Json 503 @{error=$_.Exception.Message}}
            finally {[Threading.Monitor]::Exit($cache.UpdateGate)}
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/attribute-bundle$') {
            $modelId=$Matches[1]; [string]$modelData=''
            if (!$models.TryGetValue($modelId,[ref]$modelData)) { Reply-Json 404 @{ error='Maqueta no abierta.' }; return }
            if($request.HttpMethod -cne 'POST' -or $request.ContentLength64 -lt 3 -or $request.ContentLength64 -gt 512 -or
                $request.ContentType -notmatch '^application/json(?:;|$)'){Reply-Json 400 @{error='Solicitud de grupos no valida.'};return}
            $inputReader=[IO.StreamReader]::new($request.InputStream,[Text.Encoding]::UTF8,$false)
            try { $ids=ConvertFrom-Json -InputObject ($inputReader.ReadToEnd()) }
            finally { $inputReader.Dispose() }
            if($ids -isnot [array] -or $ids.Count -lt 2 -or $ids.Count -gt 24 -or @($ids|Where-Object {$_ -isnot [int] -or $_ -lt 0 -or $_ -gt 99999}).Count -or
                @($ids|Select-Object -Unique).Count -ne $ids.Count){Reply-Json 400 @{error='Identificadores de grupos no validos.'};return}
            [Threading.Monitor]::Enter($cache.Gate)
            try { $cache.Readers[$modelId]=1+[int]$cache.Readers[$modelId];$readingModel=$modelId }
            finally { [Threading.Monitor]::Exit($cache.Gate) }
            $response.ContentType='application/octet-stream'
            $response.SendChunked=$true
            $sendingFile=$true
            $buffer=[byte[]]::new(65536);$header=[byte[]]::new(8)
            $groups=Join-Path $modelData 'attributeLookupGroups'
            $disk=Join-Path $cache.Root $modelId
            $rawCache=Open-CacheDirectory $disk
            $share=[IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
            $total=0
            foreach($id in $ids){
                $item=[IO.FileInfo]::new((Join-Path $groups "$id.bytes"))
                if(!$item.Exists -or $item.Length -lt 1 -or $item.Length -gt 4MB){continue}
                $length=[int]$item.Length
                if($total+$length -gt 16MB){continue}
                $blob=$null
                if($rawCache){
                    $cached=[IO.FileInfo]::new((Join-Path $disk "attributeLookupGroups_$id.bytes-$length-$($item.LastWriteTimeUtc.Ticks).pmraw"))
                    if($cached.Exists -and $cached.Length -eq $length -and !($cached.Attributes -band [IO.FileAttributes]::ReparsePoint)){
                        try{$blob=[IO.FileStream]::new($cached.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,$share,65536,[IO.FileOptions]::SequentialScan)}catch [IO.IOException]{}
                    }
                }
                if(!$blob){
                    try{$blob=[IO.FileStream]::new($item.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,$share,65536,[IO.FileOptions]::SequentialScan)}catch [IO.IOException]{continue}
                }
                try{
                    if($blob.Length -ne $length){continue}
                    $total+=$length
                    [Array]::Copy([BitConverter]::GetBytes([int]$id),0,$header,0,4)
                    [Array]::Copy([BitConverter]::GetBytes($length),0,$header,4,4)
                    $response.OutputStream.Write($header,0,8)
                    $left=$length
                    while($left -gt 0){
                        $n=$blob.Read($buffer,0,[Math]::Min($left,$buffer.Length))
                        if(!$n){throw 'Un grupo cambio durante la lectura.'}
                        $response.OutputStream.Write($buffer,0,$n)
                        $left-=$n
                    }
                }finally{$blob.Dispose()}
            }
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/cache$') {
            $modelId = $Matches[1]
            if (!$models.ContainsKey($modelId)) { Reply-Json 404 @{ error='Maqueta no abierta.' }; return }
            if ($request.HttpMethod -cnotin @('GET','DELETE')) { Reply-Json 405 @{ error='Operacion no valida.' }; return }
            $folder=Join-Path $cache.Root $modelId
            if (!(Open-CacheDirectory $folder)) { Reply-Json 403 @{ error='Ruta local no valida.' }; return }
            Reply-Json 200 (Maintain-ModelCache $folder $modelId ($request.HttpMethod -ceq 'DELETE'))
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/(attribute-stamps|attribute-index-[0-7]|attribute-membership-[0-3]|attribute-(?:text|exact)-[0-3]-[0-3])$') {
            $attributeModel=$Matches[1]; $resource=$Matches[2]; [string]$attributeRoot=''
            if (!$models.TryGetValue($attributeModel,[ref]$attributeRoot)) { Reply-Json 404 @{ error='Maqueta no abierta.' }; return }
            if ($resource -ne 'attribute-stamps') {
                State-File (Join-Path $cache.Root $attributeModel) "$resource.json" 8MB
                return
            }
            if ($request.HttpMethod -cne 'GET') { Reply-Json 405 @{ error='La consulta requiere GET.' }; return }
            $groupsPath=Join-Path $attributeRoot 'attributeLookupGroups'
            $mapping=[IO.FileInfo]::new((Join-Path $groupsPath 'AttributeLookupMapping.bytes'))
            $dictionary=[IO.FileInfo]::new((Join-Path $attributeRoot 'attributeStringStore\attributeStringStore.bytes'))
            if (!$mapping.Exists -or !$dictionary.Exists) { Reply-Json 404 @{ error='La maqueta no tiene índice de atributos.' }; return }
            $stamps=@{}
            foreach ($item in [IO.DirectoryInfo]::new($groupsPath).EnumerateFiles('*.bytes')) {
                if ($item.Name -cmatch '^(\d{1,5})\.bytes$') { $stamps[$Matches[1]]="$($item.Length)-$($item.LastWriteTimeUtc.Ticks)" }
            }
            Reply-Json 200 @{ schema="$($mapping.Length)-$($mapping.LastWriteTimeUtc.Ticks)-$($dictionary.Length)-$($dictionary.LastWriteTimeUtc.Ticks)"; groups=$stamps }
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/geometry-bundle$') {
            $modelId=$Matches[1];[string]$geometryRoot=''
            if(!$models.TryGetValue($modelId,[ref]$geometryRoot)){Reply-Json 404 @{error='Maqueta no abierta.'};return}
            if($request.HttpMethod -cne 'POST' -or $request.ContentLength64 -lt 3 -or $request.ContentLength64 -gt 256){
                Reply-Json 400 @{error='Lote de geometría no válido.'};return
            }
            $inputReader=[IO.StreamReader]::new($request.InputStream,[Text.Encoding]::UTF8)
            try {$paths=$inputReader.ReadToEnd().Split([char]10)} finally {$inputReader.Dispose()}
            if($paths.Count -lt 2 -or $paths.Count -gt 4 -or @($paths|Select-Object -Unique).Count -ne $paths.Count -or
                @($paths|Where-Object {$_ -cnotmatch '\A(?:lod(?:[0-9]|[12][0-9]|3[01])nodes|proceduralnodes)/[0-9]{1,10}\.bytes\z'}).Count){
                Reply-Json 400 @{error='Rutas de geometría no válidas.'};return
            }
            [Threading.Monitor]::Enter($cache.Gate)
            try {$cache.Readers[$modelId]=1+[int]$cache.Readers[$modelId];$readingModel=$modelId}
            finally {[Threading.Monitor]::Exit($cache.Gate)}
            $response.ContentType='application/octet-stream'
            $response.SendChunked=$true
            $sendingFile=$true
            $header=[byte[]]::new(16);$buffer=[byte[]]::new(262144)
            $total=0
            for($partIndex=0;$partIndex -lt $paths.Count;$partIndex++){
                $nodePath=$paths[$partIndex]
                $item=[IO.FileInfo]::new((Join-Path $geometryRoot $nodePath.Replace('/','\')))
                if(!$item.Exists -or $item.Length -lt 1 -or $item.Length -gt 2MB -or $total+$item.Length -gt 6MB){continue}
                $total+=Write-ModelResource $item $modelId $nodePath $partIndex $header $buffer
            }
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/geometry-stamps$') {
            [string]$geometryRoot=''
            if (!$models.TryGetValue($Matches[1],[ref]$geometryRoot)) { Reply-Json 404 @{ error='Maqueta no abierta.' }; return }
            if ($request.HttpMethod -cne 'POST' -or $request.ContentLength64 -lt 1 -or $request.ContentLength64 -gt 8192) {
                Reply-Json 400 @{ error='Consulta de sellos no válida.' }; return
            }
            $inputReader=[IO.StreamReader]::new($request.InputStream,[Text.Encoding]::UTF8)
            try { $paths=$inputReader.ReadToEnd().Split([char]10) } finally { $inputReader.Dispose() }
            if ($paths.Count -gt 128) { Reply-Json 400 @{ error='Demasiados nodos.' }; return }
            $stamps=@{}
            foreach ($nodePath in $paths) {
                if ($nodePath -cnotmatch '\A(?:lod(?:[0-9]|[12][0-9]|3[01])nodes|proceduralnodes)/[0-9]{1,10}\.bytes\z') {
                    Reply-Json 400 @{ error='Ruta de nodo no válida.' }; return
                }
                $nodeInfo=[IO.FileInfo]::new((Join-Path $geometryRoot $nodePath.Replace('/','\')))
                $stamps[$nodePath]=if($nodeInfo.Exists){"$($nodeInfo.Length)-$($nodeInfo.LastWriteTimeUtc.Ticks)"}else{''}
            }
            Reply-Json 200 @{ stamps=$stamps }
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/(index-stamp|catalog-(?:preview-|gzip-|shared-(?:preview-)?)?v1)$') {
            $modelId=$Matches[1]; $resource=$Matches[2]; [string]$modelRoot=''
            if (!$models.TryGetValue($modelId,[ref]$modelRoot)) { Reply-Json 404 @{ error='Maqueta no abierta.' }; return }
            $octree = Join-Path $modelRoot 'octree.bytes'
            $info = [IO.FileInfo]::new($octree)
            if (!$info.Exists -or $info.Length -le 0) { Reply-Json 503 @{ error='El índice está cambiando.' }; return }
            $stamp = "$($info.Length)-$($info.LastWriteTimeUtc.Ticks)"
            $sharedPath = Join-Path $modelRoot 'PlantaMinima-catalogo-v1.pmindex'
            if ($resource -ceq 'index-stamp' -and $request.HttpMethod -ceq 'GET') {
                Reply-Json 200 @{ stamp=$stamp; bytes=$info.Length; sharedCatalog=[IO.File]::Exists($sharedPath) }
                return
            }
            if ($resource -ceq 'index-stamp' -or $request.HttpMethod -cnotin @('GET','PUT')) {
                Reply-Json 405 @{ error='Operación no válida.' }; return
            }
            if ($request.Headers['X-PlantaMinima-Index'] -cne $stamp) { Reply-Json 409 @{ error='El índice cambió.' }; return }
            if($resource -cin @('catalog-shared-v1','catalog-shared-preview-v1')){
                $previewOnly=$resource -ceq 'catalog-shared-preview-v1'
                $signature=[Text.Encoding]::ASCII.GetBytes(("PMINDEX2 $stamp").PadRight(64))
                if($request.HttpMethod -ceq 'GET'){
                    $shared=[IO.FileInfo]::new($sharedPath)
                    if(!$shared.Exists -or $shared.Length -lt 84 -or $shared.Length -gt (544MB+68) -or
                        ($shared.Attributes -band [IO.FileAttributes]::ReparsePoint)){Reply-Json 404 @{error='Índice compartido no disponible.'};return}
                    $stream=[IO.File]::Open($sharedPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read -bor [IO.FileShare]::Delete)
                    try{
                        $stored=[byte[]]::new(68)
                        $received=0
                        while($received -lt $stored.Length){
                            $n=$stream.Read($stored,$received,$stored.Length-$received)
                            if(!$n){break}
                            $received+=$n
                        }
                        if($received -ne $stored.Length -or [Text.Encoding]::ASCII.GetString($stored,0,64) -cne [Text.Encoding]::ASCII.GetString($signature)){
                            Reply-Json 409 @{error='El índice compartido pertenece a otra revisión.'};return
                        }
                        $previewLength=[BitConverter]::ToUInt32($stored,64)
                        $fullLength=$stream.Length-68-$previewLength
                        if($previewLength -lt 8 -or $previewLength -gt 32MB -or $fullLength -lt 8 -or $fullLength -gt 512MB){
                            Reply-Json 409 @{error='El índice compartido está incompleto.'};return
                        }
                        if(!$previewOnly){$stream.Position=68+$previewLength}
                        $response.ContentType='application/octet-stream'
                        $response.Headers['Content-Encoding']='gzip'
                        $response.ContentLength64=if($previewOnly){$previewLength}else{$fullLength}
                        $sendingFile=$true
                        if(!$previewOnly){$stream.CopyTo($response.OutputStream,262144)}
                        else{
                            $buffer=[byte[]]::new(65536)
                            $left=$previewLength
                            while($left){
                                $n=$stream.Read($buffer,0,[Math]::Min($left,$buffer.Length))
                                if(!$n){throw 'La vista del índice compartido está incompleta.'}
                                $response.OutputStream.Write($buffer,0,$n)
                                $left-=$n
                            }
                        }
                    }finally{$stream.Dispose()}
                    return
                }
                if($previewOnly){Reply-Json 405 @{error='La vista general se publica con el catálogo.'};return}
                $length=$request.ContentLength64
                if($length -lt 20 -or $length -gt (544MB+4) -or $request.ContentType -cne 'application/octet-stream'){
                    Reply-Json 413 @{error='Tamaño o formato de índice no admitido.'};return
                }
                $candidate=$sharedPath+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
                try{
                    $stream=[IO.File]::Open($candidate,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
                    try{
                        $stream.Write($signature,0,$signature.Length)
                        $request.InputStream.CopyTo($stream,262144)
                        $written=$stream.Length-64
                    }finally{$stream.Dispose()}
                    $after=[IO.FileInfo]::new($octree)
                    if($written -ne $length -or !$after.Exists -or "$($after.Length)-$($after.LastWriteTimeUtc.Ticks)" -cne $stamp){
                        Reply-Json 409 @{error='El modelo cambió durante la publicación.'};return
                    }
                    if([IO.File]::Exists($sharedPath)){[IO.File]::Replace($candidate,$sharedPath,[NullString]::Value)}
                    else{[IO.File]::Move($candidate,$sharedPath)}
                    Reply-Json 200 @{saved=$true;bytes=$written}
                }catch [UnauthorizedAccessException] {
                    Reply-Json 403 @{error='Se necesita permiso de escritura en la carpeta de la maqueta.'}
                }finally{
                    try{[IO.File]::Delete($candidate)}catch{}
                }
                return
            }
            $limit=if($resource -ceq 'catalog-preview-v1'){32MB}else{512MB}
            $compress=$resource -ceq 'catalog-gzip-v1'
            $catalogPath=Get-CachePath $modelId "$resource.bytes" $info
            if (!$catalogPath) { Reply-Json 403 @{ error='Caché no disponible.' }; return }
            [Threading.Monitor]::Enter($cache.Gate)
            try { $cache.Readers[$modelId]=1+[int]$cache.Readers[$modelId]; $readingModel=$modelId }
            finally { [Threading.Monitor]::Exit($cache.Gate) }
            if ($request.HttpMethod -ceq 'GET') {
                $catalogFile=[IO.FileInfo]::new($catalogPath)
                if (!$catalogFile.Exists -or $catalogFile.Length -lt 8 -or $catalogFile.Length -gt $limit -or
                    ($catalogFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Reply-Json 404 @{ error='Catálogo sin preparar.' }; return }
                $stream=[IO.File]::Open($catalogPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read -bor [IO.FileShare]::Delete)
                try {
                    [Threading.Monitor]::Enter($cache.Gate)
                    try { if ($cache.Items.ContainsKey($catalogPath)) { $cache.Items[$catalogPath].Used=[datetime]::UtcNow } }
                    finally { [Threading.Monitor]::Exit($cache.Gate) }
                    $response.ContentType='application/octet-stream'
                    if($compress){$response.Headers['Content-Encoding']='gzip'}
                    $response.ContentLength64=$stream.Length
                    $sendingFile=$true
                    $stream.CopyTo($response.OutputStream,262144)
                } finally { $stream.Dispose() }
                return
            }
            $length=$request.ContentLength64
            if ($length -lt 8 -or $length -gt $limit) { Reply-Json 413 @{ error='Tamaño de catálogo no admitido.' }; return }
            if (!(Reserve-Cache $length)) { Reply-Json 507 @{ error='Caché llena.' }; return }
            $candidate=$catalogPath+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
            $valid=$false
            try {
                $stream=[IO.File]::Open($candidate,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
                try { $request.InputStream.CopyTo($stream,262144);$written=$stream.Length }
                finally { $stream.Dispose() }
                $after=[IO.FileInfo]::new($octree)
                $valid=$written -eq $length -and $after.Exists -and "$($after.Length)-$($after.LastWriteTimeUtc.Ticks)" -ceq $stamp
            } finally { Finish-Cache $catalogPath $candidate $length $valid $true }
            if (!$valid) { Reply-Json 409 @{ error='El índice cambió durante el guardado.' }; return }
            Reply-Json 200 @{ saved=$true }
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/opening-summary$') {
            $modelId=$Matches[1]
            if(!$models.ContainsKey($modelId)){Reply-Json 404 @{error='Maqueta no abierta.'};return}
            State-File (Join-Path $cache.Root $modelId) 'opening-summary.json' 8KB
            return
        }
        if ($path -cmatch '^/api/model/([a-f0-9]{64})/(review-state|last-camera|exclusions)$') {
            $stateId=$Matches[1]; $stateFile=$Matches[2]
            if (!$models.ContainsKey($stateId)) { Reply-Json 404 @{ error='Maqueta no abierta.' }; return }
            State-File (Join-Path $cache.Preferences $stateId) "$stateFile.json" $(if ($stateFile -eq 'last-camera') { 8KB } elseif($stateFile -eq 'exclusions'){4MB}else { 16MB })
            return
        }
        if($path -cmatch '^/api/model/([a-f0-9]{64})/native-view/([a-f0-9]{64})$'){
            $nativeId=$Matches[1];$digest=$Matches[2]
            if(!$models.ContainsKey($nativeId)){Reply-Json 404 @{error='Maqueta no abierta.'};return}
            State-File (Join-Path (Join-Path $cache.Preferences $nativeId) 'native-views') "$digest.pmview" 24MB $digest
            return
        }
        if ($request.HttpMethod -ceq 'POST' -and $path -ceq '/api/model') {
            if ($request.ContentLength64 -lt 1 -or $request.ContentLength64 -gt 16384 -or
                $request.ContentType -notmatch '^application/json(?:;|$)') {
                Reply-Json 400 @{ error = 'La solicitud de apertura no es válida.' }
                return
            }
            $reader = [IO.StreamReader]::new($request.InputStream, [Text.Encoding]::UTF8, $false)
            try { $body = $reader.ReadToEnd() | ConvertFrom-Json }
            finally { $reader.Dispose() }
            if ($body.path -isnot [string] -or $body.path.Length -gt 2048 -or
                $body.path -notmatch '^(?:[a-z]:[\\/]|\\\\[^\\/?.][^\\/]*\\[^\\/]+(?:\\|$))' -or
                $body.path -match '[\x00-\x1f<>"|?*]') {
                Reply-Json 400 @{ error = 'La dirección debe ser una carpeta local de Windows o una ruta de red UNC.' }
                return
            }
            $data = [IO.Path]::GetFullPath($body.path)
            if (![IO.File]::Exists((Join-Path $data 'octree.bytes'))) { $data = Join-Path $data 'data' }
            $indexPath = Join-Path $data 'octree.bytes'
            if (![IO.File]::Exists($indexPath)) {
                Reply-Json 404 @{ error = 'No se encontró una maqueta accesible en esa dirección.' }
                return
            }
            $hash = [Security.Cryptography.SHA256]::Create()
            try { $id = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::Unicode.GetBytes($data.TrimEnd('\').ToLowerInvariant()))).Replace('-', '').ToLowerInvariant() }
            finally { $hash.Dispose() }
            $purge=$null
            $folder=Join-Path $cache.Root $id
            if([IO.File]::Exists((Join-Path $folder 'purge.pending')) -and (Open-CacheDirectory $folder)){
                $purge=Maintain-ModelCache $folder $id $false
            }
            $models[$id] = $data
            $network = $data.StartsWith('\\')
            if (!$network) {
                try { $network = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($data)).DriveType -eq [IO.DriveType]::Network } catch { }
            }
            $info=[IO.FileInfo]::new($indexPath)
            $savedExclusions=$null
            $exclusionsFile=[IO.FileInfo]::new((Join-Path (Join-Path $cache.Preferences $id) 'exclusions.json'))
            if($exclusionsFile.Exists -and $exclusionsFile.Length -le 4MB -and (Open-CacheDirectory $exclusionsFile.DirectoryName) -and
                !($exclusionsFile.Attributes -band [IO.FileAttributes]::ReparsePoint)){
                try{$savedExclusions=[IO.File]::ReadAllText($exclusionsFile.FullName) | ConvertFrom-Json}catch{}
            }
            Reply-Json 200 @{ id=$id; bytes=$info.Length; network=$network; stamp="$($info.Length)-$($info.LastWriteTimeUtc.Ticks)"; purge=$purge; exclusions=$savedExclusions;
                sharedCatalog=[IO.File]::Exists((Join-Path $data 'PlantaMinima-catalogo-v1.pmindex')) }
            return
        }
        if ($request.HttpMethod -cne 'GET' -or $path -cnotmatch '^/api/model/([a-f0-9]{64})/(octree\.bytes|(?:lod(?:[0-9]|[12][0-9]|3[01])nodes|proceduralnodes)/[0-9]{1,10}\.bytes|attributeLookupGroups/(?:AttributeLookupMapping|[0-9]{1,5})\.bytes|attributeStringStore/attributeStringStore\.bytes|attributes\.xlsx|attributedata\.xlsx)$') {
            Reply-Json 404 @{ error = 'El recurso no está disponible.' }
            return
        }
        $id = $Matches[1]
        $relativePath = $Matches[2]
        [string]$root = ''
        if (!$models.TryGetValue($id, [ref]$root)) {
            Reply-Json 404 @{ error = 'Abrí la maqueta desde sus rutas guardadas.' }
            return
        }
        [Threading.Monitor]::Enter($cache.Gate)
        try { $cache.Readers[$id]=1+[int]$cache.Readers[$id]; $readingModel=$id }
        finally { [Threading.Monitor]::Exit($cache.Gate) }
        $filename = Join-Path $root $relativePath.Replace('/', '\')
        $sourceInfo = [IO.FileInfo]::new($filename)
        if (!$sourceInfo.Exists) {
            Reply-Json 404 @{ error = 'El archivo de geometría no está disponible.' }
            return
        }
        [void](Write-ModelResource $sourceInfo $id $relativePath)
    } catch {
        if ($sendingFile) { $response.Abort() }
        else {
            try { Reply-Json 500 @{ error = $_.Exception.Message } } catch { $response.Abort() }
        }
    } finally {
        if($readingModel){
            [Threading.Monitor]::Enter($cache.Gate)
            try {
                if(--$cache.Readers[$readingModel] -eq 0){$cache.Readers.Remove($readingModel) | Out-Null}
            } finally { [Threading.Monitor]::Exit($cache.Gate) }
        }
        $response.Close()
    }
}

function Start-LocalListener([int]$PreferredPort) {
    $direction = if ($PreferredPort -gt 65516) { -1 } else { 1 }
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $candidate = $PreferredPort + $direction * $attempt
        $url = "http://127.0.0.1:$candidate"
        $instance = [Net.HttpListener]::new()
        $started = $false
        try {
            $instance.Prefixes.Add("$url/")
            $instance.Start()
            $started = $true
            return @{ Listener = $instance; Address = $url; Port = $candidate }
        } catch {
            $cause = $_.Exception.GetBaseException()
            # HTTP.sys reports a duplicate prefix as 183. Other listeners can hold the socket.
            if ($cause -isnot [Net.HttpListenerException] -or $cause.NativeErrorCode -notin 32, 183, 10048) { throw }
        } finally {
            if (!$started) { $instance.Close() }
        }
    }
    throw "No se encontro un puerto local disponible cerca de $PreferredPort. Cierra un lanzador anterior o indica otro puerto con -Port."
}

$binding = Start-LocalListener $Port
$listener = $binding.Listener
$address = $binding.Address
$initialState = [System.Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
$initialState.Commands.Add([System.Management.Automation.Runspaces.SessionStateFunctionEntry]::new('Invoke-PlantaMinimaRequest', $handler.ToString()))
$pool = [runspacefactory]::CreateRunspacePool(1, 8, $initialState, $Host)
$active = [Collections.Generic.List[object]]::new()
$pending = $null
try {
    $pool.Open()
    if ($binding.Port -ne $Port) { Write-Host "El puerto $Port esta en uso. Planta Minima abrira en el puerto $($binding.Port)." }
    if ($ManagedSession) { Write-Host "Visor activo en $address. Cierra la pestana del navegador al terminar." }
    else { Write-Host "Visor activo en $address. Cierra esta ventana al terminar." }
    if (!$NoBrowser) { Start-Process "$address/#$SessionKey" }
    $inactive = [Diagnostics.Stopwatch]::StartNew()
    while ($listener.IsListening) {
        foreach ($task in $active.ToArray()) {
            if (!$task.Result.IsCompleted) { continue }
            try { $task.Command.EndInvoke($task.Result) | Out-Null }
            finally { $task.Command.Dispose(); $active.Remove($task) | Out-Null }
        }
        if ($ManagedSession) {
            if ($viewSessions.Values -contains $true) { $inactive.Restart() }
            elseif ($active.Count -eq 0) {
                $graceSeconds = if ($viewSessions.Count) { 15 } else { 90 }
                if ($inactive.Elapsed.TotalSeconds -ge $graceSeconds) { break }
            }
        }
        if (!$pending) { $pending = $listener.GetContextAsync() }
        if (!$pending.Wait(200)) { continue }
        $context = $pending.Result
        $pending = $null
        if ($active.Count -ge 16) {
            $context.Response.StatusCode = 503
            $context.Response.Close()
            continue
        }
        $command = [PowerShell]::Create()
        $command.RunspacePool = $pool
        $command.AddCommand('Invoke-PlantaMinimaRequest').AddArgument($context).AddArgument($address).AddArgument($SessionKey).AddArgument($html).AddArgument($models).AddArgument($cache).AddArgument($viewSessions) | Out-Null
        $active.Add(@{ Command = $command; Result = $command.BeginInvoke() })
    }
} finally {
    $listener.Close()
    foreach($video in $cache.Encoders.Values){
        try{if(!$video.Process.HasExited){$video.Process.Kill();[void]$video.Process.WaitForExit(3000)}}catch{}
        try{$video.Process.Dispose()}catch{}
        try{[IO.File]::Delete($video.Path)}catch{}
    }
    foreach ($task in $active) { $task.Command.Dispose() }
    $pool.Dispose()
}
if($cache.UpdateVersion){
    try { & $cache.Updater -Accion Instalar -Version $cache.UpdateVersion -CarpetaDatos $UserDataDirectory | Out-Null }
    catch { Write-Warning $_.Exception.Message }
}
