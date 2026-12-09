function createUncompressedAvi({width,height,fps,frameCount,writer,signal}){
    const stride=Math.ceil(width*3/4)*4, frameBytes=stride*height, frameChunk=frameBytes+8;
    const listSize=4+frameChunk*frameCount, indexBytes=16*frameCount;
    function binary(length,fill){
        const bytes=new Uint8Array(length), view=new DataView(bytes.buffer);
        const word=(at,value)=>view.setUint32(at,value,true), short=(at,value)=>view.setUint16(at,value,true);
        const name=(at,value)=>{for(let i=0;i<4;i++)bytes[at+i]=value.charCodeAt(i);};
        fill(word,short,name);return bytes;
    }
    const chunk=(type,size)=>binary(8,(word,short,name)=>{name(0,type);word(4,size);});
    const list=(type,size)=>[chunk("LIST",size+4),binary(4,(word,short,name)=>name(0,type))];
    const main=binary(56,(word)=>{
        word(0,Math.round(1e6/fps));word(4,frameChunk*fps);word(12,16);word(16,frameCount);
        word(24,1);word(28,frameBytes);word(32,width);word(36,height);
    });
    const stream=binary(56,(word,short,name)=>{
        name(0,"vids");name(4,"DIB ");word(20,1);word(24,fps);word(32,frameCount);word(36,frameBytes);
        word(40,0xffffffff);short(52,width);short(54,height);
    });
    const bitmap=binary(40,(word,short)=>{
        word(0,40);word(4,width);word(8,height);short(12,1);short(14,24);word(20,frameBytes);
    });
    const streamSize=8+stream.length+8+bitmap.length, headersSize=8+main.length+12+streamSize;
    const size=4+12+headersSize+8+listSize+8+indexBytes;
    if(size>=2**32)throw new Error("El AVI sin compresión supera 4 GiB. Reducí el tamaño, la duración o los fotogramas por segundo.");
    if(!writer&&size>64*1024*1024)throw new Error("Marcá Guardar directamente en un archivo para exportar este AVI.");
    const prefix=binary(12,(word,short,name)=>{name(0,"RIFF");word(4,size);name(8,"AVI ");});
    const pending=[];
    const write=data=>writer?writer.write(data):pending.push(data);
    write(new Blob([prefix,...list("hdrl",headersSize),chunk("avih",main.length),main,...list("strl",streamSize),
        chunk("strh",stream.length),stream,chunk("strf",bitmap.length),bitmap,...list("movi",listSize-4)]));
    const frameHeader=chunk("00db",frameBytes);
    let count=0;
    return {
        async encode(canvas,index){
            if(index!==count)throw new Error("El AVI recibió fotogramas fuera de orden.");
            if(writer)await writer.drain();
            signal?.throwIfAborted();
            const pixels=canvas.getContext("2d").getImageData(0,0,width,height).data, bgr=new Uint8Array(frameBytes);
            for(let row=0;row<height;row++){
                let from=(height-row-1)*width*4,to=row*stride;
                for(let col=0;col<width;col++,from+=4,to+=3){
                    bgr[to]=pixels[from+2];bgr[to+1]=pixels[from+1];bgr[to+2]=pixels[from];
                }
            }
            write(new Blob([frameHeader,bgr]));count++;
        },
        finish(){
            if(count!==frameCount)throw new Error("El AVI recibió un número incompleto de fotogramas.");
            const index=binary(indexBytes,(word,short,name)=>{
                for(let i=0,at=0;i<count;i++,at+=16){
                    name(at,"00db");word(at+4,16);word(at+8,4+frameChunk*i);word(at+12,frameBytes);
                }
            });
            write(new Blob([chunk("idx1",indexBytes),index]));
            return writer?null:new Blob(pending,{type:"video/x-msvideo"});
        },
        close(){}
    };
}
