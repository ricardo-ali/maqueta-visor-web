const stylePatterns=new Map([["grava",["#a6947e",1]],["piedra-partida",["#8b877d",2]],["asfalto",["#45484b",3]],
    ["arena",["#c6ad79",4]],["pasto",["#718345",5]],["bosque",["#4b603b",6]],
    ["hormigon",["#a8a5a0",7]],["desierto-patagonia",["#b49675",8]]]);

function styleText(value){return String(value??"").trim().toLowerCase();}
function styleHeading(value){return styleText(value).normalize("NFD").replace(/[\u0300-\u036f]/g,"");}

function spreadsheetStyleRules(rows){
    const header=Array.from(rows[0]??[],styleHeading);
    const index=(...names)=>header.findIndex(value=>names.includes(value));
    const colorColumn=index("color","colour"), conditionColumn=index("condition");
    const native=conditionColumn>=0&&colorColumn>=0;
    const attribute=index("atributo"), value=index("valor");
    if(!native&&(attribute<0||value<0))throw new Error("La hoja de estilos necesita Color y Condition, o Atributo y Valor.");
    const aspect=index("aspect"), pattern=index("pattern","patron"), size=index("patternsize");
    const rules=[];
    for(const [line,row] of rows.entries()){
        if(!line||!row.some(cell=>String(cell??"").trim()))continue;
        const where=`Fila ${line+1}`, source=String(row[pattern]??"").trim().replaceAll("\\","/");
        const name=styleHeading(source.split("/").at(-1)).replace(/\.(png|bmp|jpe?g)$/i,"").replaceAll(" ","-");
        const preset=stylePatterns.get(name);
        if(source&&!preset)throw new Error(`${where}. Patrón no disponible: ${source}.`);
        const writtenSize=String(row[size]??"").trim(), length=writtenSize?Number(writtenSize.replace(",",".")):1;
        if(preset&&(!Number.isFinite(length)||length<.01||length>10000))throw new Error(`${where}. PatternSize debe estar entre 0,01 y 10.000 m.`);
        const hex=String(row[colorColumn]??"").trim().replace(/^#/,"");
        if(native&&!/^(?:[\da-f]{6}|[\da-f]{8})$/i.test(hex))throw new Error(`${where}. Indicá Color como #RRGGBB o #RRGGBBAA.`);
        const rgba=(/^(?:[\da-f]{6}|[\da-f]{8})$/i.test(hex)?hex:(preset?.[0]??"#8fa1ac").slice(1)).match(/../g).map(pair=>parseInt(pair,16)/255);
        let clauses;
        if(native){
            const condition=String(row[conditionColumn]??"").trim();
            if(condition.length>4096||/[\u0000-\u001f?<>!|;"'()[\]{}]/.test(condition))throw new Error(`${where}. Condition solo admite atributo=valor y condiciones unidas por &.`);
            clauses=condition.split("&").map(clause=>{
                const at=clause.indexOf("="), key=styleText(clause.slice(0,at));
                if(at<1||!key||key.includes("*")||clause.lastIndexOf("=")!==at)throw new Error(`${where}. Revisá Condition.`);
                return [key,styleText(clause.slice(at+1))];
            });
        }else{
            if(!styleText(row[attribute]))throw new Error(`${where}. Indicá Atributo.`);
            clauses=[[styleText(row[attribute]),styleText(row[value])]];
        }
        const material=[...rgba.slice(0,3),preset?.[1]??0,rgba[3]??1];
        if(preset)material[8]=length;
        if(native&&rgba[3]!=null)material[10]=true;
        const specific=String(row[aspect]??"").trim();
        rules.push({clauses,aspect:specific,glob:native,style:material});
    }
    if(!rules.length)throw new Error("La hoja no contiene reglas aplicables.");
    return {rules,first:native};
}

async function readSpreadsheetStyles(file){
    let rows=await workbookRows(file);
    if(!rows[0]?.some(value=>["condition","atributo"].includes(styleHeading(value)))&&/\.(xlsx|xml)$/i.test(file.name??"")){
        const [named]=await workbookRows(file,["Reglas"]);
        if(named?.length)rows=named;
    }
    return spreadsheetStyleRules(rows);
}

function compileSpreadsheetStyles(rules,first){
    const fields=new Set(), literal=new Map(), general=[];
    rules.forEach(({clauses,aspect,glob},id)=>{
        const terms=clauses.map(([field,value])=>{
            fields.add(field);
            if(!glob||!value.includes("*"))return {field,value};
            const match=createFilterEngine().textMatch(value.replaceAll("%","\u0001"));
            const memo=new Map();
            return {field,test:actual=>{
                if(actual==null)return false;
                if(memo.has(actual))return memo.get(actual);
                const result=match(actual.replaceAll("%","\u0001"));
                if(memo.size<4096)memo.set(actual,result);
                return result;
            }};
        });
        const entry={id,aspect,terms};
        const anchor=terms.find(term=>!term.test);
        if(!anchor){general.push(entry);return;}
        let values=literal.get(anchor.field);
        if(!values)literal.set(anchor.field,values=new Map());
        const matches=values.get(anchor.value)??[];
        if(!matches.length)values.set(anchor.value,matches);
        matches.push(entry);
    });
    function match(row){
        let matches;
        function check({id,aspect,terms}){
            if(terms.every(term=>term.test?term.test(row[term.field]):row[term.field]===term.value)){
                matches??=Object.create(null);
                const old=matches[aspect];
                if(old===undefined||(first?id<old:id>old))matches[aspect]=id;
            }
        }
        for(const [field,table] of literal)for(const entry of table.get(row[field])??[])check(entry);
        for(const entry of general)check(entry);
        return matches?Object.values(matches).sort((a,b)=>first?a-b:b-a):null;
    }
    return {fields,match};
}

function aspectStyleRows(rows){
    if(rows.length===1&&rows[0][0]==="")return rows[0][1];
    const wrapper=[0,0,0,0,1];wrapper[9]=rows;
    return wrapper;
}

function materialForAspect(value,aspect,id){
    if(!value?.[9])return value;
    for(const [name,material] of value[9])if(name===""||name===aspect||name===id)return material;
}

if(typeof module==="object"&&module.exports)module.exports={spreadsheetStyleRules,compileSpreadsheetStyles,aspectStyleRows,materialForAspect};
