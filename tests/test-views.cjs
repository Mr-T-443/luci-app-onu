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

function collectTags(node, out) {
	if (!node || typeof node !== 'object') return;
	if (node.tag) out.push(node);
	(node.children || []).forEach((c) => collectTags(c, out));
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
const calledRpcs = [];
const rpcMock = (spec) => {
	calledRpcs.push(spec.method);
	if (spec.method === 'status') return sampleStatus;
	if (spec.method === 'history' || spec.method === 'export_jsonl')
		throw new Error(`Forbidden router-side history RPC called: ${spec.method}`);
	return { ok: true };
};

(async () => {
	// (b) SFP mode must stay 100% intact (live-only, no router history/export)
	const dash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js'), rpcMock);
	const dashTree = dash.mod.render(await dash.mod.load());
	const dashJson = JSON.stringify(dashTree);
	assert.strictEqual(dashTree.tag, 'div');
	assert(dashJson.includes('SFP ONU'), 'SFP mode keeps SFP ONU title');
	assert(dashJson.includes('SFP Cages (sfp1 & sfp2)'), 'SFP mode keeps SFP Cages tab');
	assert(dashJson.includes('DFP-34X-2C2'));
	assert(dashJson.includes('-21.40 dBm'));
	assert(dashJson.includes('15.100 mA'), 'legacy 15100 bias must normalize to 15.100 mA');
	assert(!dashJson.includes('15100.000'), 'must not display 15100.000 mA');
	assert(dashJson.includes('GOXS-BI3512-20D'), 'must include sfp2 transceiver details');
	assert(!dashJson.includes('Export JSONL'), 'Export JSONL button must be removed');
	assert(!/\d+\/\d+\s+samples/.test(dashJson), 'Hero must not display router history sample counts');
	assert(!calledRpcs.includes('history') && !calledRpcs.includes('export_jsonl'), 'Dashboard must not call history or export_jsonl RPCs');
	assert.strictEqual(dash.sandbox._pollIv, undefined, 'default ui_refresh_s=0 must defer to LuCI pollinterval');
	// Ephemeral in-memory graph array accumulates live samples and resets on fresh render
	assert.strictEqual(dash.mod.hist.length, 1, 'Ephemeral hist accumulates current live sample');
	dash.mod.appendSamples(Object.assign({}, sampleStatus, { telem: Object.assign({}, sampleStatus.telem, { seq: 11 }) }));
	assert.strictEqual(dash.mod.hist.length, 2, 'Ephemeral hist appends new seq');
	dash.mod.render(await dash.mod.load());
	assert.strictEqual(dash.mod.hist.length, 1, 'Fresh render wipes ephemeral hist array');

	const cfg = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/config.js'), rpcMock);
	await cfg.mod.load();
	const cfgJson = JSON.stringify(cfg.mod.render());
	assert(cfgJson.includes('onu_ip') && cfgJson.includes('manage_firewall') && cfgJson.includes('sfp_ifaces') && cfgJson.includes('ui_refresh_s') && cfgJson.includes('backend'));
	assert(cfgJson.includes('verbose_log') && cfgJson.includes('Verbose Logging (logread)'), 'config.js must expose verbose_log toggle');
	assert(!cfgJson.includes('history_size'), 'config.js must not expose history_size option');

	// Verify rpcd ACL & ucode expose live status only (no history/export_jsonl)
	const acl = JSON.parse(fs.readFileSync(path.join(root, 'root/usr/share/rpcd/acl.d/luci-app-onu.json'), 'utf8'));
	const readUbus = acl['luci-app-onu'].read.ubus['luci.onu'];
	assert(readUbus.includes('status') && !readUbus.includes('history') && !readUbus.includes('export_jsonl'),
		'ACL must only expose status under read.ubus.luci.onu');
	const ucodeSrc = fs.readFileSync(path.join(root, 'root/usr/share/rpcd/ucode/luci.onu'), 'utf8');
	assert(!/\b(history|export_jsonl)\s*:/.test(ucodeSrc), 'luci.onu must not define history or export_jsonl handlers');

	// Verify zero forbidden browser storage APIs
	const forbiddenStorageRe = /localStorage|sessionStorage|indexedDB|IndexedDB|caches\.|document\.cookie/;
	for (const rel of [
		'htdocs/luci-static/resources/view/status/onu/dashboard.js',
		'htdocs/luci-static/resources/view/status/onu/config.js',
		'htdocs/luci-static/resources/view/status/include/25_onu.js',
		'root/usr/share/rpcd/ucode/luci.onu'
	]) {
		const src = fs.readFileSync(path.join(root, rel), 'utf8');
		assert(!forbiddenStorageRe.test(src), `${rel} must not use forbidden storage APIs`);
	}

	const inc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), rpcMock);
	const incTree = inc.mod.render(await inc.mod.load());
	assert.strictEqual(incTree.tag, 'table');
	assert(JSON.stringify(incTree).includes('LLID 0x2b') && JSON.stringify(incTree).includes('GOXS-BI3512-20D'));

	// (a) Native DG-GR6011 mode (with optional FXS card)
	const nativeStatus = {
		backend: 'native', online: true,
		native: {
			mode: 'epon', laser: '0', oamd_running: true,
			ddm: { hwmon: 'hwmon0', name: 'gn25l95', temp_mc: 27700, vcc_mv: 3250, bias_ma: 11, tx_uw: 1624, rx_uw: 5 },
			pon0: { operstate: 'up', rx_bytes: 4096, tx_bytes: 2048, rx_packets: 10, tx_packets: 8, rx_errors: 0, tx_errors: 0, rx_dropped: 0, tx_dropped: 0 },
			wan: { up: true, proto: 'pppoe', l3_device: 'pppoe-wan', uptime: 120, ipv4_addr: '192.0.2.10' },
			sys: { uptime: 3660, mem_total: 53477376, mem_available: 24012390, mem_free: 20000000, load: [3276, 2621, 1966] },
			debugfs: {
				status: 'mode: epon\nsysctl_soc_state: 0x00000001\nserdes_pon_ctrl: 0x0000000c\nepon_ctrl_0x00: 0x00000003\npbo_us_stat: 0x00000001\npbo_ds_stat: 0x00000001',
				epon_status: 'mode epon\nsds_cfg 0x0000000c (mode=0x0c)\nlaser 0 (auth=1 tx_dis_optic=1)\nsignal_detect 1\nrx_sync 1\nrx_state 0x00000111\noam_up 1 loopback 0 data_hold 0 cdr_resets 0\nllid 0 valid 1 llid 0x002b flows 1\ncnt_032e80 disc=0 fec_corr=0 fec_uncorr=0 crc8=0\ncnt_032ea8 reg_ack=1 rpt0=50 gate0=100 reg_req=1\noam_rx=12 oam_rx_drop=0 oam_tx=14 oam_tx_drop=0 gate_rx=100 reg_done=1 dereg=0 refused=0\npbo_sidvalid0 0x000001ff tcont_en=0x00000001 sch_ctl=0x00050000 us_stat=0x00000001 ds_stat=0x00000001',
				laser: '0', mode: 'epon', serdes: '0x0c'
			},
			fxs: {
				present: true, raw: 'state=IDLE (3) fw_loaded=1 linefeed=STANDBY (1) hook=on-hook fault=NONE (0)\nprod_id=0x0000 hw_rev=0x0001 fw_ver=0x02010300\nrx_overruns=0 tx_underruns=0 dma_errors=0',
				state: 'IDLE (3)', fw_loaded: 1, linefeed: 'STANDBY (1)', hook: 'on-hook',
				fault: 'NONE (0)', prod_id: '0x0000', hw_rev: '0x0001', fw_ver: '0x02010300',
				io_mode_en: '0x000050d0', sds_cfg: '0x0000000c', rx_overruns: 0, tx_underruns: 0, dma_errors: 0
			}
		}
	};
	const natDash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js'), () => nativeStatus);
	const natTree = natDash.mod.render(await natDash.mod.load());
	const natJson = JSON.stringify(natTree);

	assert(natJson.includes('DG-GR6011 PON ONU'), 'native mode must show DG-GR6011 PON ONU header');
	assert(!natJson.includes('SFP ONU'), 'native mode must NOT leak SFP ONU header');
	assert(!natJson.includes('SFP Cages'), 'native mode must NOT show SFP Cages tab');
	assert(natJson.includes('EPON & SerDes'), 'native mode must show EPON & SerDes tab');
	assert(natJson.includes('FXS Port'), 'native mode with FXS must show FXS Port tab');
	assert(natJson.includes('Live Charts'), 'native mode must show Live Charts tab');
	assert(natJson.includes('onu-kv') && natJson.includes('onu-k') && natJson.includes('onu-v'), 'native mode must use structured kv table cells');
	assert(natJson.includes('IDLE (3)') && natJson.includes('STANDBY (1)') && natJson.includes('0x02010300'), 'native mode must show clean FXS values');
	assert(natJson.includes('gn25l95') && natJson.includes('27.7 °C') && natJson.includes('LASER OFF'), 'native mode must show DDM & laser badges');
	assert(natJson.includes('192.0.2.10'), 'native mode must show WAN IPv4');
	assert(natJson.includes('0x002b'), 'native mode must parse LLID from epon_status');
	// Verify Overview pane has zero raw <pre> dumps (moved to collapsible <details> on SerDes/FXS tabs)
	const ovNode = natTree.children[1].children[3];
	const ovTags = [];
	collectTags(ovNode, ovTags);
	assert(!ovTags.some((el) => el.tag === 'pre'), 'native Overview pane must not contain raw <pre> dumps');
	assert(ovTags.some((el) => el.tag === 'table' && el.className === 'onu-kv'), 'native Overview pane must render onu-kv tables');

	// Native Overview widget (25_onu.js)
	const natInc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), () => nativeStatus);
	const natIncTree = natInc.mod.render(await natInc.mod.load());
	const natIncJson = JSON.stringify(natIncTree);
	assert.strictEqual(natIncTree.tag, 'table');
	assert(!natIncJson.includes('sfp1') && !natIncJson.includes('sfp2') && !natIncJson.includes('SFP ONU'), '25_onu native must not reference SFP cages');
	assert(natIncJson.includes('OAMD UP') && natIncJson.includes('FXS Port (PEF32001)') && natIncJson.includes('IDLE (3)'));
	assert(natIncJson.includes('cbi-progressbar'), '25_onu native shows RAM progress bar when sys info present');
	assert.strictEqual(natInc.mod.title, 'PON / ONU Status');

	// Native PON-only (no FXS card) must hide BOTH FXS tab and FXS panel/row
	const noFxs = Object.assign({}, nativeStatus, { native: Object.assign({}, nativeStatus.native, { fxs: null }) });
	const noFxsDash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js'), () => noFxs);
	const noFxsDashJson = JSON.stringify(noFxsDash.mod.render(await noFxsDash.mod.load()));
	assert(!noFxsDashJson.includes('FXS Port'), 'PON-only native mode must hide FXS Port tab & panel');
	const noFxsInc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), () => noFxs);
	assert(!JSON.stringify(noFxsInc.mod.render(await noFxsInc.mod.load())).includes('FXS Port'));

	// menu.d check
	const menu = JSON.parse(fs.readFileSync(path.join(root, 'root/usr/share/luci/menu.d/luci-app-onu.json'), 'utf8'));
	assert.strictEqual(menu['admin/status/onu'].title, 'PON / ONU');

	// Adversarial DDM / ONU status edge cases (25_onu.js + dashboard.js)
	const incPath = path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js');
	const dashPath = path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js');

	async function renderNativePair(ddm, opts) {
		const o = opts || {};
		const st = {
			backend: 'native',
			online: true,
			native: {
				mode: 'epon',
				laser: o.laser != null ? o.laser : '0',
				oamd_running: o.oamd_running != null ? o.oamd_running : true,
				ddm,
				pon0: { operstate: 'up', rx_bytes: 0, tx_bytes: 0, rx_packets: 0, tx_packets: 0 },
				wan: null,
				sys: null,
				debugfs: { status: '', epon_status: o.epon_status || '', laser: o.laser != null ? o.laser : '0', mode: 'epon', serdes: '' },
				fxs: null
			}
		};
		const incMod = loadLuciModule(incPath, () => st);
		const dashMod = loadLuciModule(dashPath, () => st);
		return {
			inc: JSON.stringify(incMod.mod.render(await incMod.mod.load())),
			dash: JSON.stringify(dashMod.mod.render(await dashMod.mod.load()))
		};
	}

	// 1. Cold-boot uninitialized DDM (all zeros, numeric or numeric-string)
	for (const ddm of [
		{ hwmon: 'hwmon0', name: 'gn25l95', temp_mc: 0, vcc_mv: 0, rx_uw: 0, tx_uw: 0, bias_ma: 0 },
		{ hwmon: 'hwmon0', name: 'gn25l95', temp_mc: '0', vcc_mv: '0', rx_uw: '0', tx_uw: '0', bias_ma: '0' }
	]) {
		const res = await renderNativePair(ddm);
		assert(res.inc.includes('DDM Uninit') && res.inc.includes('Uninitialized'), '25_onu all-zero DDM must show DDM Uninit');
		assert(res.dash.includes('DDM Uninit') && res.dash.includes('DDM UNINIT') && res.dash.includes('Uninitialized'), 'dashboard all-zero DDM must show DDM Uninit');
		assert(!res.dash.includes('RX LOS'), 'all-zero DDM must not trigger RX LOS');
		assert(!res.inc.includes('NaN') && !res.dash.includes('NaN dBm'), 'all-zero DDM must not render NaN');
	}

	// 2. Partial zeros (temp/vcc populated, rx_uw=0) -> real RX LOS / No Signal, NOT DDM Uninit
	for (const ddm of [
		{ hwmon: 'hwmon0', name: 'gn25l95', temp_mc: 27000, vcc_mv: 3300, rx_uw: 0, tx_uw: 0, bias_ma: 0 },
		{ hwmon: 'hwmon0', name: 'gn25l95', temp_mc: 27000, vcc_mv: 3300, rx_uw: 0 }
	]) {
		const res = await renderNativePair(ddm);
		assert(!res.inc.includes('DDM Uninit') && !res.inc.includes('Uninitialized'), '25_onu partial-zero DDM must NOT show DDM Uninit');
		assert(res.inc.includes('27.0 °C') && res.inc.includes('3.30 V') && res.inc.includes('RX —'), '25_onu partial-zero DDM must show live temp/vcc and RX —');
		assert(!res.dash.includes('DDM Uninit') && !res.dash.includes('DDM UNINIT') && !res.dash.includes('Uninitialized'), 'dashboard partial-zero DDM must NOT show DDM Uninit');
		assert(res.dash.includes('RX LOS') && res.dash.includes('No Signal') && res.dash.includes('NO SIGNAL'), 'dashboard partial-zero DDM must show RX LOS / No Signal');
	}

	// 3. Low-signal live FTTH (rx_uw=4 / -23.98 dBm, tx_uw=1745 / +2.42 dBm, bias_ma=11 [curr1_input])
	{
		const res = await renderNativePair(
			{ hwmon: 'hwmon0', name: 'gn25l95', temp_mc: 32500, vcc_mv: 3290, rx_uw: 4, tx_uw: 1745, bias_ma: 11 },
			{ laser: '1', epon_status: 'signal_detect 1\nrx_sync 1\noam_up 1\nllid 0 valid 1 llid 0x002b flows 1\n' }
		);
		assert(res.inc.includes('RX -23.98 dBm / TX 2.42 dBm') && res.inc.includes('11.0 mA') && res.inc.includes('3.29 V') && res.inc.includes('32.5 °C'),
			'25_onu low-signal live FTTH must format dBm/bias/vcc/temp accurately');
		assert(res.inc.includes('LASER ON') && !res.inc.includes('DDM Uninit'), '25_onu low-signal live FTTH must show LASER ON without DDM Uninit');
		assert(res.dash.includes('-23.98 dBm') && res.dash.includes('2.42 dBm') && res.dash.includes('11.0 mA'),
			'dashboard low-signal live FTTH must format dBm and bias accurately');
		assert(res.dash.includes('DDM OK') && res.dash.includes('RX OK') && res.dash.includes('LASER ON'),
			'dashboard low-signal live FTTH must show DDM OK / RX OK / LASER ON');
		assert(!res.dash.includes('RX LOS') && !res.dash.includes('DDM Uninit'), 'low-signal live FTTH must not raise false RX LOS / DDM Uninit');
	}

	// 4. Parked laser OFF (tx_uw=0, bias_ma=0, rx_uw=4, temp_mc=28070) -> clean RX without false fault
	{
		const res = await renderNativePair(
			{ hwmon: 'hwmon0', name: 'gn25l95', temp_mc: 28070, vcc_mv: 3300, rx_uw: 4, tx_uw: 0, bias_ma: 0 },
			{ laser: '0', epon_status: 'signal_detect 1\nrx_sync 1\n' }
		);
		assert(res.inc.includes('LASER OFF') && res.inc.includes('RX -23.98 dBm / TX —') && res.inc.includes('0.0 mA') && res.inc.includes('28.1 °C'),
			'25_onu parked laser OFF must show RX cleanly with TX — and 0.0 mA');
		assert(!res.inc.includes('DDM Uninit') && !res.inc.includes('NaN'), '25_onu parked laser OFF must not show DDM Uninit or NaN');
		assert(res.dash.includes('LASER OFF') && res.dash.includes('-23.98 dBm') && res.dash.includes('DDM OK') && res.dash.includes('RX OK') && res.dash.includes('28.07 °C'),
			'dashboard parked laser OFF must show RX cleanly and DDM OK / RX OK');
		assert(!res.dash.includes('RX LOS') && !res.dash.includes('DDM Uninit') && !res.dash.includes('TX Fault') && !res.dash.includes('NaN'),
			'dashboard parked laser OFF must not trigger false faults or NaN');
	}

	// 5. Null / missing / empty-string / NaN / bad-string / Infinity / negative fields
	const badDdmCases = [
		['null ddm', null],
		['empty obj', {}],
		['all null fields', { temp_mc: null, vcc_mv: null, rx_uw: null, tx_uw: null, bias_ma: null }],
		['all empty strings', { temp_mc: '', vcc_mv: '', rx_uw: '', tx_uw: '', bias_ma: '' }],
		['all NaN fields', { temp_mc: NaN, vcc_mv: NaN, rx_uw: NaN, tx_uw: NaN, bias_ma: NaN }],
		['bad string fields', { temp_mc: 'bad', vcc_mv: 'oops', rx_uw: 'abc', tx_uw: 'xyz', bias_ma: 'nan' }],
		['Infinity fields', { temp_mc: Infinity, vcc_mv: -Infinity, rx_uw: Infinity, tx_uw: Infinity, bias_ma: Infinity }],
		['negative fields', { temp_mc: -5000, vcc_mv: -100, rx_uw: -5, tx_uw: -10, bias_ma: -2 }],
		['partial null + zeros', { temp_mc: 0, vcc_mv: 0, rx_uw: 0, tx_uw: 0, bias_ma: null }]
	];
	for (const [label, ddm] of badDdmCases) {
		const res = await renderNativePair(ddm);
		assert(!res.inc.includes('NaN') && !res.inc.includes('Infinity'), `25_onu (${label}) must never render NaN or Infinity`);
		assert(!res.dash.includes('NaN') && !res.dash.includes('Infinity'), `dashboard (${label}) must never render NaN or Infinity`);
		assert(!res.dash.includes('bad µW') && !res.dash.includes('oops µW') && !res.dash.includes('abc µW') && !res.dash.includes('xyz µW') && !res.dash.includes('( µW)'),
			`dashboard (${label}) must not emit raw invalid µW strings`);
		if (label === 'all null fields' || label === 'all empty strings' || label === 'empty obj' || label === 'partial null + zeros' || label === 'all NaN fields' || label === 'bad string fields' || label === 'Infinity fields') {
			assert(!res.inc.includes('DDM Uninit'), `25_onu (${label}) must not falsely report DDM Uninit`);
			assert(!res.dash.includes('DDM Uninit') && !res.dash.includes('DDM UNINIT'), `dashboard (${label}) must not falsely report DDM Uninit`);
		}
		if (label === 'all null fields' || label === 'all empty strings' || label === 'empty obj' || label === 'all NaN fields' || label === 'bad string fields' || label === 'Infinity fields') {
			assert(res.dash.includes('"N/A"') && !res.dash.includes('"Normal"') && !res.dash.includes('"Crit"') && !res.dash.includes('"DDM OK"'),
				`dashboard (${label}) must show N/A thermal badge and not Normal/Crit/DDM OK`);
		}
		if (label === 'negative fields') {
			assert(res.inc.includes('RX — / TX —') && res.inc.includes('-5.0 °C'), '25_onu negative rx/tx must render — while keeping negative temp');
			assert(res.dash.includes('RX LOS') && res.dash.includes('-5.00 °C') && res.dash.includes('-5.0 °C'), 'dashboard negative rx/tx must show RX LOS while keeping negative temp');
			assert(!res.dash.includes('-2.0 mA') && !res.dash.includes('-0.10 V') && !res.dash.includes('-0.100 V') && !res.dash.includes('-5 µW') && !res.dash.includes('-10 µW'),
				'dashboard negative bias_ma/vcc_mv/rx_uw/tx_uw must render — cleanly');
		}
		if (label === 'null ddm') {
			assert(res.inc.includes('Optical DDM (gn25l95)') && res.dash.includes('DDM N/A'), 'null ddm must degrade gracefully');
		}
	}

	// 6. SFP mode adversarial optics fields in 25_onu.js (must never render NaN or Infinity)
	const badSfpStatus = {
		online: true,
		onu_ip: '192.168.0.1',
		meta: { fw: 'test' },
		telem: {
			sys: { sl: [0, 0, 0], mem: [1000, 500] },
			opt: { rx: NaN, tx: 'bad', b: '', t: Infinity, soc: null },
			epon: { f: [0], ll: [0], s: ['down', '', '', ''] },
			sw: { uni: [0, 0, 0, 0, 0, 'bad', Infinity] },
			clk: [0]
		},
		sfp: [
			{ name: 'sfp2', present: 1, carrier: 1, state: 'up', speed: 1000, duplex: 'full', st: [0, 0, 0, 0, 'bad', Infinity], id: { vendor: 'Test', part: 'MOD' }, ddm: { ok: 1, rx: 'bad', tx: NaN, b: Infinity, v: 3.3, t: '' } }
		]
	};
	const badSfpInc = loadLuciModule(incPath, () => badSfpStatus);
	const badSfpJson = JSON.stringify(badSfpInc.mod.render(await badSfpInc.mod.load()));
	assert(!badSfpJson.includes('NaN') && !badSfpJson.includes('Infinity'), '25_onu SFP mode must never render NaN or Infinity');
	assert(badSfpJson.includes('RX No Signal / TX Off') && badSfpJson.includes('Bias —'), '25_onu SFP mode must degrade bad opt values cleanly');
	assert(badSfpJson.includes('RX — / TX —'), '25_onu SFP cage row must degrade bad ddm values cleanly');

	console.log('  [PASS] LuCI dashboard, config & 25_onu overview views rendered cleanly (SFP + native + FXS + PON-only + DDM edge cases)');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
