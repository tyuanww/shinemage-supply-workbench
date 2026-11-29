/* global document, window, location, history, URLSearchParams, matchMedia, setTimeout, clearTimeout */

const day = '2026-11-29';
const buyer = { id: '0199f0a0-0000-7000-8000-000000000002', name: '采购甲' };
const admin = { id: '0199f0a0-0000-7000-8000-000000000001', name: '管理员' };
const party = { id: 'ui-demo-factory', displayName: '演示包装工厂' };
const receiver = { id: '0199f0a0-0000-7000-8000-000000000010', displayName: '我方仓库' };
const order = (key, suffix, nameRaw, barcodeRaw, qtyOrdered, owner, stage) => ({
  id: `ui-demo-line-${key}`, lane: 'finished', nameRaw, barcodeRaw, qtyOrdered, unit: '件', stage,
  po: { id: `ui-demo-po-${key}`, poRaw: `UI-DEMO-${suffix}` }, supplier: party, factory: party, receiver, buyer: owner,
  itemCodeRaw: key === 'buyer' ? 'UI-DEMO-ITEM-005' : null,
  origin: 'manual', batches: [],
});

// Five fixture order identities from fixtures/demo/frontend-closeout.sql. Dates and the split of UI-DEMO-005 are synthetic prototype facts.
const lines = [
  order('buyer', '005', '演示净润洁面乳', '2099000000101-1', 300, buyer, 'partially_received'),
  order('chase', '001', '演示净润洁面乳', '2099000000101', 1000, admin, 'awaiting_shipment'),
  order('arrival', '004', '演示净润洁面乳', '2099000000101', 800, admin, 'awaiting_receipt'),
  order('no-date', '002', '演示清润面霜', '2099000000200', 600, admin, 'awaiting_date'),
  order('pending', '003', '演示净润洁面乳渠道装', '2099000000101-1', 500, admin, 'no_batch'),
];

function batch(line, seq, plannedQty, dateBuyerConfirmed, status) {
  const item = {
    id: `${line.id}-batch-${seq}`, orderLineId: line.id, seq, plannedQty, dateBuyerConfirmed, status,
    receiverPartyId: receiver.id, origin: 'manual', shipments: [], receipts: [],
  };
  line.batches.push(item);
  return item;
}

function shipment(item, qty, shippedOn, owner, evidence) {
  item.shipments.push({ id: `${item.id}-shipment`, batchId: item.id, qty, shippedOn, source: 'manual', createdBy: owner.id,
    fulfillment: { kind: 'verified', unit: '件', evidence } });
}

function receipt(item, qty, receivedOn, evidence) {
  item.receipts.push({ id: `${item.id}-receipt`, batchId: item.id, qty, receivedOn, source: 'workbench', category: 'finished', createdBy: buyer.id,
    fulfillment: { kind: 'received', unit: '件', disposition: 'normal', evidence } });
}

const first = batch(lines[0], 1, 100, '2026-11-22', 'received');
shipment(first, 100, '2026-11-20', buyer, '演示发货凭据 S-005-01');
receipt(first, 100, '2026-11-22', '演示入库凭据 R-005-01');
const second = batch(lines[0], 2, 200, '2026-11-27', 'partially_received');
shipment(second, 120, '2026-11-25', buyer, '演示发货凭据 S-005-02');
receipt(second, 60, '2026-11-27', '演示入库凭据 R-005-02');
batch(lines[1], 1, 1000, '2026-11-28', 'confirmed');
shipment(batch(lines[2], 1, 800, day, 'shipped'), 800, day, admin, '合成发货凭据');
batch(lines[3], 1, 600, null, 'awaiting_date');

const stageLabel = {
  no_batch: '未建要货', awaiting_date: '待确认日期', awaiting_shipment: '待发货', awaiting_receipt: '待收货',
  partially_received: '部分收货', received: '已收货', confirmed: '已确认', shipped: '已发货',
};
const tone = { awaiting_date: 'neutral', awaiting_shipment: 'warning', awaiting_receipt: 'info', partially_received: 'info', received: 'success', confirmed: 'warning', shipped: 'info' };
const people = new Map([[buyer.id, buyer.name], [admin.id, admin.name]]);
const columns = [
  ['supplier', '供应商'], ['qtyOrdered', '采购数量'], ['receivedQty', '实收'], ['buyer', '负责人'],
];
const defaultColumns = columns.map(([key]) => key);
const $ = (selector) => document.querySelector(selector);
const listView = $('#list-view');
const detailView = $('#detail-view');
const filter = $('#filters').elements;
const previewDialog = $('#preview-dialog');
const noteDialog = $('#note-dialog');
const listContent = $('#list-content');
const inspector = $('#inspector');
const breadcrumb = $('#breadcrumb');
const mobileShell = matchMedia('(max-width: 880px)');
const desktopSplit = matchMedia('(min-width: 1080px)');
const mobileCards = matchMedia('(max-width: 630px)');
const formatter = new Intl.NumberFormat('zh-CN');
const viewer = { user: buyer, permissions: new Set(['records.write']) };
const state = { selected: new Set(), notes: [], inspected: lines[0].id, returnLine: null, openedFrom: null, noteFor: null };

const escapeText = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const number = (value) => formatter.format(value);
const date = (value) => value ?? '未填写';
const badge = (status) => `<span class="badge ${tone[status] ?? 'neutral'}">${stageLabel[status]}</span>`;
const sum = (items) => items.reduce((total, item) => total + item.qty, 0);
const canNote = () => viewer.permissions.has('records.write');

function fulfillment(item) {
  const shippedQty = sum(item.shipments);
  const receivedQty = sum(item.receipts);
  return { unshipped: Math.max(0, item.plannedQty - shippedQty), inTransit: Math.max(0, shippedQty - receivedQty), receivedQty };
}

function nextDue(line) {
  return line.batches.filter((item) => item.dateBuyerConfirmed && item.status !== 'received')
    .sort((a, b) => a.dateBuyerConfirmed.localeCompare(b.dateBuyerConfirmed))[0];
}

function overdueDays(item) {
  if (!item?.dateBuyerConfirmed) return 0;
  return Math.max(0, (Date.parse(day) - Date.parse(item.dateBuyerConfirmed)) / 86_400_000);
}

function route() {
  const [path, search = ''] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(search);
  const id = path?.startsWith('/lines/') ? path.slice('/lines/'.length) : null;
  return { params, line: lines.find((item) => item.id === id), detailRequested: Boolean(id), layout: params.get('layout') === 'b' ? 'b' : 'a' };
}

function url(params, line, item) {
  const address = new URLSearchParams(params);
  address.delete('focusBatch');
  if (item) address.set('focusBatch', String(item.seq));
  const query = address.toString();
  return `#/lines${line ? `/${line.id}` : ''}${query ? `?${query}` : ''}`;
}

function renderFilters(params) {
  filter.q.value = params.get('q') ?? '';
  filter.lane.value = params.get('lane') ?? 'all';
  filter.stage.value = params.get('stage') ?? 'all';
  filter.overdueOnly.checked = params.get('overdueOnly') === 'true';
  $('#clear').hidden = !['q', 'lane', 'stage', 'overdueOnly'].some((key) => params.has(key));
}

function filteredLines(params) {
  const q = (params.get('q') ?? '').toLowerCase();
  return lines.filter((line) => {
    const searchFields = [line.po.poRaw, line.nameRaw, line.itemCodeRaw, line.barcodeRaw];
    return (!q || searchFields.some((value) => value?.toLowerCase().includes(q)))
      && (!params.has('lane') || line.lane === params.get('lane'))
      && (!params.has('stage') || line.stage === params.get('stage'))
      && (params.get('overdueOnly') !== 'true' || overdueDays(nextDue(line)) > 0);
  });
}

function defaultsFor(current) {
  return mobileCards.matches || (current.layout === 'b' && desktopSplit.matches) ? ['buyer'] : defaultColumns;
}

function columnsFor(current) {
  const setting = current.params.get('cols');
  return setting === null ? defaultsFor(current) : defaultColumns.filter((key) => setting.split(',').includes(key));
}

function selectionUpdated(visible) {
  const active = state.selected.size > 0;
  $('#result-actions').hidden = active;
  $('#selection-actions').hidden = !active;
  $('#selection-count').textContent = active ? `已选 ${state.selected.size} 行` : '';
  listContent.querySelectorAll('[data-select-line]').forEach((item) => {
    item.checked = state.selected.has(item.dataset.selectLine);
    item.closest('[data-line-id]').classList.toggle('marked', item.checked);
  });
  listContent.querySelectorAll('[data-select-all]').forEach((box) => {
    box.checked = visible.length > 0 && visible.every((line) => state.selected.has(line.id));
    box.indeterminate = state.selected.size > 0 && !box.checked;
  });
}

function dueCell(line) {
  const due = nextDue(line);
  if (!due) return '<span class="muted">—</span>';
  const days = overdueDays(due);
  return `<span class="numeric">${due.dateBuyerConfirmed.slice(5)}</span>${days ? `<small class="overdue">逾期 ${days} 天</small>` : ''}`;
}

function identity(line, params) {
  return `<a class="line-link" href="${escapeText(url(params, line))}" data-open-line="${line.id}">${line.po.poRaw}</a>`;
}

function lineName(line) {
  return `<span>${line.nameRaw}</span><small class="muted order-code">${line.itemCodeRaw ?? line.barcodeRaw}</small>`;
}

function selectLine(line) {
  return `<input type="checkbox" aria-label="选择 ${line.po.poRaw}" data-select-line="${line.id}">`;
}

function previewButton(line, layout) {
  const current = layout === 'b' && desktopSplit.matches && state.inspected === line.id;
  return `<button type="button" class="preview-button" data-preview="${line.id}" aria-label="预览 ${line.po.poRaw}"${current ? ' aria-current="true"' : ''}>预览</button>`;
}

const cellOf = {
  supplier: (line) => line.supplier.displayName,
  qtyOrdered: (line) => number(line.qtyOrdered),
  receivedQty: (line) => number(line.batches.reduce((total, item) => total + fulfillment(item).receivedQty, 0)),
  buyer: (line) => line.buyer.name,
};

function table(visible, current) {
  const shown = columns.filter(([key]) => columnsFor(current).includes(key));
  return `<div class="table-scroll" role="region" aria-label="订单行表格" tabindex="0"><table class="order-table">
    <caption class="sr-only">订单行查询结果</caption><thead><tr>
    <th scope="col" class="select-col"><input type="checkbox" data-select-all aria-label="选择当前结果全部订单行"></th>
    <th scope="col" class="po-col">采购单号</th><th scope="col">品名</th><th scope="col">阶段</th><th scope="col">下一到货</th>
    ${shown.map(([key, label]) => `<th scope="col" class="extra-col col-${key}">${label}</th>`).join('')}
    <th scope="col"><span class="sr-only">操作</span></th>
    </tr></thead><tbody>${visible.map((line) => `<tr data-line-id="${line.id}" ${current.layout === 'b' && state.inspected === line.id ? 'class="inspected"' : ''}>
      <td class="select-col">${selectLine(line)}</td><th scope="row" class="po-col">${identity(line, current.params)}</th>
      <td class="name-col">${lineName(line)}</td><td>${badge(line.stage)}</td><td class="due-col">${dueCell(line)}</td>
      ${shown.map(([key]) => `<td class="extra-col col-${key}">${cellOf[key](line)}</td>`).join('')}
      <td>${previewButton(line, current.layout)}</td></tr>`).join('')}</tbody></table></div>`;
}

function cards(visible, current) {
  const shown = columns.filter(([key]) => columnsFor(current).includes(key));
  return `<div class="order-cards"><label class="mobile-select"><input type="checkbox" data-select-all> 选择当前结果全部订单行</label>
    ${visible.map((line) => `<article class="order-card" data-line-id="${line.id}">
    <div>${selectLine(line)}</div><div><h3>${identity(line, current.params)}</h3>${lineName(line)}
    <dl class="card-facts"><div><dt>下一到货</dt><dd>${dueCell(line)}</dd></div>${shown.map(([key, label]) => `<div><dt>${label}</dt><dd>${cellOf[key](line)}</dd></div>`).join('')}</dl></div>
    <div class="card-end">${badge(line.stage)}${previewButton(line, current.layout)}</div></article>`).join('')}</div>`;
}

function renderList(current) {
  renderFilters(current.params);
  for (const checkbox of $('#column-options').querySelectorAll('input')) checkbox.checked = columnsFor(current).includes(checkbox.value);
  const visible = filteredLines(current.params);
  for (const id of state.selected) if (!visible.some((line) => line.id === id)) state.selected.delete(id);
  if (!visible.some((line) => line.id === state.inspected)) state.inspected = visible[0]?.id;
  $('#count').textContent = `${visible.length} 行`;
  listContent.innerHTML = visible.length ? table(visible, current) + cards(visible, current)
    : `<div class="empty"><p>没有符合条件的订单行。</p><button type="button" data-clear-filters>清空筛选</button></div>`;
  $('#results-layout').classList.toggle('split', current.layout === 'b');
  selectionUpdated(visible);
  renderInspector(current, visible);
}

function renderInspector(current, visible) {
  inspector.hidden = current.layout !== 'b' || !desktopSplit.matches;
  if (inspector.hidden) return;
  const line = visible.find((line) => line.id === state.inspected);
  inspector.innerHTML = line ? preview(line, current.params, 'inspector') : '<p class="empty">筛选结果出现后可核对订单行。</p>';
}

function quantityGrid(metrics) {
  return `<dl class="quantity-grid">
    <div><dt>未发</dt><dd class="${metrics.unshipped ? 'risk' : ''}">${number(metrics.unshipped)} <small>件</small></dd></div>
    <div><dt>在途</dt><dd>${number(metrics.inTransit)} <small>件</small></dd></div>
    <div><dt>实收</dt><dd>${number(metrics.receivedQty)} <small>件</small></dd></div>
  </dl>`;
}

function orderQuantities(line) {
  if (!line.batches.length) return '<p class="muted">暂无批次交付数量。</p>';
  const totals = line.batches.map(fulfillment).reduce((result, fact) => ({
    unshipped: result.unshipped + fact.unshipped, inTransit: result.inTransit + fact.inTransit, receivedQty: result.receivedQty + fact.receivedQty,
  }), { unshipped: 0, inTransit: 0, receivedQty: 0 });
  return quantityGrid(totals);
}

function batchPreview(line, params) {
  if (!line.batches.length) return '<p class="muted">暂无要货批次。</p>';
  return line.batches.map((item) => `
    <article class="preview-batch"><div class="preview-batch-title"><h3>第 ${item.seq} 批</h3>${badge(item.status)}</div>
    <dl class="batch-facts"><div><dt>采购确认到货日</dt><dd>${date(item.dateBuyerConfirmed)}</dd></div><div><dt>计划</dt><dd>${number(item.plannedQty)} 件</dd></div></dl>
    ${quantityGrid(fulfillment(item))}
    <a class="text-link" href="${escapeText(url(params, line, item))}" data-open-line="${line.id}" data-batch="${item.seq}">查看第 ${item.seq} 批 <span aria-hidden="true">→</span></a></article>`).join('');
}

function preview(line, params, surface) {
  const drawer = surface === 'drawer';
  const due = nextDue(line);
  const headingId = drawer ? 'preview-title' : 'inspector-title';
  return `<header class="${drawer ? 'drawer-header' : 'inspector-header'}"><div>
    <${drawer ? 'h1' : 'h2'} id="${headingId}">${line.po.poRaw} 预览</${drawer ? 'h1' : 'h2'}>
    <p class="muted">${line.nameRaw} · ${line.buyer.name}</p></div>
    ${drawer ? '<button type="button" class="close" data-close="preview-dialog" aria-label="关闭订单行预览" autofocus>×</button>' : ''}</header>
    <div class="${drawer ? 'drawer-body' : 'inspector-body'}"><section class="preview-summary" aria-label="订单行交付汇总">
    <div class="subheading"><h${drawer ? '2' : '3'}>订单行交付</h${drawer ? '2' : '3'}>${badge(line.stage)}</div>
    <p class="summary-meta">采购 ${number(line.qtyOrdered)} 件 · 下一到货 ${due ? `${due.dateBuyerConfirmed}（第 ${due.seq} 批）` : '未填写'}${overdueDays(due) ? ` <span class="overdue">逾期 ${overdueDays(due)} 天</span>` : ''}</p>
    ${orderQuantities(line)}</section>
    <section class="preview-batches" aria-label="要货批次"><h${drawer ? '2' : '3'}>要货批次 <span class="muted">${line.batches.length}</span></h${drawer ? '2' : '3'}>
    ${batchPreview(line, params)}</section></div>
    <footer class="${drawer ? 'drawer-footer' : 'inspector-footer'}">
    <a class="button primary" href="${escapeText(url(params, line))}" data-open-line="${line.id}">打开订单行详情 <span aria-hidden="true">→</span></a></footer>`;
}

function recordTable(item) {
  const sourceLabels = { manual: '手工', workbench: '工作台登记', srm: 'SRM', factory_report_adopted: '采纳代工厂出货' };
  const rows = [...item.shipments.map((entry) => ({ ...entry, kind: '发货', on: entry.shippedOn })),
    ...item.receipts.map((entry) => ({ ...entry, kind: '收货', on: entry.receivedOn }))];
  if (!rows.length) return '<p class="muted">本批暂无发货或收货记录。</p>';
  return `<div class="record-list">${rows.map((entry) => `<div class="record-row"><strong>${entry.kind} ${number(entry.qty)} 件</strong>
    <span class="numeric">${entry.on}</span><span>${sourceLabels[entry.source]} · ${people.get(entry.createdBy)}</span><span class="evidence">${entry.fulfillment.evidence}</span></div>`).join('')}</div>`;
}

function batchDetail(line, item, selectedBatch) {
  const isTarget = selectedBatch === item.seq;
  return `<article class="batch-detail" data-detail-batch="${item.seq}" tabindex="-1"${isTarget ? ' data-target-batch' : ''}>
    <div class="section-heading"><h3>第 ${item.seq} 批</h3>${badge(item.status)}</div>
    <dl class="batch-facts"><div><dt>采购确认到货日</dt><dd>${date(item.dateBuyerConfirmed)}</dd></div><div><dt>计划</dt><dd>${number(item.plannedQty)} 件</dd></div></dl>
    ${quantityGrid(fulfillment(item))}
    <details class="record-details"${isTarget ? ' open' : ''}><summary>发收记录与来源</summary>${recordTable(item)}
    <p class="muted">批次来源 · ${item.origin === 'manual' ? '手工建批' : '采购导入'}。此单暂无关联原表。</p></details>
    <details class="record-details"><summary>查看第 ${item.seq} 批时间线</summary>${timeline(line, item)}</details></article>`;
}

function timeline(line, batchScope) {
  const notes = batchScope ? [] : state.notes.filter((entry) => entry.orderLineId === line.id).map((entry) => ({
    label: '订单行备注（演示）', on: entry.at, actor: people.get(entry.createdBy), text: entry.text,
  }));
  const records = (batchScope ? [batchScope] : line.batches).flatMap((item) => [
    ...item.shipments.map((entry) => ({ label: `第 ${item.seq} 批发货 · ${number(entry.qty)} 件`, on: entry.shippedOn, actor: people.get(entry.createdBy), text: entry.fulfillment.evidence })),
    ...item.receipts.map((entry) => ({ label: `第 ${item.seq} 批收货 · ${number(entry.qty)} 件`, on: entry.receivedOn, actor: people.get(entry.createdBy), text: entry.fulfillment.evidence })),
  ]).sort((a, b) => b.on.localeCompare(a.on));
  const events = [...notes.reverse(), ...records];
  if (!events.length) return '<p class="muted">暂无时间线记录。</p>';
  return `<ol class="timeline">${events.map((entry) => `<li><div><strong>${entry.label}</strong><span class="muted numeric">${entry.on} · ${entry.actor}</span></div><p>${escapeText(entry.text)}</p></li>`).join('')}</ol>`;
}

function renderDetail(line, params) {
  const selectedBatch = Number(params.get('focusBatch'));
  const due = nextDue(line);
  const listHref = escapeText(url(params));
  detailView.innerHTML = `<a class="return" href="${listHref}" data-return>← 返回跟进中心</a>
    <section class="panel detail-identity" aria-labelledby="detail-title">
    <div class="detail-heading"><div><div class="hgroup"><h1 id="detail-title" tabindex="-1">${line.po.poRaw}</h1>${badge(line.stage)}</div><p>${line.nameRaw}</p></div>
    ${canNote() ? '<button type="button" class="primary" id="write-note" data-write-note>记跟进</button>' : ''}</div>
    <dl class="detail-facts"><div><dt>线别</dt><dd>成品线</dd></div><div><dt>负责人</dt><dd>${line.buyer.name}</dd></div>
    <div><dt>供应商</dt><dd>${line.supplier.displayName}</dd></div><div><dt>采购数量</dt><dd>${number(line.qtyOrdered)} 件</dd></div>
    <div><dt>订单行下一到货</dt><dd>${due ? `${due.dateBuyerConfirmed} · 第 ${due.seq} 批` : '未填写'}</dd></div></dl></section>
    <div class="detail-layout"><section class="panel detail-panel" aria-labelledby="batches-title">
    <div class="section-heading"><h2 id="batches-title">批次 <span class="muted">${line.batches.length}</span></h2></div>
    ${line.batches.length ? line.batches.map((item) => batchDetail(line, item, selectedBatch)).join('') : '<p class="muted">暂无要货批次。</p>'}</section>
    <section class="panel detail-panel" aria-labelledby="timeline-title"><div class="section-heading"><h2 id="timeline-title">订单行时间线</h2></div>${timeline(line)}</section></div>`;
}

function render() {
  const current = route();
  const listHref = escapeText(url(current.params));
  for (const button of document.querySelectorAll('[data-layout]')) button.setAttribute('aria-pressed', button.dataset.layout === current.layout);
  const isDetail = current.detailRequested;
  breadcrumb.innerHTML = isDetail ? `<a href="${listHref}" data-return>跟进中心</a><span aria-hidden="true">/</span><a href="${escapeText(location.hash)}" aria-current="page">${current.line?.po.poRaw ?? '订单行详情'}</a>`
    : `<a href="${listHref}" aria-current="page">跟进中心</a>`;
  for (const item of document.querySelectorAll('.sidebar [data-return]')) item.href = url(current.params);
  listView.hidden = isDetail;
  detailView.hidden = !isDetail;
  if (!isDetail) renderList(current);
  if (isDetail && current.line) renderDetail(current.line, current.params);
  if (isDetail && !current.line) detailView.innerHTML = `<div class="panel empty"><h1>找不到订单行</h1><a href="${listHref}" data-return>返回跟进中心</a></div>`;
}

function updateAddress(address, replace = false) {
  if (location.hash !== address) history[replace ? 'replaceState' : 'pushState'](null, '', address);
  render();
}

function focusReturnedLine() {
  const id = state.returnLine;
  if (!id) return;
  const targets = listContent.querySelectorAll(`[data-open-line="${id}"]`);
  const original = Array.from(targets).find((item) => item.getClientRects().length);
  (original ?? $('#results')).focus();
  state.returnLine = null;
  state.openedFrom = null;
}

function filtersChanged(clear = false) {
  const { params } = route();
  const values = { q: filter.q.value.trim(), lane: filter.lane.value, stage: filter.stage.value, overdueOnly: filter.overdueOnly.checked ? 'true' : '' };
  Object.entries(values).forEach(([key, value]) => {
    if (clear || !value || value === 'all') params.delete(key);
    else params.set(key, value);
  });
  state.selected.clear();
  updateAddress(url(params));
}

function openDetail(line, sequence) {
  const current = route();
  if (!current.detailRequested) state.openedFrom = url(current.params);
  state.returnLine = line.id;
  state.inspected = line.id;
  if (previewDialog.open) previewDialog.close();
  updateAddress(url(current.params, line, line.batches.find((item) => item.seq === Number(sequence))));
  const focused = $('[data-target-batch]') ?? $('#detail-title');
  focused?.focus();
}

function openPreview(line) {
  const current = route();
  state.inspected = line.id;
  if (current.layout === 'b' && desktopSplit.matches) {
    const visible = filteredLines(current.params);
    for (const row of listContent.querySelectorAll('tr[data-line-id]')) row.classList.toggle('inspected', row.dataset.lineId === line.id);
    for (const button of listContent.querySelectorAll('tr [data-preview]')) {
      if (button.dataset.preview === line.id) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    renderInspector(current, visible);
    inspector.querySelector('h2')?.setAttribute('tabindex', '-1');
    inspector.querySelector('h2')?.focus({ preventScroll: true });
    return;
  }
  previewDialog.innerHTML = preview(line, current.params, 'drawer');
  previewDialog.showModal();
}

function showNotice(text) {
  const notice = $('#notice');
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(showNotice.timer);
  showNotice.timer = setTimeout(() => { notice.hidden = true; }, 4500);
}

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#theme').setAttribute('aria-pressed', dark);
  $('#theme').textContent = dark ? '浅色' : '深色';
}

function placeBreadcrumb() {
  if (mobileShell.matches) $('#main').prepend(breadcrumb);
  else $('.topbar-end').before(breadcrumb);
}

$('#column-options').innerHTML += columns.map(([key, label]) => `<label><input type="checkbox" value="${key}">${label}</label>`).join('');
$('#filters').addEventListener('submit', (event) => { event.preventDefault(); filtersChanged(); });
$('#filters').addEventListener('change', (event) => { if (event.target.name !== 'q') filtersChanged(); });
$('#clear-selection').addEventListener('click', () => {
  state.selected.clear();
  selectionUpdated(filteredLines(route().params));
  $('#column-settings summary').focus();
});
$('#column-options').addEventListener('change', () => {
  const current = route();
  const selected = Array.from($('#column-options').querySelectorAll(':checked'), (item) => item.value);
  const defaults = defaultsFor(current);
  if (selected.length === defaults.length && defaults.every((key) => selected.includes(key))) current.params.delete('cols');
  else current.params.set('cols', selected.join(','));
  updateAddress(url(current.params));
});
listContent.addEventListener('change', (event) => {
  const item = event.target;
  const visible = filteredLines(route().params);
  if (item.hasAttribute('data-select-all')) for (const line of visible) {
    if (item.checked) state.selected.add(line.id);
    else state.selected.delete(line.id);
  }
  const id = item.dataset.selectLine;
  if (id) {
    if (item.checked) state.selected.add(id);
    else state.selected.delete(id);
  }
  selectionUpdated(visible);
});

$('#note-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('#note-text').value.trim();
  const line = state.noteFor;
  if (!line || !text) {
    $('#note-text').setCustomValidity('请输入跟进内容。');
    $('#note-text').reportValidity();
    return;
  }
  state.notes.push({ id: `demo-note-${state.notes.length + 1}`, orderLineId: line.id, batchId: null, kind: 'note', text, createdBy: viewer.user.id, at: day });
  noteDialog.close();
  renderDetail(line, route().params);
  $('#write-note')?.focus({ preventScroll: true });
  showNotice('已保存演示跟进，可在订单行时间线查看。');
});
$('#note-text').addEventListener('input', (event) => event.target.setCustomValidity(''));

// One delegated route handler keeps the file URL directly navigable without a server.
document.addEventListener('click', (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const control = event.target.closest('button, a');
  if (!control) return;
  const current = route();
  if (control.matches('.skip')) {
    event.preventDefault();
    $('#main').focus();
  } else if (control.dataset.layout) {
    current.params.set('layout', control.dataset.layout);
    updateAddress(url(current.params, current.line, current.line?.batches.find((item) => item.seq === Number(current.params.get('focusBatch')))), true);
  } else if (control.hasAttribute('data-return')) {
    event.preventDefault();
    if (current.detailRequested && state.openedFrom === control.getAttribute('href')) history.back();
    else {
      updateAddress(url(current.params));
      focusReturnedLine();
    }
  } else if (control.dataset.openLine) {
    event.preventDefault();
    openDetail(lines.find((line) => line.id === control.dataset.openLine), control.dataset.batch);
  } else if (control.dataset.preview) {
    control.focus({ preventScroll: true });
    openPreview(lines.find((line) => line.id === control.dataset.preview));
  } else if (control.dataset.close) {
    document.getElementById(control.dataset.close).close();
  } else if (control.hasAttribute('data-write-note') && current.line && canNote()) {
    state.noteFor = current.line;
    $('#note-form').reset();
    $('#note-text').setCustomValidity('');
    $('#note-scope').textContent = `${current.line.po.poRaw} · 订单行备注`;
    noteDialog.showModal();
  } else if (control.id === 'clear' || control.hasAttribute('data-clear-filters')) {
    filtersChanged(true);
    filter.q.focus();
  } else if (control.id === 'theme') {
    setTheme(document.documentElement.dataset.theme !== 'dark');
  }
});

window.addEventListener('popstate', () => {
  if (location.hash === '#main') return;
  if (previewDialog.open) previewDialog.close();
  render();
  if (!route().detailRequested) focusReturnedLine();
});
for (const breakpoint of [desktopSplit, mobileCards]) {
  breakpoint.addEventListener('change', () => { if (!route().detailRequested) renderList(route()); });
}
mobileShell.addEventListener('change', placeBreadcrumb);
placeBreadcrumb();
const brandDirectory = location.protocol === 'file:' ? '../../../apps/web/public/' : '/';
for (const img of document.querySelectorAll('[data-brand-image]')) img.src = brandDirectory + img.dataset.brandImage;
setTheme(matchMedia('(prefers-color-scheme: dark)').matches);
if (!location.hash) history.replaceState(null, '', '#/lines');
render();
