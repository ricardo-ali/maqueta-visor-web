function reviewBitrate(width,height,fps,quality){
    const rate={maximum:.48,high:.24,low:.11,fast:.04}[quality]??.24;
    return Math.max(quality==="fast"?180000:quality==="low"?400000:1500000,Math.round(width*height*fps*rate));
}
function waitForVideoQueue(encoder, signal) {
    if (encoder.encodeQueueSize < 8) return;
    if (!("ondequeue" in encoder)) return encoder.flush();
    return new Promise((resolve, reject) => {
        const cleanup=()=>{
            encoder.removeEventListener("dequeue", dequeue);
            signal?.removeEventListener("abort", abort);
        };
        const dequeue=()=>{
            if (encoder.encodeQueueSize >= 8 && encoder.state !== "closed") return;
            cleanup(); resolve();
        };
        const abort=()=>{cleanup();reject(signal.reason);};
        encoder.addEventListener("dequeue", dequeue);
        signal?.addEventListener("abort", abort, {once:true});
        if(signal?.aborted)abort();
        else dequeue();
    });
}

function videoFileWriter(stream) {
    let pending=Promise.resolve(), bytes=0, failure, committed=false;
    function write(data, position) {
        const size=data.size??data.byteLength;
        bytes+=size;
        pending=pending.then(async()=>{
            if(!failure)await stream.write(position==null?data:{type:"write",position,data});
        }).catch(error=>{failure??=error;}).finally(()=>{bytes-=size;});
    }
    async function drain(force=false) {
        if(force||bytes>=4*1024*1024)await pending;
        if(failure)throw failure;
    }
    return {write,drain,
        async commit(signal){await drain(true);signal?.throwIfAborted();await stream.close();committed=true;},
        async abort(){if(!committed)await stream.abort().catch(()=>{});}
    };
}

async function createReviewEncoder({width,height,fps,frameCount,format,quality,signal,writer,session}) {
    if(format==="avi")return createUncompressedAvi({width,height,fps,frameCount,writer,signal});
    if(format==="hevc-slow")return localHevcEncoder({width,height,fps,frameCount,signal,writer,session});
    if(format==="mp4"||format==="hevc")return createMp4Encoder({width,height,fps,frameCount,quality,signal,writer,hevc:format==="hevc"});
    if (!window.VideoEncoder || !window.VideoFrame) throw new Error("Este navegador no admite exportar video sin conexión.");
    const base = { width, height, framerate: fps, bitrate: reviewBitrate(width,height,fps,quality),
        latencyMode: quality==="fast"?"realtime":"quality", alpha: "discard" };
    let codec, config;
    for (const [format, id] of [["vp09.00.41.08", "V_VP9"], ["vp8", "V_VP8"]]) {
        const candidate = await VideoEncoder.isConfigSupported({ ...base, codec: format }).catch(() => null);
        if (candidate?.supported) { codec = id; config = candidate.config; break; }
    }
    if (!config) throw new Error("Este navegador no dispone de un codificador VP9 ni VP8.");

    const sumBytes = parts => parts.reduce((n, part) => n + part.byteLength, 0);
    function integer(value, bytes = 1) {
        while (value >= 256 ** bytes) bytes++;
        const result = new Uint8Array(bytes);
        for (let i = bytes - 1; i >= 0; i--) { result[i] = value % 256; value = Math.floor(value / 256); }
        return result;
    }
    function header(id, length) {
        let width = 1;
        while (length >= 2 ** (7 * width) - 1) width++;
        return [integer(id), integer(length + 2 ** (7 * width), width)];
    }
    function element(id, ...parts) { return [...header(id, sumBytes(parts)), ...parts]; }
    const text = value => new TextEncoder().encode(value);
    function num(id, value) { return element(id, integer(value)); }
    const name = text("Planta Minima");
    const duration = new Uint8Array(8);
    new DataView(duration.buffer).setFloat64(0, frameCount * 1000 / fps);
    const fileHeader = element(0x1a45dfa3, ...num(0x4286, 1), ...num(0x42f7, 1), ...num(0x42f2, 4),
        ...num(0x42f3, 8), ...element(0x4282, text("webm")), ...num(0x4287, 2), ...num(0x4285, 2));
    const info = element(0x1549a966, ...num(0x2ad7b1, 1_000_000), ...element(0x4489, duration),
        ...element(0x4d80, name), ...element(0x5741, name));
    const tracks = element(0x1654ae6b, ...element(0xae, ...num(0xd7, 1), ...num(0x73c5, 1),
        ...num(0x83, 1), ...num(0x9c, 0), ...num(0x23e383, Math.round(1e9 / fps)), ...element(0x86, text(codec)),
        ...element(0xe0, ...num(0xb0, width), ...num(0xba, height))));
    const segment = [...info, ...tracks], cuePoints = [];
    let offset = sumBytes(segment), failure, clusterFrames = [], clusterTime = 0, count = 0;
    if(writer){
        const unknownSize=Uint8Array.of(1,255,255,255,255,255,255,255);
        writer.write(new Blob([...fileHeader,integer(0x18538067),unknownSize,...segment]));
        segment.length=0;
    }
    function writeCluster() {
        if (!clusterFrames.length) return;
        const cluster = element(0x1f43b675, ...num(0xe7, clusterTime), ...clusterFrames);
        cuePoints.push(...element(0xbb, ...num(0xb3, clusterTime), ...element(0xb7, ...num(0xf7, 1), ...num(0xf1, offset))));
        offset += sumBytes(cluster);
        if(writer)writer.write(new Blob(cluster));
        else for (const part of cluster) segment.push(part);
        clusterFrames = [];
    }
    const encoder = new VideoEncoder({
        error: error => { failure = error; },
        output(chunk) {
            const timestamp = Math.round(chunk.timestamp / 1000), key = chunk.type === "key";
            if (key) { writeCluster(); clusterTime = timestamp; }
            const relative = timestamp - clusterTime, block = new Uint8Array(4);
            block.set([0x81, (relative >> 8) & 255, relative & 255, key ? 0x80 : 0]);
            const payload = new Uint8Array(chunk.byteLength);
            chunk.copyTo(payload);
            clusterFrames.push(...element(0xa3, block, payload));
            count++;
        }
    });
    encoder.configure(config);
    function check() { if (failure) throw failure; }
    return {
        async encode(canvas, index) {
            check();
            const queued=waitForVideoQueue(encoder,signal);
            if (queued) await queued;
            if(writer)await writer.drain();
            signal?.throwIfAborted();
            check();
            const timestamp = Math.round(index * 1e6 / fps);
            const duration = Math.round((index + 1) * 1e6 / fps) - timestamp;
            const frame = new VideoFrame(canvas, { timestamp, duration });
            try { encoder.encode(frame, { keyFrame: index % (fps * 2) === 0 }); }
            finally { frame.close(); }
        },
        async finish() {
            check();
            await encoder.flush();
            check();
            if (count !== frameCount) throw new Error(`El codificador entregó ${count}/${frameCount} fotogramas.`);
            writeCluster();
            const cues = element(0x1c53bb6b, ...cuePoints);
            if(writer){writer.write(new Blob(cues));return null;}
            const prefix = [...fileHeader, ...header(0x18538067, offset + sumBytes(cues))];
            return new Blob(prefix.concat(segment, cues), { type: "video/webm" });
        },
        close() { if (encoder.state !== "closed") encoder.close(); }
    };
}
