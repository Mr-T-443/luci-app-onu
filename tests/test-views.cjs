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
		poll: { add: (fn) => { sandbox._pollFn = fn; } },
		ui: { showModal: () => {}, hideModal: () => {} },
		uci: { load: () => Promise.resolve() },
		form: {
			Map: function(cfg, title, desc) {
				this.cfg = cfg; this.title = title; this.desc = desc; this.sections = [];
				this.section = function() {
					const sec = { options: [], option: function(cls, name, label) {
						const o = { name, label, depends: () => {} };
						this.options.push(o);
						return o;
					}};
					this.sections.push(sec);
					return sec;
				};
				this.render = function() { return makeEl('div', { class: 'cbi-map' }, this.sections); };
			},
			NamedSection: function() {},
			Flag: function() {},
			Value: function() {}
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
		opt: { ok: 1, rx: -21.4, tx: 2.2, b: 13.1, v: 3.24, t: 45.2, soc: 68.5, fl: [0, 0, 0, 0, 0, 0, 0] },
		epon: { f: [1, 1, 1, 0, 0, 0, 1, 1, 1, 0x111], fec: [1, 1, 12, 0], ll: [1, 0x2b, 1], mp: [10, 1, 1, 0, 0, 50, 50, 80, 40, 0, 0], ev: [0, 0, 1, 0, 0, 0, 0, 0], oam: [1, 10, 10, 0, 0, 5, 3, 0, 0, 0], s: ['up', '00:13:25', '0x30', 'accepted', 'transparent'] },
		sw: { f: [1, 0, 1, 1], s: ['hisgmii', 'steady', 'on'], uni: [1, 1048576, 2097152, 100, 200, 1200, 2400, 50, 80, 0, 0, 0, 0, 0, 0], pon: [1, 1048576, 2097152, 100, 200, 1200, 2400, 50, 80, 0, 0, 0, 0, 0, 0], nic: [100, 90, 80, 0, 0, 0, 50000, 60000, 0] },
		clk: [1, 'udp', 3, 1, 2, 10, 1, 0],
		udp: [10, 0, 2, 0, 1, 0, 2000, 0]
	},
	acks: [{ id: 'r1', cmd: 'ping', ts: 1797580000, status: 'ok', rc: 0, msg: 'pong' }]
};

const root = path.resolve(__dirname, '..');
const rpcMock = (spec) => {
	if (spec.method === 'status') return sampleStatus;
	if (spec.method === 'history') return { samples: [sampleStatus.telem, Object.assign({}, sampleStatus.telem, { seq: 11 })] };
	return { ok: true };
};

(async () => {
	const dash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/dashboard.js'), rpcMock);
	const dashData = await dash.mod.load();
	const dashTree = dash.mod.render(dashData);
	assert.strictEqual(dashTree.tag, 'div');
	assert(JSON.stringify(dashTree).includes('DFP-34X-2C2'));
	assert(JSON.stringify(dashTree).includes('-21.40 dBm'));

	const cfg = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/onu/config.js'), rpcMock);
	await cfg.mod.load();
	const cfgTree = cfg.mod.render();
	assert(JSON.stringify(cfgTree).includes('onu_ip'));
	assert(JSON.stringify(cfgTree).includes('manage_firewall'));

	const inc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/25_onu.js'), rpcMock);
	const incData = await inc.mod.load();
	const incTree = inc.mod.render(incData);
	assert.strictEqual(incTree.tag, 'table');
	assert(JSON.stringify(incTree).includes('LLID 0x2b'));

	console.log('  [PASS] LuCI dashboard, config & 25_onu overview views rendered cleanly');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
