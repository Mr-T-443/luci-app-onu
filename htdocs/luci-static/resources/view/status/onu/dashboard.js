'use strict';
'require view';
'require dom';
'require rpc';
'require poll';
'require ui';

var callStatus = rpc.declare({ object: 'luci.onu', method: 'status', expect: {} });
var callHistory = rpc.declare({ object: 'luci.onu', method: 'history', params: ['limit'], expect: {} });
var callExport = rpc.declare({ object: 'luci.onu', method: 'export_jsonl', params: ['limit'], expect: {} });
var callCommand = rpc.declare({
	object: 'luci.onu',
	method: 'command',
	params: ['cmd', 'ms', 'slot', 'epoch', 'stratum', 'enable', 'confirm'],
	expect: {}
});

function at(arr, idx, def) {
	if (!Array.isArray(arr) || arr[idx] == null)
		return def;
	return arr[idx];
}

function prop(obj, key, def) {
	if (!obj || obj[key] == null)
		return def;
	return obj[key];
}

function hex(v) {
	return '0x' + Number(v || 0).toString(16);
}

function fmtNum(v, dec, unit) {
	if (v == null || isNaN(v))
		return '-';
	var s = (dec != null) ? Number(v).toFixed(dec) : String(v);
	return unit ? (s + ' ' + unit) : s;
}

function fmtBytes(b) {
	if (b == null)
		return '-';
	var units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
	var v = Number(b), i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return v.toFixed(i === 0 ? 0 : 2) + ' ' + units[i];
}

function fmtRate(kbps) {
	if (kbps == null)
		return '-';
	if (kbps >= 1000)
		return (kbps / 1000).toFixed(2) + ' Mbps';
	return kbps + ' kbps';
}

function fmtUptime(s) {
	if (s == null)
		return '-';
	var d = Math.floor(s / 86400);
	var h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60);
	var sec = Math.floor(s % 60);
	var p = [];
	if (d > 0) p.push(d + 'd');
	if (h > 0 || d > 0) p.push(h + 'h');
	p.push(m + 'm ' + sec + 's');
	return p.join(' ');
}

function fmtEpoch(sec) {
	if (!sec || sec < 1700000000)
		return 'Unsynced';
	return new Date(sec * 1000).toLocaleString();
}

function badge(text, cls) {
	var colors = {
		ok: 'background:#198754;color:#fff',
		warn: 'background:#d97706;color:#fff',
		err: 'background:#dc2626;color:#fff',
		info: 'background:#2563eb;color:#fff',
		mut: 'background:#64748b;color:#fff'
	};
	return E('span', {
		style: 'display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;' +
			(colors[cls] || colors.mut)
	}, text);
}

function makeSparkline(values, color, lo, hi) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return E('div', { style: 'height:38px;font-size:11px;opacity:.6;line-height:38px' }, 'Collecting...');
	var min = (lo != null) ? lo : Math.min.apply(null, pts);
	var max = (hi != null) ? hi : Math.max.apply(null, pts);
	if (max - min < 0.001) { max += 1; min -= 1; }
	var w = 220, h = 38, step = w / (pts.length - 1);
	var d = pts.map(function(v, i) {
		var x = (i * step).toFixed(1);
		var y = (h - 3 - ((v - min) / (max - min)) * (h - 6)).toFixed(1);
		return x + ',' + y;
	}).join(' ');
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
	svg.setAttribute('style', 'width:100%;height:38px;display:block');
	var poly = document.createElementNS(ns, 'polyline');
	poly.setAttribute('fill', 'none');
	poly.setAttribute('stroke', color || '#2563eb');
	poly.setAttribute('stroke-width', '1.8');
	poly.setAttribute('points', d);
	svg.appendChild(poly);
	return svg;
}

function kpiCard(title, val, sub, series, color, lo, hi) {
	return E('div', {
		style: 'flex:1 1 190px;min-width:175px;border:1px solid rgba(128,128,128,.25);border-radius:8px;padding:10px 12px'
	}, [
		E('div', { style: 'font-size:11px;text-transform:uppercase;letter-spacing:.04em;opacity:.7' }, title),
		E('div', { style: 'font-size:20px;font-weight:700;margin:2px 0' }, val),
		E('div', { style: 'font-size:11px;opacity:.75;margin-bottom:4px' }, sub),
		makeSparkline(series, color, lo, hi)
	]);
}

function kvTable(title, rows) {
	return E('div', { class: 'cbi-section', style: 'margin-bottom:14px' }, [
		E('h3', {}, title),
		E('table', { class: 'table' }, rows.map(function(r) {
			return E('tr', { class: 'tr' }, [
				E('td', { class: 'td left', style: 'width:40%;font-weight:600' }, r[0]),
				E('td', { class: 'td left' }, r[1])
			]);
		}))
	]);
}

function fmtClkBadge(clk) {
	if (!at(clk, 0, 0))
		return badge('Clock Unsynced', 'warn');
	var s = 'Synced (' + at(clk, 1, 'udp') + ' S' + at(clk, 2, 0) + ', ' +
		at(clk, 3, 0) + 'ms, RTT ' + at(clk, 4, 0) + 'ms)';
	return badge(s, 'ok');
}

function renderBanner(st) {
	var t = prop(st, 'telem', {});
	var m = prop(st, 'meta', {});
	var sys = prop(t, 'sys', {});
	var sl = prop(sys, 'sl', [-1, -1, -1]);
	var on = !!prop(st, 'online', false);
	var slotCls = (at(sl, 0, -1) === at(sl, 1, -2)) ? 'ok' : 'warn';
	var summary = prop(m, 'fw', 'Waiting for metadata') + ' | ONU ' + prop(st, 'onu_ip', '-') + ':' +
		prop(st, 'onu_port', '-') + ' | Up ' + fmtUptime(prop(sys, 'up', null)) +
		' | Seq ' + prop(t, 'seq', '-') + ' | Samples ' + prop(st, 'history_count', 0) +
		'/' + prop(st, 'history_cap', 300);
	return E('div', {
		class: 'cbi-section',
		style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:10px 14px'
	}, [
		E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center' }, [
			badge(on ? 'ONLINE' : 'OFFLINE', on ? 'ok' : 'err'),
			badge(prop(m, 'profile', 'headless-epon'), 'info'),
			badge('Slot R' + at(sl, 0, -1) + '/C' + at(sl, 1, -1) + '/N' + at(sl, 2, -1), slotCls),
			fmtClkBadge(prop(t, 'clk', []))
		]),
		E('div', { style: 'font-size:12px;opacity:.8' }, summary)
	]);
}

function seriesOpt(hist, key) {
	return hist.map(function(s) { return prop(prop(s, 'opt', null), key, null); });
}

function seriesRate(hist) {
	return hist.map(function(s) {
		var u = prop(prop(s, 'sw', null), 'uni', null);
		return u ? (at(u, 5, 0) + at(u, 6, 0)) : null;
	});
}

function seriesCpu(hist) {
	return hist.map(function(s) { return at(prop(prop(s, 'sys', null), 'cpu', null), 0, null); });
}

function renderKpis(st, hist) {
	var t = prop(st, 'telem', {});
	var opt = prop(t, 'opt', {});
	var fl = prop(opt, 'fl', []);
	var uni = prop(prop(t, 'sw', {}), 'uni', []);
	var sys = prop(t, 'sys', {});
	var cpu = prop(sys, 'cpu', []);
	var mem = prop(sys, 'mem', []);
	var avMib = at(mem, 1, null) != null ? at(mem, 1, 0) / 1024 : null;
	var totMib = at(mem, 0, null) != null ? at(mem, 0, 0) / 1024 : null;

	return E('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px' }, [
		kpiCard('Optical RX Power', fmtNum(prop(opt, 'rx', null), 2, 'dBm'),
			'LOS: ' + (at(fl, 1, 0) ? 'YES' : 'No') + ' | Bias: ' + fmtNum(prop(opt, 'b', null), 2, 'mA'),
			seriesOpt(hist, 'rx'), '#0ea5e9', -32, -5),
		kpiCard('Optical TX Power', fmtNum(prop(opt, 'tx', null), 2, 'dBm'),
			'VCC: ' + fmtNum(prop(opt, 'v', null), 3, 'V') + ' | TX Fault: ' + (at(fl, 2, 0) ? 'YES' : 'No'),
			seriesOpt(hist, 'tx'), '#10b981', -5, 6),
		kpiCard('SoC / Module Temp', fmtNum(prop(opt, 'soc', null), 1, '°C'),
			'Optics DDM: ' + fmtNum(prop(opt, 't', null), 1, '°C'),
			seriesOpt(hist, 'soc'), '#f59e0b', 30, 95),
		kpiCard('UNI Throughput', fmtRate(at(uni, 5, 0) + at(uni, 6, 0)),
			'RX ' + fmtRate(at(uni, 5, null)) + ' / TX ' + fmtRate(at(uni, 6, null)),
			seriesRate(hist), '#8b5cf6', 0, null),
		kpiCard('ONU CPU & Memory', fmtNum(at(cpu, 0, null), 1, '%'),
			'Avail ' + fmtNum(avMib, 1, 'MiB') + ' / ' + fmtNum(totMib, 1, 'MiB') +
			' | RSS ' + fmtNum(at(mem, 5, null), 0, 'KiB'),
			seriesCpu(hist), '#ec4899', 0, 100)
	]);
}

function renderOpticsSection(t, m) {
	var o = prop(t, 'opt', {});
	var fl = prop(o, 'fl', []);
	var d = prop(m, 'ddm', {});
	var lim = prop(m, 'soc_lim', {});
	var limStr = prop(d, 'lim_ok', 0)
		? ('RX ' + d.rx_lo + '..' + d.rx_hi + ' dBm | TX ' + d.tx_lo + '..' + d.tx_hi +
			' dBm | Temp ' + d.t_lo + '..' + d.t_hi + ' °C')
		: 'Unavailable';
	return kvTable('Optics & SFF-8472 DDM', [
		['Module Vendor / Part', prop(d, 'vendor', '-') + ' / ' + prop(d, 'part', '-')],
		['RX / TX Optical Power', fmtNum(prop(o, 'rx', null), 3, 'dBm') + ' / ' + fmtNum(prop(o, 'tx', null), 3, 'dBm')],
		['Laser Bias / Supply Voltage', fmtNum(prop(o, 'b', null), 3, 'mA') + ' / ' + fmtNum(prop(o, 'v', null), 3, 'V')],
		['Module / SoC Temperature', fmtNum(prop(o, 't', null), 2, '°C') + ' / ' + fmtNum(prop(o, 'soc', null), 2, '°C') +
			' (Max ' + fmtNum(prop(lim, 'max', null), 0, '°C') + ', Crit ' + fmtNum(prop(lim, 'crit', null), 0, '°C') + ')'],
		['Optical Flags', 'RX_LOS=' + at(fl, 1, 0) + ' TX_FAULT=' + at(fl, 2, 0) + ' TX_DIS=' + at(fl, 3, 0) +
			' Alarms=' + hex(at(fl, 4, 0)) + ' Warn=' + hex(at(fl, 5, 0))],
		['DDM Alarm Thresholds', limStr]
	]);
}

function renderEponSection(t) {
	var e = prop(t, 'epon', {});
	var f = prop(e, 'f', []), fec = prop(e, 'fec', []), ll = prop(e, 'll', []);
	var mp = prop(e, 'mp', []), ev = prop(e, 'ev', []), oam = prop(e, 'oam', []), s = prop(e, 's', []);
	var llStr = at(ll, 0, 0)
		? ('Valid LLID ' + hex(at(ll, 1, 0)) + ' (' + at(ll, 2, 0) + ' flows)')
		: 'Unregistered';
	return kvTable('EPON / MPCP / OAM', [
		['Link State', 'Active=' + at(f, 0, 0) + ' Laser=' + at(f, 2, 0) + ' Signal=' + at(f, 6, 0) +
			' RxSync=' + at(f, 8, 0) + ' RxState=' + hex(at(f, 9, 0))],
		['LLID & Registration', llStr + ' | Regs=' + at(ev, 2, 0) + ' Fail=' + at(ev, 3, 0) + ' Dereg=' + at(ev, 4, 0)],
		['OAM / CTC', at(s, 0, '-') + ' | Auth=' + at(s, 3, '-') + ' | OUI=' + at(s, 1, '-') +
			' | CTC=' + at(s, 2, '-') + ' | VLAN=' + at(s, 4, '-')],
		['FEC (US / DS)', 'US=' + at(fec, 0, 0) + ' DS=' + at(fec, 1, 0) +
			' | Corrected=' + at(fec, 2, 0) + ' Uncorrected=' + at(fec, 3, 0)],
		['MPCP & OAM Counters', 'Gates=' + at(mp, 6, 0) + ' Reports=' + at(mp, 5, 0) +
			' CRC8Err=' + at(mp, 4, 0) + ' | OAM RX/TX=' + at(oam, 1, 0) + '/' + at(oam, 2, 0)],
		['Optical Events', 'LOS=' + at(ev, 0, 0) + ' CDR Resets=' + at(ev, 1, 0) +
			' DyingGasp=' + at(f, 4, 0) + ' DataHold=' + at(f, 5, 0)]
	]);
}

function fmtPortMib(m) {
	return 'RX ' + fmtBytes(at(m, 1, 0)) + ' (' + fmtRate(at(m, 5, 0)) + ', ' + at(m, 7, 0) + ' pps) | ' +
		'TX ' + fmtBytes(at(m, 2, 0)) + ' (' + fmtRate(at(m, 6, 0)) + ', ' + at(m, 8, 0) + ' pps) | ' +
		'Drop=' + at(m, 10, 0) + ' CRC=' + at(m, 11, 0);
}

function renderSwitchSection(t) {
	var sw = prop(t, 'sw', {});
	var f = prop(sw, 'f', []), s = prop(sw, 's', []);
	var n = prop(sw, 'nic', []);
	return kvTable('Host SerDes, Switch MIBs & NIC', [
		['Host SerDes / Link', at(s, 0, '-') + ' (' + at(s, 1, '-') + ') | Link=' + at(f, 0, 0) +
			' Autoneg=' + at(f, 2, 0) + ' Forced=' + at(f, 3, 0) + ' Mirror=' + at(s, 2, '-')],
		['Port 0 (UNI)', fmtPortMib(prop(sw, 'uni', []))],
		['Port 2 (PON)', fmtPortMib(prop(sw, 'pon', []))],
		['NIC & br0 Mgmt', 'IRQ=' + at(n, 0, 0) + ' NAPI=' + at(n, 1, 0) + ' PonDrop=' + at(n, 3, 0) +
			' Storm=' + at(n, 5, 0) + ' | br0 RX/TX ' + fmtBytes(at(n, 6, 0)) + ' / ' + fmtBytes(at(n, 7, 0))]
	]);
}

function renderSystemSection(st) {
	var t = prop(st, 'telem', {}), sys = prop(t, 'sys', {});
	var cpu = prop(sys, 'cpu', []), mem = prop(sys, 'mem', []), ld = prop(sys, 'ld', []);
	var wdt = prop(sys, 'wdt', []), rsp = prop(sys, 'rsp', []), clk = prop(t, 'clk', []);
	var u = prop(t, 'udp', []), d = prop(st, 'daemon', {});
	return kvTable('System, Watchdog, Clock & UDP Health', [
		['CPU Breakdown', 'Total ' + fmtNum(at(cpu, 0, null), 1, '%') + ' (User ' + fmtNum(at(cpu, 1, null), 1, '%') +
			', Sys ' + fmtNum(at(cpu, 2, null), 1, '%') + ', SoftIRQ ' + fmtNum(at(cpu, 3, null), 1, '%') +
			', Idle ' + fmtNum(at(cpu, 4, null), 1, '%') + ') | Load ' + ld.join(' ')],
		['Memory (KiB)', 'Total ' + at(mem, 0, 0) + ' | Avail ' + at(mem, 1, 0) +
			' | Free ' + at(mem, 2, 0) + ' | Cached ' + at(mem, 3, 0) +
			' | Slab ' + at(mem, 4, 0) + ' | sfp-telem RSS ' + at(mem, 5, 0)],
		['Watchdog & Respawns', 'userland_ok=' + at(wdt, 0, 0) + ' flag=' + at(wdt, 1, 0) +
			' deadline=' + at(wdt, 2, 0) + 's clients=' + at(wdt, 3, 0) +
			' | Starts=' + at(rsp, 0, 0) + ' Fast=' + at(rsp, 1, 0)],
		['ONU Wall Clock', fmtEpoch(prop(sys, 'ts', 0)) + ' | Syncs=' + at(clk, 6, 0) +
			' Errs=' + at(clk, 7, 0) + ' Age=' + at(clk, 5, 0) + 's'],
		['ONU UDP / Router onud', 'ONU TX/RX=' + at(u, 0, 0) + '/' + at(u, 2, 0) +
			' (iv=' + at(u, 6, '-') + 'ms, paused=' + at(u, 7, 0) + ') | onud RX telem=' +
			prop(d, 'rx_telem', 0) + ' time_rsp=' + prop(d, 'tx_time_rsp', 0) + ' bad_src=' + prop(d, 'rx_bad_src', 0)]
	]);
}

function renderAcks(acks) {
	var rows = (acks || []).slice().reverse().map(function(a) {
		var detail = prop(a, 'msg', '');
		if (a.data && a.data.log)
			detail += '\n' + a.data.log;
		else if (a.data)
			detail += ' ' + JSON.stringify(a.data);
		return E('tr', { class: 'tr' }, [
			E('td', { class: 'td' }, fmtEpoch(a.ts)),
			E('td', { class: 'td' }, prop(a, 'id', '-')),
			E('td', { class: 'td' }, prop(a, 'cmd', '-')),
			E('td', { class: 'td' }, badge(prop(a, 'status', '-') + ' (' + a.rc + ')', a.rc === 0 ? 'ok' : 'err')),
			E('td', { class: 'td', style: 'white-space:pre-wrap;font-family:monospace;font-size:11px' }, detail)
		]);
	});
	if (rows.length === 0)
		rows.push(E('tr', { class: 'tr' }, [E('td', { class: 'td', colspan: 5 }, 'No command ACKs recorded yet.')]));
	return E('table', { class: 'table' }, [
		E('tr', { class: 'tr table-titles' }, [
			E('th', { class: 'th' }, 'Time'),
			E('th', { class: 'th' }, 'ID'),
			E('th', { class: 'th' }, 'Command'),
			E('th', { class: 'th' }, 'Result'),
			E('th', { class: 'th' }, 'Message / Payload')
		])
	].concat(rows));
}

return view.extend({
	hist: [],
	lastSeq: -1,

	load: function() {
		return Promise.all([callStatus(), callHistory(300)]);
	},

	execCmd: function(cmd, opts, statusEl) {
		var o = opts || {};
		statusEl.textContent = 'Sending ' + cmd + '...';
		return callCommand(cmd, o.ms, o.slot, o.epoch, o.stratum, o.enable, o.confirm).then(function(res) {
			if (res && res.ack)
				statusEl.textContent = res.ack.cmd + ': ' + res.ack.status + ' (' + res.ack.msg + ')';
			else if (res && res.ok)
				statusEl.textContent = cmd + ': ' + prop(res, 'msg', 'sent');
			else
				statusEl.textContent = 'Error: ' + prop(res, 'error', 'failed');
		}).catch(function(e) {
			statusEl.textContent = 'RPC error: ' + e.message;
		});
	},

	confirmDanger: function(title, body, onYes) {
		ui.showModal(title, [
			E('p', {}, body),
			E('div', { class: 'right' }, [
				E('button', { class: 'btn', click: ui.hideModal }, 'Cancel'),
				' ',
				E('button', {
					class: 'btn cbi-button-negative',
					click: function() { ui.hideModal(); onYes(); }
				}, 'Confirm')
			])
		]);
	},

	exportJsonl: function(statusEl) {
		statusEl.textContent = 'Exporting JSONL...';
		return callExport(600).then(function(res) {
			var blob = new Blob([prop(res, 'jsonl', '')], { type: 'application/x-ndjson' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = 'sfp-onu-telemetry-' + Date.now() + '.jsonl';
			a.click();
			URL.revokeObjectURL(url);
			statusEl.textContent = 'Exported JSONL.';
		});
	},

	buildControls: function(getState, statusEl) {
		var self = this;
		var ivInput = E('input', { type: 'number', min: 500, max: 60000, step: 500, value: 2000, style: 'width:90px' });
		var btn = function(label, cls, fn) {
			return E('button', { class: 'btn ' + (cls || 'cbi-button-action'), style: 'margin:2px', click: fn }, label);
		};
		return E('div', { class: 'cbi-section' }, [
			E('h3', {}, 'Remote Management & Diagnostics'),
			E('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px' }, [
				btn('Ping', 'cbi-button-action', function() { self.execCmd('ping', {}, statusEl); }),
				btn('Refresh Meta', 'cbi-button-action', function() { self.execCmd('meta', {}, statusEl); }),
				btn('Sync Time Now', 'cbi-button-apply', function() { self.execCmd('sync_time', {}, statusEl); }),
				btn('Pause', 'cbi-button-neutral', function() { self.execCmd('pause', {}, statusEl); }),
				btn('Resume', 'cbi-button-neutral', function() { self.execCmd('resume', {}, statusEl); }),
				btn('Refresh Slot', 'cbi-button-neutral', function() { self.execCmd('slot_refresh', {}, statusEl); }),
				btn('Services Log', 'cbi-button-neutral', function() { self.execCmd('diag_logs', {}, statusEl); }),
				btn('Restart OAMD', 'cbi-button-neutral', function() { self.execCmd('oamd_restart', {}, statusEl); }),
				btn('OAMD Trace On', 'cbi-button-neutral', function() { self.execCmd('oamd_trace', { enable: true }, statusEl); }),
				btn('OAMD Trace Off', 'cbi-button-neutral', function() { self.execCmd('oamd_trace', { enable: false }, statusEl); }),
				btn('Export JSONL', 'cbi-button-positive', function() { self.exportJsonl(statusEl); })
			]),
			E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px' }, [
				E('span', {}, 'Interval (ms):'), ivInput,
				btn('Apply Interval', 'cbi-button-apply', function() {
					self.execCmd('set_interval', { ms: Number(ivInput.value) || 2000 }, statusEl);
				}),
				btn('Commit Running Slot', 'cbi-button-negative', function() {
					var sl = prop(prop(prop(getState(), 'telem', {}), 'sys', {}), 'sl', []);
					var run = at(sl, 0, -1);
					if (run !== 0 && run !== 1) { statusEl.textContent = 'Running slot unknown.'; return; }
					self.confirmDanger('Commit Running Slot ' + run,
						'Persist slot ' + run + ' as the primary boot slot in U-Boot env?',
						function() { self.execCmd('commit_slot', { slot: run, confirm: true }, statusEl); });
				}),
				btn('Reboot ONU', 'cbi-button-negative', function() {
					self.confirmDanger('Reboot SFP ONU',
						'Reboot the RTL9602C SFP ONU stick? WAN fiber link will drop briefly.',
						function() { self.execCmd('reboot', { confirm: true }, statusEl); });
				}),
				statusEl
			])
		]);
	},

	appendSample: function(st) {
		var t = prop(st, 'telem', null);
		var seq = prop(t, 'seq', null);
		if (seq == null || seq === this.lastSeq)
			return;
		this.lastSeq = seq;
		this.hist.push(t);
		if (this.hist.length > prop(st, 'history_cap', 300))
			this.hist.shift();
	},

	updateView: function(container, st) {
		var s = st || {};
		var t = prop(s, 'telem', {});
		var m = prop(s, 'meta', {});
		this.appendSample(s);
		dom.content(container, [
			renderBanner(s),
			renderKpis(s, this.hist),
			renderOpticsSection(t, m),
			renderEponSection(t),
			renderSwitchSection(t),
			renderSystemSection(s),
			E('div', { class: 'cbi-section' }, [
				E('h3', {}, 'Command ACK Console'),
				renderAcks(prop(s, 'acks', []))
			])
		]);
	},

	render: function(data) {
		var self = this;
		var curState = data[0] || {};
		this.hist = (data[1] && Array.isArray(data[1].samples)) ? data[1].samples : [];
		if (this.hist.length > 0)
			this.lastSeq = this.hist[this.hist.length - 1].seq;

		var liveBox = E('div', {});
		var statusEl = E('span', { style: 'font-size:12px;opacity:.85;margin-left:6px' }, '');
		this.updateView(liveBox, curState);

		poll.add(function() {
			return callStatus().then(function(st) {
				curState = st || {};
				self.updateView(liveBox, curState);
			});
		}, 2);

		return E('div', { class: 'cbi-map' }, [
			E('h2', {}, 'SFP ONU Telemetry & Management'),
			this.buildControls(function() { return curState; }, statusEl),
			liveBox
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
