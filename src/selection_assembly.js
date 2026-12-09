function createSelectionAssemblies(projection, attributes) {
    const {catalog, axis, boxes, heights, offsets, ids} = projection;
    const vertical = 3 - axis, metadata = new Map(), resolved = new Map();
    const margin = .06;
    const normalize = value => String(value ?? "").trim().toLowerCase();

    function identity(values) {
        const fields = new Map(values.map(([field, value]) => [normalize(field), normalize(value)]));
        const path = (fields.get("system path") || fields.get("path") || "").split(/[\\/]+/).map(section => section.trim()).filter(Boolean).join("/");
        const name = fields.get("name");
        if (!path || !name || /[\\/]/.test(name)) return null;
        return {path, full: path + "/" + name, source: fields.get("upvc filename") || fields.get("filename")};
    }

    const contains = (path, parent) => path === parent || path.startsWith(parent + "/");
    const sameSource = (a, b) => !a.source || !b.source || a.source === b.source;

    function nearby(bounds, selected) {
        const min = [bounds[0]-margin, bounds[axis]-margin, bounds[vertical]-margin];
        const max = [bounds[3]+margin, bounds[axis+3]+margin, bounds[vertical+3]+margin];
        const candidates = [];
        for (let cell = 0; cell + 1 < offsets.length; cell++) {
            const at = cell * 4;
            if (offsets[cell] === offsets[cell+1] || boxes[at] > max[0] || boxes[at+2] < min[0] ||
                boxes[at+1] > max[1] || boxes[at+3] < min[1] ||
                heights[cell*2] > max[2] || heights[cell*2+1] < min[2]) continue;
            for (let i = offsets[cell]; i < offsets[cell+1]; i++) {
                const id = ids[i], chunk = catalog.chunks[id >>> 16], slot = id & 65535, p = slot * 6, b = chunk.bounds;
                if (id === selected || !chunk.parts[slot] || b[p] > max[0] || b[p+3] < min[0] ||
                    b[p+axis] > max[1] || b[p+axis+3] < min[1] ||
                    b[p+vertical] > max[2] || b[p+vertical+3] < min[2]) continue;
                candidates.push({id, distance: (b[p]+b[p+3]-bounds[0]-bounds[3])**2 +
                    (b[p+1]+b[p+4]-bounds[1]-bounds[4])**2 + (b[p+2]+b[p+5]-bounds[2]-bounds[5])**2});
            }
        }
        if (candidates.length > 160) candidates.sort((a, b) => a.distance - b.distance || a.id - b.id);
        return candidates.slice(0, 160).map(({id}) => id);
    }

    async function readNearby(bounds, id, cancelled) {
        const candidates = nearby(bounds, id), pending = new Map(), rows = new Map();
        for (const candidate of candidates) {
            if (metadata.has(candidate)) rows.set(candidate, metadata.get(candidate));
            else pending.set(catalog.info(candidate).uid, candidate);
        }
        if (pending.size) await attributes.lookupMany(pending.keys(), cancelled, (uid, values) => {
            if (cancelled()) return false;
            const candidate = pending.get(uid), row = identity(values);
            if (values.length) {
                if (metadata.size >= 2048) metadata.delete(metadata.keys().next().value);
                metadata.set(candidate, row);
            }
            rows.set(candidate, row);
            return true;
        });
        return rows;
    }

    async function resolve(id, values, cancelled) {
        if (resolved.has(id)) return resolved.get(id);
        const source = identity(values), object = catalog.info(id);
        if (!source || !object || cancelled()) return null;
        let rootId = id, root = source, bounds = object.bounds;
        let rows = await readNearby(bounds, id, cancelled);
        if (cancelled()) return null;
        for (const [candidate, row] of rows) {
            if (!row || !sameSource(source, row) || !contains(source.path, row.full)) continue;
            if (rootId !== id && row.full.length <= root.full.length) continue;
            rootId = candidate; root = row;
        }
        if (rootId !== id) {
            bounds = catalog.info(rootId).bounds;
            rows = await readNearby(bounds, rootId, cancelled);
        }
        if (cancelled()) return null;
        const members = [rootId];
        if (id !== rootId) members.push(id);
        for (const [candidate, row] of rows) {
            if (candidate !== id && row && sameSource(root, row) && contains(row.path, root.full)) members.push(candidate);
        }
        if (members.length === 1) return null;
        const extent = bounds.slice();
        for (const member of members.slice(1)) {
            const box = catalog.info(member).bounds;
            for (let i = 0; i < 3; i++) {
                extent[i] = Math.min(extent[i], box[i]);
                extent[i+3] = Math.max(extent[i+3], box[i+3]);
            }
        }
        const result = {members, bounds: extent, axis};
        for (const member of members) {
            if (resolved.size >= 256) resolved.delete(resolved.keys().next().value);
            resolved.set(member, result);
        }
        return result;
    }
    return {resolve};
}

if (typeof module === "object" && module.exports) module.exports = createSelectionAssemblies;
