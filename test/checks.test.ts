import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repo } from './fixtures/repo.ts';
import { discoverChecks } from '../src/checks.ts';

const swift = 'swift test --package-path Packages/GolfCore';
const ios = 'xcodebuild test -project Golf.xcodeproj -scheme Golf -destination "platform=iOS Simulator,id=$SIMULATOR_UDID"';

test('greenfield Swift and multiline Xcode checks are independent proposals',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const source='Run `'+swift+'`\n'+ios.replaceAll(' -',' \\\n  -');
  const checks=await discoverChecks(f.root,source,{});
  assert.deepEqual(checks.unit,{executable:'swift',argv:['test','--package-path','Packages/GolfCore']});
  assert.deepEqual(checks.ios,{executable:'xcodebuild',argv:['test','-project','Golf.xcodeproj','-scheme','Golf','-destination','platform=iOS Simulator,id=$SIMULATOR_UDID']});
  const unit={executable:'custom',argv:[]};
  assert.deepEqual(await discoverChecks(f.root,source,{unit}),{unit,ios:checks.ios});
  const workspace=ios.replace('-project Golf.xcodeproj','-workspace Golf.xcworkspace');
  assert.equal((await discoverChecks(f.root,workspace,{})).ios?.argv[1],'-workspace');
  assert.deepEqual(await discoverChecks(f.root,workspace+'\n'+ios,{ios:unit}),{ios:unit});
  assert.deepEqual(await discoverChecks(f.root,workspace+'\n'+ios,{}),{});
});

test('Swift discovery rejects shell text, escapes and ambiguous package paths',async t=>{
  const f=await repo(); t.after(f.cleanup);
  for(const source of [swift+' && echo bad',swift+'\nswift test',swift+'/../Outside',ios+'; echo bad',
    ios.replace('Golf.xcodeproj','../Golf.xcodeproj'),ios.replace('$SIMULATOR_UDID','$(id)'),ios.replace('$SIMULATOR_UDID','deadbeef'),
    ...['/tmp','C:/tmp','--help','a//b','$(id)'].map(p=>'swift test --package-path '+p)]) {
    assert.deepEqual(await discoverChecks(f.root,source,{}),{},source);
  }
  assert.deepEqual((await discoverChecks(f.root,'swift test',{})).unit?.argv,['test']);
});

test('package paths cannot follow directory links outside the worktree',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const { checkPath }=await import('../src/checks.ts');
  const check=(await discoverChecks(f.root,swift,{})).unit!;
  await mkdir(join(f.dir,'outside'));
  await symlink(join(f.dir,'outside'),join(f.root,'Packages'),'junction');
  assert.deepEqual(await discoverChecks(f.root,swift,{}),{});
  assert.equal(await checkPath(f.root,check),false);
});

test('Swift metadata handles nested and root manifests without guessing',async t=>{
  const f=await repo(); t.after(f.cleanup);
  await mkdir(join(f.root,'Packages/Core'),{recursive:true});
  await writeFile(join(f.root,'Packages/Core/Package.swift'),'');
  assert.deepEqual((await discoverChecks(f.root,'',{})).unit?.argv,['test','--package-path','Packages/Core']);
  await writeFile(join(f.root,'Package.swift'),'');
  assert.deepEqual(await discoverChecks(f.root,'',{}),{});
  assert.deepEqual((await discoverChecks(f.root,'swift test',{})).unit?.argv,['test']);
});

test('Xcode readiness resolves only a validated simulator ID in one destination argument',async()=>{
  const { readyCheck }=await import('../src/checks.ts');
  const check=(await discoverChecks('.',ios,{unit:{executable:'node',argv:[]}})).ios!;
  const id='00000000-1111-2222-3333-444444444444';
  const probe = (platform:string,value?:string)=>readyCheck(check,{platform,simulator:value,installed:()=>true});
  assert.match(probe('win32',id).blocker!,/macOS/);
  assert.match(probe('darwin').blocker!,/SIMULATOR_UDID/);
  assert.match(probe('darwin','x,OS=1').blocker!,/SIMULATOR_UDID/);
  assert.equal(probe('darwin',id).argv.at(-1),'platform=iOS Simulator,id='+id);
  assert.equal(check.argv.at(-1),'platform=iOS Simulator,id=$SIMULATOR_UDID');
});

test('extracts only comparable numeric test summaries, never arbitrary numbers from logs',async()=>{
  const {testCounts}=await import('../src/checks.ts');
  for(const output of ['Executed 16 tests, with 2 failures (0 unexpected) in 1.2 seconds',
    '# tests 16\n# pass 14\n# fail 2\n','ℹ tests 16\nℹ fail 2','Tests: 2 failed, 14 passed, 16 total',
    '=== 2 failed, 14 passed in 0.14s ===']) {
    assert.deepEqual(testCounts(output),{total:16,failed:2});
  }
  for (const text of ['PRIVATE: 12 failures','Executed 3 tests, with 5 failures','Executed 3 tests, with 0 failures'])
    assert.equal(testCounts(text),undefined);
});

test('check diagnostics identify failures without exposing absolute paths, fixture values or secrets',async()=>{
  const {checkDiagnostic}=await import('../src/diagnostics.ts');
  assert.equal(checkDiagnostic('C:\\Users\\Private\\ModelsTests.swift:14: error: ModelsTests.testCopy : XCTAssertEqual failed: ("secret") is not equal to ("token")'),
    'ModelsTests.swift:14: ModelsTests.testCopy: XCTAssertEqual failed');
  assert.equal(checkDiagnostic('/home/private/Core.swift:32:9: error: cannot find type Room in scope'),
    'Core.swift:32:9: cannot find type Room in scope');
  assert.equal(checkDiagnostic('error: Invalid manifest (compiled with: ["PRIVATE"])'),'Invalid Swift package manifest');
  assert.equal(checkDiagnostic('error: Could not find Package.swift in this directory or any of its parent directories.'),'Missing Package.swift');
  assert.equal(checkDiagnostic('error: no tests found; create a target in the Tests directory'),'No Swift tests found');
  assert.equal(checkDiagnostic('PRIVATE_CHECK_OUTPUT'),undefined);
  assert.equal(checkDiagnostic('error: PRIVATE_CHECK_OUTPUT'),undefined);
  assert.equal(checkDiagnostic('error: process terminated with status 3221225781'),undefined);
  assert.equal(checkDiagnostic('error: no such module MyLibrary'),'no such module MyLibrary');
  assert.doesNotMatch(checkDiagnostic('error: bad request Authorization: Bearer PRIVATE_TOKEN') ?? '',/PRIVATE/);
});

test('Swift test scratch is package-local, platform-specific, and never overrides explicit choices',async()=>{
  const {swiftScratch}=await import('../src/checks.ts');
  const check={executable:'C:/Tools/swift.exe',argv:['test','--package-path','Packages/Core']};
  assert.equal(swiftScratch(check,'win32'),'Packages/Core/.build/pi-win32');
  assert.equal(swiftScratch({executable:'swift',argv:['test']},'linux'),'.build/pi-linux');
  for(const argv of [['build'],['test','--scratch-path','elsewhere'],['test','--build-path=other'],['test','--package-path','../escape']]){
    assert.equal(swiftScratch({...check,argv},'win32'),undefined);
  }
});

test('toolchain errors are specific to the executable, not generic compiler or test failures', async()=>{
  const {toolchainIssue}=await import('../src/checks.ts');
  const missing="<unknown>:0: error: unable to load standard library for target 'x86_64-unknown-windows-msvc'";
  assert.match(toolchainIssue('C:\\Tools\\swift.exe',missing)!,/SDKROOT.*PATH/);
  assert.match(toolchainIssue('swift','Missing or empty JSON output from manifest compilation for golfcore')!,/Swift/);
  assert.match(toolchainIssue('/usr/bin/xcodebuild','xcrun: error: invalid active developer path')!,/Xcode/);
  for (const message of ['error: Invalid manifest','XCTAssertEqual failed','error: no such module MyLibrary','error: fatalError']) {
    assert.equal(toolchainIssue('swift',message),undefined);
  }
  assert.equal(toolchainIssue('not-swift',missing),undefined);
  assert.match(toolchainIssue('swift.exe','',-1073741515)!,/PATH/);
  assert.match(toolchainIssue('swift.exe','',3221225781)!,/PATH/);
  assert.match(toolchainIssue('swift.exe','error: failed to launch test process with exit code 0xc0000135')!,/PATH/);
  assert.equal(toolchainIssue('not-swift.exe','',3221225781),undefined);
});

test('sample plan discovers unit without parsing shell text or overriding manual checks',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const source='Run the approved `unit` check (`node --test`).';
  assert.deepEqual(await discoverChecks(f.root,source,{}),{unit:{executable:'node',argv:['--test']}});
  assert.deepEqual(await discoverChecks(f.root,'Run `node --test && echo unexpected`',{}),{});
  const explicit={unit:{executable:'custom',argv:['test']}};
  assert.deepEqual(await discoverChecks(f.root,source,explicit),explicit);
});

test('project metadata proposes fixed runners, never raw package script bodies',async t=>{
  const f=await repo(); t.after(f.cleanup);
  await writeFile(join(f.root,'package.json'),JSON.stringify({scripts:{test:'some arbitrary script'}}));
  const checks=await discoverChecks(f.root,'Run unit tests',{});
  assert.ok(checks.unit);
  assert.doesNotMatch(JSON.stringify(checks),/arbitrary/);
  assert.deepEqual(await discoverChecks(f.root,'Use `pytest`',{}),{unit:{executable:'pytest',argv:[]}});
  await writeFile(join(f.root,'go.mod'),'module example');
  assert.deepEqual(await discoverChecks(f.root,'Run unit tests',{}),{});
  assert.deepEqual((await discoverChecks(f.root,'Use `go test ./...`',{})).unit?.argv,['test','./...']);
  assert.deepEqual((await discoverChecks(f.root,'Use `cargo test`',{})).unit?.argv,['test']);
});
