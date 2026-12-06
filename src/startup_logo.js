// Rebuild the two-vessel Planta Mínima icon as an actual model, with the
// pedestal, service deck, orange handrails and front pump from icono.png.
function createStartupLogo() {
    const vertices = [], normals = [], indices = [], colors = [];
    const cream = [239, 224, 198], ivory = [222, 208, 180], orange = [248, 122, 17];
    const silver = [185, 193, 201], charcoal = [71, 77, 85], bolts = [100, 109, 118];
    const subtract = (a, b) => a.map((v, i) => v - b[i]);
    const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);
    const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
    const unit = a => { const length = Math.hypot(...a) || 1; return a.map(v => v / length); };
    const circle = n => Array.from({ length: n }, (_, i) => [Math.cos(i * Math.PI * 2 / n), Math.sin(i * Math.PI * 2 / n)]);
    const ring = circle(32), smallRing = circle(16);

    function vertex(point, normal, color) {
        const id = vertices.length / 3;
        vertices.push(...point);
        normals.push(...normal);
        colors.push(...color, 255);
        return id;
    }
    function bands(base, count, n) {
        for (let row = 0; row < count - 1; row++) for (let j = 0; j < n; j++) {
            const a = base + row * n + j, b = base + row * n + (j + 1) % n;
            indices.push(a, b, a + n, b, b + n, a + n);
        }
    }
    function box(x, y, z, w, d, h, color) {
        const low = [x - w / 2, y - d / 2, z], high = [x + w / 2, y + d / 2, z + h];
        for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
            const u = (axis + 1) % 3, v = (axis + 2) % 3, normal = [0, 0, 0];
            normal[axis] = side;
            const base = vertices.length / 3;
            for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
                const p = [];
                p[axis] = side < 0 ? low[axis] : high[axis];
                p[u] = a ? high[u] : low[u];
                p[v] = b ? high[v] : low[v];
                vertex(p, normal, color);
            }
            indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
    }
    function lathe(x, y, z, profile, color) {
        const base = vertices.length / 3;
        for (let i = 0; i < profile.length; i++) {
            const [h, r] = profile[i];
            const [a, b] = profile[Math.max(0, i - 1)], [c, d] = profile[Math.min(profile.length - 1, i + 1)];
            for (const [u, v] of ring) vertex([x + u * r, y + v * r, z + h], unit([(c - a) * u, (c - a) * v, b - d]), color);
        }
        bands(base, profile.length, ring.length);
    }
    function roundedPath(points, radius) {
        const out = [points[0]];
        for (let i = 1; i < points.length - 1; i++) {
            const corner = points[i], left = points[i - 1], right = points[i + 1];
            const before = mix(corner, left, Math.min(.44, radius / Math.hypot(...subtract(left, corner))));
            const after = mix(corner, right, Math.min(.44, radius / Math.hypot(...subtract(right, corner))));
            for (let j = 0; j <= 5; j++) {
                const t = j / 5;
                out.push(mix(mix(before, corner, t), mix(corner, after, t), t));
            }
        }
        out.push(points.at(-1));
        return out;
    }
    function endFace(center, normal, samples, radial, color, outer, inner) {
        const start = vertices.length / 3;
        if (inner === 0) vertex(center, normal, color);
        for (const [a, b] of samples) {
            const n = radial(a, b);
            if (inner !== 0) vertex(center.map((v, i) => v + n[i] * inner), normal, color);
            vertex(center.map((v, i) => v + n[i] * outer), normal, color);
        }
        for (let i = 0; i < samples.length; i++) {
            const next = (i + 1) % samples.length;
            if (inner === 0) indices.push(start, start + 1 + i, start + 1 + next);
            else indices.push(start + 2 * i, start + 2 * i + 1, start + 2 * next,
                start + 2 * next, start + 2 * i + 1, start + 2 * next + 1);
        }
    }
    function tube(points, radius, color, fillet = 0, rim = 0) {
        const path = fillet ? roundedPath(points, fillet) : points;
        const samples = (typeof radius === "number" ? radius : radius[1]) >= .12 ? ring : smallRing;
        const base = vertices.length / 3;
        let previous;
        const ends = [];
        for (let i = 0; i < path.length; i++) {
            const p = path[i], tangent = unit(subtract(path[Math.min(path.length - 1, i + 1)], path[Math.max(0, i - 1)]));
            const guide = previous || (Math.abs(tangent[2]) < .8 ? [0, 0, 1] : [1, 0, 0]);
            let v = cross(tangent, guide);
            if (Math.hypot(...v) < .001) v = cross(tangent, Math.abs(tangent[2]) < .8 ? [0, 0, 1] : [1, 0, 0]);
            const u = unit(cross(v, tangent));
            v = unit(v);
            previous = u;
            const outer = typeof radius === "number" ? radius : radius[i];
            const radial = (a, b) => u.map((value, k) => value * a + v[k] * b);
            for (const [a, b] of samples) {
                const n = radial(a, b);
                vertex(p.map((value, k) => value + n[k] * outer), n, color);
            }
            if (i === 0 || i === path.length - 1) ends.push({ p, normal: i === 0 ? tangent.map(v => -v) : tangent, radial, outer });
        }
        bands(base, path.length, samples.length);
        for (const { p, normal, radial, outer } of ends) endFace(p, normal, samples, radial, color, outer, rim);
    }
    function collar(x, y, z, direction, radius, width, color = orange) {
        tube([-.5, .5].map(s => [x, y, z].map((v, i) => v + s * width * direction[i])), radius, color);
    }

    function sleeve(center, tangent, pipeRadius, outer, width) {
        const stations = [-.5, -.36, .36, .5].map(t => center.map((v, i) => v + tangent[i] * t * width));
        tube(stations, [outer * .91, outer, outer, outer * .91], orange, 0, pipeRadius * .98);
    }

    box(0, -.12, 0, 4.35, 3.4, .19, charcoal);
    box(0, -.12, .19, 4.35, 3.4, .095, orange);
    box(0, -.12, .285, 4.28, 3.32, .13, cream);
    for (const x of [-1.56, 1.34]) for (const y of [-.48, 1.02]) {
        box(x, y, .415, .21, .23, 1.21, ivory);
        box(x, y, .415, .31, .33, .075, charcoal);
    }
    box(-.1, .26, 1.57, 3.16, 1.77, .14, cream);
    box(-.1, .26, 1.71, 3.05, 1.64, .035, charcoal);
    for (let i = 0; i < 20; i++) box(-1.53 + i * .15, .26, 1.746, .025, 1.55, .016, bolts);
    for (const x of [-1.63, -.87, -.10, .78, 1.42]) for (const y of [-.58, 1.1]) {
        tube([[x, y, 1.72], [x, y, 2.23]], .036, orange);
    }
    for (const z of [1.97, 2.24]) {
        tube([[.78, -.58, z], [-1.63, -.58, z], [-1.63, 1.1, z], [1.42, 1.1, z], [1.42, -.58, z]], .038, orange, .06);
    }

    const stairTop = 1.745, stairFoot = .415, treadCount = 7;
    const stairX = 1.10, firstY = -.57, footY = -1.67;
    const station = t => [firstY + (footY - firstY) * t, stairTop + (stairFoot - stairTop) * t];
    for (let i = 1; i <= treadCount; i++) {
        const [y, z] = station(i / (treadCount + 1));
        box(stairX, y, z - .045, .59, .17, .045, silver);
        box(stairX, y - .069, z, .59, .025, .008, bolts);
    }
    for (const x of [.78, 1.42]) {
        const along = (t, lift) => { const [y, z] = station(t); return [x, y, z + lift]; };
        tube([along(0, -.086), along(1, .012)], .049, charcoal);
        tube([along(0, .495), along(1, .495)], .036, orange);
        tube([along(0, .236), along(1, .236)], .028, orange);
        for (const t of [.25, .50, .75, 1]) tube([along(t, -.04), along(t, .495)], .024, orange);
        box(x, footY, stairFoot, .15, .18, .026, charcoal);
    }

    function vessel(x, y, z, height, r) {
        lathe(x, y, z, [[0, 0], [0, .22 * r], [.09, .82 * r], [.20, r], [height - .23, r],
            [height - .09, .87 * r], [height, .44 * r], [height + .015, 0]], cream);
        lathe(x, y, z, [[height * .56, .998 * r], [height * .57, 1.028 * r],
            [height * .76, 1.028 * r], [height * .77, .998 * r]], orange);
        collar(x, y - r, z + .42, [0, 1, 0], .24 * r / .5, .09, ivory);
        for (const [u, v] of circle(6)) collar(x + .18 * r / .5 * u, y - r - .047, z + .42 + .18 * r / .5 * v,
            [0, 1, 0], .026, .057, bolts);
    }
    vessel(-.76, .19, 1.77, 1.76, .57);
    vessel(.60, .23, 1.77, 1.31, .49);
    for (const [x, y, z, end] of [[-.76, .19, 3.55, -.01], [.60, .23, 3.10, 1.21]]) {
        tube([[x, y, z - .025], [x, y, z + .54], [end, y + .50, z + .54], [end, y + .50, .38]], .125, silver, .27);
        sleeve([x, y, z + .09], [0, 0, 1], .125, .163, .085);
        sleeve([end, y + .50, z - .21], [0, 0, 1], .125, .16, .082);
        sleeve([(x + end) / 2, y + .25, z + .54], unit([end - x, .50, 0]), .125, .159, .085);
    }

    box(-.25, -.87, .416, 1.05, .66, .12, ivory);
    tube([[-.89, -.87, .78], [-.18, -.87, .78]], .285, orange);
    box(-.51, -.87, 1.0, .37, .36, .18, orange);
    for (let i = 0; i < 8; i++) collar(-.78 + i * .066, -.87, .78, [1, 0, 0], .298, .019);
    collar(.01, -.87, .78, [1, 0, 0], .249, .36, cream);
    collar(.12, -.87, 1.045, [0, 0, 1], .093, .18, cream);
    tube([[.18, -.87, .78], [1.27, -.87, .78], [1.27, -.20, .78], [1.27, -.20, 1.68]], .139, silver, .28);
    tube([[-1.52, -1.03, .48], [-1.52, -1.03, 1.02], [-.76, -.01, 1.02], [-.76, -.01, 1.77]], .124, silver, .22);
    for (const x of [.44, .88]) sleeve([x, -.87, .78], [1, 0, 0], .139, .173, .085);
    sleeve([-1.52, -1.03, .63], [0, 0, 1], .124, .159, .083);

    return { vertices: new Float32Array(vertices), normals: new Float32Array(normals), colors: new Uint8Array(colors),
        indices: new Uint32Array(indices), opaque: indices.length, partBounds: new Float32Array(0), partEnds: new Uint32Array(0) };
}
