'use strict';
'require baseclass';
'require rpc';

var callStatus = rpc.declare({ object: 'luci.onu', method: 'status', expect: {} });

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

function normBiasMa(v) {
	var n = toFiniteNum(v);
	if (n == null)
		return null;
	return (n > 500) ? (n / 1000) : n;
}

function fmtRate(kbps) {
	var n = toFiniteNum(kbps);
	if (n == null)
		return '—';
	return (n >= 1000) ? ((n / 1000).toFixed(2) + ' Mbps') : (Math.round(n) + ' kbps');
}

function row(label, value) {
	return E('tr', { class: 'tr' }, [
		E('td', { class: 'td left', width: '33%' }, label),
		E('td', { class: 'td left' }, value)
	]);
}

function badge(text, cls) {
	return E('span', { class: 'label ' + (cls || '') }, text);
}

function progressbar(used, total) {
	if (!total || total <= 0)
		return '—';
	var pct = Math.max(0, Math.min(100, Math.floor((used / total) * 100)));
	var title = (used / 1024).toFixed(1) + ' MiB / ' + (total / 1024).toFixed(1) + ' MiB (' + pct + '%)';
	return E('div', { class: 'cbi-progressbar', title: title }, [
		E('div', { style: 'width:' + pct + '%' })
	]);
}

function fmtOptics(o) {
	if (!o)
		return '—';
	var rxn = toFiniteNum(o.rx), txn = toFiniteNum(o.tx);
	var rx = (rxn != null) ? rxn.toFixed(2) + ' dBm' : 'No Signal';
	var tx = (txn != null) ? txn.toFixed(2) + ' dBm' : 'Off';
	var b = normBiasMa(o.b);
	var bStr = (b != null) ? b.toFixed(2) + ' mA' : '—';
	var tn = toFiniteNum(o.t), socn = toFiniteNum(o.soc);
	var t = (tn != null) ? tn.toFixed(1) + ' °C' : '—';
	var soc = (socn != null) ? socn.toFixed(1) + ' °C' : '—';
	return 'RX ' + rx + ' / TX ' + tx + '  •  Bias ' + bStr + '  •  Mod ' + t + ' / SoC ' + soc;
}

function fmtEpon(e) {
	if (!e)
		return '—';
	var f = prop(e, 'f', []), ll = prop(e, 'll', []), s = prop(e, 's', []);
	var link = at(f, 0, 0) ? 'Active' : (at(f, 6, 0) ? 'Signal' : 'Down');
	var llid = at(ll, 0, 0) ? ('LLID 0x' + Number(at(ll, 1, 0)).toString(16)) : 'Unregistered';
	return link + '  •  ' + llid + '  •  OAM ' + at(s, 0, '—') + ' (' + at(s, 3, '—') + ')';
}

function fmtStatusCell(st, m, t) {
	var sl = prop(prop(t, 'sys', {}), 'sl', [-1, -1, -1]);
	var clk = prop(t, 'clk', []);
	var d = prop(m, 'ddm', {});
	var rSlot = at(sl, 0, -1), cSlot = at(sl, 1, -1);
	var slotLabel = (rSlot < 0) ? 'SLOT ?' : ('SLOT ' + rSlot + (rSlot === cSlot ? ' COMMITTED' : ' TRIAL'));
	var model = prop(d, 'vendor', '') ? (d.vendor + ' ' + prop(d, 'part', '')) : prop(st, 'onu_ip', '—');
	return E('span', {}, [
		badge(st.online ? 'ONLINE' : 'OFFLINE', st.online ? 'success' : 'warning'),
		' ',
		badge(slotLabel, 'notice'),
		' ',
		badge(at(clk, 0, 0) ? ('CLK S' + at(clk, 2, 0)) : 'CLK UNSYNCED', at(clk, 0, 0) ? 'important' : 'warning'),
		'  ' + model + ' (' + prop(st, 'onu_ip', '—') + ')'
	]);
}

function fmtSfpDdm(d, st) {
	if (!prop(d, 'ok', 0))
		return '';
	var rxn = toFiniteNum(d.rx), txn = toFiniteNum(d.tx);
	var bn = toFiniteNum(d.b), tn = toFiniteNum(d.t);
	var rx = (rxn != null) ? rxn.toFixed(2) + ' dBm' : '—';
	var tx = (txn != null) ? txn.toFixed(2) + ' dBm' : '—';
	var b = (bn != null) ? bn.toFixed(2) + ' mA' : '—';
	var t = (tn != null) ? tn.toFixed(1) + ' °C' : '—';
	return '  RX ' + rx + ' / TX ' + tx + '  •  ' + b + '  •  ' + t + '  •  ' + fmtRate(at(st, 4, 0)) + ' / ' + fmtRate(at(st, 5, 0));
}

function fmtSfpRow(p) {
	var id = prop(p, 'id', {}), d = prop(p, 'ddm', {}), st = prop(p, 'st', []);
	var up = prop(p, 'state', '') === 'up' && !!prop(p, 'carrier', 0);
	var mod = prop(id, 'vendor', '') ? (id.vendor + ' ' + prop(id, 'part', '')).trim() : 'Transceiver';
	var spd = prop(p, 'speed', 0) > 0 ? (p.speed + 'M ' + prop(p, 'duplex', '').toUpperCase()) : prop(p, 'state', 'down').toUpperCase();
	return row(prop(p, 'name', 'sfp').toUpperCase() + ' (' + mod + ')', E('span', {}, [
		badge(spd.trim(), up ? 'success' : 'warning'),
		fmtSfpDdm(d, st)
	]));
}

function uwToDbm(uw) {
	var n = toFiniteNum(uw);
	if (n == null || n <= 0)
		return '—';
	return (10 * Math.log(n / 1000) / Math.LN10).toFixed(2) + ' dBm';
}

function isNativeDdmUninit(d) {
	if (!d)
		return false;
	return toFiniteNum(d.temp_mc) === 0 && toFiniteNum(d.vcc_mv) === 0 &&
		toFiniteNum(d.rx_uw) === 0 && toFiniteNum(d.tx_uw) === 0 &&
		toFiniteNum(d.bias_ma) === 0;
}

function fmtNativeOptics(d) {
	if (!d)
		return '—';
	if (isNativeDdmUninit(d))
		return E('span', { title: 'Check hg323dac-bosa / init_from_bin' }, [
			badge('DDM Uninit', 'warning'),
			'  Uninitialized (check hg323dac-bosa / init_from_bin)'
		]);
	var tn = toFiniteNum(d.temp_mc);
	var vn = toFiniteNum(d.vcc_mv);
	var bn = toFiniteNum(d.bias_ma);
	var t = (tn != null) ? (tn / 1000).toFixed(1) + ' °C' : '—';
	var v = (vn != null) ? (vn / 1000).toFixed(2) + ' V' : '—';
	var b = (bn != null) ? bn.toFixed(1) + ' mA' : '—';
	return 'RX ' + uwToDbm(d.rx_uw) + ' / TX ' + uwToDbm(d.tx_uw) + '  •  ' + b + '  •  ' + v + '  •  ' + t;
}

function cleanLine(v) {
	var s = String(v || '').trim();
	return s ? s.split(/[\r\n]/)[0].trim() : '—';
}

function rxInt(txt, re) {
	var m = String(txt || '').match(re);
	return m ? Number(m[1]) : 0;
}

function rxStr(txt, re) {
	var m = String(txt || '').match(re);
	return m ? m[1] : '';
}

function fmtNativePonBadges(n) {
	var laserOn = prop(n, 'laser', '0') === '1';
	var oamdUp = !!prop(n, 'oamd_running', false);
	var mode = (prop(n, 'mode', '') || 'EPON').toUpperCase();
	var ep = prop(prop(n, 'debugfs', {}), 'epon_status', '');
	var kids = [
		badge(mode, 'notice'), ' ',
		badge(oamdUp ? 'OAMD UP' : 'OAMD STOPPED', oamdUp ? 'success' : 'warning'), ' ',
		badge(laserOn ? 'LASER ON' : 'LASER OFF', laserOn ? 'success' : 'warning')
	];
	if (rxInt(ep, /\brx_sync\s+([0-9]+)/))
		kids.push(' ', badge('RX SYNC', 'success'));
	return E('span', {}, kids);
}

function fmtNativeEponSummary(n) {
	var ep = prop(prop(n, 'debugfs', {}), 'epon_status', '');
	var sig = rxInt(ep, /\bsignal_detect\s+([0-9]+)/) ? 'Signal OK' : 'No Signal';
	var valid = rxInt(ep, /\bvalid\s+([0-9]+)/);
	var llid = valid ? ('LLID ' + (rxStr(ep, /\bllid\s+(0x[0-9a-fA-F]+)/) || '—')) : 'Unregistered';
	var dereg = rxInt(ep, /\bdereg=([0-9]+)/);
	return sig + '  •  ' + llid + '  •  Dereg ' + dereg;
}

function fmtNativePon0(p0, wan) {
	var up = prop(p0, 'operstate', '') === 'up';
	var wanUp = !!(wan && wan.up);
	var kids = [
		badge(up ? 'UP' : 'DOWN', up ? 'success' : 'warning'),
		'  RX ' + prop(p0, 'rx_packets', 0) + ' / TX ' + prop(p0, 'tx_packets', 0) + ' pkts'
	];
	if (wan) {
		kids.push('  •  WAN ', badge(wanUp ? 'UP' : 'DOWN', wanUp ? 'success' : 'warning'));
		if (wan.ipv4_addr)
			kids.push('  ' + wan.ipv4_addr);
	}
	return E('span', {}, kids);
}

function fmtNativeFxsSummary(fxs) {
	var st = cleanLine(fxs.state);
	var lf = cleanLine(fxs.linefeed);
	var hk = cleanLine(fxs.hook);
	var fw = cleanLine(fxs.fw_ver);
	var ok = (lf !== '—' && lf.indexOf('DISABLED') !== 0);
	return E('span', {}, [
		badge(lf !== '—' ? lf : st, ok ? 'success' : 'notice'),
		'  ' + st + '  •  ' + hk + '  •  FW ' + fw
	]);
}

function renderNativeOverview(st) {
	var n = prop(st, 'native', {});
	var sys = prop(n, 'sys', null);
	var rows = [
		row('PON Status', fmtNativePonBadges(n)),
		row('EPON / OAM', fmtNativeEponSummary(n)),
		row('Optical DDM (gn25l95)', fmtNativeOptics(prop(n, 'ddm', null))),
		row('pon0 / WAN', fmtNativePon0(prop(n, 'pon0', {}), prop(n, 'wan', null)))
	];
	if (sys && sys.mem_total > 0) {
		var avail = Number(sys.mem_available || sys.mem_free || 0);
		var used = Math.max(0, Number(sys.mem_total) - avail);
		rows.push(row('Memory Used', progressbar(used / 1024, Number(sys.mem_total) / 1024)));
	}
	if (n.fxs && n.fxs.present)
		rows.push(row('FXS Port (PEF32001)', fmtNativeFxsSummary(n.fxs)));
	return E('table', { class: 'table' }, rows);
}

return baseclass.extend({
	title: _('PON / ONU Status'),

	load: function() {
		return L.resolveDefault(callStatus(), null);
	},

	render: function(st) {
		if (st && st.backend === 'native')
			return renderNativeOverview(st);
		if (!st || (!st.telem && !st.daemon))
			return E('div', { class: 'cbi-section' }, 'onud collector is not running.');

		var t = prop(st, 'telem', {}), m = prop(st, 'meta', {});
		var uni = prop(prop(t, 'sw', {}), 'uni', []);
		var mem = prop(prop(t, 'sys', {}), 'mem', []);
		var rateStr = (uni.length > 6) ? ('RX ' + fmtRate(at(uni, 5, 0)) + '  /  TX ' + fmtRate(at(uni, 6, 0))) : '—';
		var memUsed = Math.max(0, at(mem, 0, 0) - at(mem, 1, 0));

		var rows = [
			row('ONU Status (sfp1)', fmtStatusCell(st, m, t)),
			row('EPON / OAM', fmtEpon(prop(t, 'epon', null))),
			row('ONU Optics & Thermal', fmtOptics(prop(t, 'opt', null))),
			row('ONU UNI Throughput', rateStr),
			row('ONU Memory Used', progressbar(memUsed, at(mem, 0, 0))),
			row('ONU Firmware', prop(m, 'fw', '—'))
		];
		(prop(st, 'sfp', []) || []).forEach(function(p) {
			if (p && p.name && p.name !== 'sfp1')
				rows.push(fmtSfpRow(p));
		});
		return E('table', { class: 'table' }, rows);
	}
});
