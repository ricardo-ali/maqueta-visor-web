const assert = require("node:assert/strict");
const { createReadStream } = require("node:fs");
const { Readable } = require("node:stream");
const model = require("../src/model.js")();
const planner = require("../src/planner.js")();
const rays = require("../src/geometry_rays.js")();
const loadOcclusion = require("../src/load_occlusion.js")();
const createSelectionAssemblies = require("../src/selection_assembly.js");
const meshes = require("../src/meshes.js")(model, planner, rays);
const procedurals = require("../src/procedural.js")(model, meshes, rays);
const nav = require("../src/scene_view.js");
const filter = require("../src/filter.js")();
const createAttributeReader = require("../src/attributes.js");
const createSearchPreview=require("../src/worker.js");
const buildTriangleTree = require("../src/triangle_index.js");
const catalogCache=require("../src/catalog_cache.js")(model);

function framed(bytes) {
    const descriptor = Buffer.from([0x74, 0x40]);
    const header = Buffer.from([4, 34, 77, 24, ...descriptor, model.checksum(descriptor) >>> 8 & 255]);
    const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
    return Buffer.concat([header, word(bytes.length + 0x80000000), bytes, word(model.checksum(bytes)),
        word(0), word(model.checksum(bytes))]);
}
function chunks(bytes, step) {
    function* pieces() {
        for (let i = 0; i < bytes.length; i += step) yield bytes.subarray(i, i + step);
    }
    return Readable.toWeb(Readable.from(pieces(), { objectMode: false }));
}
function varint(value) {
    const bytes = [];
    for (; value >= 128; value >>>= 7) bytes.push(value & 127 | 128);
    bytes.push(value);
    return Buffer.from(bytes);
}
function field(tag, bytes) {
    return Buffer.concat([varint(tag), varint(bytes.length), bytes]);
}
function fixed(field, value) {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleLE(value);
    return Buffer.concat([varint(field * 8 + 1), bytes]);
}
function point(x, y, z) {
    return Buffer.concat([fixed(1, x), fixed(2, y), fixed(3, z)]);
}
function uidObject(includeMesh = false) {
    const uid = Buffer.from([9, 1, 0, 0, 0, 0, 0, 0, 0]);
    const bounds = Buffer.concat([field(10, point(-5, 3, 2)), field(18, point(9, 6, 12))]);
    const geom = Buffer.from(includeMesh ? [34, 10, 8, 180, 1, 16, 60, 24, 80, 32, 255, 1,
        0xa2, 1, 6, 82, 4, 8, 1, 16, 7] : [0xaa, 1, 8, 82, 2, 8, 90, 82, 2, 8, 12]);
    const part = Buffer.concat([field(18, bounds), geom]);
    return field(26, Buffer.concat([field(10, uid), field(18, part)]));
}
async function checkProcedural() {
    const uid = field(10, Buffer.from([9, 1, 0, 0, 0, 0, 0, 0, 0]));
    const box = field(18, Buffer.concat([field(10, point(12, 10, 4)), field(18, point(2, 4, 2))]));
    const rgba = field(34, Buffer.from([8, 50, 16, 60, 24, 80, 32, 255, 1]));
    const channel = field(170, Buffer.from([82, 3, 8, 128, 1, 88, 7]));
    const aspect=field(34,Buffer.concat([varint(8),varint(17),field(18,Buffer.from("Insulation"))]));
    const entry = Buffer.concat([aspect,field(26,Buffer.concat([uid,field(18,Buffer.concat([box,varint(24),varint(17),rgba,channel]))]))]);
    const { catalog } = await model.readModel(chunks(framed(entry), 13), { retainGeometry: true });
    assert.equal(catalog.proceduralParts, 1);
    assert.deepEqual([...catalog.proceduralBox(0)], [12, 10, 4, 14, 14, 6]);
    const sample = catalog.sample(1, true);
    assert.deepEqual(sample.info(0), catalog.info(0));
    assert.deepEqual(sample.geometryRows, catalog.geometryRows);
    assert.deepEqual(sample.proceduralBoxes, catalog.proceduralBoxes);
    assert.deepEqual(sample.geometryAspects, catalog.geometryAspects);
    const projection = planner.buildProjection(catalog, 1);
    const plan = meshes.plan(projection, planner.fitCamera(projection.frame, 360, 300), 0);
    const [group] = plan.groups;
    assert.equal(group.path, "proceduralnodes/7.bytes");
    assert.equal(catalog.aspects.get(17),"Insulation");
    const [partKey, pipe]=group.parts.entries().next().value;
    const queued=[...meshes.backgroundGroups({...plan,curveExtra:[{...group,parts:new Map([
        [partKey,pipe],["second-fitting",{...pipe,partId:2}]
    ])}]},()=>false)].flat();
    assert.deepEqual(queued.flatMap(job=>[...job.parts.keys()]),[partKey,"second-fitting"]);
    const planAt=distance=>{
        const size={width:360,height:300},fov=60,angles={yaw:Math.PI,pitch:0};
        const camera={...size,x:13,y:12,z:5,span:2*(distance+2)*size.width/size.height*Math.tan(Math.PI/6)};
        const frustum=nav.sceneFrustum(camera,angles,size,fov,projection.frame);
        return meshes.plan(projection,{...camera,frustum},0).groups[0].parts.values().next().value;
    };
    assert.equal(planAt(29).near,true);
    assert.equal(planAt(31).near,false);
    assert.equal(meshes.plan(projection,planner.fitCamera(projection.frame,360,300),0,0,null,null,0,null,0,new Set([17])).groups.length,0);
    async function cylinder(x, selected = group) {
        const command = field(26, Buffer.concat([field(18, point(0, 0, Math.PI / 2)), field(26, point(x, 10, 5)),
            field(258, Buffer.concat([fixed(111, 2), fixed(112, 4)]))]));
        const bytes = framed(field(10, Buffer.concat([uid, command])));
        const node = await procedurals.readNode({ size: bytes.length, stream: () => chunks(bytes, 11) });
        return procedurals.pack(node, selected, plan);
    }
    const batch = await cylinder(13);
    assert.equal(batch.parts, 1);
    assert.equal(batch.omitted, 0);
    assert.equal(batch.opaque, batch.indices.length);
    assert.ok(batch.indices.length / 3 > 40);
    assert.ok(batch.vertices.every(Number.isFinite));
    assert.ok(batch.normals.some(n => Math.abs(n) > .9));
    const elbow=field(26,Buffer.concat([field(26,point(12,10,6)),
        field(354,Buffer.concat([fixed(111,Math.PI/2),fixed(112,2),fixed(113,2),fixed(114,1.5)]))]));
    const arcFile=framed(field(10,Buffer.concat([uid,elbow])));
    const arc=await procedurals.readNode({size:arcFile.length,stream:()=>chunks(arcFile,19)});
    const arcParts=new Map([...group.parts].map(([id,part])=>[id,{...part,bounds:[12,9,4.5,15,12,7.5]}]));
    const bend=procedurals.pack(arc,{...group,parts:arcParts},plan);
    assert.equal(bend.parts,1);
    assert.equal(bend.omitted,0);
    assert.ok(bend.vertices.every(Number.isFinite)&&bend.normals.every(Number.isFinite));
    const centerline=procedurals.centerline(arc,arc.records.values().next().value,1);
    assert.deepEqual(centerline.first,[12,10,6]);
    assert.deepEqual(centerline.center,[12,12,6]);
    assert.deepEqual(centerline.end,[14,12,6]);
    const segments=batch.vertices.length/12;
    for(let i=0;i<segments*2;i++) {
        const j=i*3;
        assert.ok(Math.abs(batch.normals[j+1])<1e-6);
        const x=batch.vertices[j]+plan.origin[0]-13, z=batch.vertices[j+2]+plan.origin[2]-5;
        assert.ok(x*batch.normals[j]+z*batch.normals[j+2]>.99999);
    }
    assert.deepEqual([...batch.colors.subarray(0, 4)], [50, 60, 80, 255]);
    const rejected = await cylinder(40);
    assert.equal(rejected.parts, 0);
    assert.equal(rejected.omitted, 1);
    const deferred = await cylinder(13, { ...group, triangleLimit: 0 });
    assert.equal(deferred.parts, 0);
    assert.equal(deferred.deferred.size, 1);
    const refined = await cylinder(13, { ...group, parts: deferred.deferred });
    assert.deepEqual(refined.vertices, batch.vertices);
    assert.deepEqual(refined.indices, batch.indices);
}
async function checkMesh() {
    const bytes = framed(uidObject(true));
    const { catalog } = await model.readModel(chunks(bytes, 13), { retainGeometry: true });
    const projection = planner.buildProjection(catalog, 1);
    const camera = planner.fitCamera(projection.frame, 100, 100);
    const plan = meshes.plan(projection, camera, 0);
    assert.equal(plan.parts, 1);
    assert.equal(plan.triangles, 1);
    const [group] = plan.groups;
    assert.equal(group.path, "lod0nodes/7.bytes");
    const words = (...values) => {
        const result = Buffer.alloc(values.length * 4);
        values.forEach((value, i) => result.writeUInt32LE(value, i * 4));
        return result;
    };
    const vertices = Buffer.alloc(9 * 8);
    // Node coordinates are X–Z–Y while this fixture's index uses X–Y–Z.
    [0, 10, 3, 1, 10, 3, 0, 10, 4].forEach((v, i) => vertices.writeDoubleLE(v, i * 8));
    function nodeBytes(lastIndex) {
        return framed(Buffer.concat([words(3, 1, 20, 0, 1, 0, 0, 0, 3, 16, 3, 0, 1, lastIndex,
            2, vertices.length + 4, 3), vertices]));
    }
    const read = bytes => meshes.readNode({ size: bytes.length, stream: () => chunks(bytes, 17) });
    const node = await read(nodeBytes(2));
    const batch = meshes.pack(node, group, plan);
    assert.equal(batch.parts, 1);
    assert.equal(batch.opaque, 3);
    assert.deepEqual([...batch.colors.subarray(0, 4)], [180, 60, 80, 255]);
    assert.ok(batch.indices instanceof Uint16Array);
    assert.deepEqual([...batch.indices], [0, 1, 2]);
    assert.equal(batch.vertices[7] - batch.vertices[1], 1);
    assert.equal(batch.vertices[8], batch.vertices[2]);
    const excludedPart=meshes.pack(node,group,{...plan,clip:[-5,6,8,4,9,12]});
    assert.equal(excludedPart.parts,0);
    assert.equal(excludedPart.omitted,0);
    const crossingPart=meshes.pack(node,group,{...plan,clip:[.2,3,8,2,5,12]});
    assert.deepEqual(crossingPart.indices,batch.indices);
    assert.equal(meshes.plan(projection,camera,0,0,undefined,undefined,0,[50,0,0,51,100,100]).groups.length,0);

    const mixed=new model.Catalog(true);
    mixed.add([0,0,0,5,10,2],[1,0,0,0],2,24,2);
    mixed.addProcedural(1,0xffffffff,101,12,[0,0,0],[1,10,1],0);
    mixed.addProcedural(2,0xffffffff,102,12,[4,0,0],[1,10,1],0);
    const mixedProjection=planner.buildProjection(mixed,2);
    const mixedCamera=planner.fitCamera(mixedProjection.frame,100,100);
    const clipped=meshes.plan(mixedProjection,mixedCamera,0,0,undefined,undefined,0,[0,0,2,2,1,8]);
    assert.deepEqual(clipped.groups.map(({path})=>path),["proceduralnodes/101.bytes"]);
    const malformed = await read(nodeBytes(3));
    assert.throws(() => meshes.pack(malformed, group, plan), /fuera de la malla/);
}
function checkNavigation() {
    const viewport = { width: 1200, height: 800 }, fov = 60;
    const camera = { x: 17, y: 24, z: 8, span: 33 }, angles = { yaw: .55, pitch: .60 };
    const x = 342, y = 275;
    const initial = nav.viewRay(camera, angles, fov, viewport, x, y);
    const sceneAt = (yaw, dx = 0, lens = fov) => ({
        frustum: nav.sceneFrustum({ ...camera, x: camera.x + dx }, { yaw, pitch: angles.pitch }, viewport, lens),
        depth: 10
    });
    const loaded = sceneAt(angles.yaw);
    assert.ok(nav.insideSceneMargin(loaded, sceneAt(angles.yaw + .02, .12)));
    assert.ok(!nav.insideSceneMargin(loaded, sceneAt(angles.yaw, 1)));
    assert.ok(nav.insideSceneMargin(loaded, sceneAt(angles.yaw, 1), 2));
    assert.ok(!nav.insideSceneMargin(loaded, sceneAt(angles.yaw + .16)));
    assert.ok(!nav.insideSceneMargin(loaded, sceneAt(angles.yaw, 0, 45)));
    const resized = { width: 940, height: 800 };
    const adapted = nav.resizeCamera({ ...camera, ...viewport }, resized, true);
    const resizedRay = nav.viewRay(adapted, angles, fov, resized, resized.width / 2, resized.height / 2);
    const centerRay = nav.viewRay(camera, angles, fov, viewport, viewport.width / 2, viewport.height / 2);
    assert.deepEqual(resizedRay.origin, centerRay.origin);
    assert.deepEqual(resizedRay.direction, centerRay.direction);
    const pivot = initial.origin.map((v, i) => v + initial.direction[i] * 14);
    const orbit = nav.moveMouseNavigation(nav.beginMouseNavigation(camera, angles, "orbit", initial, pivot), 40, 17, viewport, .25);
    const moved = nav.viewRay(orbit.camera, orbit.angles, fov, viewport, x, y);
    const displacement = pivot.map((v, i) => v - moved.origin[i]);
    const distance = Math.hypot(...displacement);
    assert.ok(Math.abs(distance - 14) < 1e-9);
    assert.ok(moved.direction.every((v, i) => Math.abs(v * distance - displacement[i]) < 1e-9));
    assert.ok(orbit.angles.yaw > angles.yaw && orbit.angles.pitch > angles.pitch);
    const centered = nav.beginMouseNavigation(camera, angles, "alt-orbit", initial, pivot);
    const alt = nav.moveMouseNavigation(centered, 40, 17, viewport, .25);
    assert.ok(alt.angles.yaw < centered.angles.yaw && alt.angles.pitch < centered.angles.pitch);
    assert.deepEqual([alt.camera.x, alt.camera.y, alt.camera.z], pivot);
    const look = nav.moveMouseNavigation(nav.beginMouseNavigation(camera, angles, "look", initial, pivot), 40, 17, viewport, .75);
    const fixed = nav.viewRay(look.camera, look.angles, fov, viewport, x, y);
    assert.ok(fixed.origin.every((v, i) => Math.abs(v - initial.origin[i]) < 1e-9));
    const pan = nav.moveMouseNavigation(nav.beginMouseNavigation(camera, angles, "pan", initial, pivot), 40, 17, viewport, .5);
    const offset = [pan.camera.x - camera.x, pan.camera.y - camera.y, pan.camera.z - camera.z];
    const dot = (a, b) => a.reduce((total, v, i) => total + v * b[i], 0);
    assert.ok(dot(offset, initial.axes.right) > 0 && dot(offset, initial.axes.up) < 0);
    assert.equal(nav.mouseNavigationMode(2, {}), "look");
    assert.equal(nav.mouseNavigationMode(0, { ctrlKey: true }), "look");
    assert.equal(nav.mouseNavigationMode(1, { ctrlKey: true }), "pan");
    assert.equal(nav.mouseNavigationMode(1, { altKey: true, shiftKey: true }), "alt-orbit");
    assert.equal(nav.mouseWheelTravel(initial, .01, 1, 1), .3);
    assert.equal(nav.mouseWheelTravel(initial, 40, 1, 1), 6);
    assert.equal(nav.mouseWheelTravel(initial, .01, 1, .25), .3);
    assert.equal(nav.mouseWheelTravel({distance:1000}, Infinity, 1, 1), 20);
    assert.equal(nav.wheelDetents(-100, 0, 120), 1);
    assert.equal(nav.wheelDetents(2400, 0, -120), -24);
    assert.equal(nav.wheelDetents(-30, 0), .3);
    assert.equal(nav.wheelDetents(3, 1), -1);
    assert.equal(nav.wheelDetents(-1, 2), 1);
    const closer = { ...camera, x: camera.x - initial.axes.eye[0] * 3, y: camera.y - initial.axes.eye[1] * 3,
        z: camera.z - initial.axes.eye[2] * 3 };
    assert.ok(nav.navigationDepth(closer, angles, viewport, fov, initial.planePoint) < initial.distance);
    const vertices = Float32Array.from([0,0,0, 1,0,0, 0,1,0, 0,0,1, 1,0,1, 0,1,1]);
    const indices = Uint32Array.from([0,1,2, 3,4,5]), partEnds = Uint32Array.from([3,6]);
    const partBounds = new Float32Array(12);
    rays.collectBounds(vertices, partBounds, 0, 0, 9);
    rays.collectBounds(vertices, partBounds, 6, 9, 18);
    const batches = [{ vertices, indices, partEnds, partBounds, opaque: 3, objectIds: Uint32Array.of(0, 22) }];
    const ray = { origin: [.25,.25,5], direction: [0,0,-1] };
    const selection = {};
    assert.equal(rays.nearest(batches, [0,0,0], ray, false, selection), 4);
    assert.equal(selection.objectId, 22);
    assert.equal(rays.nearest(batches, [0,0,0], ray, true, selection), 5);
    assert.equal(selection.objectId, 0);
    assert.equal(rays.nearest(batches, [0,0,0], { ...ray, origin: [.75,.75,5] }, true), Infinity);
    const cutoff=rays.pixelCutoff([0,0,5],[0,0,-1],80,20);
    assert.equal(cutoff([0,0,0,.03,.03,.03],0),true);
    assert.equal(cutoff([0,0,0,1,1,0],0),false);
    assert.equal(cutoff([0,0,4.9,.1,.1,5.1],0),false);
    const raster={forward:[0,0,-1],near:4.5,far:9,cutoff:null};
    assert.equal(rays.nearest(batches,[0,0,0],ray,false,selection,Infinity,null,raster),5);
    assert.equal(selection.objectId,0);
    const snapped={snap:true};
    assert.equal(rays.nearest(batches,[0,0,0],ray,true,snapped,Infinity,[.2,.2,-.1,.3,.3,.1]),5);
    assert.equal(snapped.vertex,undefined);
    const boxes=Float32Array.from(Array.from({length:100},(_,i)=>[i*2,0,0,i*2+1,1,0]).flat());
    const indexed={partBounds:boxes,vertices:Float32Array.from(Array.from({length:100},(_,i)=>[i*2,0,0,i*2+1,0,0,i*2,1,0]).flat()),
        indices:Uint32Array.from({length:300},(_,i)=>i),partEnds:Uint32Array.from({length:100},(_,i)=>(i+1)*3),
        objectIds:Uint32Array.from({length:100},(_,i)=>i),opaque:300};
    const singleBound=Float32Array.of(0,0,0,199,1,0);
    const onePart={...indexed,partBounds:singleBound,partEnds:Uint32Array.of(300),objectIds:Uint32Array.of(4)};
    const triangleTree=buildTriangleTree(onePart.vertices,onePart.indices,singleBound);
    for(let i=0;i<100;i+=3){
        const probe={origin:[i*2+.2,.2,5],direction:[0,0,-1]}, fast={}, slow={};
        assert.equal(rays.nearest([{...indexed,resource:{}}],[0,0,0],probe,true,fast),
            rays.nearest([indexed],[0,0,0],probe,true,slow));
        assert.equal(fast.objectId,i);
        assert.equal(fast.objectId,slow.objectId);
        const linear={snap:true},hierarchy={snap:true};
        assert.equal(rays.nearest([onePart],[0,0,0],probe,true,linear),5);
        assert.equal(rays.nearest([onePart],[0,0,0],probe,true,hierarchy,Infinity,null,null,()=>triangleTree),5);
        assert.deepEqual(hierarchy,linear);
    }
}

function checkLoadOcclusion(){
    const lens={origin:[0,0,0],right:[1,0,0],up:[0,0,1],forward:[0,1,0],horizontal:1,vertical:1,distance:10};
    const wall=(left,right,y)=>[[left,y,-4],[right,y,-4],[right,y,4],[left,y,4]];
    const interior=[-.2,11,-.2,.2,12,.2];
    const facade=loadOcclusion.mask({frustum:lens});
    facade.add(wall(-4,4,8));
    assert.equal(facade.hides(interior),true);
    assert.equal(facade.hides([-.2,7.9,-.2,.2,8.1,.2]),false);
    const doorway=loadOcclusion.mask({frustum:lens});
    doorway.add(wall(-4,-1,8));doorway.add(wall(1,4,8));
    assert.equal(doorway.hides(interior),false);
    const inside=loadOcclusion.mask({frustum:{...lens,origin:[0,9,0]}});
    inside.add(wall(-4,4,8));inside.add(wall(-4,4,15));
    assert.equal(inside.hides(interior),false);
    const ortho=loadOcclusion.mask({frustum:{...lens,parallel:[10,10]}});
    ortho.add(wall(-4,4,8));
    assert.equal(ortho.hides(interior),true);
}

function checkPerspectiveCoverage() {
    const catalog = new model.Catalog();
    catalog.add([1, -.4, -.5, 1.5, .4, .5], [1, 0, 0, 0], 1, 12, 1);
    catalog.add([8, -18, -2, 10, -16, 2], [2, 0, 0, 0], 1, 12, 1);
    catalog.add([0, 14, -2, 1, 16, 2], [3, 0, 0, 0], 1, 12, 1);
    catalog.add([50, -16, -2, 52, -14, 2], [4, 0, 0, 0], 1, 12, 1);
    const projection = planner.buildProjection(catalog, 1);
    const viewport = { width: 1000, height: 700 };
    const angles = { yaw: 0, pitch: 0 };
    const camera = { ...viewport, x: 0, y: 0, z: 0, span: 20 };
    const visible = view => planner.visible(projection, { ...view, frustum: nav.sceneFrustum(view, angles, viewport, 60, projection.frame) }, 5).items;
    const overview = visible(camera);
    const close = visible({ ...camera, y: -14 });
    assert.deepEqual(overview.map(item => item.id).sort(), [0, 1]);
    assert.deepEqual(close.map(item => item.id).sort(), [1]);
    assert.ok(close[0].scale > overview.find(item => item.id === 1).scale);

    const small=new model.Catalog();
    small.add([-.15,0,-.15,.15,.24,.15],[1,0,0,0],1,60,2);
    small.add([.8,0,-.15,1.1,.24,.15],[2,0,0,0],1,2,1);
    const nearProjection=planner.buildProjection(small,1);
    const narrow=position=>{
        const frustum=nav.sceneFrustum(position,angles,viewport,60,nearProjection.frame);
        return planner.visible(nearProjection,{...position,frustum},20,100,null,null,false,rays.curveDetail(frustum.distance)).items;
    };
    assert.deepEqual(narrow(camera).map(item=>item.id),[0]);
    assert.deepEqual(narrow({...camera,y:48}),[]);

    const axes=nav.cameraAxes(angles), eye=[0,0,0];
    assert.equal(rays.clearNearPlane([{partBounds:[-3,-5,-3,3,-4,3]}],eye,axes,.8,1,1),true);
    assert.equal(rays.clearNearPlane([{partBounds:[-.3,-.6,-.3,.3,-.5,.3]}],eye,axes,.8,1,1),false);
    const cutoff=rays.pixelCutoff(eye,[0,-1,0],400,20,0,rays.curveDetail(12));
    assert.equal(cutoff([-.2,-20,-.2,.2,-19,.2],0,false),false);
    const fitting=[-.18,-20,-.18,.18,-19.8,.18];
    assert.equal(cutoff(fitting,0,false),true);
    assert.equal(cutoff(fitting,0,true),false);
}

async function checkExactAttribute() {
    const literal="A*%01", prop=(name,value)=>field(18,Buffer.concat([
        field(10,field(26,Buffer.from(name))),field(18,field(26,Buffer.from(value)))
    ]));
    const uid=n=>`${String(n).padStart(8,"0")}-0000-0000-0000-000000000000`;
    const records=[
        [["Tag",literal],["Notes","línea 1\nlínea 2"],["Optional",""]],
        [["Tag",literal.toLowerCase()],["Notes","línea 1\nlínea 2"]],
        [["Name",literal],["Tag","ABC01"]],
        [["Tag",literal+"x"]]
    ].map((row,i)=>field(10,Buffer.concat([prop("UID",uid(i+1)),...row.map(([name,value])=>prop(name,value))])));
    const data=new Map([
        ["attributeLookupGroups/AttributeLookupMapping.bytes",field(10,Buffer.alloc(0))],
        ["attributeStringStore/attributeStringStore.bytes",Buffer.alloc(0)],
        ["attributeLookupGroups/0.bytes",field(18,Buffer.concat(records))]
    ]);
    let groupReads=0;
    const reader=createAttributeReader(model,async path=>{
        if(path.endsWith("/0.bytes"))groupReads++;
        const bytes=data.get(path);
        return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    });
    const found=[], notes=[];
    await reader.scan({...filter.exactAttribute("Tag",literal),onMatch:(id,visit)=>{
        found.push(id);
        visit((name,read)=>{if(name==="Notes")notes.push(read());});
    }},new AbortController().signal,()=>{});
    assert.deepEqual(found,[uid(1),uid(2)]);
    assert.deepEqual(notes,["línea 1\nlínea 2","línea 1\nlínea 2"]);
    const empty=[];
    await reader.scan(filter.exactAttribute("Optional",""),new AbortController().signal,rows=>empty.push(...rows));
    assert.deepEqual(empty.map(row=>row.uid),[uid(1)]);
    const indexed=[];
    await reader.scan({exact:{name:"tag",value:literal.toLowerCase()}},new AbortController().signal,rows=>indexed.push(...rows));
    assert.deepEqual(indexed.map(row=>row.uid),found);
    assert.deepEqual(indexed.map(row=>row.values.find(([name])=>name==="Notes")[1]),notes);
    const exactRows=[];
    await reader.scan({exact:{name:"tag",value:literal.toLowerCase()},explain:()=>new Set(["tag"])},
        new AbortController().signal,rows=>exactRows.push(...rows));
    assert.deepEqual(exactRows.map(row=>row.matching),[[["Tag",literal]],[["Tag",literal.toLowerCase()]]]);
    let membership;
    await reader.scan({exact:{name:"tag",value:"unused"}},new AbortController().signal,()=>{},1,{recordMembership:(id,value)=>{membership=value;}});
    assert.ok(reader.mayContain(membership,literal.toLowerCase()));
    assert.deepEqual(new Set(JSON.parse(membership)),new Set(["abc01",literal.toLowerCase(),literal.toLowerCase()+"x"]));
    assert.ok(reader.mayContain(membership,"abc01"));
    assert.ok(!reader.mayContain(membership,"definitely missing"));
    assert.ok(!reader.mayContain("",""));
    const values=new Set([literal.toLowerCase(),"abc01"]), batchMatches=[];
    await reader.scan({exact:{name:"tag",values},explain:()=>new Set(["tag"])},
        new AbortController().signal,rows=>batchMatches.push(...rows));
    assert.deepEqual(batchMatches.map(row=>row.uid),[uid(1),uid(2),uid(3)]);
    assert.ok(reader.exactMembership(values)(membership));
    assert.ok(!reader.exactMembership(new Set(["definitely missing"]))(membership));
    assert.ok(reader.exactMembership(values)("~*"),"Las representaciones dañadas requieren leer el grupo.");
    const simple=[],byGroup=[];
    let textIndex;
    await reader.scan({fields:new Set(["tag"]),simple:{value:"abc%01",matches:filter.textMatch("abc%01",true)}},
        new AbortController().signal,rows=>simple.push(...rows),1,{recordMembership:(id,mask)=>{textIndex=mask;}});
    assert.deepEqual(simple,[{uid:uid(3),matching:[["Tag","ABC01"]]}]);
    const condition=(field,value)=>({field,op:"Igual",value,literal:true});
    const tree={join:"OR",children:[{join:"AND",children:[condition("Tag","ABC01"),condition("Name","ausente")]},
        {join:"AND",children:[condition("Name",literal),condition("Tag","ABC01")]}]};
    const explained=[];
    await reader.scan({...filter.compile(tree),explain:filter.explain(tree)},new AbortController().signal,rows=>explained.push(...rows));
    assert.deepEqual(explained,[{uid:uid(3),matching:[["Name",literal],["Tag","ABC01"]]}]);
    assert.ok(reader.mayContainText(textIndex,"abc%01"));
    assert.ok(!reader.mayContainText(textIndex,"zzzzzz"));
    const readsBefore=groupReads;
    await reader.lookupMany([uid(1),uid(2)],()=>false,(uid,values)=>{byGroup.push([uid,values]);return true;});
    assert.equal(groupReads-readsBefore,1);
    assert.equal(byGroup.length,2);
    const journal=new Map(), reused=[];
    const optional={...filter.exactAttribute("Optional",""),exact:{name:"optional",value:""}};
    await reader.scan(optional,new AbortController().signal,()=>{},1,{record:(id,matches)=>journal.set(id,matches)});
    const before=groupReads;
    await reader.scan(optional,new AbortController().signal,rows=>reused.push(...rows),1,{lookup:id=>journal.get(id)});
    assert.equal(groupReads,before);
    assert.equal(reused[0].uid,uid(1));
    const names=Array.from({length:600},(_,i)=>"equipo-"+(1000+i));
    const uniqueRecords=names.map((value,i)=>field(10,Buffer.concat([prop("UID",uid(i+1)),prop("Name",value)])));
    data.set("attributeLookupGroups/0.bytes",field(18,Buffer.concat(uniqueRecords)));
    reader.reset();
    const foundUnique=[];
    await reader.scan({exact:{name:"name",value:names[143]}},new AbortController().signal,rows=>foundUnique.push(...rows),1,
        {recordMembership:(id,packed)=>{membership=packed;}});
    assert.equal(foundUnique[0].uid,uid(144));
    assert.ok(membership.startsWith("~")&&names.every(name=>reader.mayContain(membership,name)));
    assert.ok(!reader.mayContain(membership,"equipo-no-registrado"));
}

async function checkSelectionAssemblies() {
    const catalog = new model.Catalog();
    const boxes = [
        [0,0,0,3,3,3],
        [0,-.01,0,1,1,1],
        [2,2,2,3,3.01,3],
        [0,0,0,3,3,3],
        [0,0,0,3,3,3],
        [20,20,0,23,23,3]
    ];
    for (const [id, bounds] of boxes.entries()) catalog.add(bounds, [id+1,0,0,0], 1, 8, 0);
    const keys = [
        ["Equipo-X","Proyecto\\Equipos","sector-a.upvc"],
        ["Equipo-X","Proyecto\\Equipos\\Equipo-X","sector-a.upvc"],
        ["Salida","Proyecto/Equipos/Equipo-X/Accesorios","sector-a.upvc"],
        ["Equipo-X","Proyecto\\Piping","sector-a.upvc"],
        ["Equipo-X","Proyecto\\Equipos\\Equipo-X","sector-b.upvc"],
        ["Equipo-X","Proyecto\\Equipos","sector-a.upvc"]
    ];
    const rows = keys.map(([name,path,file])=>[["Name",name],["System Path",path],["UPVC FileName",file]]);
    const values = new Map(rows.map((row,id)=>[catalog.info(id).uid,row]));
    let lookups=0;
    const attributes = {async lookupMany(uids, cancelled, visit) {
        lookups++;
        for (const uid of uids) if (cancelled() || !visit(uid,values.get(uid))) return;
    }};
    for (const id of [0,1,2]) {
        const finder=createSelectionAssemblies(planner.buildProjection(catalog,1),attributes);
        const result=await finder.resolve(id,rows[id],()=>false);
        assert.deepEqual([...result.members].sort(),[0,1,2]);
        assert.deepEqual(result.bounds,[0,-.01,0,3,3.01,3]);
        const oldLookups=lookups;
        assert.equal(await finder.resolve(1,rows[1],()=>false),result);
        assert.equal(lookups,oldLookups);
        assert.equal(await finder.resolve(3,rows[3],()=>false),null);
        assert.equal(await finder.resolve(4,rows[4],()=>false),null);
        assert.equal(await finder.resolve(5,rows[5],()=>false),null);
    }
}

async function run(modelPath) {
    await checkSelectionAssemblies();
    const needles = Array.from({length:198}, (_, index) => "ptc-ba-"+index.toString().padStart(4,"0"))
        .concat("cañería", "a%b");
    const containsAny = filter.compile({join:"OR", children:needles.map(value=>({field:"Name",op:"Contiene",value,literal:true}))});
    const texts = ["vacío","ptc-ba-0000","x ptc-ba-0197 y","abc","x a%b y","cañerías","ptc-ba-019","",undefined];
    for(const value of texts) {
        assert.equal(containsAny.test({name:value}), needles.some(needle=>(value??"").includes(needle)));
    }
    const wildcards = filter.compile({join:"OR",children:needles.map(value=>({field:"Name",op:"Contiene",value}))});
    assert.equal(wildcards.test({name:"abc"}), true);
    assert.equal(wildcards.test({name:"ptc-ba-019"}), false);
    checkPerspectiveCoverage();
    checkLoadOcclusion();
    const ranking=new model.Catalog();
    for(let id=0;id<500;id++)ranking.add([0,0,0,id,1,1],[id+1,0,0,0],1,12,1);
    const preview=createSearchPreview(ranking,1);
    for(let id=0;id<ranking.count;id++)preview.offer(id,[["Material",String(id)]]);
    assert.deepEqual(preview.snapshot().map(item=>item.id),Array.from({length:250},(_,i)=>499-i));
    assert.equal(preview.snapshot(),undefined);
    const camera={x:1,y:2,z:3,span:15,width:720,height:450}, angles={yaw:.3,pitch:.6}, testViewport=camera;
    const move=(horizontal,vertical,mode)=>nav.moveKeyboardCamera(camera,angles,testViewport,60,horizontal,vertical,.05,mode,1,10);
    const eye=(pose,heading)=>nav.viewRay(pose,heading,60,testViewport,360,225).origin;
    const look=move(1,0,"look");
    assert.ok(look.angles.yaw>angles.yaw);
    assert.ok(eye(look.camera,look.angles).every((v,i)=>Math.abs(v-eye(camera,angles)[i])<1e-10));
    assert.ok(move(0,-1,"travel").camera.z<camera.z);
    assert.ok(move(0,-1,"pan").camera.z>camera.z);
    await checkExactAttribute();
    assert.equal(model.checksum(new Uint8Array()), 0x02cc5d05);
    const readUint = bytes => new model.Message(new DataView(bytes.buffer, bytes.byteOffset, bytes.length), 0, bytes.length).varint();
    for (const value of [0, 127, 128, 0x3fff, 0x4000, 0x1fffff, 0x200000, 0xfffffff, 0x10000000, 0x80000000, 0xffffffff]) {
        assert.equal(readUint(Buffer.from(varint(value))), value);
    }
    for (const bytes of [[128], [128, 128, 128, 128, 16], [128, 128, 128, 128, 128, 0]]) {
        assert.throws(() => readUint(Uint8Array.from(bytes)), /Varint/);
    }
    const expected = Buffer.from("abcdabcdabcdtail!");
    const packed = Buffer.concat([Buffer.of(0x44), Buffer.from("abcd"), Buffer.of(4, 0, 0x50), Buffer.from("tail!")]);
    const rawFrame = framed(expected);
    const blockHeader = Buffer.alloc(4);
    blockHeader.writeUInt32LE(packed.length);
    const blockHash = Buffer.alloc(4);
    blockHash.writeUInt32LE(model.checksum(packed));
    const compressedFrame = Buffer.concat([rawFrame.subarray(0, 7), blockHeader, packed, blockHash, rawFrame.subarray(-8)]);
    const decoded = [];
    await model.decodeFrame(chunks(compressedFrame, 2), bytes => decoded.push(Buffer.from(bytes)));
    assert.deepEqual(Buffer.concat(decoded), expected);
    const source = framed(uidObject());
    const catalogSource=await model.readModel(chunks(source,11),{retainGeometry:true});
    const projected=planner.buildProjection(catalogSource.catalog);
    const encoded=await catalogCache.encode(projected).arrayBuffer();
    const restored=catalogCache.decode(encoded);
    assert.deepEqual(restored.catalog.info(0),projected.catalog.info(0));
    assert.deepEqual(restored.catalog.geometryRows,projected.catalog.geometryRows);
    assert.deepEqual(restored.catalog.proceduralBoxes,projected.catalog.proceduralBoxes);
    assert.deepEqual(restored.ids,projected.ids);
    assert.throws(()=>catalogCache.decode(encoded.slice(0,-1)));
    for (const step of [1, 3, 37, 1000]) {
        const { catalog } = await model.readModel(chunks(source, step));
        assert.equal(catalog.count, 1);
        assert.deepEqual(catalog.info(0), { uid: "00000001-0000-0000-0000-000000000000",
            parts: 1, triangles: 12, flags: 2, bounds: [-5, 3, 2, 4, 9, 14] });
    }
    const modified = Buffer.from(source);
    modified[15] ^= 1;
    await assert.rejects(model.readModel(chunks(modified, 7)), /integridad/);
    await assert.rejects(model.readModel(chunks(source.subarray(0, -3), 9)), /terminó/);
    // When moving into a camera far from a box's centre, the broad box must
    // survive the spatial grid's conservative cell culling.
    const catalog = new model.Catalog();
    catalog.add([0, 0, 0, 100, 2, 2], [1, 0, 0, 0], 1, 12, 2);
    catalog.add([1, 0, 0, 1.05, 0.05, 1], [2, 0, 0, 0], 1, 5, 1);
    const projection = planner.buildProjection(catalog, 1);
    const view = { x: 99, y: 1, span: 2, width: 100, height: 100 };
    assert.deepEqual(planner.visible(projection, view, 1).items.map(item => item.id), [0]);
    assert.equal(planner.visible(projection, { ...view, x: 1 }, 5).items.length, 1);
    const options = { workers: 1, latency: 20, trianglesPerMs: 100 };
    const items = [{ id: 0, weight: 12, distance: 1, triangles: 0, parts: 1 },
        { id: 1, weight: 1, distance: 0, triangles: 1000, parts: 1 }];
    const frames = [{ name: "Antes", dwell: 30, items, eligible: 2 },
        { name: "Después", dwell: 50, items: [items[0]], eligible: 1 }];
    const center = planner.simulate(frames, options, "near");
    const visual = planner.simulate(frames, options, "area");
    assert.equal(center.cancelled, 1);
    assert.equal(visual.frames[1].ready, 1);
    assert.ok(center.coverage < visual.coverage);
    await checkMesh();
    await checkProcedural();
    checkNavigation();
    const details = meshes.refinementGroups([
        { path: "offline", part: { id: "a", count: 1 } },
        { path: "resident", part: { id: "b", count: 4 } },
        { path: "resident", part: { id: "c", count: 6 } },
        { path: "resident", part: { id: "d", count: 1 } }
    ], path => path === "resident", 8, 1);
    assert.deepEqual([...details.get("resident").parts.keys()], ["b"]);
    const checks = "PASS lectura de geometría, refinamiento, pivote, mirada, paneo y selección de superficie para navegar.";
    if (modelPath) {
        const start = performance.now();
        let previewMs = null;
        const result = await model.readModel(Readable.toWeb(createReadStream(modelPath, { highWaterMark: 1024 * 1024 })),
            { preview: () => { previewMs = performance.now() - start; } });
        const readMs = performance.now() - start;
        const time = performance.now();
        const grid = planner.buildProjection(result.catalog);
        const gridMs = performance.now() - time;
        const baseline = planner.fitCamera(grid.frame, 1100, 720);
        const route = planner.sampleRoute(grid, baseline, 5, 2500);
        const options = { workers: 2, latency: 18, trianglesPerMs: 400 };
        const performanceRows = ["near", "area"].map(policy => {
            const { frames, ...summary } = planner.simulate(route, options, policy);
            return { policy, ...summary, frames: frames.map(({ series, ...frame }) => frame) };
        });
        return { checks, bytes: result.stats.bytes, decoded: result.stats.decoded,
            objects: result.catalog.count, parts: result.catalog.parts, previewMs, readMs, gridMs,
            projection: grid.axis === 1 ? "X–Y" : "X–Z", simulation: performanceRows };
    }
    return { checks };
}
if (require.main === module) {
    run(process.argv[2]).then(result => console.log(JSON.stringify(result, null, 2)))
        .catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = run;
