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

function loadStylesheet() {
	if (document.getElementById('onu-view-css'))
		return;
	var ver = (L.env && L.env.resource_version) ? ('?v=' + L.env.resource_version) : '';
	var head = document.querySelector('head');
	if (!head)
		return;
	head.appendChild(E('link', {
		id: 'onu-view-css',
		rel: 'stylesheet',
		type: 'text/css',
		href: L.resource('view/status/onu/onu.css') + ver
	}));
}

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
		return '—';
	var s = (dec != null) ? Number(v).toFixed(dec) : String(v);
	return unit ? (s + ' ' + unit) : s;
}

function fmtBytes(b) {
	if (b == null)
		return '—';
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
		return '—';
	if (kbps >= 1000)
		return (kbps / 1000).toFixed(2) + ' Mbps';
	return kbps + ' kbps';
}

function fmtUptime(s) {
	if (s == null)
		return '—';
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

function pill(text, tone) {
	return E('span', { class: 'onu-pill onu-pill-' + (tone || 'mut') }, text);
}

function flagPill(cond, onTxt, offTxt, onTone, offTone) {
	return pill(cond ? onTxt : offTxt, cond ? onTone : offTone);
}

function widgetBox(title, rightNode, bodyNode, flush) {
	var headKids = [E('h3', { class: 'onu-box-title' }, title)];
	if (rightNode)
		headKids.push(rightNode);
	return E('div', { class: 'onu-box' }, [
		E('div', { class: 'onu-box-head' }, headKids),
		E('div', { class: flush ? 'onu-box-body-flush' : 'onu-box-body' }, bodyNode)
	]);
}

function kvRows(rows) {
	return E('table', { class: 'onu-kv' }, rows.map(function(r) {
		return E('tr', {}, [
			E('td', { class: 'onu-k' }, r[0]),
			E('td', { class: 'onu-v' }, r[1])
		]);
	}));
}

function meterBar(label, rightText, pct, tone) {
	var clamped = Math.max(0, Math.min(100, Number(pct) || 0));
	return E('div', { class: 'onu-meter' }, [
		E('div', { class: 'onu-meter-top' }, [
			E('span', {}, label),
			E('span', {}, rightText)
		]),
		E('div', { class: 'onu-meter-track' }, [
			E('div', { class: 'onu-meter-fill ' + (tone || ''), style: 'width:' + clamped.toFixed(1) + '%' })
		])
	]);
}

function svgEl(tag, attrs) {
	var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	Object.keys(attrs || {}).forEach(function(k) { el.setAttribute(k, String(attrs[k])); });
	return el;
}

function computeRange(pts, lo, hi) {
	var min = (lo != null) ? lo : Math.min.apply(null, pts);
	var max = (hi != null) ? hi : Math.max.apply(null, pts);
	if (max - min < 0.01) {
		max += 1;
		min -= 1;
	}
	return { min: min, max: max };
}

function buildAreaSvg(pts, w, h, color, lo, hi, gridLines) {
	var r = computeRange(pts, lo, hi);
	var pad = 4, step = w / (pts.length - 1);
	var coords = pts.map(function(v, i) {
		var x = (i * step).toFixed(1);
		var y = (h - pad - ((v - r.min) / (r.max - r.min)) * (h - pad * 2)).toFixed(1);
		return x + ',' + y;
	});
	var svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, class: gridLines ? 'onu-chart-svg' : 'onu-spark-svg', preserveAspectRatio: 'none' });
	if (gridLines) {
		[0.25, 0.5, 0.75].forEach(function(f) {
			var gy = (h * f).toFixed(1);
			svg.appendChild(svgEl('line', { x1: 0, y1: gy, x2: w, y2: gy, stroke: 'rgba(128,128,128,0.2)', 'stroke-width': 1 }));
		});
	}
	var areaPts = '0,' + h + ' ' + coords.join(' ') + ' ' + w + ',' + h;
	svg.appendChild(svgEl('polygon', { points: areaPts, fill: color, 'fill-opacity': '0.16' }));
	svg.appendChild(svgEl('polyline', { points: coords.join(' '), fill: 'none', stroke: color, 'stroke-width': gridLines ? '2' : '1.8', 'vector-effect': 'non-scaling-stroke' }));
	return { svg: svg, min: r.min, max: r.max };
}

function sparkWidget(values, color, lo, hi) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return E('div', { class: 'onu-spark-wrap' }, [E('div', { class: 'onu-spark-empty' }, 'Collecting samples...')]);
	var built = buildAreaSvg(pts, 240, 38, color, lo, hi, false);
	return E('div', { class: 'onu-spark-wrap' }, [built.svg]);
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

function heroTags(st, t) {
	var sl = prop(prop(t, 'sys', {}), 'sl', [-1, -1, -1]);
	var clk = prop(t, 'clk', []);
	var sw = prop(t, 'sw', {}), swf = prop(sw, 'f', []), sws = prop(sw, 's', []);
	var on = !!prop(st, 'online', false);
	var slotCommitted = at(sl, 0, -1) >= 0 && at(sl, 0, -1) === at(sl, 1, -2);
	var slotTxt = slotCommitted ? ('Slot ' + at(sl, 0, 0) + ' Committed') : ('Slot R' + at(sl, 0, '?') + '/C' + at(sl, 1, '?'));
	var clkTxt = at(clk, 0, 0) ? ('Clock S' + at(clk, 2, 0) + ' • ' + at(clk, 3, 0) + 'ms') : 'Clock Unsynced';
	var serdesUp = !!at(swf, 0, 0);
	var serdesTxt = (at(sws, 0, 'serdes') + (serdesUp ? ' UP' : ' DOWN')).toUpperCase();
	return E('div', { class: 'onu-hero-tags' }, [
		flagPill(on, 'Online', 'Offline', 'ok', 'err'),
		pill(slotTxt, slotCommitted ? 'ok' : 'warn'),
		pill(clkTxt, at(clk, 0, 0) ? 'info' : 'warn'),
		pill(serdesTxt, serdesUp ? 'ok' : 'warn')
	]);
}

function renderHero(st, actionsNode) {
	var t = prop(st, 'telem', {}), m = prop(st, 'meta', {});
	var sys = prop(t, 'sys', {}), d = prop(m, 'ddm', {});
	var on = !!prop(st, 'online', false);
	var title = (prop(d, 'vendor', '') ? (d.vendor + ' ' + prop(d, 'part', '')) : 'SFP ONU Stick').trim();
	var sub = prop(m, 'fw', 'Waiting for telemetry') + '  •  ' + prop(st, 'onu_ip', '—') + ':' +
		prop(st, 'onu_port', '—') + '  •  Up ' + fmtUptime(prop(sys, 'up', null)) +
		'  •  ' + prop(st, 'history_count', 0) + '/' + prop(st, 'history_cap', 300) + ' samples';

	return E('div', { class: 'onu-box' }, [
		E('div', { class: 'onu-hero' }, [
			E('div', { class: 'onu-hero-id' }, [
				E('span', { class: 'onu-dot' + (on ? ' online' : '') }),
				E('div', {}, [
					E('div', { class: 'onu-hero-title' }, title),
					E('div', { class: 'onu-hero-meta' }, sub)
				])
			]),
			heroTags(st, t),
			actionsNode
		])
	]);
}

function kpiPair(l1, v1, l2, v2) {
	return E('div', { class: 'onu-kpi-pair' }, [
		E('div', {}, [
			E('div', { class: 'onu-kpi-item-lbl' }, l1),
			E('div', { class: 'onu-kpi-item-val' }, v1)
		]),
		E('div', {}, [
			E('div', { class: 'onu-kpi-item-lbl' }, l2),
			E('div', { class: 'onu-kpi-item-val' }, v2)
		])
	]);
}

function renderOpticsKpi(st, hist) {
	var o = prop(prop(st, 'telem', {}), 'opt', {});
	var fl = prop(o, 'fl', []);
	var rxLos = !!at(fl, 1, 0), txFault = !!at(fl, 2, 0);
	var badgeTxt = txFault ? 'TX Fault' : (rxLos ? 'RX LOS' : 'Signal OK');
	var badgeTone = (txFault || rxLos) ? 'warn' : 'ok';
	var rxVal = (prop(o, 'rx', null) != null) ? fmtNum(o.rx, 2, 'dBm') : 'No Signal';
	var txVal = (prop(o, 'tx', null) != null) ? fmtNum(o.tx, 2, 'dBm') : 'Off';

	return widgetBox('Optical Power', pill(badgeTxt, badgeTone), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('RX Power', rxVal, 'TX Power', txVal),
		E('div', { class: 'onu-kpi-foot' }, [
			E('span', {}, 'Laser Bias: ' + fmtNum(prop(o, 'b', null), 2, 'mA')),
			E('span', {}, 'Supply: ' + fmtNum(prop(o, 'v', null), 3, 'V'))
		]),
		sparkWidget(seriesOpt(hist, 'rx'), '#4da1c0', -32, -5)
	]), true);
}

function renderThermalKpi(st, hist) {
	var o = prop(prop(st, 'telem', {}), 'opt', {});
	var lim = prop(prop(st, 'meta', {}), 'soc_lim', {});
	var soc = prop(o, 'soc', null), maxT = prop(lim, 'max', 95);
	var pct = (soc != null && maxT > 0) ? (soc / maxT) * 100 : 0;
	var tone = (soc != null && soc >= 85) ? 'err' : ((soc != null && soc >= 75) ? 'warn' : 'ok');
	var label = tone === 'err' ? 'Hot' : (tone === 'warn' ? 'Warm' : 'Normal');

	return widgetBox('Thermal & Limits', pill(label, tone), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('SoC Die', fmtNum(soc, 1, '°C'), 'Module DDM', fmtNum(prop(o, 't', null), 1, '°C')),
		meterBar('SoC Thermal Budget', fmtNum(soc, 0, '°C') + ' / ' + maxT + ' °C', pct, tone),
		sparkWidget(seriesOpt(hist, 'soc'), '#e0a800', 30, 95)
	]), true);
}

function renderLinkKpi(st, hist) {
	var sw = prop(prop(st, 'telem', {}), 'sw', {});
	var u = prop(sw, 'uni', []), f = prop(sw, 'f', []), s = prop(sw, 's', []);
	var up = !!at(f, 0, 0);

	return widgetBox('UNI Throughput', pill(up ? (at(s, 0, 'link').toUpperCase() + ' UP') : 'Link Down', up ? 'ok' : 'err'),
		E('div', { class: 'onu-kpi-body' }, [
			kpiPair('RX Rate', fmtRate(at(u, 5, 0)), 'TX Rate', fmtRate(at(u, 6, 0))),
			E('div', { class: 'onu-kpi-foot' }, [
				E('span', {}, 'Total RX: ' + fmtBytes(at(u, 1, 0))),
				E('span', {}, 'Total TX: ' + fmtBytes(at(u, 2, 0)))
			]),
			sparkWidget(seriesRate(hist), '#8e5bd8', 0, null)
		]), true);
}

function renderSysKpi(st, hist) {
	var sys = prop(prop(st, 'telem', {}), 'sys', {});
	var cpu = prop(sys, 'cpu', []), mem = prop(sys, 'mem', []), wdt = prop(sys, 'wdt', []);
	var tot = at(mem, 0, 0), avail = at(mem, 1, 0);
	var used = Math.max(0, tot - avail);
	var usedPct = tot > 0 ? (used / tot) * 100 : 0;
	var wdtOk = !!at(wdt, 0, 0);

	return widgetBox('ONU System & RAM', pill(wdtOk ? 'WDT OK' : 'WDT Pending', wdtOk ? 'ok' : 'warn'),
		E('div', { class: 'onu-kpi-body' }, [
			kpiPair('CPU Usage', fmtNum(at(cpu, 0, null), 1, '%'), 'RAM Avail', fmtNum(avail / 1024, 1, 'MiB')),
			meterBar('Memory Used (' + fmtNum(at(mem, 5, 0), 0, 'KiB') + ' RSS)',
				fmtNum(used / 1024, 1, 'MiB') + ' / ' + fmtNum(tot / 1024, 1, 'MiB'), usedPct, usedPct > 80 ? 'warn' : 'ok'),
			sparkWidget(seriesCpu(hist), '#00ac59', 0, 100)
		]), true);
}

function eponPhysPills(f) {
	return E('div', { class: 'onu-pill-row' }, [
		flagPill(at(f, 0, 0), 'EPON Active', 'Inactive', 'ok', 'mut'),
		flagPill(at(f, 2, 0), 'Laser ON', 'Laser OFF', 'info', 'mut'),
		flagPill(at(f, 6, 0), 'Signal OK', 'No Signal', 'ok', 'warn'),
		flagPill(at(f, 8, 0), 'RX Sync', 'No Sync', 'ok', 'mut')
	]);
}

function renderEponBox(t) {
	var e = prop(t, 'epon', {});
	var f = prop(e, 'f', []), fec = prop(e, 'fec', []), ll = prop(e, 'll', []);
	var mp = prop(e, 'mp', []), ev = prop(e, 'ev', []), oam = prop(e, 'oam', []), s = prop(e, 's', []);
	var llidStr = at(ll, 0, 0) ? ('LLID ' + hex(at(ll, 1, 0)) + ' (' + at(ll, 2, 0) + ' flows)') : 'Unregistered';
	var fecStr = (at(fec, 0, 0) ? 'US On' : 'US Off') + ' / ' + (at(fec, 1, 0) ? 'DS On' : 'DS Off') +
		'  •  Corr ' + at(fec, 2, 0) + ' / Uncorr ' + at(fec, 3, 0);

	return widgetBox('EPON & OAM Control Plane', pill(at(s, 0, 'unknown'), at(s, 0, '') === 'up' ? 'ok' : 'warn'), kvRows([
		['Physical State', eponPhysPills(f)],
		['LLID & Flows', llidStr],
		['OAM / CTC Auth', at(s, 3, '—') + '  •  OUI ' + at(s, 1, '—') + '  •  CTC ' + at(s, 2, '—')],
		['OLT VLAN Mode', at(s, 4, '—')],
		['FEC (US / DS)', fecStr],
		['MPCP & OAM Frames', 'Gates ' + at(mp, 6, 0) + ' • Reports ' + at(mp, 5, 0) + ' • OAM ' + at(oam, 1, 0) + '/' + at(oam, 2, 0)],
		['Optical Events', 'LOS ' + at(ev, 0, 0) + ' • CDR Resets ' + at(ev, 1, 0) + ' • Regs ' + at(ev, 2, 0) + ' (Fail ' + at(ev, 3, 0) + ')']
	]), true);
}

function opticsFlagPills(fl) {
	return E('div', { class: 'onu-pill-row' }, [
		flagPill(at(fl, 1, 0), 'RX_LOS', 'RX OK', 'warn', 'ok'),
		flagPill(at(fl, 2, 0), 'TX_FAULT', 'TX OK', 'err', 'ok'),
		flagPill(at(fl, 3, 0), 'TX_DIS', 'TX EN', 'warn', 'mut'),
		pill('Alarms ' + hex(at(fl, 4, 0)), at(fl, 4, 0) ? 'warn' : 'mut')
	]);
}

function renderOpticsBox(t, m) {
	var o = prop(t, 'opt', {}), fl = prop(o, 'fl', []);
	var d = prop(m, 'ddm', {}), lim = prop(m, 'soc_lim', {});
	var okLim = !!prop(d, 'lim_ok', 0);
	var limRx = okLim ? (fmtNum(d.rx_lo, 1, '') + ' .. ' + fmtNum(d.rx_hi, 1, 'dBm')) : '—';
	var limTx = okLim ? (fmtNum(d.tx_lo, 1, '') + ' .. ' + fmtNum(d.tx_hi, 1, 'dBm')) : '—';
	var limT = okLim ? (fmtNum(d.t_lo, 0, '') + ' .. ' + fmtNum(d.t_hi, 0, '°C')) : '—';

	return widgetBox('SFF-8472 Optics & Thresholds', flagPill(prop(o, 'ok', 0), 'DDM OK', 'DDM N/A', 'ok', 'warn'), kvRows([
		['Transceiver Module', prop(d, 'vendor', '—') + ' ' + prop(d, 'part', '')],
		['RX / TX Power', fmtNum(prop(o, 'rx', null), 3, 'dBm') + '  /  ' + fmtNum(prop(o, 'tx', null), 3, 'dBm')],
		['Bias / Voltage', fmtNum(prop(o, 'b', null), 3, 'mA') + '  /  ' + fmtNum(prop(o, 'v', null), 3, 'V')],
		['Module / SoC Temp', fmtNum(prop(o, 't', null), 2, '°C') + '  /  ' + fmtNum(prop(o, 'soc', null), 2, '°C') +
			'  (Max ' + prop(lim, 'max', 95) + '°C, Crit ' + prop(lim, 'crit', 110) + '°C)'],
		['Optical Flags', opticsFlagPills(fl)],
		['RX / TX Alarm Range', 'RX ' + limRx + '  •  TX ' + limTx],
		['Module Temp Range', limT]
	]), true);
}

function portCompareRow(label, uniVal, ponVal) {
	return E('tr', {}, [
		E('td', {}, label),
		E('td', {}, uniVal),
		E('td', {}, ponVal)
	]);
}

function renderPortsBox(t) {
	var sw = prop(t, 'sw', {}), u = prop(sw, 'uni', []), p = prop(sw, 'pon', []);
	var s = prop(sw, 's', []), n = prop(sw, 'nic', []);

	var tbl = E('table', { class: 'onu-port-tbl' }, [
		E('tr', {}, [E('th', {}, 'Counter'), E('th', {}, 'Port 0 (UNI)'), E('th', {}, 'Port 2 (PON)')]),
		portCompareRow('RX / TX Bytes', fmtBytes(at(u, 1, 0)) + ' / ' + fmtBytes(at(u, 2, 0)),
			fmtBytes(at(p, 1, 0)) + ' / ' + fmtBytes(at(p, 2, 0))),
		portCompareRow('Live Throughput', fmtRate(at(u, 5, 0)) + ' / ' + fmtRate(at(u, 6, 0)),
			fmtRate(at(p, 5, 0)) + ' / ' + fmtRate(at(p, 6, 0))),
		portCompareRow('Packets / sec', at(u, 7, 0) + ' / ' + at(u, 8, 0) + ' pps',
			at(p, 7, 0) + ' / ' + at(p, 8, 0) + ' pps'),
		portCompareRow('Drops / Discards', at(u, 10, 0) + ' / ' + at(u, 9, 0),
			at(p, 10, 0) + ' / ' + at(p, 9, 0)),
		portCompareRow('CRC / Symbol Err', at(u, 11, 0) + ' / ' + at(u, 12, 0),
			at(p, 11, 0) + ' / ' + at(p, 12, 0)),
		portCompareRow('Host SerDes / NIC', at(s, 0, '—') + ' (' + at(s, 1, '—') + ', mirror ' + at(s, 2, '—') + ')',
			'br0 ' + fmtBytes(at(n, 6, 0)) + ' / ' + fmtBytes(at(n, 7, 0)) + ' • IRQ ' + at(n, 0, 0))
	]);
	return widgetBox('Switch Ports (UNI & PON) & NIC', pill('MIB Active', 'info'), tbl, true);
}

function renderSystemBox(st) {
	var t = prop(st, 'telem', {}), sys = prop(t, 'sys', {});
	var cpu = prop(sys, 'cpu', []), mem = prop(sys, 'mem', []), ld = prop(sys, 'ld', []);
	var wdt = prop(sys, 'wdt', []), rsp = prop(sys, 'rsp', []), clk = prop(t, 'clk', []);
	var u = prop(t, 'udp', []), d = prop(st, 'daemon', {});

	return widgetBox('System, Watchdog, Clock & UDP Collector', pill('Seq ' + prop(t, 'seq', '—'), 'mut'), kvRows([
		['CPU Breakdown', fmtNum(at(cpu, 0, null), 1, '%') + '  (User ' + fmtNum(at(cpu, 1, null), 1, '%') +
			', Sys ' + fmtNum(at(cpu, 2, null), 1, '%') + ', SoftIRQ ' + fmtNum(at(cpu, 3, null), 1, '%') +
			', Idle ' + fmtNum(at(cpu, 4, null), 1, '%') + ')'],
		['Load Average', ld.length ? ld.join('  /  ') : '—'],
		['Memory Breakdown', 'Avail ' + at(mem, 1, 0) + ' • Free ' + at(mem, 2, 0) +
			' • Cache ' + at(mem, 3, 0) + ' • Slab ' + at(mem, 4, 0) + ' KiB'],
		['Watchdog & Respawn', 'OK=' + at(wdt, 0, 0) + ' • Deadline ' + at(wdt, 2, 0) + 's  •  Starts ' +
			at(rsp, 0, 0) + ' (Fast ' + at(rsp, 1, 0) + ')'],
		['ONU Wall Clock', fmtEpoch(prop(sys, 'ts', 0)) + '  (' + at(clk, 1, 'udp') + ' S' + at(clk, 2, 0) +
			', RTT ' + at(clk, 4, 0) + 'ms, Age ' + at(clk, 5, 0) + 's)'],
		['ONU UDP Stream', 'TX ' + at(u, 0, 0) + ' • RX ' + at(u, 2, 0) + ' • Interval ' + at(u, 6, 2000) +
			'ms • ' + (at(u, 7, 0) ? 'Paused' : 'Streaming')],
		['Router onud Stats', 'Telem ' + prop(d, 'rx_telem', 0) + ' • TimeRsp ' + prop(d, 'tx_time_rsp', 0) +
			' • Cmd ' + prop(d, 'tx_cmd', 0) + ' • BadSrc/Pkt ' + prop(d, 'rx_bad_src', 0) + '/' + prop(d, 'rx_bad_pkt', 0)]
	]), true);
}

function renderLargeChartBox(title, unit, dec, values, color, lo, hi) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return widgetBox(title, pill('Waiting', 'mut'), E('div', { class: 'onu-spark-empty' }, 'Collecting samples...'), false);
	var built = buildAreaSvg(pts, 460, 150, color, lo, hi, true);
	var sum = pts.reduce(function(a, b) { return a + b; }, 0);
	var avg = sum / pts.length;
	var cur = pts[pts.length - 1];
	var mn = Math.min.apply(null, pts), mx = Math.max.apply(null, pts);
	var mid = (built.min + built.max) / 2;

	return widgetBox(title, pill(fmtNum(cur, dec, unit), 'info'), E('div', {}, [
		E('div', { class: 'onu-chart-wrap' }, [
			E('div', { class: 'onu-chart-axis' }, [
				E('span', {}, fmtNum(built.max, dec, '')),
				E('span', {}, fmtNum(mid, dec, '')),
				E('span', {}, fmtNum(built.min, dec, ''))
			]),
			E('div', { class: 'onu-chart-canvas' }, [built.svg])
		]),
		E('div', { class: 'onu-chart-stats' }, [
			E('span', {}, ['Min: ', E('strong', {}, fmtNum(mn, dec, unit))]),
			E('span', {}, ['Avg: ', E('strong', {}, fmtNum(avg, dec, unit))]),
			E('span', {}, ['Max: ', E('strong', {}, fmtNum(mx, dec, unit))]),
			E('span', {}, ['Points: ', E('strong', {}, String(pts.length))])
		])
	]), false);
}

function renderChartsGrid(hist) {
	return E('div', { class: 'onu-grid-2' }, [
		renderLargeChartBox('Optical RX Power', 'dBm', 2, seriesOpt(hist, 'rx'), '#4da1c0', -32, -5),
		renderLargeChartBox('SoC Die Temperature', '°C', 1, seriesOpt(hist, 'soc'), '#e0a800', 30, 95),
		renderLargeChartBox('UNI Throughput (RX + TX)', 'kbps', 0, seriesRate(hist), '#8e5bd8', 0, null),
		renderLargeChartBox('ONU CPU Utilization', '%', 1, seriesCpu(hist), '#00ac59', 0, 100)
	]);
}

function renderAckRow(a) {
	var msg = prop(a, 'msg', '');
	var extra = (a.data && !a.data.log) ? (' ' + JSON.stringify(a.data)) : '';
	var cellKids = [E('div', {}, msg + extra)];
	if (a.data && a.data.log)
		cellKids.push(E('pre', { class: 'onu-ack-log' }, a.data.log));
	return E('tr', { class: 'tr' }, [
		E('td', { class: 'td' }, fmtEpoch(a.ts)),
		E('td', { class: 'td' }, prop(a, 'id', '—')),
		E('td', { class: 'td' }, prop(a, 'cmd', '—')),
		E('td', { class: 'td' }, pill(prop(a, 'status', '—') + ' (' + a.rc + ')', a.rc === 0 ? 'ok' : 'err')),
		E('td', { class: 'td' }, cellKids)
	]);
}

function renderAcksBox(acks) {
	var list = (acks || []).slice().reverse();
	var rows = list.length > 0 ? list.map(renderAckRow) : [
		E('tr', { class: 'tr' }, [E('td', { class: 'td', colspan: 5 }, 'No remote commands executed yet.')])
	];
	var tbl = E('table', { class: 'table' }, [
		E('tr', { class: 'tr table-titles' }, [
			E('th', { class: 'th' }, 'Time'),
			E('th', { class: 'th' }, 'ID'),
			E('th', { class: 'th' }, 'Command'),
			E('th', { class: 'th' }, 'Result'),
			E('th', { class: 'th' }, 'Response / Output')
		])
	].concat(rows));
	return widgetBox('Command ACK Console', pill(list.length + ' entries', 'mut'), tbl, true);
}

function ctrlRow(title, desc, buttons) {
	return E('div', { class: 'onu-ctrl-row' }, [
		E('div', { class: 'onu-ctrl-info' }, [
			E('div', { class: 'onu-ctrl-title' }, title),
			E('div', { class: 'onu-ctrl-desc' }, desc)
		]),
		E('div', { class: 'onu-ctrl-btns' }, buttons)
	]);
}

function makeBtn(label, cls, fn) {
	return E('button', { class: 'btn ' + (cls || 'cbi-button-action'), click: fn }, label);
}

return view.extend({
	hist: [],
	lastSeq: -1,
	activeTab: 'overview',

	load: function() {
		loadStylesheet();
		return Promise.all([callStatus(), callHistory(300)]);
	},

	execCmd: function(cmd, opts, toastEl) {
		var o = opts || {};
		toastEl.textContent = 'Sending ' + cmd + '...';
		return callCommand(cmd, o.ms, o.slot, o.epoch, o.stratum, o.enable, o.confirm).then(function(res) {
			if (res && res.ack)
				toastEl.textContent = res.ack.cmd + ': ' + res.ack.status + ' — ' + res.ack.msg;
			else if (res && res.ok)
				toastEl.textContent = cmd + ': ' + prop(res, 'msg', 'sent');
			else
				toastEl.textContent = 'Error: ' + prop(res, 'error', 'failed');
		}).catch(function(e) {
			toastEl.textContent = 'RPC error: ' + e.message;
		});
	},

	confirmDanger: function(title, body, onYes) {
		ui.showModal(title, [
			E('p', {}, body),
			E('div', { class: 'right' }, [
				E('button', { class: 'btn', click: ui.hideModal }, 'Cancel'),
				' ',
				E('button', {
					class: 'btn cbi-button-negative important',
					click: function() { ui.hideModal(); onYes(); }
				}, 'Confirm')
			])
		]);
	},

	exportJsonl: function(toastEl) {
		toastEl.textContent = 'Exporting JSONL...';
		return callExport(600).then(function(res) {
			var blob = new Blob([prop(res, 'jsonl', '')], { type: 'application/x-ndjson' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = 'sfp-onu-telemetry-' + Date.now() + '.jsonl';
			a.click();
			URL.revokeObjectURL(url);
			toastEl.textContent = 'Exported JSONL.';
		});
	},

	buildHeroActions: function(toastEl) {
		var self = this;
		return E('div', { class: 'onu-hero-actions' }, [
			makeBtn('Ping', 'cbi-button-action', function() { self.execCmd('ping', {}, toastEl); }),
			makeBtn('Sync Clock', 'cbi-button-apply', function() { self.execCmd('sync_time', {}, toastEl); }),
			makeBtn('Export JSONL', 'cbi-button-positive', function() { self.exportJsonl(toastEl); }),
			toastEl
		]);
	},

	buildControlBoxes: function(getState, toastEl) {
		var self = this;
		var ivInput = E('input', { type: 'number', min: 500, max: 60000, step: 500, value: 2000, class: 'onu-iv-input' });

		var streamBox = widgetBox('Telemetry & Clock Controls', pill('UDP 4177/4178', 'info'), E('div', { class: 'onu-ctrl-list' }, [
			ctrlRow('Reachability & Metadata', 'Verify UDP round-trip or re-fetch DDM limits and firmware metadata.', [
				makeBtn('Ping Stick', 'cbi-button-action', function() { self.execCmd('ping', {}, toastEl); }),
				makeBtn('Refresh Meta', 'cbi-button-neutral', function() { self.execCmd('meta', {}, toastEl); })
			]),
			ctrlRow('Clock Synchronization', 'Trigger immediate 4-timestamp RTT-compensated UDP clock sync.', [
				makeBtn('Sync Time Now', 'cbi-button-apply', function() { self.execCmd('sync_time', {}, toastEl); })
			]),
			ctrlRow('Telemetry Stream', 'Temporarily pause or resume live 2-second UDP telemetry frames.', [
				makeBtn('Pause', 'cbi-button-neutral', function() { self.execCmd('pause', {}, toastEl); }),
				makeBtn('Resume', 'cbi-button-positive', function() { self.execCmd('resume', {}, toastEl); })
			]),
			ctrlRow('Sample Interval (ms)', 'Adjust telemetry cadence between 500 ms and 60000 ms (RAM only).', [
				E('div', { class: 'control-group' }, [
					ivInput,
					makeBtn('Apply', 'cbi-button-apply', function() {
						self.execCmd('set_interval', { ms: Number(ivInput.value) || 2000 }, toastEl);
					})
				])
			])
		]), false);

		var svcBox = widgetBox('Services & Firmware Slot', pill('Dual-Slot NOR', 'mut'), E('div', { class: 'onu-ctrl-list' }, [
			ctrlRow('Diagnostics & Slot State', 'Read MAC-scrubbed services.log tail or refresh U-Boot slot metadata.', [
				makeBtn('Services Log', 'cbi-button-neutral', function() { self.execCmd('diag_logs', {}, toastEl); }),
				makeBtn('Refresh Slot', 'cbi-button-neutral', function() { self.execCmd('slot_refresh', {}, toastEl); })
			]),
			ctrlRow('EPON OAM Daemon (oamd)', 'Restart oamd or toggle verbose OAM protocol tracing.', [
				makeBtn('Restart oamd', 'cbi-button-neutral', function() { self.execCmd('oamd_restart', {}, toastEl); }),
				makeBtn('Trace On', 'cbi-button-neutral', function() { self.execCmd('oamd_trace', { enable: true }, toastEl); }),
				makeBtn('Trace Off', 'cbi-button-neutral', function() { self.execCmd('oamd_trace', { enable: false }, toastEl); })
			]),
			E('div', { class: 'onu-danger-zone' }, [
				E('div', { class: 'onu-danger-head' }, 'Danger Zone — Requires Confirmation'),
				E('div', { class: 'onu-ctrl-btns' }, [
					makeBtn('Commit Running Slot', 'cbi-button-negative', function() {
						var sl = prop(prop(prop(getState(), 'telem', {}), 'sys', {}), 'sl', []);
						var run = at(sl, 0, -1);
						if (run !== 0 && run !== 1) { toastEl.textContent = 'Running slot unknown.'; return; }
						self.confirmDanger('Commit Running Slot ' + run,
							'Persist slot ' + run + ' as the primary U-Boot boot slot?',
							function() { self.execCmd('commit_slot', { slot: run, confirm: true }, toastEl); });
					}),
					makeBtn('Reboot ONU Stick', 'cbi-button-negative', function() {
						self.confirmDanger('Reboot SFP ONU Stick',
							'Reboot the RTL9602C SFP ONU stick? WAN fiber link will drop briefly.',
							function() { self.execCmd('reboot', { confirm: true }, toastEl); });
					})
				])
			])
		]), false);

		return E('div', { class: 'onu-grid-2' }, [streamBox, svcBox]);
	},

	buildTabs: function(panes) {
		var self = this;
		var defs = [
			['overview', 'Overview & Diagnostics'],
			['charts', 'Live Charts'],
			['control', 'Remote Control & Console']
		];
		var tabEls = {};

		function selectTab(id) {
			self.activeTab = id;
			defs.forEach(function(d) {
				var active = (d[0] === id);
				tabEls[d[0]].className = active ? 'cbi-tab' : 'cbi-tab-disabled';
				panes[d[0]].style.display = active ? '' : 'none';
			});
		}

		var ul = E('ul', { class: 'cbi-tabmenu onu-tabs' }, defs.map(function(d) {
			var li = E('li', { class: d[0] === self.activeTab ? 'cbi-tab' : 'cbi-tab-disabled' }, [
				E('a', {
					href: '#',
					click: function(ev) {
						ev.preventDefault();
						selectTab(d[0]);
					}
				}, d[1])
			]);
			tabEls[d[0]] = li;
			return li;
		}));
		selectTab(self.activeTab);
		return ul;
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

	updateLive: function(slots, st) {
		var s = st || {};
		var t = prop(s, 'telem', {});
		var m = prop(s, 'meta', {});
		this.appendSample(s);

		dom.content(slots.hero, renderHero(s, slots.heroActions));
		dom.content(slots.kpis, E('div', { class: 'onu-kpi-grid' }, [
			renderOpticsKpi(s, this.hist),
			renderThermalKpi(s, this.hist),
			renderLinkKpi(s, this.hist),
			renderSysKpi(s, this.hist)
		]));
		dom.content(slots.overview, E('div', { class: 'onu-grid-2' }, [
			renderEponBox(t),
			renderOpticsBox(t, m),
			renderPortsBox(t),
			renderSystemBox(s)
		]));
		dom.content(slots.charts, renderChartsGrid(this.hist));
		dom.content(slots.acks, renderAcksBox(prop(s, 'acks', [])));
	},

	render: function(data) {
		var self = this;
		var curState = data[0] || {};
		this.hist = (data[1] && Array.isArray(data[1].samples)) ? data[1].samples : [];
		if (this.hist.length > 0)
			this.lastSeq = this.hist[this.hist.length - 1].seq;

		var toastEl = E('span', { class: 'onu-toast' }, '');
		var heroActions = this.buildHeroActions(toastEl);
		var heroSlot = E('div', {});
		var kpiSlot = E('div', {});
		var overviewPane = E('div', {});
		var chartsPane = E('div', {});
		var ackSlot = E('div', {});
		var controlPane = E('div', { class: 'onu-root' }, [
			this.buildControlBoxes(function() { return curState; }, toastEl),
			ackSlot
		]);

		var slots = { hero: heroSlot, heroActions: heroActions, kpis: kpiSlot, overview: overviewPane, charts: chartsPane, acks: ackSlot };
		var tabs = this.buildTabs({ overview: overviewPane, charts: chartsPane, control: controlPane });
		this.updateLive(slots, curState);

		poll.add(function() {
			return callStatus().then(function(st) {
				curState = st || {};
				self.updateLive(slots, curState);
			});
		}, 2);

		return E('div', { class: 'cbi-map' }, [
			E('h2', {}, 'SFP ONU'),
			E('div', { class: 'onu-root' }, [
				heroSlot,
				kpiSlot,
				tabs,
				overviewPane,
				chartsPane,
				controlPane
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
