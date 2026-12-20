import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// Swift's Windows build system can leave a second copy of a test resource
// bundle plist next to Package.swift. Never infer this from the filename alone.
export async function swiftTestDuplicate(root:string, path:string):Promise<boolean> {
  if (!/^(?:[\w.-]+\/)*Info\.plist$/.test(path)) return false;
  try {
    const dir=dirname(join(root,path));
    const file=join(root,path);
    const stat=await lstat(file);
    if (!stat.isFile() || stat.size>4096 || !(await lstat(join(dir,'Package.swift'))).isFile()) return false;
    const data=await readFile(file);
    const xml=data.toString('utf8').replace(/>\s+</g,'><').trim();
    const bundle=/<key>CFBundleName<\/key><string>([\w.-]+_[\w.-]+Tests)<\/string>/.exec(xml)?.[1];
    const id=/<key>CFBundleIdentifier<\/key><string>([\w.-]+\.resources)<\/string>/.exec(xml)?.[1];
    const language=/<key>CFBundleDevelopmentRegion<\/key><string>([\w-]+)<\/string>/.exec(xml)?.[1];
    if (!bundle || !id || !language) return false;
    const expected = '<?xml version="1.0" encoding="UTF-8"?>' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' +
      '<plist version="1.0"><dict>' +
      `<key>CFBundleDevelopmentRegion</key><string>${language}</string>` +
      `<key>CFBundleIdentifier</key><string>${id}</string>` +
      '<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>' +
      `<key>CFBundleName</key><string>${bundle}</string>` +
      '<key>CFBundlePackageType</key><string>BNDL</string></dict></plist>';
    if (xml!==expected) return false;

    const build=join(dir,'.build');
    if (!(await lstat(build)).isDirectory()) return false;
    const prefix='pi-'+process.platform;
    const scratch=(await readdir(build)).filter(name=>name.startsWith(prefix+'-') &&
      /^[a-zA-Z0-9]{6}$/.test(name.slice(prefix.length+1)));
    for (const folder of [prefix,'',...scratch]) {
      const subdir=folder ? ['.build',folder,'out','Products'] : ['.build','out','Products'];
      let products=dir;
      let valid=true;
      for (const part of subdir) {
        products=join(products,part);
        if (!(await lstat(products).catch(()=>null))?.isDirectory()) {valid=false;break;}
      }
      if (!valid) continue;
      for (const config of await readdir(products,{withFileTypes:true})) {
        if (!config.isDirectory()) continue;
        const output=join(products,config.name,bundle+'.bundle');
        if (!(await lstat(output).catch(()=>null))?.isDirectory()) continue;
        const copy=join(output,'Info.plist');
        const other=await lstat(copy).catch(()=>null);
        if (other?.isFile() && other.size===data.length && data.equals(await readFile(copy))) return true;
      }
    }
  } catch { /* Missing or inaccessible evidence is not an exclusion. */ }
  return false;
}
