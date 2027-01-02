import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('./backup-openwrt-uci.mjs').catch(()=>({}));
const type='openwrt-dhcp-static';
const original="# network role\nconfig dnsmasq 'main'\n option domain 'home'\n list dhcp_option 'tag:proxy,3,192.168.1.2'\n\n# keep this comment\nconfig dhcp 'lan'\n option ignore '1'\n\nconfig host 'pc'\n option name 'pc'\n list mac '02:00:00:00:00:01'\n list mac '02:00:00:00:00:02'\n option ip '192.168.1.10'\n list tag 'proxy'\n option leasetime '12h'\n\n# domain survives\nconfig domain 'printer'\n option name 'printer.home'\n option ip '192.168.1.30'\n";
test('capture preserves complete host option/list semantics and referenced tag policy',()=>{
 assert.equal(typeof api.captureConfiguration,'function');
 const data=api.captureConfiguration(original,type);
 assert.equal(data.category,'dhcp-host');assert.equal(data.records.length,1);
 assert.deepEqual(data.records[0].fields.filter(f=>f.name==='mac').map(f=>f.value),['02:00:00:00:00:01','02:00:00:00:00:02']);
 assert.equal(data.dependencies.length,1);
 assert.equal(api.parseOpenWrtPackage(Buffer.from(JSON.stringify(data)),type).records.length,1);
});
test('category replacement preserves unrelated raw text, comments and service options',()=>{
 assert.equal(typeof api.captureConfiguration,'function');
 const data=api.captureConfiguration(original,type);data.records[0].fields.find(f=>f.name==='ip').value='192.168.1.11';
 const result=api.replaceConfiguration(original,data);
 assert.equal(result.previousCount,1);assert.match(result.text,/192\.168\.1\.11/);
 assert.ok(result.text.includes("# keep this comment\nconfig dhcp 'lan'\n option ignore '1'\n"));
 assert.ok(result.text.includes("# domain survives\nconfig domain 'printer'\n option name 'printer.home'\n option ip '192.168.1.30'\n"));
 assert.equal(api.captureConfiguration(result.text,'openwrt-dns-static').records.length,1);
});
test('explicit empty category removes only that category and named collisions are remapped',()=>{
 assert.equal(typeof api.captureConfiguration,'function');
 const data=api.captureConfiguration(original,type);data.records=[];data.dependencies=[];
 const cleared=api.replaceConfiguration(original,data).text;
 assert.equal(api.captureConfiguration(cleared,type).records.length,0);assert.match(cleared,/config domain 'printer'/);
 const collision=api.captureConfiguration(original,type);collision.records[0].sectionName='printer';
 const restored=api.replaceConfiguration(original,collision).text;
 assert.equal(api.captureConfiguration(restored,type).records.length,1);assert.equal(api.captureConfiguration(restored,'openwrt-dns-static').records[0].sectionName,'printer');
});
test('incompatible tag dependencies and unrepresentable UCI fail before replacement',()=>{
 assert.equal(typeof api.captureConfiguration,'function');
 const data=api.captureConfiguration(original,type);
 assert.throws(()=>api.replaceConfiguration(original.replace('tag:proxy,3,192.168.1.2','tag:proxy,3,192.168.1.3'),data),{code:'openwrt_dependency_mismatch'});
 for(const text of ["config host\n option unsupported 'x'\n", "config host\n option name 'a'\n option name 'b'\n", "config host\n option name 'unterminated\n", "config host\n evil command\n"])assert.throws(()=>api.captureConfiguration(text,type));
});
test('multiline quoting is parsed as data and never executed',()=>{
 assert.equal(typeof api.captureConfiguration,'function');
 const text="config dnsmasq 'main'\n option unknown 'unrelated\nvalue'\nconfig domain\n option name 'a.home'\n option ip '2001:db8::1'\n";
 const data=api.captureConfiguration(text,'openwrt-dns-static');
 assert.equal(data.records[0].fields[1].value,'2001:db8::1');
 assert.ok(api.replaceConfiguration(text,data).text.includes("option unknown 'unrelated\nvalue'"));
 assert.throws(()=>api.captureConfiguration("config domain\n option name '$(touch /tmp/unsafe)'\n option ip '1.2.3.4'\n",'openwrt-dns-static'));
});
test('malformed, duplicate-key, over-limit and mismatched packages are rejected',()=>{
 assert.equal(typeof api.captureConfiguration,'function');
 const data=api.captureConfiguration(original,type),bytes=Buffer.from(JSON.stringify(data));
 assert.throws(()=>api.parseOpenWrtPackage(bytes,'openwrt-dns-static'));
 assert.throws(()=>api.parseOpenWrtPackage(Buffer.from(JSON.stringify(data).replace('"version":1','"version":1,"version":1')),type));
 assert.throws(()=>api.parseOpenWrtPackage(Buffer.alloc(4*1024*1024+1,32),type),{code:'size_limit'});
 data.records=Array(10001).fill(data.records[0]);assert.throws(()=>api.parseOpenWrtPackage(Buffer.from(JSON.stringify(data)),type));
});
test('DNS hostnames can retain both IPv4 and IPv6 addresses',()=>{
 const text="config domain\n option name 'dual.home'\n option ip '192.168.1.2'\nconfig domain\n option name 'dual.home'\n option ip '2001:db8::2'\n";
 const data=api.captureConfiguration(text,'openwrt-dns-static');assert.equal(data.records.length,2);
 const restored=api.replaceConfiguration('',data).text;assert.match(restored,/192\.168\.1\.2/);assert.match(restored,/2001:db8::2/);
});
test('named DNS instance dependencies bind interface and service semantics',()=>{
 const text="config dnsmasq 'main'\n list interface 'lan'\n option disabled '0'\nconfig domain\n option name 'nas.home'\n option ip '192.168.1.2'\n option instance 'main'\n";
 const data=api.captureConfiguration(text,'openwrt-dns-static');
 for(const changed of [text.replace("'lan'","'guest'"),text.replace("disabled '0'","disabled '1'")])assert.throws(()=>api.replaceConfiguration(changed,data),{code:'openwrt_dependency_mismatch'});
});
test('unresolved tags and legacy networkid references cannot be silently migrated',()=>{
 const host="config host\n option name 'pc'\n option ip '192.168.1.2'\n";
 for(const field of ['tag','match_tag','networkid'])assert.throws(()=>api.captureConfiguration(host+" option "+field+" 'missing'\n",type),{code:'openwrt_dependency_mismatch'});
 const text="config tag 'proxy'\n list dhcp_option '3,192.168.1.1'\n"+host+" option networkid 'proxy'\n";
 const data=api.captureConfiguration(text,type);
 assert.equal(data.dependencies.length,1);
 assert.throws(()=>api.replaceConfiguration(text.replace('3,192.168.1.1','3,192.168.1.254'),data),{code:'openwrt_dependency_mismatch'});
 const scoped="config dnsmasq 'main'\n list interface 'lan'\n"+text;
 const scopedData=api.captureConfiguration(scoped,type);
 assert.throws(()=>api.replaceConfiguration(scoped.replace("'lan'","'guest'"),scopedData),{code:'openwrt_dependency_mismatch'});
});
