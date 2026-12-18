'use strict';
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

function makeEl(tag, attrs, children) {
	return {
		tag,
		attrs: attrs || {},
		children: Array.isArray(children) ? children : (children != null ? [children] : []),
		setAttribute(k, v) { this.attrs[k] = v; },
		appendChild(c) { this.children.push(c); }
	};
}

function loadLuciModule(filePath, mocks) {
	const src = fs.readFileSync(filePath, 'utf8')
		.replace(/^'require\s+[^']+';\s*$/gm, '');
	const ctx = Object.assign({
		E: makeEl,
		_: (s) => s,
		L: { resolveDefault: (p, d) => Promise.resolve(p).catch(() => d) },
		dom: { content: (el, ch) => { el.children = Array.isArray(ch) ? ch : [ch]; } },
		document: {
			createElementNS: (_ns, tag) => makeEl(tag, {}, []),
			createElement: (tag) => makeEl(tag, {}, [])
		},
		URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
		Blob: function(a) { this.parts = a; },
		poll: { add: () => {} },
		ui: { showModal: () => {}, hideModal: () => {} },
		rpc: { declare: (spec) => (...args) => mocks.rpc(spec, args) },
		uci: { load: () => Promise.resolve() },
		form: {
			Map: function(cfg, title) {
				this.cfg = cfg; this.title = title; this.sections = [];
				this.section = function() {
					const s = { opts: [], option(cls, name, label) { const o = { cls, name, label, depends() {} }; this.opts.push(o); return o; } };
					this.sections.push(s); return s;
				};
				this.render = () => makeEl('div', { map: cfg }, this.sections);
			},
			NamedSection: 'NamedSection',
			Flag: 'Flag',
			Value: 'Value'
		},
		view: { extend: (o) => o },
		baseclass: { extend: (o) => o },
		Promise, Date, Math, Number, Array, Object, String, JSON, isNaN
	}, mocks || {});
	return vm.runInNewContext('(function(){\n' + src + '\n})()', ctx, { filename: filePath });
}

const sampleTelem = {
	t: 'telem', seq: 42,
	sys: { ts: 1766050000, up: 3600, cpu: [4.2, 1.1, 2.0, 1.1, 95.8], mem: [26752, 20100, 16400, 3800, 1400, 184], ld: ['0.10', '0.08', '0.05'], sl: [1, 1, 1], wdt: [1, 1, 120, 1], rsp: [2, 0] },
	opt: { ok: 1, rx: -21.67, tx: 2.1, b: 13.5, v: 3.225, t: 45.1, soc: 68.5, fl: [0, 0, 0, 0, 0, 0, 0] },
	epon: { f: [1, 1, 1, 0, 0, 0, 1, 1, 1, 273], fec: [1, 1, 12, 0], ll: [1, 43, 1], mp: [1200, 2, 2, 0, 0, 500, 500, 750, 250, 2, 0], ev: [0, 0, 2, 0, 0, 0, 0, 0], oam: [1, 40, 40, 0, 0, 12, 8, 0, 0, 0], s: ['up', '00:13:25', '0x30', 'accepted', 'transparent'] },
	sw: { f: [1, 0, 1, 1], s: ['hisgmii', 'steady', 'on'], uni: [1, 100000, 200000, 100, 200, 1200, 800, 50, 40, 0, 0, 0, 0, 0, 0], pon: [1, 200000, 100000, 200, 100, 800, 1200, 40, 50, 0, 0, 0, 0, 0, 0], nic: [100, 90, 80, 0, 0, 0, 220913, 1146427, 0] },
	clk: [1, 'udp', 3, -2, 1, 12, 3, 0],
	udp: [100, 0, 5, 0, 4, 0, 2000, 0]
};
const sampleState = {
	online: true, age_ms: 500, onu_ip: '192.168.0.1', onu_port: 4178, history_count: 2, history_cap: 300,
	daemon: { up_s: 120, rx_telem: 60, tx_time_rsp: 2, rx_bad_src: 0 },
	meta: { fw: 'openwrt-rtl9602c-headless-epon', profile: 'headless-epon', soc_lim: { max: 95, crit: 110 }, ddm: { vendor: 'ODI', part: 'DFP-34X-2C2', lim_ok: 1, rx_lo: -28, rx_hi: -7, tx_lo: 0, tx_hi: 5, t_lo: -40, t_hi: 85 } },
	telem: sampleTelem,
	acks: [{ id: 'r1', cmd: 'ping', ts: 1766050000, status: 'ok', rc: 0, msg: 'pong' }]
};

const mocks = {
	rpc: (spec) => spec.method === 'history' ? Promise.resolve({ samples: [sampleTelem, sampleTelem] }) : Promise.resolve(sampleState)
};

const dash = loadLuciModule('htdocs/luci-static/resources/view/status/onu/dashboard.js', mocks);
const dashTree = dash.render([sampleState, { samples: [sampleTelem, sampleTelem] }]);
assert(JSON.stringify(dashTree).includes('ONLINE'));
assert(JSON.stringify(dashTree).includes('ODI'));
assert(JSON.stringify(dashTree).includes('pong'));

const cfg = loadLuciModule('htdocs/luci-static/resources/view/status/onu/config.js', mocks);
const cfgTree = cfg.render();
assert(JSON.stringify(cfgTree).includes('onu_ip'));
assert(JSON.stringify(cfgTree).includes('listen_port'));

const inc = loadLuciModule('htdocs/luci-static/resources/view/status/include/25_onu.js', mocks);
const incTree = inc.render(sampleState);
assert(JSON.stringify(incTree).includes('-21.67 dBm'));
assert(JSON.stringify(incTree).includes('0x2b'));

console.log('All luci-app-onu JS view tests passed.');
