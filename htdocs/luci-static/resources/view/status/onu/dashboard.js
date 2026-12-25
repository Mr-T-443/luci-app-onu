'use strict';
'require view';
'require dom';
'require rpc';
'require poll';
'require ui';
'require uci';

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
	return (Array.isArray(arr) && arr[idx] != null) ? arr[idx] : def;
}

function prop(obj, key, def) {
	return (obj && obj[key] != null) ? obj[key] : def;
}

function toFiniteNum(v) {
	if (typeof v === 'number')
		return Number.isFinite(v) ? v : null;
	if (typeof v === 'string') {
		if (v.trim() === '')
			return null;
		var n = Number(v);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

function toNonNegNum(v) {
	var n = toFiniteNum(v);
	return (n != null && n >= 0) ? n : null;
}

function hex(v) {
	return '0x' + Number(v || 0).toString(16);
}

function normBiasMa(v) {
	var n = toFiniteNum(v);
	if (n == null)
		return null;
	return (n > 500) ? (n / 1000) : n;
}

function fmtNum(v, dec, unit) {
	var n = toFiniteNum(v);
	if (n == null)
		return '—';
	var s = (dec != null) ? n.toFixed(dec) : String(n);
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
	var n = toFiniteNum(kbps);
	if (n == null)
		return '—';
	return (n >= 1000) ? ((n / 1000).toFixed(2) + ' Mbps') : (Math.round(n) + ' kbps');
}

function fmtUptime(s) {
	if (s == null || isNaN(s))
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

function seriesSfpIdx(list, idx) {
	return (list || []).map(function(row) { return at(row, idx, null); });
}

function seriesSfpRate(list) {
	return (list || []).map(function(row) { return at(row, 5, 0) + at(row, 6, 0); });
}

function heroTags(st, t) {
	var sl = prop(prop(t, 'sys', {}), 'sl', [-1, -1, -1]);
	var clk = prop(t, 'clk', []);
	var sw = prop(t, 'sw', {}), swf = prop(sw, 'f', []), sws = prop(sw, 's', []);
	var on = !!prop(st, 'online', false);
	var rSlot = at(sl, 0, -1), cSlot = at(sl, 1, -1);
	var slotCommitted = rSlot >= 0 && rSlot === cSlot;
	var slotTxt = (rSlot < 0) ? 'Slot ?' : (slotCommitted ? ('Slot ' + rSlot + ' Committed') : ('Slot R' + rSlot + '/C' + cSlot));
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

function renderHero(st, actionsNode, refreshLabel) {
	var t = prop(st, 'telem', {}), m = prop(st, 'meta', {});
	var sys = prop(t, 'sys', {}), d = prop(m, 'ddm', {});
	var on = !!prop(st, 'online', false);
	var title = (prop(d, 'vendor', '') ? (d.vendor + ' ' + prop(d, 'part', '')) : 'SFP ONU Stick').trim();
	var sub = prop(m, 'fw', 'Waiting for telemetry') + '  •  ' + prop(st, 'onu_ip', '—') + ':' +
		prop(st, 'onu_port', '—') + '  •  Up ' + fmtUptime(prop(sys, 'up', null)) +
		'  •  ' + prop(st, 'history_count', 0) + '/' + prop(st, 'history_cap', 300) + ' samples' +
		'  •  ' + refreshLabel;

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

	return widgetBox('Optical Power (sfp1 ONU)', pill(badgeTxt, badgeTone), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('RX Power', rxVal, 'TX Power', txVal),
		E('div', { class: 'onu-kpi-foot' }, [
			E('span', {}, 'Laser Bias: ' + fmtNum(normBiasMa(prop(o, 'b', null)), 2, 'mA')),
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
	var pills = [
		flagPill(at(fl, 1, 0), 'RX_LOS', 'RX OK', 'warn', 'ok'),
		flagPill(at(fl, 2, 0), 'TX_FAULT', 'TX OK', 'err', 'ok'),
		flagPill(at(fl, 3, 0), 'TX_DIS', 'TX EN', 'warn', 'mut'),
		pill('Alarms ' + hex(at(fl, 4, 0)), at(fl, 4, 0) ? 'warn' : 'mut'),
		pill('Warn ' + hex(at(fl, 5, 0)), at(fl, 5, 0) ? 'warn' : 'mut')
	];
	if (at(fl, 0, 0))
		pills.push(pill('SoC Thermal Alarm', 'err'));
	return E('div', { class: 'onu-pill-row' }, pills);
}

function renderOpticsBox(t, m) {
	var o = prop(t, 'opt', {}), fl = prop(o, 'fl', []);
	var d = prop(m, 'ddm', {}), lim = prop(m, 'soc_lim', {});
	var okLim = !!prop(d, 'lim_ok', 0);
	var limRx = okLim ? (fmtNum(d.rx_lo, 1, '') + ' .. ' + fmtNum(d.rx_hi, 1, 'dBm')) : '—';
	var limTx = okLim ? (fmtNum(d.tx_lo, 1, '') + ' .. ' + fmtNum(d.tx_hi, 1, 'dBm')) : '—';
	var limVB = okLim ? (fmtNum(d.v_lo, 2, '') + ' .. ' + fmtNum(d.v_hi, 2, 'V') +
		'  •  Bias Max ' + fmtNum(normBiasMa(d.b_hi), 1, 'mA')) : '—';
	var limT = okLim ? (fmtNum(d.t_lo, 0, '') + ' .. ' + fmtNum(d.t_hi, 0, '°C')) : '—';

	return widgetBox('SFF-8472 Optics & Thresholds', flagPill(prop(o, 'ok', 0), 'DDM OK', 'DDM N/A', 'ok', 'warn'), kvRows([
		['Transceiver Module', prop(d, 'vendor', '—') + ' ' + prop(d, 'part', '')],
		['RX / TX Power', fmtNum(prop(o, 'rx', null), 3, 'dBm') + '  /  ' + fmtNum(prop(o, 'tx', null), 3, 'dBm')],
		['Bias / Voltage', fmtNum(normBiasMa(prop(o, 'b', null)), 3, 'mA') + '  /  ' + fmtNum(prop(o, 'v', null), 3, 'V')],
		['Module / SoC Temp', fmtNum(prop(o, 't', null), 2, '°C') + '  /  ' + fmtNum(prop(o, 'soc', null), 2, '°C') +
			'  (Max ' + prop(lim, 'max', 95) + '°C, Crit ' + prop(lim, 'crit', 110) + '°C)'],
		['Optical Flags', opticsFlagPills(fl)],
		['RX / TX Alarm Range', 'RX ' + limRx + '  •  TX ' + limTx],
		['Supply / Bias / Temp Limits', limVB + '  •  ' + limT]
	]), true);
}

function portCompareRow(label, uniVal, ponVal) {
	return E('tr', {}, [E('td', {}, label), E('td', {}, uniVal), E('td', {}, ponVal)]);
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
			', Off ' + at(clk, 3, 0) + 'ms, RTT ' + at(clk, 4, 0) + 'ms, Age ' + fmtUptime(at(clk, 5, 0)) +
			', Syncs ' + at(clk, 6, 0) + ')'],
		['ONU UDP Stream', 'TX ' + at(u, 0, 0) + ' • RX ' + at(u, 2, 0) + ' • Interval ' + at(u, 6, 2000) +
			'ms • ' + (at(u, 7, 0) ? 'Paused' : 'Streaming')],
		['Router onud Stats', 'Telem ' + prop(d, 'rx_telem', 0) + ' • TimeRsp/Push ' + prop(d, 'tx_time_rsp', 0) +
			'/' + prop(d, 'tx_time_set', 0) + ' • Cmd ' + prop(d, 'tx_cmd', 0) +
			' • BadSrc/Pkt ' + prop(d, 'rx_bad_src', 0) + '/' + prop(d, 'rx_bad_pkt', 0)]
	]), true);
}

function sfpModuleLabel(p) {
	var id = prop(p, 'id', {});
	if (prop(id, 'ok', 0) && prop(id, 'vendor', ''))
		return (id.vendor + ' ' + prop(id, 'part', '')).trim();
	return prop(p, 'present', 0) ? 'Inserted (No EEPROM)' : 'Not Present';
}

function sfpLinkBadge(p) {
	var up = prop(p, 'state', '') === 'up' && !!prop(p, 'carrier', 0);
	var spd = prop(p, 'speed', 0);
	var txt = up ? ((spd > 0 ? (spd + 'M ') : '') + prop(p, 'duplex', '').toUpperCase()).trim() : prop(p, 'state', 'down').toUpperCase();
	return pill(txt || 'DOWN', up ? 'ok' : 'warn');
}

function renderHostSfpRow(p) {
	var d = prop(p, 'ddm', {}), st = prop(p, 'st', []);
	var ok = !!prop(d, 'ok', 0);
	var pwr = ok ? (fmtNum(d.rx, 2, 'dBm') + ' / ' + fmtNum(d.tx, 2, 'dBm')) : '—';
	var bv = ok ? (fmtNum(d.b, 2, 'mA') + ' / ' + fmtNum(d.v, 3, 'V')) : '—';
	var tmp = ok ? fmtNum(d.t, 1, '°C') : '—';
	var rate = fmtRate(at(st, 4, 0)) + ' / ' + fmtRate(at(st, 5, 0));
	var err = (at(st, 8, 0) + at(st, 9, 0)) + ' / ' + (at(st, 10, 0) + at(st, 11, 0));
	return E('tr', {}, [
		E('td', {}, prop(p, 'name', '—')),
		E('td', {}, sfpModuleLabel(p)),
		E('td', {}, sfpLinkBadge(p)),
		E('td', {}, pwr),
		E('td', {}, bv),
		E('td', {}, tmp),
		E('td', {}, rate),
		E('td', {}, err)
	]);
}

function renderHostSfpSummary(sfps) {
	if (!Array.isArray(sfps) || sfps.length === 0)
		return E('div', {});
	var names = sfps.map(function(x) { return x.name; }).join(' & ');
	var tbl = E('table', { class: 'onu-port-tbl' }, [
		E('tr', {}, [
			E('th', {}, 'Cage'), E('th', {}, 'Module'), E('th', {}, 'Link'),
			E('th', {}, 'RX / TX Power'), E('th', {}, 'Bias / VCC'), E('th', {}, 'Temp'),
			E('th', {}, 'Live RX / TX'), E('th', {}, 'Err / Drop')
		])
	].concat(sfps.map(renderHostSfpRow)));
	return widgetBox('Host Router SFP Cages (' + names + ')', pill(sfps.length + ' cages', 'info'), tbl, true);
}

function sfpReachStr(id) {
	var parts = [];
	if (prop(id, 'smf_km', 0) > 0) parts.push(id.smf_km + ' km SMF');
	if (prop(id, 'om2_m', 0) > 0) parts.push(id.om2_m + ' m OM2');
	if (prop(id, 'om1_m', 0) > 0) parts.push(id.om1_m + ' m OM1');
	return parts.length ? parts.join(' • ') : '—';
}

function sfpFlagPills(fl) {
	return E('div', { class: 'onu-pill-row' }, [
		flagPill(at(fl, 0, 0), 'RX_LOS', 'RX OK', 'warn', 'ok'),
		flagPill(at(fl, 1, 0), 'TX_FAULT', 'TX OK', 'err', 'ok'),
		flagPill(at(fl, 2, 0), 'TX_DIS', 'TX EN', 'warn', 'mut'),
		pill('Alarms ' + hex(at(fl, 3, 0)), at(fl, 3, 0) ? 'warn' : 'mut'),
		pill('Warn ' + hex(at(fl, 4, 0)), at(fl, 4, 0) ? 'warn' : 'mut')
	]);
}

function sfpLimSummary(lim) {
	if (!prop(lim, 'ok', 0))
		return '—';
	return 'RX ' + fmtNum(lim.rx_lo, 1, '') + '..' + fmtNum(lim.rx_hi, 1, 'dBm') +
		' • TX ' + fmtNum(lim.tx_lo, 1, '') + '..' + fmtNum(lim.tx_hi, 1, 'dBm') +
		' • Bias ≤' + fmtNum(lim.b_hi, 0, 'mA') + ' • ' + fmtNum(lim.t_lo, 0, '') + '..' + fmtNum(lim.t_hi, 0, '°C');
}

function renderSfpCageCard(p) {
	var id = prop(p, 'id', {}), d = prop(p, 'ddm', {});
	var fl = prop(d, 'fl', []), st = prop(p, 'st', []), dbg = prop(p, 'dbg', []);
	var tag = prop(p, 'name', 'sfp').toUpperCase();
	var revStr = prop(id, 'rev', '') ? (' (Rev ' + id.rev + ')') : '';
	var wlStr = prop(id, 'wl', 0) ? (id.wl + ' nm') : '—';
	var brStr = prop(id, 'br', 0) ? (id.br + ' Mbps') : '—';
	var dbgStr = at(dbg, 0, 0) ? (at(dbg, 1, '—') + ' / ' + at(dbg, 2, '—') + ' • ' + at(dbg, 3, 0) + ' kBd • moddef0=' + at(dbg, 4, 0)) : '—';
	var spdStr = (prop(p, 'speed', 0) > 0 ? (p.speed + ' Mbps ') : '— ') + prop(p, 'duplex', '');

	var idBox = widgetBox(tag + ' — Module & Optical DDM', sfpLinkBadge(p), kvRows([
		['Transceiver', sfpModuleLabel(p) + revStr],
		['OUI / Date / Type', prop(id, 'oui', '—') + '  •  ' + prop(id, 'date', '—') + '  •  DDM ' + hex(prop(id, 'ddm_type', 0))],
		['Optics Spec', prop(id, 'conn', '—') + '  •  ' + wlStr + '  •  ' + brStr + '  •  ' + sfpReachStr(id)],
		['RX / TX Power', fmtNum(prop(d, 'rx', null), 3, 'dBm') + '  /  ' + fmtNum(prop(d, 'tx', null), 3, 'dBm')],
		['Bias / Voltage / Temp', fmtNum(prop(d, 'b', null), 3, 'mA') + '  •  ' + fmtNum(prop(d, 'v', null), 3, 'V') + '  •  ' + fmtNum(prop(d, 't', null), 2, '°C')],
		['DDM Flags', sfpFlagPills(fl)],
		['Factory Thresholds', sfpLimSummary(prop(d, 'lim', {}))]
	]), true);

	var linkBox = widgetBox(tag + ' — Host PHY & Traffic', pill('MTU ' + prop(p, 'mtu', 1500), 'mut'), kvRows([
		['Link State', prop(p, 'state', '—').toUpperCase() + '  •  Carrier ' + (prop(p, 'carrier', 0) ? 'UP' : 'DOWN') + '  •  Changes ' + prop(p, 'cc', 0)],
		['Speed / Duplex', spdStr],
		['Kernel SFP Cage', dbgStr],
		['Live Throughput', 'RX ' + fmtRate(at(st, 4, 0)) + '  /  TX ' + fmtRate(at(st, 5, 0))],
		['Live Packet Rate', at(st, 6, 0) + ' / ' + at(st, 7, 0) + ' pps'],
		['Total Bytes', 'RX ' + fmtBytes(at(st, 0, 0)) + '  /  TX ' + fmtBytes(at(st, 1, 0))],
		['Total Packets / Err / Drop', at(st, 2, 0) + '/' + at(st, 3, 0) + ' pkts  •  Err ' + at(st, 8, 0) + '/' + at(st, 9, 0) + '  •  Drop ' + at(st, 10, 0) + '/' + at(st, 11, 0)]
	]), true);

	return E('div', { class: 'onu-grid-2' }, [idBox, linkBox]);
}

function renderSfpPane(sfps) {
	if (!Array.isArray(sfps) || sfps.length === 0)
		return widgetBox('Host SFP Cages', pill('Disabled', 'mut'),
			E('p', {}, 'Host SFP cage monitoring is disabled or no SFP interfaces are configured. Enable it in Configuration -> Host SFP Cages.'), false);
	return E('div', { class: 'onu-root' }, sfps.map(renderSfpCageCard));
}

function renderLargeChartBox(title, unit, dec, values, color, lo, hi, rateMode) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return widgetBox(title, pill('Waiting', 'mut'), E('div', { class: 'onu-spark-empty' }, 'Collecting samples...'), false);
	var built = buildAreaSvg(pts, 460, 150, color, lo, hi, true);
	var avg = pts.reduce(function(a, b) { return a + b; }, 0) / pts.length;
	var cur = pts[pts.length - 1];
	var mn = Math.min.apply(null, pts), mx = Math.max.apply(null, pts);
	var mid = (built.min + built.max) / 2;
	var fmt = function(v) { return rateMode ? fmtRate(v) : fmtNum(v, dec, unit); };

	return widgetBox(title, pill(fmt(cur), 'info'), E('div', {}, [
		E('div', { class: 'onu-chart-wrap' }, [
			E('div', { class: 'onu-chart-axis' }, [
				E('span', {}, fmtNum(built.max, dec, '')),
				E('span', {}, fmtNum(mid, dec, '')),
				E('span', {}, fmtNum(built.min, dec, ''))
			]),
			E('div', { class: 'onu-chart-canvas' }, [built.svg])
		]),
		E('div', { class: 'onu-chart-stats' }, [
			E('span', {}, ['Min: ', E('strong', {}, fmt(mn))]),
			E('span', {}, ['Avg: ', E('strong', {}, fmt(avg))]),
			E('span', {}, ['Max: ', E('strong', {}, fmt(mx))]),
			E('span', {}, ['Points: ', E('strong', {}, String(pts.length))])
		])
	]), false);
}

function renderChartsGrid(hist, sfpHist) {
	var cards = [
		renderLargeChartBox('ONU Optical RX Power (sfp1)', 'dBm', 2, seriesOpt(hist, 'rx'), '#4da1c0', -32, -5, false),
		renderLargeChartBox('ONU SoC Die Temperature', '°C', 1, seriesOpt(hist, 'soc'), '#e0a800', 30, 95, false),
		renderLargeChartBox('ONU UNI Throughput (RX + TX)', 'kbps', 0, seriesRate(hist), '#8e5bd8', 0, null, true),
		renderLargeChartBox('ONU CPU Utilization', '%', 1, seriesCpu(hist), '#00ac59', 0, 100, false)
	];
	Object.keys(sfpHist || {}).forEach(function(name) {
		if (name === 'sfp1')
			return;
		var list = sfpHist[name] || [];
		var tag = name.toUpperCase();
		cards.push(renderLargeChartBox(tag + ' Optical RX Power', 'dBm', 2, seriesSfpIdx(list, 1), '#009688', -30, 0, false));
		cards.push(renderLargeChartBox(tag + ' Optical TX Power', 'dBm', 2, seriesSfpIdx(list, 2), '#3b82f6', -15, 5, false));
		cards.push(renderLargeChartBox(tag + ' Module Temperature', '°C', 1, seriesSfpIdx(list, 3), '#f97316', 20, 85, false));
		cards.push(renderLargeChartBox(tag + ' Throughput (RX + TX)', 'kbps', 0, seriesSfpRate(list), '#a855f7', 0, null, true));
	});
	return E('div', { class: 'onu-grid-2' }, cards);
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

function pushSfpSamples(sfpHist, st) {
	var cap = prop(st, 'history_cap', 300);
	var nowS = Math.floor(prop(st, 'now_ms', Date.now()) / 1000);
	(prop(st, 'sfp', []) || []).forEach(function(p) {
		var d = prop(p, 'ddm', {}), s = prop(p, 'st', []);
		if (!p.name)
			return;
		if (!sfpHist[p.name])
			sfpHist[p.name] = [];
		var arr = sfpHist[p.name];
		if (arr.length === 0 || arr[arr.length - 1][0] !== nowS) {
			arr.push([nowS, prop(d, 'rx', null), prop(d, 'tx', null), prop(d, 't', null), prop(d, 'b', null), at(s, 4, 0), at(s, 5, 0)]);
			if (arr.length > cap)
				arr.shift();
		}
	});
}

function uwToDbmNum(uw) {
	var n = toFiniteNum(uw);
	if (n == null || n <= 0)
		return null;
	var dbm = 10 * Math.log(n / 1000) / Math.LN10;
	return Number.isFinite(dbm) ? dbm : null;
}

function uwToDbm(uw) {
	var d = uwToDbmNum(uw);
	return (d != null) ? (d.toFixed(2) + ' dBm') : '—';
}

function monoVal(txt) {
	return E('span', { class: 'onu-mono' }, txt || '—');
}

function rxFirstInt(txt, re) {
	var m = String(txt || '').match(re);
	return m ? Number(m[1]) : null;
}

function rxFirstStr(txt, re) {
	var m = String(txt || '').match(re);
	return m ? m[1] : '';
}

function parseNativeEpon(eponTxt) {
	var t = String(eponTxt || '');
	return {
		signal: rxFirstInt(t, /\bsignal_detect\s+([0-9]+)/),
		rxSync: rxFirstInt(t, /\brx_sync\s+([0-9]+)/),
		rxState: rxFirstStr(t, /\brx_state\s+(0x[0-9a-fA-F]+)/),
		oamUp: rxFirstInt(t, /\boam_up\s+([0-9]+)/),
		loopback: rxFirstInt(t, /\bloopback\s+([0-9]+)/),
		cdrResets: rxFirstInt(t, /\bcdr_resets\s+([0-9]+)/),
		llidValid: rxFirstInt(t, /\bvalid\s+([0-9]+)/),
		llidId: rxFirstStr(t, /\bllid\s+(0x[0-9a-fA-F]+)/),
		flows: rxFirstInt(t, /\bflows\s+([0-9]+)/),
		disc: rxFirstInt(t, /\bdisc=([0-9]+)/),
		fecCorr: rxFirstInt(t, /\bfec_corr=([0-9]+)/),
		fecUncorr: rxFirstInt(t, /\bfec_uncorr=([0-9]+)/),
		crc8: rxFirstInt(t, /\bcrc8=([0-9]+)/),
		regAck: rxFirstInt(t, /\breg_ack=([0-9]+)/),
		rpt0: rxFirstInt(t, /\brpt0=([0-9]+)/),
		gate0: rxFirstInt(t, /\bgate0=([0-9]+)/),
		regReq: rxFirstInt(t, /\breg_req=([0-9]+)/),
		oamRx: rxFirstInt(t, /\boam_rx=([0-9]+)/),
		oamRxDrop: rxFirstInt(t, /\boam_rx_drop=([0-9]+)/),
		oamTx: rxFirstInt(t, /\boam_tx=([0-9]+)/),
		oamTxDrop: rxFirstInt(t, /\boam_tx_drop=([0-9]+)/),
		regDone: rxFirstInt(t, /\breg_done=([0-9]+)/),
		dereg: rxFirstInt(t, /\bdereg=([0-9]+)/),
		refused: rxFirstInt(t, /\brefused=([0-9]+)/),
		auth: rxFirstInt(t, /\bauth=([0-9]+)/),
		sdsCfg: rxFirstStr(t, /\bsds_cfg\s+(0x[0-9a-fA-F]+)/),
		sidValid: rxFirstStr(t, /\bpbo_sidvalid0\s+(0x[0-9a-fA-F]+)/),
		tcontEn: rxFirstStr(t, /\btcont_en=(0x[0-9a-fA-F]+)/),
		schCtl: rxFirstStr(t, /\bsch_ctl=(0x[0-9a-fA-F]+)/),
		usStat: rxFirstStr(t, /\bus_stat=(0x[0-9a-fA-F]+)/),
		dsStat: rxFirstStr(t, /\bds_stat=(0x[0-9a-fA-F]+)/)
	};
}

function parseNativeRegs(statusTxt) {
	var t = String(statusTxt || '');
	return {
		socState: rxFirstStr(t, /sysctl_soc_state:\s*(0x[0-9a-fA-F]+)/),
		blockEn: rxFirstStr(t, /sysctl_block_en:\s*(0x[0-9a-fA-F]+)/),
		ponCtrl: rxFirstStr(t, /serdes_pon_ctrl:\s*(0x[0-9a-fA-F]+)/),
		ana00: rxFirstStr(t, /wsds_ana_00:\s*(0x[0-9a-fA-F]+)/),
		dig00: rxFirstStr(t, /wsds_dig_00:\s*(0x[0-9a-fA-F]+)/),
		dig02: rxFirstStr(t, /wsds_dig_02:\s*(0x[0-9a-fA-F]+)/),
		dig18: rxFirstStr(t, /wsds_dig_18:\s*(0x[0-9a-fA-F]+)/),
		ext29: rxFirstStr(t, /sds_ext_reg29:\s*(0x[0-9a-fA-F]+)/),
		eponCtrl: rxFirstStr(t, /epon_ctrl_0x00:\s*(0x[0-9a-fA-F]+)/),
		pboUs: rxFirstStr(t, /pbo_us_stat:\s*(0x[0-9a-fA-F]+)/),
		pboDs: rxFirstStr(t, /pbo_ds_stat:\s*(0x[0-9a-fA-F]+)/)
	};
}

function nativeFxsPresent(s) {
	return !!(s && s.native && s.native.fxs && s.native.fxs.present);
}

function cleanFxsToken(v) {
	var s = String(v || '').trim();
	if (!s)
		return '—';
	return s.split(/[\r\n]/)[0].trim();
}

function nativeFxsShortState(fxs) {
	var lf = cleanFxsToken(fxs.linefeed);
	var st = cleanFxsToken(fxs.state);
	var hk = cleanFxsToken(fxs.hook);
	if (hk === 'off-hook')
		return { text: 'FXS OFF-HOOK', tone: 'info' };
	if (lf && lf !== '—')
		return { text: 'FXS ' + lf.replace(/\s*\([^)]*\)$/, ''), tone: 'ok' };
	return { text: 'FXS ' + (st !== '—' ? st.replace(/\s*\([^)]*\)$/, '') : 'READY'), tone: 'mut' };
}

function nativeHeroTags(n, ep) {
	var mode = (prop(n, 'mode', '') || 'EPON').toUpperCase();
	var laserOn = prop(n, 'laser', '0') === '1';
	var oamdUp = !!prop(n, 'oamd_running', false);
	var tags = [
		pill(mode, 'info'),
		flagPill(laserOn, 'LASER ON', 'LASER OFF', 'ok', 'warn'),
		flagPill(oamdUp, 'OAMD UP', 'OAMD STOPPED', 'ok', 'warn'),
		flagPill(!!ep.rxSync, 'RX SYNC', 'NO SYNC', 'ok', 'mut')
	];
	if (ep.auth != null)
		tags.push(flagPill(!!ep.auth, 'AUTH', 'UNAUTH', 'ok', 'mut'));
	if (n.fxs && n.fxs.present) {
		var fs = nativeFxsShortState(n.fxs);
		tags.push(pill(fs.text, fs.tone));
	}
	return E('div', { class: 'onu-hero-tags' }, tags);
}

function renderNativeHero(s, refreshLabel) {
	var n = prop(s, 'native', {});
	var ep = parseNativeEpon(prop(prop(n, 'debugfs', {}), 'epon_status', ''));
	var sys = prop(n, 'sys', null);
	var on = !!prop(s, 'online', false);
	var up = sys ? fmtUptime(sys.uptime) : '—';
	var sub = 'RTL9603CVD Built-in EPON • gn25l95 DDM • Native OpenWrt  •  Up ' + up +
		'  •  ' + (refreshLabel || 'Refresh (LuCI)');

	return E('div', { class: 'onu-box' }, [
		E('div', { class: 'onu-hero' }, [
			E('div', { class: 'onu-hero-id' }, [
				E('span', { class: 'onu-dot' + (on ? ' online' : '') }),
				E('div', {}, [
					E('div', { class: 'onu-hero-title' }, 'DG-GR6011 PON ONU'),
					E('div', { class: 'onu-hero-meta' }, sub)
				])
			]),
			nativeHeroTags(n, ep)
		])
	]);
}

function seriesNative(hist, key) {
	return (hist || []).map(function(pt) { return prop(pt, key, null); });
}

function orDash(v) {
	return (v != null && v !== '') ? String(v) : '—';
}

function isNativeDdmUninit(d) {
	if (!d)
		return false;
	return toFiniteNum(d.temp_mc) === 0 && toFiniteNum(d.vcc_mv) === 0 &&
		toFiniteNum(d.rx_uw) === 0 && toFiniteNum(d.tx_uw) === 0 &&
		toFiniteNum(d.bias_ma) === 0;
}

function uninitSpan() {
	return E('span', { title: 'Check hg323dac-bosa / init_from_bin' }, 'Uninitialized');
}

function fmtNativeUw(uw) {
	var n = toNonNegNum(uw);
	if (n == null)
		return '—';
	if (n === 0)
		return '—  (0 µW)';
	var d = uwToDbmNum(n);
	return (d != null) ? (d.toFixed(2) + ' dBm  (' + n + ' µW)') : '—';
}

function fmtOptBadge(d, rxDbm) {
	if (!d)
		return { text: 'DDM N/A', tone: 'warn' };
	if (isNativeDdmUninit(d))
		return { text: 'DDM Uninit', tone: 'warn' };
	return (rxDbm == null) ? { text: 'RX LOS', tone: 'warn' } : { text: 'OK', tone: 'ok' };
}

function renderNativeOpticsKpi(n, nHist) {
	var d = prop(n, 'ddm', null);
	var uninit = isNativeDdmUninit(d);
	var rxDbm = d ? uwToDbmNum(d.rx_uw) : null;
	var bdg = fmtOptBadge(d, rxDbm);
	var biasN = toNonNegNum(prop(d, 'bias_ma', null));
	var vccN = toNonNegNum(prop(d, 'vcc_mv', null));
	var rxStr = uninit ? uninitSpan() :
		((rxDbm != null) ? (rxDbm.toFixed(2) + ' dBm') : 'No Signal');
	var txStr = uninit ? uninitSpan() :
		uwToDbm(prop(d, 'tx_uw', null));

	return widgetBox('Optical Power (gn25l95)', pill(bdg.text, bdg.tone), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('RX Power', rxStr, 'TX Power', txStr),
		E('div', { class: 'onu-kpi-foot' }, [
			E('span', {}, 'Bias: ' + fmtNum(biasN, 1, 'mA')),
			E('span', {}, 'Vcc: ' + fmtNum(vccN != null ? (vccN / 1000) : null, 2, 'V'))
		]),
		sparkWidget(seriesNative(nHist, 'rx_dbm'), '#4da1c0', -32, -5)
	]), true);
}

function tempBadge(temp) {
	var n = toFiniteNum(temp);
	if (n == null)
		return { lbl: 'N/A', tone: 'mut', bar: '' };
	if (n >= 85)
		return { lbl: 'Crit', tone: 'err', bar: 'err' };
	if (n >= 70)
		return { lbl: 'Warm', tone: 'warn', bar: 'warn' };
	return { lbl: 'Normal', tone: 'ok', bar: 'ok' };
}

function renderNativeThermalKpi(n, nHist) {
	var d = prop(n, 'ddm', null);
	var uninit = isNativeDdmUninit(d);
	var mc = toFiniteNum(prop(d, 'temp_mc', null));
	var temp = (!uninit && mc != null) ? (mc / 1000) : null;
	var tb = uninit ? { lbl: 'DDM Uninit', tone: 'warn', bar: '' } : tempBadge(temp);
	var pct = (temp != null) ? (temp / 85) * 100 : 0;
	var tVal = uninit ? uninitSpan() : fmtNum(temp, 1, '°C');

	return widgetBox('Thermal & Limits', pill(tb.lbl, tb.tone), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('DDM Temp', tVal, 'Warn / Crit', '70 / 85 °C'),
		meterBar('Thermal Budget (gn25l95)', uninit ? 'Uninitialized' : (fmtNum(temp, 1, '°C') + ' / 85 °C'), pct, tb.bar),
		sparkWidget(seriesNative(nHist, 'temp_c'), '#e0a800', 20, 85)
	]), true);
}

function renderNativePonKpi(n, nHist) {
	var p0 = prop(n, 'pon0', {});
	var up = prop(p0, 'operstate', '') === 'up';
	var last = (nHist && nHist.length) ? nHist[nHist.length - 1] : null;
	var rxR = last ? last.rx_kbps : null;
	var txR = last ? last.tx_kbps : null;

	return widgetBox('PON Throughput (pon0)', pill(up ? 'UP' : 'DOWN', up ? 'ok' : 'warn'), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('RX Rate', fmtRate(rxR), 'TX Rate', fmtRate(txR)),
		E('div', { class: 'onu-kpi-foot' }, [
			E('span', {}, 'Total RX: ' + fmtBytes(prop(p0, 'rx_bytes', 0))),
			E('span', {}, 'Total TX: ' + fmtBytes(prop(p0, 'tx_bytes', 0)))
		]),
		sparkWidget(seriesNative(nHist, 'tot_kbps'), '#8e5bd8', 0, null)
	]), true);
}

function fmtLoadAvg(ld) {
	if (!Array.isArray(ld) || ld.length < 3)
		return '—';
	return (Number(ld[0]) / 65536).toFixed(2) + ' / ' + (Number(ld[1]) / 65536).toFixed(2);
}

function nativeMemStats(sys) {
	var tot = Number(prop(sys, 'mem_total', 0));
	var avail = Number(prop(sys, 'mem_available', prop(sys, 'mem_free', 0)));
	var used = Math.max(0, tot - avail);
	var pct = tot > 0 ? (used / tot) * 100 : 0;
	var mib = function(b) { return tot > 0 ? fmtNum(b / 1048576, 1, 'MiB') : '—'; };
	return { avail: mib(avail), used: mib(used), tot: mib(tot), pct: pct };
}

function renderNativeSysKpi(n, nHist) {
	var sys = prop(n, 'sys', null);
	var oamdUp = !!prop(n, 'oamd_running', false);
	var ms = nativeMemStats(sys);

	return widgetBox('System & RAM', flagPill(oamdUp, 'oamd UP', 'oamd STOPPED', 'ok', 'warn'), E('div', { class: 'onu-kpi-body' }, [
		kpiPair('RAM Avail', ms.avail, 'Load (1/5m)', fmtLoadAvg(prop(sys, 'load', null))),
		meterBar('Memory Used', ms.used + ' / ' + ms.tot, ms.pct, ms.pct > 80 ? 'warn' : 'ok'),
		sparkWidget(seriesNative(nHist, 'ram_pct'), '#00ac59', 0, 100)
	]), true);
}

function nativeEponStatePills(ep) {
	return E('div', { class: 'onu-pill-row' }, [
		flagPill(!!ep.signal, 'Signal OK', 'No Signal', 'ok', 'warn'),
		flagPill(!!ep.rxSync, 'RX Sync', 'No Sync', 'ok', 'mut'),
		flagPill(!!ep.oamUp, 'OAM UP', 'OAM Down', 'ok', 'mut')
	]);
}

function fmtEponLlid(ep) {
	if (!ep.llidValid)
		return 'Unregistered';
	return monoVal(orDash(ep.llidId) + ' (valid, flows=' + (ep.flows || 0) + ')');
}

function renderNativeEponPanel(n) {
	var ep = parseNativeEpon(prop(prop(n, 'debugfs', {}), 'epon_status', ''));
	var oamdUp = !!prop(n, 'oamd_running', false);
	var fecTxt = 'Corr ' + orDash(ep.fecCorr) + ' / Uncorr ' + orDash(ep.fecUncorr) +
		' • CRC8 ' + orDash(ep.crc8) + ' • Disc ' + orDash(ep.disc);
	var mpcpTxt = 'Gate ' + orDash(ep.gate0) + ' / Rpt ' + orDash(ep.rpt0) +
		' • RegReq ' + orDash(ep.regReq) + ' / Ack ' + orDash(ep.regAck);
	var oamTxt = 'RX ' + orDash(ep.oamRx) + ' / TX ' + orDash(ep.oamTx) +
		' • Drop ' + (ep.oamRxDrop || 0) + '/' + (ep.oamTxDrop || 0) + ' • Dereg ' + orDash(ep.dereg);
	var pboTxt = 'US ' + orDash(ep.usStat) + ' / DS ' + orDash(ep.dsStat) +
		' • T-CONT ' + orDash(ep.tcontEn) + ' • SID ' + orDash(ep.sidValid);

	return widgetBox('EPON & OAM Control Plane', flagPill(oamdUp, 'oamd UP', 'oamd STOPPED', 'ok', 'warn'), kvRows([
		['Physical State', nativeEponStatePills(ep)],
		['LLID & Flows', fmtEponLlid(ep)],
		['FEC & Discards', fecTxt],
		['MPCP Frames', mpcpTxt],
		['OAM Counters', oamTxt],
		['PBO US / DS', monoVal(pboTxt)],
		['SerDes Config', monoVal(orDash(ep.sdsCfg) + ' • rx_state ' + orDash(ep.rxState))]
	]), true);
}

function renderNativeDdmPanel(n) {
	var d = prop(n, 'ddm', null);
	var laserOn = prop(n, 'laser', '0') === '1';
	if (!d)
		return widgetBox('Optical DDM (gn25l95)', pill('Unavailable', 'warn'),
			kvRows([['Status', 'gn25l95 hwmon sensor not found']]), true);
	var uninit = isNativeDdmUninit(d);
	var rxDbm = uwToDbmNum(d.rx_uw);
	var flags = E('div', { class: 'onu-pill-row' }, [
		flagPill(laserOn, 'LASER ON', 'LASER OFF', 'ok', 'warn'),
		uninit ? pill('DDM UNINIT', 'warn') : flagPill(rxDbm != null, 'RX OK', 'NO SIGNAL', 'ok', 'warn')
	]);
	var vccN = toNonNegNum(d.vcc_mv);
	var tempN = toFiniteNum(d.temp_mc);
	var rxStr = uninit ? uninitSpan() : fmtNativeUw(d.rx_uw);
	var txStr = uninit ? uninitSpan() : fmtNativeUw(d.tx_uw);
	var biasStr = fmtNum(toNonNegNum(d.bias_ma), 1, 'mA');
	var vStr = fmtNum(vccN != null ? (vccN / 1000) : null, 3, 'V');
	var tStr = uninit ? uninitSpan() : fmtNum(tempN != null ? (tempN / 1000) : null, 2, '°C');
	var hdrBadge = uninit ? pill('DDM Uninit', 'warn') : flagPill(rxDbm != null, 'DDM OK', 'RX LOS', 'ok', 'warn');

	return widgetBox('Optical DDM (gn25l95)', hdrBadge, kvRows([
		['Sensor / HWMon', monoVal((d.name || 'gn25l95') + (d.hwmon ? (' (' + d.hwmon + ')') : ''))],
		['RX Power', rxStr],
		['TX Power', txStr],
		['Laser Bias', biasStr],
		['Supply Voltage', vStr],
		['Temperature', tStr],
		['Optical Flags', flags]
	]), true);
}

function renderNativeWanPanel(n) {
	var p0 = prop(n, 'pon0', {}), wan = prop(n, 'wan', null);
	var p0Up = prop(p0, 'operstate', '') === 'up';
	var wanUp = !!(wan && wan.up);
	var pkts = prop(p0, 'rx_packets', 0) + ' RX / ' + prop(p0, 'tx_packets', 0) + ' TX';
	var bytes = fmtBytes(prop(p0, 'rx_bytes', 0)) + ' RX / ' + fmtBytes(prop(p0, 'tx_bytes', 0)) + ' TX';
	var errDrop = 'Err ' + prop(p0, 'rx_errors', 0) + '/' + prop(p0, 'tx_errors', 0) +
		' • Drop ' + prop(p0, 'rx_dropped', 0) + '/' + prop(p0, 'tx_dropped', 0);

	return widgetBox('pon0 & WAN Interface', pill(wanUp ? 'WAN UP' : 'WAN DOWN', wanUp ? 'ok' : 'warn'), kvRows([
		['pon0 Operstate', flagPill(p0Up, 'UP', 'DOWN', 'ok', 'warn')],
		['pon0 Packets', pkts],
		['pon0 Bytes', bytes],
		['pon0 Errors / Drops', errDrop],
		['WAN Status', flagPill(wanUp, 'UP', 'DOWN', 'ok', 'mut')],
		['WAN Proto / Device', wan ? monoVal((wan.proto || '—') + ' • ' + (wan.l3_device || '—')) : '—'],
		['WAN IPv4 Address', wan && wan.ipv4_addr ? monoVal(wan.ipv4_addr) : '—'],
		['WAN Uptime', wan ? fmtUptime(wan.uptime) : '—']
	]), true);
}

function renderNativeFxsPanel(fxs) {
	var st = cleanFxsToken(fxs.state);
	var lf = cleanFxsToken(fxs.linefeed);
	var hk = cleanFxsToken(fxs.hook);
	var flt = cleanFxsToken(fxs.fault);
	var fw = cleanFxsToken(fxs.fw_ver);
	var okFault = (flt === '—' || flt.indexOf('NONE') === 0);
	var cntTxt = 'OVR ' + (fxs.rx_overruns != null ? fxs.rx_overruns : 0) +
		' / UDR ' + (fxs.tx_underruns != null ? fxs.tx_underruns : 0) +
		' / DMA ' + (fxs.dma_errors != null ? fxs.dma_errors : 0);
	var badge = nativeFxsShortState(fxs);

	return widgetBox('FXS Port (PEF32001)', pill(badge.text, badge.tone), kvRows([
		['State', st],
		['Linefeed', lf],
		['Hook Status', flagPill(hk === 'off-hook', 'off-hook', hk, 'info', 'mut')],
		['Fault', pill(flt, okFault ? 'ok' : 'err')],
		['Firmware Version', monoVal(fw + (fxs.fw_loaded != null ? ('  (loaded=' + fxs.fw_loaded + ')') : ''))],
		['PCM Counters', cntTxt]
	]), true);
}

function renderNativeOverviewPane(n) {
	var panels = [
		renderNativeEponPanel(n),
		renderNativeDdmPanel(n),
		renderNativeWanPanel(n)
	];
	if (n.fxs && n.fxs.present)
		panels.push(renderNativeFxsPanel(n.fxs));
	return E('div', { class: 'onu-grid-2' }, panels);
}

function renderNativeDetails(sections) {
	return E('details', { class: 'onu-details' }, [
		E('summary', {}, 'Raw Debugfs Diagnostics'),
		E('div', { class: 'onu-details-body' }, sections.map(function(sec) {
			return E('div', {}, [
				E('div', { class: 'onu-details-label' }, sec[0]),
				E('pre', { class: 'onu-ack-log' }, sec[1] || '—')
			]);
		}))
	]);
}

function buildSerdesRegBox(n, r, ep) {
	var mode = (prop(n, 'mode', '') || 'EPON').toUpperCase();
	return widgetBox('SerDes & PON Registers (Read-Only)', pill(mode, 'info'), kvRows([
		['sysctl_soc_state', monoVal(r.socState)],
		['sysctl_block_en', monoVal(r.blockEn)],
		['serdes_pon_ctrl', monoVal(r.ponCtrl || ep.sdsCfg)],
		['wsds_ana_00', monoVal(r.ana00)],
		['wsds_dig_00 / 02', monoVal(orDash(r.dig00) + ' / ' + orDash(r.dig02))],
		['wsds_dig_18', monoVal(r.dig18)],
		['sds_ext_reg29', monoVal(r.ext29)]
	]), true);
}

function buildMacPboBox(r, ep) {
	return widgetBox('EPON MAC & PBO Registers', flagPill(!!ep.oamUp, 'OAM UP', 'IDLE', 'ok', 'mut'), kvRows([
		['epon_ctrl_0x00', monoVal(r.eponCtrl)],
		['pbo_us_stat', monoVal(r.pboUs || ep.usStat)],
		['pbo_ds_stat', monoVal(r.pboDs || ep.dsStat)],
		['pbo_sidvalid0', monoVal(ep.sidValid)],
		['sch_ctl / tcont_en', monoVal(orDash(ep.schCtl) + ' / ' + orDash(ep.tcontEn))],
		['CDR Resets / Loopback', orDash(ep.cdrResets) + ' / ' + orDash(ep.loopback)]
	]), true);
}

function renderNativeSerdesPane(n) {
	var dbg = prop(n, 'debugfs', {});
	var r = parseNativeRegs(dbg.status || '');
	var ep = parseNativeEpon(dbg.epon_status || '');
	return E('div', { class: 'onu-root' }, [
		E('div', { class: 'onu-grid-2' }, [buildSerdesRegBox(n, r, ep), buildMacPboBox(r, ep)]),
		renderNativeDetails([
			['debugfs/epon_status', dbg.epon_status],
			['debugfs/status', dbg.status],
			['debugfs/serdes', dbg.serdes]
		])
	]);
}

function renderNativeFxsPane(fxs) {
	var hwBox = widgetBox('PEF32001 Hardware & Counters (Read-Only)', pill('SAFE READ-ONLY', 'ok'), kvRows([
		['Product ID', monoVal(cleanFxsToken(fxs.prod_id))],
		['Hardware Revision', monoVal(cleanFxsToken(fxs.hw_rev))],
		['IO_MODE_EN', monoVal(cleanFxsToken(fxs.io_mode_en))],
		['SDS_CFG', monoVal(cleanFxsToken(fxs.sds_cfg))],
		['RX Overruns', String(fxs.rx_overruns != null ? fxs.rx_overruns : 0)],
		['TX Underruns', String(fxs.tx_underruns != null ? fxs.tx_underruns : 0)],
		['DMA Errors', String(fxs.dma_errors != null ? fxs.dma_errors : 0)]
	]), true);

	return E('div', { class: 'onu-root' }, [
		E('div', { class: 'onu-grid-2' }, [renderNativeFxsPanel(fxs), hwBox]),
		renderNativeDetails([['rtkfxs_selftest --status', fxs.raw]])
	]);
}

function renderNativeChartsPane(nHist) {
	return E('div', { class: 'onu-grid-2' }, [
		renderLargeChartBox('Optical RX Power (gn25l95)', 'dBm', 2, seriesNative(nHist, 'rx_dbm'), '#4da1c0', -32, -5, false),
		renderLargeChartBox('Optical TX Power (gn25l95)', 'dBm', 2, seriesNative(nHist, 'tx_dbm'), '#3b82f6', -10, 6, false),
		renderLargeChartBox('DDM Temperature (gn25l95)', '°C', 1, seriesNative(nHist, 'temp_c'), '#e0a800', 20, 85, false),
		renderLargeChartBox('PON Throughput (pon0 RX + TX)', 'kbps', 0, seriesNative(nHist, 'tot_kbps'), '#8e5bd8', 0, null, true),
		renderLargeChartBox('System RAM Used', '%', 1, seriesNative(nHist, 'ram_pct'), '#00ac59', 0, 100, false),
		renderLargeChartBox('Laser Bias Current (gn25l95)', 'mA', 1, seriesNative(nHist, 'bias_ma'), '#f97316', 0, 50, false)
	]);
}

return view.extend({
	hist: [],
	nativeHist: [],
	sfpHist: {},
	lastSeq: -1,
	activeTab: 'overview',
	refreshLabel: 'Refresh (LuCI)',

	load: function() {
		loadStylesheet();
		return Promise.all([callStatus(), callHistory(300), L.resolveDefault(uci.load('onu'), null)]);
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
			ctrlRow('Telemetry Stream', 'Temporarily pause or resume live UDP telemetry frames.', [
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

	tabDefs: function(isNative, hasFxs) {
		if (isNative) {
			var list = [
				['overview', 'Overview & Diagnostics'],
				['serdes', 'EPON & SerDes']
			];
			if (hasFxs)
				list.push(['fxs', 'FXS Port']);
			list.push(['charts', 'Live Charts']);
			return list;
		}
		return [
			['overview', 'Overview & Diagnostics'],
			['sfp', 'SFP Cages (sfp1 & sfp2)'],
			['charts', 'Live Charts'],
			['control', 'Remote Control & Console']
		];
	},

	buildTabs: function(panes, defs) {
		var self = this;
		var tabEls = {};
		var valid = defs.some(function(d) { return d[0] === self.activeTab; });
		if (!valid)
			self.activeTab = defs[0][0];

		function selectTab(id) {
			self.activeTab = id;
			Object.keys(panes).forEach(function(k) {
				panes[k].style.display = (k === id) ? '' : 'none';
			});
			defs.forEach(function(d) {
				tabEls[d[0]].className = (d[0] === id) ? 'cbi-tab' : 'cbi-tab-disabled';
			});
		}

		var ul = E('ul', { class: 'cbi-tabmenu onu-tabs' }, defs.map(function(d) {
			var li = E('li', { class: d[0] === self.activeTab ? 'cbi-tab' : 'cbi-tab-disabled' }, [
				E('a', { href: '#', click: function(ev) { ev.preventDefault(); selectTab(d[0]); } }, d[1])
			]);
			tabEls[d[0]] = li;
			return li;
		}));
		selectTab(self.activeTab);
		return ul;
	},

	calcNativeRate: function(cur, prevVal, dtS) {
		if (!prevVal || dtS <= 0.2 || cur < prevVal)
			return null;
		return (cur - prevVal) * 8 / dtS / 1000;
	},

	buildNativePoint: function(n, prev, nowMs) {
		var d = prop(n, 'ddm', null), p0 = prop(n, 'pon0', {});
		var dtS = prev ? ((nowMs - prev.ts) / 1000) : 0;
		var rxB = Number(prop(p0, 'rx_bytes', 0)), txB = Number(prop(p0, 'tx_bytes', 0));
		var rxK = this.calcNativeRate(rxB, prev ? prev.rx_b : null, dtS);
		var txK = this.calcNativeRate(txB, prev ? prev.tx_b : null, dtS);
		var ms = nativeMemStats(prop(n, 'sys', null));
		var rawBias = toNonNegNum(prop(d, 'bias_ma', null));
		var rawTemp = toFiniteNum(prop(d, 'temp_mc', null));
		return {
			ts: nowMs, rx_b: rxB, tx_b: txB, rx_kbps: rxK, tx_kbps: txK,
			rx_dbm: uwToDbmNum(prop(d, 'rx_uw', null)),
			tx_dbm: uwToDbmNum(prop(d, 'tx_uw', null)),
			bias_ma: rawBias,
			temp_c: rawTemp != null ? (rawTemp / 1000) : null,
			tot_kbps: (rxK != null && txK != null) ? (rxK + txK) : null,
			ram_pct: prop(n, 'sys', null) ? ms.pct : null
		};
	},

	appendNativeSample: function(n) {
		var prev = this.nativeHist.length ? this.nativeHist[this.nativeHist.length - 1] : null;
		this.nativeHist.push(this.buildNativePoint(n, prev, Date.now()));
		if (this.nativeHist.length > 300)
			this.nativeHist.shift();
	},

	appendSamples: function(st) {
		var t = prop(st, 'telem', null);
		var seq = prop(t, 'seq', null);
		var cap = prop(st, 'history_cap', 300);
		if (seq != null && seq !== this.lastSeq) {
			this.lastSeq = seq;
			this.hist.push(t);
			if (this.hist.length > cap)
				this.hist.shift();
		}
		pushSfpSamples(this.sfpHist, st);
	},

	updateLive: function(slots, st) {
		var s = st || {};
		if (s.backend === 'native') {
			var nat = prop(s, 'native', {});
			this.appendNativeSample(nat);
			dom.content(slots.hero, renderNativeHero(s, this.refreshLabel));
			dom.content(slots.kpis, E('div', { class: 'onu-kpi-grid' }, [
				renderNativeOpticsKpi(nat, this.nativeHist),
				renderNativeThermalKpi(nat, this.nativeHist),
				renderNativePonKpi(nat, this.nativeHist),
				renderNativeSysKpi(nat, this.nativeHist)
			]));
			dom.content(slots.overview, renderNativeOverviewPane(nat));
			dom.content(slots.serdes, renderNativeSerdesPane(nat));
			if (nat.fxs && nat.fxs.present)
				dom.content(slots.fxs, renderNativeFxsPane(nat.fxs));
			dom.content(slots.charts, renderNativeChartsPane(this.nativeHist));
			return;
		}
		var t = prop(s, 'telem', {});
		var m = prop(s, 'meta', {});
		var sfps = prop(s, 'sfp', []);
		this.appendSamples(s);

		dom.content(slots.hero, renderHero(s, slots.heroActions, this.refreshLabel));
		dom.content(slots.kpis, E('div', { class: 'onu-kpi-grid' }, [
			renderOpticsKpi(s, this.hist),
			renderThermalKpi(s, this.hist),
			renderLinkKpi(s, this.hist),
			renderSysKpi(s, this.hist)
		]));
		dom.content(slots.overview, E('div', { class: 'onu-root' }, [
			renderHostSfpSummary(sfps),
			E('div', { class: 'onu-grid-2' }, [
				renderEponBox(t),
				renderOpticsBox(t, m),
				renderPortsBox(t),
				renderSystemBox(s)
			])
		]));
		dom.content(slots.sfp, renderSfpPane(sfps));
		dom.content(slots.charts, renderChartsGrid(this.hist, this.sfpHist));
		dom.content(slots.acks, renderAcksBox(prop(s, 'acks', [])));
	},

	registerPoll: function(onState) {
		var customS = Number((uci.get && uci.get('onu', 'main', 'ui_refresh_s')) || 0);
		var luciIv = (L.env && L.env.pollinterval) ? L.env.pollinterval : 5;
		var fn = function() {
			return callStatus().then(function(st) { onState(st || {}); });
		};
		if (customS >= 1 && customS <= 60) {
			this.refreshLabel = 'Refresh ' + customS + 's (Custom)';
			poll.add(fn, customS);
		} else {
			this.refreshLabel = 'Refresh ' + luciIv + 's (LuCI)';
			poll.add(fn);
		}
	},

	render: function(data) {
		var self = this;
		var curState = data[0] || {};
		this.hist = (data[1] && Array.isArray(data[1].samples)) ? data[1].samples : [];
		this.sfpHist = (data[1] && data[1].sfp && typeof data[1].sfp === 'object') ? data[1].sfp : {};
		if (this.hist.length > 0)
			this.lastSeq = this.hist[this.hist.length - 1].seq;

		var toastEl = E('span', { class: 'onu-toast' }, '');
		var heroActions = this.buildHeroActions(toastEl);
		var isNat = (curState.backend === 'native');
		var hasFxs = nativeFxsPresent(curState);
		var heroSlot = E('div', {}), kpiSlot = E('div', {});
		var overviewPane = E('div', {}), sfpPane = E('div', {}), chartsPane = E('div', {});
		var serdesPane = E('div', {}), fxsPane = E('div', {});
		var ackSlot = E('div', {});
		var controlPane = E('div', { class: 'onu-root' }, [
			this.buildControlBoxes(function() { return curState; }, toastEl),
			ackSlot
		]);
		var panes = {
			overview: overviewPane, sfp: sfpPane, serdes: serdesPane,
			fxs: fxsPane, charts: chartsPane, control: controlPane
		};
		var slots = {
			hero: heroSlot, heroActions: heroActions, kpis: kpiSlot,
			overview: overviewPane, sfp: sfpPane, serdes: serdesPane,
			fxs: fxsPane, charts: chartsPane, acks: ackSlot
		};
		var tabs = this.buildTabs(panes, this.tabDefs(isNat, hasFxs));
		this.nativeHist = [];
		this.registerPoll(function(st) { curState = st; self.updateLive(slots, curState); });
		this.updateLive(slots, curState);

		var rootChildren = isNat
			? [heroSlot, kpiSlot, tabs, overviewPane, serdesPane, fxsPane, chartsPane]
			: [heroSlot, kpiSlot, tabs, overviewPane, sfpPane, chartsPane, controlPane];
		return E('div', { class: 'cbi-map' }, [
			E('h2', {}, isNat ? 'DG-GR6011 PON ONU' : 'SFP ONU'),
			E('div', { class: 'onu-root' }, rootChildren)
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
