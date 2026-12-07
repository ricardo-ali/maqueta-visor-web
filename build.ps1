$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$source = Join-Path $root 'src'
$utf8 = [Text.UTF8Encoding]::new($false)
$shell = [IO.File]::ReadAllText((Join-Path $source 'shell.html'), $utf8)
$version = [IO.File]::ReadAllText((Join-Path $root 'VERSION'), $utf8).Trim()
if ($version -cnotmatch '^\d+(?:\.\d+){2,3}$') { throw 'VERSION debe contener una version numerica.' }
$styles = [IO.File]::ReadAllText((Join-Path $source 'style.css'), $utf8)
$settings = [IO.File]::ReadAllText((Join-Path $root 'configuracion.json'), $utf8) | ConvertFrom-Json | ConvertTo-Json -Depth 8 -Compress
$settings = $settings.Replace('<', '\u003c')
$parts = foreach ($name in 'model.js','planner.js','catalog_cache.js','geometry_rays.js','meshes.js','procedural.js','prepared_mesh_cache.js','attributes.js','filter.js','style_profile.js','filter_dialog.js','worker.js','scene_view.js','render3d.js','startup_logo.js','preferences.js','toolbar.js','compass.js','workbook.js','model_styles.js','native_review.js','review_tours.js','review.js','webm.js','mp4.js','review_video.js','ui.js') {
    [IO.File]::ReadAllText((Join-Path $source $name), $utf8)
}
$materialNames = 'grava','piedra-partida','asfalto','arena','pasto','bosque','hormigon','desierto-patagonia'
$textures = @($materialNames | ForEach-Object {
    $bytes = [IO.File]::ReadAllBytes((Join-Path $root ("patrones/" + $_ + ".jpg")))
    'data:image/jpeg;base64,' + [Convert]::ToBase64String($bytes)
}) | ConvertTo-Json -Compress
$script = "const defaultWebPreferences = $settings;`nconst builtInMaterialTextures = $textures;`n" + ($parts -join "`n")
if ($script -match '</script' -or $styles -match '</style') {
    throw 'El código embebido contiene un cierre HTML inesperado.'
}
$license = [Net.WebUtility]::HtmlEncode([IO.File]::ReadAllText((Join-Path $root 'LICENSE'), $utf8))
$content = $shell.Replace('@@VERSION@@', $version).Replace('@@LICENSE@@', $license).Replace('/* APP_STYLES */', $styles).Replace('/* APP_CODE */', $script)
$target = Join-Path $root 'PlantaMinima.html'
$temporary = Join-Path $root ('PlantaMinima.html.' + [Guid]::NewGuid().ToString('N') + '.tmp')
try {
    [IO.File]::WriteAllText($temporary, $content, $utf8)
    if ([IO.File]::Exists($target)) { [IO.File]::Replace($temporary, $target, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $target) }
} finally {
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
Get-Item -LiteralPath $target
