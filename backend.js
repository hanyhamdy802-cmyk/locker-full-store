/* ============================================================
   LOCKER backend layer
   - No keys in config.js  -> local demo mode (this device only):
     orders / reservation / sold / draw codes / search all work
     and persist in localStorage, so the full flow can be tried.
   - Supabase keys present -> real server mode: products, settings
     and orders live in Supabase; every phone sees the same store;
     ordering goes through the atomic place_order() RPC so two
     customers can never reserve the same one-of-one piece.
   Pure logic is exported (window.LOCKER_LOGIC / module.exports)
   so tests/logic.test.js can simulate it under Node.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- pure logic (tested) ---------- */
  function normalizePhone(raw) {
    return String(raw || '').replace(/[\s-]/g, '').replace(/^\+20/, '0').replace(/^0020/, '0');
  }
  function validEgyptPhone(raw) { return /^01[0125]\d{8}$/.test(normalizePhone(raw)); }

  function filterProducts(products, opts) {
    opts = opts || {};
    var q = String(opts.query || '').trim().toLowerCase();
    return (products || []).filter(function (p) {
      if (opts.cat && opts.cat !== 'الكل' && p.cat !== opts.cat) return false;
      if (opts.size && opts.size !== 'الكل' && String(p.size) !== String(opts.size)) return false;
      if (opts.onlyAvailable && p.status !== 'available') return false;
      if (q) {
        var hay = (p.name + ' ' + p.code + ' ' + p.cat + ' ' + p.size + ' ' + (p.desc || '')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  /* Reserve a piece for a pending order. Returns {ok,error,order}. */
  function placeOrder(state, input, now, holdMinutes) {
    now = now || Date.now();
    var p = (state.products || []).find(function (x) { return x.id === input.productId; });
    if (!p) return { ok: false, error: 'القطعة مش موجودة' };
    expireReservations(state, now);
    if (p.status === 'sold') return { ok: false, error: 'القطعة دي اتباعت خلاص' };
    if (p.status === 'reserved') return { ok: false, error: 'القطعة محجوزة لطلب تاني دلوقتي' };
    if (!input.name || input.name.trim().length < 2) return { ok: false, error: 'الاسم ناقص' };
    if (!validEgyptPhone(input.phone)) return { ok: false, error: 'رقم موبايل مصري مش صح' };
    if (!input.address || input.address.trim().length < 8) return { ok: false, error: 'العنوان ناقص' };
    state.orders = state.orders || [];
    var seq = state.orders.reduce(function (m, o) { return Math.max(m, o.orderNo || 0); }, 0) + 1;
    var order = {
      id: 'ord-' + now.toString(36) + '-' + seq,
      orderNo: seq,
      productId: p.id, productName: p.name, productCode: p.code,
      drawCode: p.code, /* the printed piece code IS the draw code */
      size: p.size, price: p.price, ship: state.ship || 0,
      total: p.price + (state.ship || 0),
      name: input.name.trim(), phone: normalizePhone(input.phone),
      address: input.address.trim(),
      status: 'pending', createdAt: now,
      expiresAt: now + (holdMinutes || 120) * 60000
    };
    p.status = 'reserved'; p.reservedUntil = order.expiresAt;
    state.orders.push(order);
    return { ok: true, order: order };
  }

  /* Pending orders whose hold died release their piece automatically. */
  function expireReservations(state, now) {
    now = now || Date.now();
    var freed = 0;
    (state.orders || []).forEach(function (o) {
      if (o.status === 'pending' && o.expiresAt && o.expiresAt <= now) {
        o.status = 'expired'; freed++;
        var p = (state.products || []).find(function (x) { return x.id === o.productId; });
        if (p && p.status === 'reserved') { p.status = 'available'; delete p.reservedUntil; }
      }
    });
    return freed;
  }

  function setOrderStatus(state, orderId, next, now) {
    var o = (state.orders || []).find(function (x) { return x.id === orderId; });
    if (!o) return { ok: false, error: 'الطلب مش موجود' };
    var p = (state.products || []).find(function (x) { return x.id === o.productId; });
    if (next === 'confirmed') {
      if (o.status !== 'pending') return { ok: false, error: 'الطلب مش معلّق' };
      o.status = 'confirmed'; o.confirmedAt = now || Date.now();
      if (p) { p.status = 'sold'; delete p.reservedUntil; }
    } else if (next === 'delivered') {
      if (o.status !== 'confirmed') return { ok: false, error: 'أكّد الطلب الأول' };
      o.status = 'delivered'; o.deliveredAt = now || Date.now();
      if (p) p.status = 'sold';
    } else if (next === 'cancelled') {
      if (o.status === 'delivered') return { ok: false, error: 'طلب اتسلّم ما يتلغيش' };
      o.status = 'cancelled';
      if (p && p.status !== 'sold') { p.status = 'available'; delete p.reservedUntil; }
      else if (p && p.status === 'sold') { p.status = 'available'; }
    } else return { ok: false, error: 'حالة مش معروفة' };
    recount(state);
    return { ok: true, order: o };
  }

  function recount(state) {
    var sold = (state.products || []).filter(function (p) { return p.status === 'sold'; }).length;
    state.soldCount = sold;
    return sold;
  }

  /* Draw page runs on real codes: confirmed = registered, delivered = counted. */
  function drawCodes(state) {
    return (state.orders || [])
      .filter(function (o) { return o.status === 'confirmed' || o.status === 'delivered'; })
      .map(function (o) {
        return { code: o.drawCode, status: o.status, orderNo: o.orderNo,
                 counted: o.status === 'delivered' };
      });
  }

  function whatsappMessage(order, storeName) {
    return 'طلب جديد من ' + (storeName || 'LOCKER') + ' 🛒\n'
      + 'رقم الطلب: #' + order.orderNo + '\n'
      + 'القطعة: ' + order.productName + '\n'
      + 'الكود: ' + order.productCode + ' (كود السحب)\n'
      + 'المقاس: ' + order.size + '\n'
      + 'السعر: ' + order.price + ' جنيه + شحن ' + order.ship
      + ' = الإجمالي ' + order.total + ' جنيه كاش عند الاستلام\n'
      + 'الاسم: ' + order.name + '\nالموبايل: ' + order.phone
      + '\nالعنوان: ' + order.address;
  }

  var LOGIC = { normalizePhone: normalizePhone, validEgyptPhone: validEgyptPhone,
    filterProducts: filterProducts, placeOrder: placeOrder,
    expireReservations: expireReservations, setOrderStatus: setOrderStatus,
    recount: recount, drawCodes: drawCodes, whatsappMessage: whatsappMessage };
  if (typeof module !== 'undefined' && module.exports) { module.exports = LOGIC; return; }
  global.LOCKER_LOGIC = LOGIC;

  /* ---------- browser layer ---------- */
  var CFG = global.LOCKER_CONFIG || {};
  var REMOTE = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);
  var HOLD = CFG.holdMinutes || 120;
  var ORDERS_LS = 'locker-orders-v1';
  var orders = [];
  try { orders = JSON.parse(localStorage.getItem(ORDERS_LS)) || []; } catch (e) { orders = []; }
  var adminToken = sessionStorage.getItem('locker-sb-token') || '';
  var filter = { query: '', size: 'الكل' };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function saveOrders() { try { localStorage.setItem(ORDERS_LS, JSON.stringify(orders)); } catch (e) {} }
  function state() { return { products: S.products, orders: orders, ship: S.ship }; }
  function syncCounters() {
    var sold = recount(state());
    /* draw counter follows real sold pieces once orders exist */
    if (orders.length) { S.sold = sold; S.remaining = Math.max(0, S.total - sold); }
  }

  /* ----- Supabase REST (no SDK: keeps first load light) ----- */
  function sb(path, opts) {
    opts = opts || {};
    var headers = { apikey: CFG.supabaseAnonKey,
      Authorization: 'Bearer ' + (opts.admin && adminToken ? adminToken : CFG.supabaseAnonKey),
      'Content-Type': 'application/json' };
    if (opts.prefer) headers.Prefer = opts.prefer;
    return fetch(CFG.supabaseUrl.replace(/\/$/, '') + path,
      { method: opts.method || 'GET', headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined })
      .then(function (r) {
        return r.text().then(function (tx) {
          var data = null; try { data = tx ? JSON.parse(tx) : null; } catch (e) {}
          if (!r.ok) throw new Error((data && (data.message || data.hint)) || ('HTTP ' + r.status));
          return data;
        });
      });
  }
  function rowToProduct(r) {
    return { id: r.id, name: r.name, cat: r.cat, price: r.price, size: r.size,
      code: r.code, status: r.status, img: r.img,
      imgs: Array.isArray(r.imgs) && r.imgs.length ? r.imgs : [{ src: r.img, label: 'واجهة' }],
      meas: r.meas || '', desc: r.desc || '',
      reservedUntil: r.reserved_until ? Date.parse(r.reserved_until) : undefined,
      hang: !!(r.fit && r.fit.hang), fitScale: r.fit && r.fit.fitScale,
      fitDy: r.fit && r.fit.fitDy, anchor: r.fit && r.fit.anchor, ar: r.fit && r.fit.ar };
  }
  function productToRow(p) {
    return { id: p.id, name: p.name, cat: p.cat, price: p.price, size: p.size,
      code: p.code, status: p.status === 'reserved' ? 'reserved' : p.status,
      img: p.img, imgs: productPhotos(p), meas: p.meas || '', desc: p.desc || '',
      fit: { hang: !!p.hang, fitScale: p.fitScale, fitDy: p.fitDy, anchor: p.anchor, ar: p.ar },
      updated_at: new Date().toISOString() };
  }
  function loadRemote() {
    return Promise.all([
      sb('/rest/v1/products?select=*&order=code.asc'),
      sb('/rest/v1/settings?id=eq.1&select=data'),
      sb('/rest/v1/public_draw_codes?select=*').catch(function () { return []; })
    ]).then(function (res) {
      if (res[0] && res[0].length) S.products = res[0].map(rowToProduct);
      if (res[1] && res[1][0] && res[1][0].data) {
        var d = res[1][0].data, keepPass = S.passHash;
        ['cats','remaining','total','sold','prizeName','prizeVal','winners','ship','wa','open','texts','policy']
          .forEach(function (k) { if (d[k] !== undefined) S[k] = d[k]; });
        S.passHash = keepPass;
      }
      global.__lockerDrawCodes = res[2] || [];
      render(); renderDrawCodes(); buildSizeOptions();
    }).catch(function (e) {
      toast('مش قادر أوصل للسيرفر — شغال بالنسخة المحفوظة (' + e.message + ')');
    });
  }
  var syncT = null;
  function syncRemote() {
    if (!REMOTE) return;
    if (!adminToken) return; /* customer devices never write products/settings */
    clearTimeout(syncT);
    syncT = setTimeout(function () {
      uploadDataUrlPhotos().then(function () {
        var settings = { cats: S.cats, remaining: S.remaining, total: S.total, sold: S.sold,
          prizeName: S.prizeName, prizeVal: S.prizeVal, winners: S.winners,
          ship: S.ship, wa: S.wa, open: S.open, texts: S.texts, policy: S.policy };
        return Promise.all([
          sb('/rest/v1/settings', { method: 'POST', admin: true,
            prefer: 'resolution=merge-duplicates', body: [{ id: 1, data: settings }] }),
          sb('/rest/v1/products', { method: 'POST', admin: true,
            prefer: 'resolution=merge-duplicates', body: S.products.map(productToRow) })
        ]);
      }).then(function () { toast('اتحفظ على السيرفر ✅ العميل هيشوفه من أي موبايل'); })
        .catch(function (e) { toast('الحفظ على السيرفر فشل: ' + e.message); });
    }, 600);
  }
  /* photos added from the phone are data URLs -> upload to Storage */
  function uploadDataUrlPhotos() {
    if (!adminToken) return Promise.resolve();
    var jobs = [];
    S.products.forEach(function (p) {
      productPhotos(p).forEach(function (ph, i) {
        if (/^data:image\//.test(ph.src)) {
          jobs.push(dataUrlToBlob(ph.src).then(function (blob) {
            var ext = blob.type.indexOf('png') > -1 ? 'png' : 'webp';
            var path = p.id + '-' + Date.now() + '-' + i + '.' + ext;
            return fetch(CFG.supabaseUrl.replace(/\/$/, '') +
              '/storage/v1/object/product-images/' + path,
              { method: 'POST', headers: { apikey: CFG.supabaseAnonKey,
                  Authorization: 'Bearer ' + adminToken, 'Content-Type': blob.type },
                body: blob })
              .then(function (r) { if (!r.ok) throw new Error('رفع الصورة فشل'); })
              .then(function () {
                var url = CFG.supabaseUrl.replace(/\/$/, '') +
                  '/storage/v1/object/public/product-images/' + path;
                if (i === 0) p.img = url;
                p.imgs[i] = { src: url, label: ph.label };
              });
          }));
        }
      });
    });
    return Promise.all(jobs);
  }
  function dataUrlToBlob(d) {
    var parts = d.split(','), mime = /:(.*?);/.exec(parts[0])[1];
    var bin = atob(parts[1]), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return Promise.resolve(new Blob([arr], { type: mime }));
  }

  /* ----- search + size filter (1000 one-size pieces need it) ----- */
  var origVisible = global.visibleProducts;
  global.visibleProducts = function () {
    return filterProducts(origVisible(), filter);
  };
  function buildSizeOptions() {
    var sel = $('lkSize'); if (!sel) return;
    var sizes = [];
    S.products.forEach(function (p) { if (sizes.indexOf(String(p.size)) === -1) sizes.push(String(p.size)); });
    sel.innerHTML = '<option value="الكل">كل المقاسات</option>' + sizes.sort()
      .map(function (s) { return '<option' + (filter.size === s ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('');
  }
  function injectFilterBar() {
    var stage = $('railStage'); if (!stage || $('lkFilter')) return;
    var bar = document.createElement('div');
    bar.id = 'lkFilter';
    bar.style.cssText = 'display:flex;gap:8px;padding:8px 14px;max-width:640px;margin:0 auto;width:100%;box-sizing:border-box';
    bar.innerHTML = '<input id="lkSearch" type="search" placeholder="🔎 دوّر باسم القطعة أو الكود…" '
      + 'style="flex:1;min-width:0;padding:10px 12px;border:1px solid #ddd;border-radius:999px;font:inherit">'
      + '<select id="lkSize" aria-label="فلتر المقاس" '
      + 'style="padding:10px;border:1px solid #ddd;border-radius:999px;font:inherit;background:#fff"></select>';
    stage.parentNode.insertBefore(bar, stage);
    var deb = null;
    $('lkSearch').addEventListener('input', function () {
      clearTimeout(deb);
      var v = this.value;
      deb = setTimeout(function () { filter.query = v; railPos = 0; render(); }, 160);
    });
    $('lkSize').addEventListener('change', function () {
      filter.size = this.value; railPos = 0; render();
    });
    buildSizeOptions();
  }

  /* ----- draw page: real registered codes ----- */
  function renderDrawCodes() {
    var host = $('sec-draw'); if (!host) return;
    var box = $('lkDrawCodes');
    if (!box) {
      box = document.createElement('div'); box.id = 'lkDrawCodes';
      box.style.cssText = 'margin-top:16px;text-align:right';
      host.appendChild(box);
    }
    var codes = REMOTE && global.__lockerDrawCodes
      ? global.__lockerDrawCodes.map(function (r) {
          return { code: r.draw_code, counted: r.status === 'delivered' }; })
      : drawCodes(state());
    box.innerHTML = '<h3>🎟️ أكواد مسجّلة في السحب (' + codes.length + ')</h3>'
      + (codes.length
        ? '<p class="sub">' + codes.map(function (c) {
            return esc(c.code) + (c.counted ? ' ✅ اتحسب' : ' ⏳ مستني التسليم'); }).join(' · ') + '</p>'
        : '<p class="sub">لسه مفيش أكواد مؤكدة — الكود بيتسجّل أول ما الطلب يتأكد، وبيتحسب في السحب لما يتسلّم.</p>');
  }

  /* ----- admin: orders panel + Supabase login ----- */
  var STATUS_AR = { pending: '⏳ معلّق (محجوزة)', confirmed: '✅ مؤكد (اتباعت)',
    delivered: '🚚 اتسلّم (الكود اتحسب)', cancelled: '❌ ملغي', expired: '⌛ الحجز مات واتحررت' };
  function renderOrders() {
    var host = $('lkOrders'); if (!host) return;
    expireReservations(state(), Date.now()); saveOrders(); syncCounters();
    var list = orders.slice().sort(function (a, b) { return b.orderNo - a.orderNo; });
    host.innerHTML = (REMOTE
      ? '<p class="sub">' + (adminToken
          ? '🟢 متصل بالسيرفر — الطلبات والتعديلات بتتحفظ وتظهر لكل العملاء.'
          : '🔴 وضع السيرفر شغال بس لسه ما دخلتش بحساب الأدمن — سجّل دخول عشان تشوف الطلبات وتحفظ التعديلات.') + '</p>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">'
        + '<input id="lkAdminEmail" type="email" placeholder="إيميل الأدمن" style="flex:1;min-width:150px;padding:10px;border:1px solid #ddd;border-radius:12px;font:inherit">'
        + '<input id="lkAdminPass" type="password" placeholder="كلمة سر حساب Supabase" style="flex:1;min-width:150px;padding:10px;border:1px solid #ddd;border-radius:12px;font:inherit">'
        + '<button class="btn" id="lkAdminLogin" style="width:auto">دخول السيرفر</button></div>'
      : '<p class="sub">🟡 وضع تجريبي محلي: الطلبات دي محفوظة على الجهاز ده بس. '
        + 'حط مفاتيح Supabase في config.js عشان تبقى على سيرفر حقيقي وكل موبايل يشوف نفس المتجر.</p>')
      + (list.length ? list.map(function (o) {
          return '<div class="prow"><div class="grow"><b>طلب #' + o.orderNo + ' — ' + esc(o.productName)
            + ' (' + esc(o.drawCode) + ' · مقاس ' + esc(o.size) + ')</b>'
            + '<span>' + esc(o.name) + ' · ' + esc(o.phone) + ' · ' + esc(o.address) + '</span>'
            + '<span>الإجمالي ' + o.total + ' جنيه كاش · ' + STATUS_AR[o.status] + '</span></div>'
            + (o.status === 'pending'
              ? '<button class="mini" data-ord-ok="' + o.id + '">تأكيد البيع</button>'
                + '<button class="mini danger" data-ord-no="' + o.id + '">إلغاء وتحرير</button>' : '')
            + (o.status === 'confirmed'
              ? '<button class="mini" data-ord-del="' + o.id + '">تم التسليم</button>'
                + '<button class="mini danger" data-ord-no="' + o.id + '">إلغاء</button>' : '')
            + '</div>';
        }).join('') : '<p class="sub">لسه مفيش طلبات.</p>');
    var login = $('lkAdminLogin');
    if (login) login.onclick = adminLogin;
    host.querySelectorAll('[data-ord-ok]').forEach(function (b) {
      b.onclick = function () { changeOrder(b.dataset.ordOk, 'confirmed'); }; });
    host.querySelectorAll('[data-ord-del]').forEach(function (b) {
      b.onclick = function () { changeOrder(b.dataset.ordDel, 'delivered'); }; });
    host.querySelectorAll('[data-ord-no]').forEach(function (b) {
      b.onclick = function () { changeOrder(b.dataset.ordNo, 'cancelled'); }; });
  }
  function changeOrder(id, next) {
    if (REMOTE && adminToken) {
      var fn = next === 'confirmed' ? 'confirm_order'
        : next === 'delivered' ? 'deliver_order' : 'cancel_order';
      sb('/rest/v1/rpc/' + fn, { method: 'POST', admin: true, body: { p_order_id: id } })
        .then(function () { return loadRemoteOrders(); })
        .then(function () { renderOrders(); render(); renderDrawCodes(); })
        .catch(function (e) { toast(e.message); });
      return;
    }
    var r = setOrderStatus(state(), id, next, Date.now());
    if (!r.ok) { toast(r.error); return; }
    saveOrders(); save(); renderOrders(); render(); renderDrawCodes();
    toast(next === 'confirmed' ? 'اتأكد البيع وكود السحب اتسجّل 🎟️'
      : next === 'delivered' ? 'اتسلّم — الكود اتحسب في السحب ✅' : 'اتلغى والقطعة اتحررت');
  }
  function loadRemoteOrders() {
    if (!REMOTE || !adminToken) return Promise.resolve();
    return sb('/rest/v1/orders?select=*&order=order_no.desc', { admin: true })
      .then(function (rows) {
        orders = (rows || []).map(function (r) {
          return { id: r.id, orderNo: r.order_no, productId: r.product_id,
            productName: r.product_name, productCode: r.product_code,
            drawCode: r.draw_code, size: r.size, price: r.price, ship: r.ship,
            total: r.total, name: r.customer_name, phone: r.phone,
            address: r.address, status: r.status,
            createdAt: Date.parse(r.created_at),
            expiresAt: r.expires_at ? Date.parse(r.expires_at) : 0 };
        });
        return loadRemote();
      });
  }
  function adminLogin() {
    var email = $('lkAdminEmail').value.trim(), pass = $('lkAdminPass').value;
    fetch(CFG.supabaseUrl.replace(/\/$/, '') + '/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { apikey: CFG.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, password: pass }) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d.access_token) throw new Error(d.error_description || d.msg || 'الدخول فشل');
        adminToken = d.access_token;
        sessionStorage.setItem('locker-sb-token', adminToken);
        toast('دخلت السيرفر ✅');
        return loadRemoteOrders();
      })
      .then(function () { renderOrders(); render(); })
      .catch(function (e) { toast(e.message); });
  }
  function injectOrdersPanel() {
    var tabs = $('adminTabs'); if (!tabs || $('lkOrdersTab')) return;
    var btn = document.createElement('button');
    btn.id = 'lkOrdersTab'; btn.dataset.p = 'orders';
    btn.innerHTML = '<span class="ic">🧾</span>الطلبات';
    tabs.insertBefore(btn, tabs.children[1] || null);
    var panel = document.createElement('div');
    panel.className = 'apanel'; panel.id = 'panel-orders';
    panel.innerHTML = '<h3 class="admin-sec-title">🧾 الطلبات المسجّلة</h3><div id="lkOrders"></div>';
    var productsPanel = $('panel-products');
    productsPanel.parentNode.insertBefore(panel, productsPanel.nextSibling);
    btn.addEventListener('click', function () { renderOrders(); });
  }

  /* ----- order flow: record first, then WhatsApp ----- */
  function wireOrder() {
    var confirmBtn = $('ordConfirm'); if (!confirmBtn) return;
    confirmBtn.onclick = function () {
      var name = $('ordName').value.trim(), addr = $('ordAddr').value.trim();
      var phone = normalizePhone($('ordPhone').value);
      if (!curProduct || curProduct.status !== 'available' || !S.open) {
        $('ordErr').textContent = t('ordErrUnavailable'); return;
      }
      if (name.length < 2 || !validEgyptPhone(phone) || addr.length < 8) {
        $('ordErr').textContent = t('ordErrFill'); return;
      }
      var wa = String(CFG.whatsapp || S.wa || '').replace(/\D/g, '');
      if (wa.length < 10) { $('ordErr').textContent = t('ordErrNoWa'); return; }
      confirmBtn.disabled = true;
      var done = function (order) {
        var msg = whatsappMessage(order, CFG.storeName);
        var win = window.open('https://wa.me/' + wa + '?text=' + encodeURIComponent(msg), '_blank');
        endHold(true); render(); renderDrawCodes();
        toast(win ? 'اتسجّل طلبك #' + order.orderNo + ' والقطعة اتمسكت ليك ✅ ابعت رسالة واتساب عشان نأكد'
                  : 'اتسجّل طلبك #' + order.orderNo + ' ✅ افتح واتساب وابعتلنا رقم الطلب');
        confirmBtn.disabled = false;
      };
      var fail = function (m) { confirmBtn.disabled = false; $('ordErr').textContent = m; };
      if (REMOTE) {
        sb('/rest/v1/rpc/place_order', { method: 'POST', body: {
          p_product_id: curProduct.id, p_name: name, p_phone: phone,
          p_address: addr, p_hold_minutes: HOLD } })
          .then(function (r) {
            var o = Array.isArray(r) ? r[0] : r;
            if (!o || o.ok === false) { fail(o && o.error === 'unavailable'
              ? 'القطعة دي اتحجزت أو اتباعت قبل ما تأكد — شوف غيرها'
              : 'الطلب ما اتسجلش، جرّب تاني'); loadRemote(); return; }
            curProduct.status = 'reserved';
            done({ orderNo: o.order_no, productName: curProduct.name,
              productCode: curProduct.code, size: curProduct.size,
              price: o.price, ship: o.ship, total: o.total,
              name: name, phone: phone, address: addr });
            loadRemote();
          })
          .catch(function (e) { fail(e.message); loadRemote(); });
      } else {
        var r = placeOrder(state(),
          { productId: curProduct.id, name: name, phone: phone, address: addr },
          Date.now(), HOLD);
        if (!r.ok) { fail(r.error); return; }
        saveOrders(); save(); done(r.order);
      }
    };
  }

  /* ----- boot ----- */
  var origSave = global.save;
  global.save = function () { origSave(); syncRemote(); };
  expireReservations(state(), Date.now()); saveOrders(); syncCounters();
  injectFilterBar(); injectOrdersPanel(); wireOrder(); renderDrawCodes(); render();
  setInterval(function () {
    if (expireReservations(state(), Date.now())) { saveOrders(); save(); render(); renderOrders(); }
  }, 60000);
  if (REMOTE) { sb('/rest/v1/rpc/expire_reservations',{method:'POST',body:{}}).catch(function(){}).then(loadRemote); if (adminToken) loadRemoteOrders().then(renderOrders); }
  global.LOCKER_BACKEND = { remote: REMOTE, orders: function () { return orders; },
    renderOrders: renderOrders, loadRemote: loadRemote };
})(typeof window !== 'undefined' ? window : this);
