function createLoadingSimulation() {
    const gridSize = 96;
    const maxCandidates = 6000;
    const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

    function overlapsClip(bounds, axis, clip, at=0, margin=0) {
        const vertical=3-axis;
        return bounds[at]<=clip[3]+margin && bounds[at+3]>=clip[0]-margin &&
            bounds[at+axis]<=clip[4]+margin && bounds[at+axis+3]>=clip[1]-margin &&
            bounds[at+vertical]<=clip[5]+margin && bounds[at+vertical+3]>=clip[2]-margin;
    }

    function representativeFrame(catalog, requestedAxis) {
        const samples = [[], [], []];
        const count = Math.min(catalog.count, 4096);
        for (let n = 0; n < count; n++) {
            const i = Math.floor(n * catalog.count / count);
            const b = catalog.chunks[i >>> 16].bounds;
            const p = (i & 65535) * 6;
            for (let axis = 0; axis < 3; axis++) samples[axis].push(b[p + axis] * 0.5 + b[p + axis + 3] * 0.5);
        }
        const middle = samples.map(values => {
            values.sort((a, b) => a - b);
            const trim = Math.floor(count * 0.025);
            return [values[trim], values[count - 1 - trim]];
        });
        const spread = middle.map(([a, b]) => b - a);
        const axis = requestedAxis || (spread[1] >= spread[2] ? 1 : 2);
        const frame = [middle[0][0], middle[axis][0], middle[0][1], middle[axis][1]];
        for (let i = 0; i < 2; i++) {
            const pad = Math.max(1, (frame[i + 2] - frame[i]) * 0.08);
            frame[i] -= pad;
            frame[i + 2] += pad;
        }
        return { axis, frame, full: [catalog.extent[0], catalog.extent[axis], catalog.extent[3], catalog.extent[axis + 3]] };
    }

    function buildProjection(catalog, requestedAxis) {
        const { axis, frame, full } = representativeFrame(catalog, requestedAxis);
        const cells = gridSize ** 2;
        const counts = new Uint32Array(cells);
        const boxes = new Float64Array(cells * 4);
        const heights = new Float64Array(cells * 2);
        const cellIds = new Uint16Array(catalog.count);
        const scaleX = gridSize / (frame[2] - frame[0]);
        const scaleY = gridSize / (frame[3] - frame[1]);
        for (let i = 0; i < catalog.count; i++) {
            const b = catalog.chunks[i >>> 16].bounds;
            const p = (i & 65535) * 6;
            const x0 = b[p], y0 = b[p + axis], x1 = b[p + 3], y1 = b[p + axis + 3];
            const x = clamp(Math.floor((x0 * 0.5 + x1 * 0.5 - frame[0]) * scaleX), 0, gridSize - 1);
            const y = clamp(Math.floor((y0 * 0.5 + y1 * 0.5 - frame[1]) * scaleY), 0, gridSize - 1);
            const cell = y * gridSize + x;
            const at = cell * 4;
            const z0 = b[p + 3 - axis], z1 = b[p + 6 - axis];
            if (counts[cell]++) {
                heights[cell * 2] = Math.min(heights[cell * 2], z0);
                heights[cell * 2 + 1] = Math.max(heights[cell * 2 + 1], z1);
                boxes[at] = Math.min(boxes[at], x0);
                boxes[at + 1] = Math.min(boxes[at + 1], y0);
                boxes[at + 2] = Math.max(boxes[at + 2], x1);
                boxes[at + 3] = Math.max(boxes[at + 3], y1);
            } else {
                heights[cell * 2] = z0;
                heights[cell * 2 + 1] = z1;
                boxes[at] = x0; boxes[at + 1] = y0; boxes[at + 2] = x1; boxes[at + 3] = y1;
            }
            cellIds[i] = cell;
        }
        const offsets = new Uint32Array(cells + 1);
        for (let i = 0; i < cells; i++) offsets[i + 1] = offsets[i] + counts[i];
        const write = offsets.slice(0, cells);
        const ids = new Uint32Array(catalog.count);
        for (let i = 0; i < cellIds.length; i++) ids[write[cellIds[i]]++] = i;
        return { catalog, axis, frame, full, boxes, heights, offsets, ids };
    }

    function fitCamera(box, width, height) {
        const aspect = width / height;
        return {
            x: box[0] * 0.5 + box[2] * 0.5,
            y: box[1] * 0.5 + box[3] * 0.5,
            span: Math.max(1, box[2] - box[0], (box[3] - box[1]) * aspect) * 1.08,
            width, height
        };
    }

    function projectPerspective(camera) {
        const { origin, right, up, forward, far, horizontal, vertical, focal, parallel, sweep } = camera.frustum;
        const [fx, fy, fz] = forward;
        const depthExtent = forward.map(Math.abs), rightExtent = right.map(Math.abs), upExtent = up.map(Math.abs);
        const planes = [];
        // Keep a margin around the image for small mouse and wheel movements.
        const padding=sweep?1.001:1.13;
        for (const [axis, slope] of [[right, parallel?0:horizontal*padding], [up, parallel?0:vertical*padding]]) {
            for (const sign of [-1, 1]) {
                const normal = forward.map((v, i) => slope * v + sign * axis[i]);
                planes.push(...normal, ...normal.map(Math.abs), Math.hypot(...normal));
            }
        }
        return (x0, y0, z0, x1, y1, z1, output) => {
            const x = (x0 + x1) * .5 - origin[0], y = (y0 + y1) * .5 - origin[1], z = (z0 + z1) * .5 - origin[2];
            const a = (x1 - x0) * .5, b = (y1 - y0) * .5, c = (z1 - z0) * .5;
            const extent = a * depthExtent[0] + b * depthExtent[1] + c * depthExtent[2];
            const depth = x * fx + y * fy + z * fz;
            const radius = sweep ? Math.hypot(a,b,c) : 0;
            const distance = sweep ? Math.hypot(x,y,z) : 0;
            const motion = sweep ? sweep.travel+sweep.rotation*(distance+radius) : 0;
            if (depth + extent + motion <= 0 || depth - extent - motion > far) return false;
            for (let i = 0; i < planes.length; i += 7) {
                if (x * planes[i] + y * planes[i + 1] + z * planes[i + 2] +
                    a * planes[i + 3] + b * planes[i + 4] + c * planes[i + 5] +
                    (parallel?parallel[i<14?0:1]*padding:0) + motion*planes[i+6] < 0) return false;
            }
            if (output) {
                const sampleDepth = Math.max(.03, depth - extent * .5, extent * .25);
                output.scale = parallel?camera.width/(parallel[0]*2):focal / sampleDepth;
                output.px = Math.min(camera.width, 2 * (a * rightExtent[0] + b * rightExtent[1] + c * rightExtent[2]) * output.scale);
                output.py = Math.min(camera.height, 2 * (a * upExtent[0] + b * upExtent[1] + c * upExtent[2]) * output.scale);
                if(sweep){
                    const closest=Math.max(.001,depth-motion-radius);
                    output.limitSize=2*radius*(parallel?sweep.parallelScale:focal/closest);
                    output.scale=parallel?sweep.parallelScale:focal/Math.max(.03,depth-motion-extent*.5,extent*.25);
                    output.nearDistance=distance-radius-sweep.travel;
                }
            }
            return true;
        };
    }

    const nearDetailRadius=30;

    // Both policies see the same bounded cohort. The cell AABBs include the
    // full extents of their members, including objects crossing cell borders.
    function visible(projection, camera, minimumPixels, limit = maxCandidates, allow, clip, favorBackground = false, curveDetail) {
        const { catalog, axis, boxes, heights, offsets, ids } = projection;
        const { x, y, span, width, height } = camera;
        const scale = width / span;
        const halfHeight = height / scale / 2;
        const left = x - span / 2, right = x + span / 2, bottom = y - halfHeight, top = y + halfHeight;
        let eligible = 0;
        let totalParts = 0;
        let examined = 0;
        const items = [];
        const project = camera.frustum && projectPerspective(camera);
        const eye=curveDetail&&minimumPixels>curveDetail.minimum?camera.frustum?.origin:null;
        const sweep = camera.videoFrusta?.map(frustum=>projectPerspective({...camera,frustum}));
        const sample = sweep && {};
        const screen = { px: 0, py: 0 };
        const vertical = 3 - axis;
        const worse = (a, b) => a.weight < b.weight || (a.weight === b.weight && a.id > b.id);

        function offer(item) {
            if (limit===Infinity) items.push(item);
            else if (items.length < limit) {
                let i = items.length;
                items.push(item);
                while (i > 0) {
                    const parent = (i - 1) >>> 1;
                    if (!worse(items[i], items[parent])) break;
                    [items[i], items[parent]] = [items[parent], items[i]];
                    i = parent;
                }
            } else {
                items[0] = item;
                let i = 0;
                while (i * 2 + 1 < items.length) {
                    let child = i * 2 + 1;
                    if (child + 1 < items.length && worse(items[child + 1], items[child])) child++;
                    if (!worse(items[child], items[i])) break;
                    [items[child], items[i]] = [items[i], items[child]];
                    i = child;
                }
            }
        }
        for (let cell = 0; cell + 1 < offsets.length; cell++) {
            const p = cell * 4;
            if (offsets[cell] === offsets[cell + 1]) continue;
            const cellSweeps=sweep?.filter(test=>test(boxes[p],boxes[p+1],heights[cell*2],boxes[p+2],boxes[p+3],heights[cell*2+1]));
            if (cellSweeps ? !cellSweeps.length : project ? !project(boxes[p], boxes[p + 1], heights[cell * 2], boxes[p + 2], boxes[p + 3], heights[cell * 2 + 1]) :
                boxes[p] > right || boxes[p + 2] < left || boxes[p + 1] > top || boxes[p + 3] < bottom) continue;
            for (let k = offsets[cell]; k < offsets[cell + 1]; k++) {
                const id = ids[k];
                if (allow && !allow(id)) continue;
                const chunk = catalog.chunks[id >>> 16];
                const slot = id & 65535;
                const b = chunk.bounds;
                const p = slot * 6;
                const x0 = b[p], y0 = b[p + axis], x1 = b[p + 3], y1 = b[p + axis + 3];
                const z0=b[p+vertical],z1=b[p+vertical+3], flags=chunk.flags[slot];
                examined++;
                if (clip && !overlapsClip(b,axis,clip,p)) continue;
                let near=false;
                if(cellSweeps){
                    screen.px=screen.py=screen.scale=0;
                    for(const test of cellSweeps){
                        if(!test(x0,y0,z0,x1,y1,z1,sample))continue;
                        const cutoff=curveDetail&&(flags&2)&&sample.nearDistance<=curveDetail.radius?Math.min(minimumPixels,curveDetail.minimum):minimumPixels;
                        if(sample.limitSize<cutoff)continue;
                        screen.px=Math.max(screen.px,Math.min(width,sample.limitSize),sample.px);
                        screen.py=Math.max(screen.py,sample.py);
                        screen.scale=Math.max(screen.scale,sample.scale);near||=sample.nearDistance<=nearDetailRadius;
                    }
                    if(!screen.scale)continue;
                }else if (project ? !project(x0,y0,z0,x1,y1,z1,screen) :
                    x0 > right || x1 < left || y0 > top || y1 < bottom) continue;
                const px = project ? screen.px : (Math.min(right, x1) - Math.max(left, x0)) * scale;
                const py = project ? screen.py : (Math.min(top, y1) - Math.max(bottom, y0)) * scale;
                const pixels=Math.max(px,py);
                if(!cellSweeps&&pixels<minimumPixels){
                    if(!eye||!(flags&2)||pixels<curveDetail.minimum)continue;
                    const dx=Math.max(0,x0-eye[0],eye[0]-x1),dy=Math.max(0,y0-eye[1],eye[1]-y1),dz=Math.max(0,z0-eye[2],eye[2]-z1);
                    const distance2=dx*dx+dy*dy+dz*dz;
                    if(distance2>curveDetail.radius**2)continue;
                    near=distance2<=nearDetailRadius**2;
                }
                eligible++;
                totalParts += chunk.parts[slot];
                const areaWeight = Math.log1p(Math.max(px, 1) * Math.max(py, 1));
                const weight = favorBackground && project ? areaWeight*(1+.32*Math.min(4,Math.log2(1+camera.frustum.focal/(60*screen.scale)))) : areaWeight;
                if (items.length === limit && (weight < items[0].weight ||
                    (weight === items[0].weight && id >= items[0].id))) continue;
                const dx = (x0 * 0.5 + x1 * 0.5 - x) * scale / width;
                const dy = (y0 * 0.5 + y1 * 0.5 - y) * scale / height;
                offer({ id, x0, y0, x1, y1, weight, pixels, scale: project ? screen.scale : scale, distance: dx * dx + dy * dy,
                    triangles: chunk.triangles[slot], parts: chunk.parts[slot], flags, near });
            }
        }
        // Long rects and broad platforms go under small foreground proxies.
        if(limit!==Infinity)items.sort((a, b) => b.weight - a.weight || a.id - b.id);
        return { items, eligible, totalParts, examined };
    }

    function sampleRoute(projection, camera, minimum, dwell) {
        const base = fitCamera(projection.frame, camera.width, camera.height);
        const [left, bottom, right, top] = projection.frame;
        const points = [
            ["Vista actual", camera],
            ["Sector oeste", { ...base, x: left + (right - left) * 0.26, y: bottom + (top - bottom) * 0.45, span: base.span * 0.30 }],
            ["Sector central", { ...base, x: left + (right - left) * 0.51, y: bottom + (top - bottom) * 0.52, span: base.span * 0.19 }],
            ["Sector este", { ...base, x: left + (right - left) * 0.74, y: bottom + (top - bottom) * 0.56, span: base.span * 0.25 }],
            ["Vista inicial", base]
        ];
        return points.map(([name, view]) => ({ name, camera: view, dwell, ...visible(projection, view, minimum) }));
    }

    function simulate(frames, options, order) {
        const finished = new Set();
        let active = [];
        let cancelled = 0;
        let discardedMs = 0;
        let now = 0;
        let first = null;
        const results = [];
        for (const frame of frames) {
            const start = now;
            const wanted = new Map(frame.items.map(item => [item.id, item]));
            active = active.filter(job => {
                if (wanted.has(job.id)) return true;
                cancelled++;
                discardedMs += start - job.start;
                return false;
            });
            const inFlight = new Set(active.map(job => job.id));
            const queue = frame.items.filter(item => !inFlight.has(item.id) && !finished.has(item.id));
            queue.sort(order === "near"
                ? (a, b) => a.distance - b.distance || b.weight - a.weight || a.id - b.id
                : (a, b) => b.weight - a.weight || a.distance - b.distance || a.id - b.id);
            let position = 0;
            let ready = 0;
            let area = 0;
            let total = 0;
            for (const item of frame.items) {
                total += item.weight;
                if (finished.has(item.id)) {
                    ready++;
                    area += item.weight;
                }
            }
            const series = [];
            const fill = () => {
                while (active.length < options.workers && position < queue.length) {
                    const item = queue[position++];
                    // Estimated service time. Bounds and declared LOD stats are
                    // inputs; this is not a filesystem or GPU measurement.
                    const time = options.latency + Math.max(1, item.triangles) / options.trianglesPerMs + item.parts * 0.4;
                    active.push({ id: item.id, start: now, ends: now + time });
                }
            };
            fill();
            for (let i = 0; i <= 10; i++) {
                const target = start + frame.dwell * i / 10;
                while (active.length) {
                    let next = 0;
                    for (let j = 1; j < active.length; j++) if (active[j].ends < active[next].ends) next = j;
                    if (active[next].ends > target) break;
                    const [job] = active.splice(next, 1);
                    now = job.ends;
                    finished.add(job.id);
                    if (first === null) first = now;
                    ready++;
                    area += wanted.get(job.id).weight;
                    fill();
                }
                series.push({ time: target - start, coverage: total ? Math.min(1, area / total) : null, ready });
            }
            now = start + frame.dwell;
            results.push({ name: frame.name, eligible: frame.eligible, considered: frame.items.length,
                ready, coverage: total ? Math.min(1, area / total) : null, series });
        }
        const measured = results.filter(result => result.coverage !== null);
        return { first, cancelled, discardedMs, completed: finished.size, frames: results,
            coverage: measured.length ? measured.reduce((sum, result) => sum + result.coverage, 0) / measured.length : null };
    }

    function packView(view) {
        const coords = new Float64Array(view.items.length * 4);
        const ids = new Uint32Array(view.items.length);
        const types = new Uint8Array(view.items.length);
        for (let i = 0; i < view.items.length; i++) {
            const item = view.items[i];
            coords.set([item.x0, item.y0, item.x1, item.y1], i * 4);
            ids[i] = item.id;
            types[i] = item.flags;
        }
        return { coords, ids, types, eligible: view.eligible, parts: view.totalParts, examined: view.examined };
    }
    return { buildProjection, fitCamera, projectPerspective, visible, overlapsClip, sampleRoute, simulate, packView, maxCandidates, nearDetailRadius };
}

if (typeof module === "object" && module.exports) module.exports = createLoadingSimulation;
