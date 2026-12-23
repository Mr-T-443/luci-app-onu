'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeEl(tag, attrs, children) {
	return {
		tag,
		attrs: attrs || {},
		style: {},
		className: (attrs && attrs.class) || '',
		children: Array.isArray(children) ? children : (children != null ? [children] : []),
		setAttribute(k, v) { this.attrs[k] = String(v); },
		appendChild(c) { this.children.push(c); }
	};
}

function loadLuciModule(filePath, rpcImpl) {
	const code = fs.readFileSync(filePath, 'utf8');
	let exported = null;
	const mods = {
		dom: {
			content: (el, kids) => { el.children = Array.isArray(kids) ? kids : [kids]; return el; }
		},
		view: { extend: (obj) => { exported = obj; return obj; } },
		baseclass: { extend: (obj) => { exported = obj; return obj; } },
		rpc: {
			declare: (spec) => (...args) => Promise.resolve(rpcImpl(spec, args))
		},
		poll: { add: (fn, iv) => { sandbox._pollFn = fn; sandbox._pollIv = iv; } },
		ui: { showModal: () => {}, hideModal: () => {} },
		uci: { load: () => Promise.resolve(), get: () => '0' },
		form: {
			Map: function(cfg, title, desc) {
				this.cfg = cfg; this.title = title; this.desc = desc; this.sections = [];
				this.section = function() {
					const sec = { tabs: [], options: [], tab: function(id, label) { this.tabs.push({ id, label }); },
						option: function(cls, name, label) { const o = { name, label, depends: () => {} }; this.options.push(o); return o; },
						taboption: function(tab, cls, name, label) { const o = { tab, name, label, depends: () => {}, value: () => {} }; this.options.push(o); return o; }
					};
					this.sections.push(sec);
					return sec;
				};
				this.render = function() { return makeEl('div', { class: 'cbi-map' }, this.sections); };
			},
			NamedSection: function() {},
			Flag: function() {},
			Value: function() {},
			ListValue: function() { this.value = () => {}; }
		}
	};
	const headEl = makeEl('head', {}, []);
	const sandbox = {
		_: (s) => s,
		E: makeEl,
		document: {
			getElementById: () => null,
			querySelector: (sel) => (sel === 'head' ? headEl : null),
			createElementNS: (ns, tag) => makeEl(tag, { xmlns: ns }, [])
		},
		L: {
			env: { resource_version: 'test' },
			resource: (p) => '/luci-static/resources/' + p,
			resolveDefault: (p, def) => Promise.resolve(p).catch(() => def)
		},
		Promise, Date, Math, Number, String, Array, Object, JSON, isNaN, URL, Blob: function() {}
	};
	for (const m of code.matchAll(/^['"]require\s+([A-Za-z0-9_.-]+)['"];?$/gm)) {
		const name = m[1];
		if (!mods[name])
			throw new Error(`Unknown LuCI module required in ${filePath}: ${name}`);
		sandbox[name] = mods[name];
	}
	const wrapped = `(function(){\n${code}\n})()`;
	vm.runInNewContext(wrapped, sandbox, { filename: filePath });
	return { mod: exported, sandbox };
}

const sampleStatus = {
	online: true,
	onu_ip: '192.168.0.1',
	onu_port: 4178,
	history_count: 2,
	history_cap: 300,
	daemon: { rx_telem: 10, tx_time_rsp: 1, rx_bad_src: 0 },
	meta: { fw: 'openwrt-rtl9602c-headless-epon-f94c86e', profile: 'headless-epon', ddm: { vendor: 'ODI', part: 'DFP-34X-2C2', lim_ok: 1, rx_lo: -30, rx_hi: -3, tx_lo: -1, tx_hi: 5, t_lo: -10, t_hi: 85 }, soc_lim: { max: 95, crit: 110 } },
	telem: {
		seq: 10,
		sys: { ts: 1797580000, up: 3665, cpu: [4.2, 1.1, 2.0, 1.1, 95.8], mem: [26752, 16200, 14100, 2100, 1100, 184], ld: ['0.02', '0.03', '0.01'], sl: [0, 0, 0], wdt: [1, 1, 120, 0], rsp: [1, 0] },
		opt: { ok: 1, rx: -21.4, tx: 2.2, b: 15100, v: 3.24, t: 45.2, soc: 68.5, fl: [0, 0, 0, 0, 0, 0, 0] },
		epon: { f: [1, 1, 1, 0, 0, 0, 1, 1, 1, 0x111], fec: [1, 1, 12, 0], ll: [1, 0x2b, 1], mp: [10, 1, 1, 0, 0, 50, 50, 80, 40, 0, 0], ev: [0, 0, 1, 0, 0, 0, 0, 0], oam: [1, 10, 10, 0, 0, 5, 3, 0, 0, 0], s: ['up', '00:13:25', '0x30', 'accepted', 'transparent'] },
		sw: { f: [1, 0, 1, 1], s: ['hisgmii', 'steady', 'on'], uni: [1, 1048576, 2097152, 100, 200, 1200, 2400, 50, 80, 0, 0, 0, 0, 0, 0], pon: [1, 1048576, 2097152, 100, 200, 1200, 2400, 50, 80, 0, 0, 0, 0, 0, 0], nic: [100, 90, 80, 0, 0, 0, 50000, 60000, 0] },
		clk: [1, 'udp', 3, 1, 2, 10, 1, 0],
		udp: [10, 0, 2, 0, 1, 0, 2000, 0]
	},
	acks: [{ id: 'r1', cmd: 'ping', ts: 1797580000, status: 'ok', rc: 0, msg: 'pong' }],
	sfp: [
		{ name: 'sfp1', present: 1, carrier: 1, state: 'up', speed: 2500, duplex: 'full', mtu: 1500, cc: 2, dbg: [1, 'present', 'link_up', 3125, 1], st: [1000, 2000, 10, 20, 100, 200, 5, 10, 0, 0, 0, 0], id: { ok: 1, vendor: 'HSGQ', part: 'HSGQ-XPON-Stick', rev: '000', date: '240517', oui: '00:00:00', conn: 'SC', wl: 1310, br: 1200, smf_km: 20, om2_m: 0, om1_m: 0, ddm_type: 0x68 }, ddm: { ok: 1, rx: -21.74, tx: 2.11, b: 15.1, v: 3.23, t: 46.8, fl: [0,0,0,0,0,0], lim: { ok: 1, t_hi: 100, t_lo: -40, v_hi: 3.6, v_lo: 3.0, b_hi: 90, tx_hi: 6, tx_lo: -0.5, rx_hi: -7, rx_lo: -30 } } },
		{ name: 'sfp2', present: 1, carrier: 1, state: 'up', speed: 1000, duplex: 'full', mtu: 1500, cc: 1, dbg: [1, 'present', 'link_up', 1250, 1], st: [5000, 6000, 50, 60, 500, 600, 25, 30, 0, 0, 0, 0], id: { ok: 1, vendor: 'Syrotech', part: 'GOXS-BI3512-20D', rev: 'A', date: '231128', oui: '00:90:65', conn: 'LC', wl: 1310, br: 1300, smf_km: 20, om2_m: 0, om1_m: 0, ddm_type: 0x60 }, ddm: { ok: 1, rx: -2.99, tx: -5.50, b: 12.9, v: 3.35, t: 51.4, fl: [0,0,0,0,0,0], lim: { ok: 1, t_hi: 95, t_lo: -40, v_hi: 3.6, v_lo: 3.0, b_hi: 90, tx_hi: 0, tx_lo: -10, rx_hi: 0, rx_lo: -25 } } }
	]
};

const root = path.resolve(__dirname, '..');
const rpcMock = (spec) => {
	if (spec.method === 'status') return sampleStatus;
	if (spec.method === 'history') return { samples: [sampleStatus.telem, Object.assign({}, sampleStatus.telem, { seq: 11 })], sfp: { sfp2: [[1797580000, -3.0, -5.5, 51.4, 12.9, 500, 600], [1797580002, -2.99, -5.5, 51.4, 12.9, 520, 610]] } };
	return { ok: true };
};

(async () => {
	const dash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js'), rpcMock);
	const dashData = await dash.mod.load();
	const dashTree = dash.mod.render(dashData);
	assert.strictEqual(dashTree.tag, 'div');
	assert(JSON.stringify(dashTree).includes('DFP-34X-2C2'));
	const dashJson = JSON.stringify(dashTree);
	assert(dashJson.includes('-21.40 dBm'));
	assert(dashJson.includes('15.100 mA'), 'legacy 15100 bias must normalize to 15.100 mA');
	assert(!dashJson.includes('15100.000'), 'must not display 15100.000 mA');
	assert(dashJson.includes('GOXS-BI3512-20D'), 'must include sfp2 transceiver details');
	assert.strictEqual(dash.sandbox._pollIv, undefined, 'default ui_refresh_s=0 must defer to LuCI pollinterval');

	const cfg = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/config.js'), rpcMock);
	await cfg.mod.load();
	const cfgTree = cfg.mod.render();
	assert(JSON.stringify(cfgTree).includes('onu_ip'));
	assert(JSON.stringify(cfgTree).includes('manage_firewall'));
	assert(JSON.stringify(cfgTree).includes('sfp_ifaces'));
	assert(JSON.stringify(cfgTree).includes('ui_refresh_s'));

	const inc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), rpcMock);
	const incData = await inc.mod.load();
	const incTree = inc.mod.render(incData);
	assert.strictEqual(incTree.tag, 'table');
	assert(JSON.stringify(incTree).includes('LLID 0x2b'));
	assert(JSON.stringify(incTree).includes('GOXS-BI3512-20D'));

	assert(JSON.stringify(cfgTree).includes('backend'), 'config must expose backend selector');

	// Native DG-GR6011 mode (with optional FXS card)
	const nativeStatus = {
		backend: 'native', online: true,
		native: {
			mode: 'epon', laser: '0', oamd_running: true,
			ddm: { name: 'gn25l95', temp_mc: 40000, vcc_mv: 3250, bias_ma: 11, tx_uw: 1624, rx_uw: 5 },
			pon0: { operstate: 'up', rx_bytes: 4096, tx_bytes: 2048, rx_packets: 10, tx_packets: 8 },
			wan: { up: true, proto: 'pppoe', l3_device: 'pppoe-wan', uptime: 120 },
			debugfs: { status: 'epon ok', epon_status: 'state up', laser: '0', mode: 'epon', serdes: '0x0c' },
			fxs: { present: true, state: 'IDLE', linefeed: 'STANDBY', hook: 'on-hook', fw_ver: '0x02010300' }
		}
	};
	const natRpc = () => nativeStatus;
	const natDash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js'), natRpc);
	const natJson = JSON.stringify(natDash.mod.render(await natDash.mod.load()));
	assert(natJson.includes('gn25l95') && natJson.includes('0x02010300') && natJson.includes('LASER OFF') || natJson.includes('OFF (0)'));
	const natInc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), natRpc);
	const natIncJson = JSON.stringify(natInc.mod.render(await natInc.mod.load()));
	assert(natIncJson.includes('OAMD UP') && natIncJson.includes('FXS Port') && natIncJson.includes('IDLE'));
	// Native PON-only (no FXS card)
	const noFxs = Object.assign({}, nativeStatus, { native: Object.assign({}, nativeStatus.native, { fxs: null }) });
	const noFxsInc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), () => noFxs);
	assert(!JSON.stringify(noFxsInc.mod.render(await noFxsInc.mod.load())).includes('FXS Port'));

	console.log('  [PASS] LuCI dashboard, config & 25_onu overview views rendered cleanly (SFP + native + FXS)');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
