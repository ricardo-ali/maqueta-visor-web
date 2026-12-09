# SMAA 1x dependency

Official repository: https://github.com/iryoku/smaa

Pinned commit: `71c806a838bdd7d517df19192a20f0c61b3ca29d`.
Retrieved from that exact commit on 2026-10-20. Files are unmodified.
The MIT terms and copyright are in LICENSE.txt and in each source/header.
The explicit visual146 diagnostic and the optional SMAA runtime share these
tables. Following the real-model GPU evaluation146, the runtime is offered as
an optional quality setting, disabled by default. It never enables itself.

SHA256:

* SMAA.hlsl: `4DB53D92EF0B45661F8450303589FFABCE93C352CAE4282A6F32DD2B80EFBEB9`
* AreaTex.h: `1933BF43CE86BA71F7ED5F0FA94B148610C634DC3395B9BC67A817D51EE73AF2`
* SearchTex.h: `1FAC315AB5F87B60083C9B8387AF17F056204D3D1BF21500F2ACC5B3E8C1A37A`
* LICENSE.txt: `2B848B67BA50AC40B53E11CF1CCDAEE2A190CA83B4652CBA695A5F1CE81F52AE`

SMAA.hlsl is the upstream dual HLSL/GLSL source. The C++ wrapper selects
SMAA_GLSL_3 / SMAA_PRESET_HIGH, uses the supplied Area and Search LUTs, and
performs all three passes. It is not FXAA renamed to SMAA. Edges and weights
use linear RGBA8 storage without sRGB conversion. The present LDR input is
blended in gamma space, a supported but explicitly documented quality tradeoff
in upstream integration notes. Measurements, annotations, selection volumes
and the compass are staged after the filter. Full temporal/video coverage
remains a separate validation task; see docs/EVALUACION-20-146.md.

`scripts/embed-smaa146.ps1` verifies the original SHA256 and generates
`build/resources/smaa_source_generated.hpp` for the official build. Generated
source stays outside Git and is compiled into the executable; no shader source
file or developer-machine path is needed by the portable runtime. The original
upstream source and license above remain the versioned inputs.
