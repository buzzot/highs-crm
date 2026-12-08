// Import a freight quote: drop / browse / paste a screenshot or paste text → AI reads it → check → save (optionally assign to a planned shipment).
(function () {
  var dlg = document.getElementById('qiDlg'); if (!dlg) return;
  var $ = function (id) { return document.getElementById(id); };
  var files = [], drop = $('qiDrop'), input = $('qiFile'), list = $('qiFiles'), text = $('qiText'), form = $('qiForm'), step1 = $('qiStep1');
  var MAX = 5;
  function renderFiles() {
    list.innerHTML = '';
    files.forEach(function (f, i) {
      var chip = document.createElement('span'); chip.className = 'qi-chip';
      var label = document.createElement('span'); label.textContent = f.name + ' · ' + Math.max(1, Math.round(f.size / 1024)) + ' KB'; chip.appendChild(label);
      var x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Remove');
      x.addEventListener('click', function (e) { e.stopPropagation(); files.splice(i, 1); renderFiles(); }); chip.appendChild(x);
      list.appendChild(chip);
    });
  }
  function add(fl) {
    Array.prototype.forEach.call(fl || [], function (f) {
      if (files.length >= MAX) return;
      if (!/^image\//.test(f.type) && !/\.(pdf|xlsx)$/i.test(f.name)) return;
      if (f.name === 'image.png' || !f.name) { try { f = new File([f], 'screenshot-' + Date.now() + '.png', { type: f.type || 'image/png' }); } catch (e) { /* keep original name */ } }
      files.push(f);
    });
    renderFiles();
  }
  function show(el, msg) { el.textContent = msg || ''; el.hidden = !msg; }
  function reset() { files = []; renderFiles(); text.value = ''; form.reset(); form.hidden = true; step1.hidden = false; show($('qiErr1')); show($('qiErr2')); syncFw(); }
  $('qiOpen').addEventListener('click', function () { reset(); dlg.showModal(); });
  dlg.addEventListener('click', function (e) { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  drop.addEventListener('click', function () { input.click(); });
  drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', function () { add(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { add(e.dataTransfer && e.dataTransfer.files); });
  // paste a screenshot (or text) anywhere in the open window
  document.addEventListener('paste', function (e) {
    if (!dlg.open || step1.hidden) return;
    var cd = e.clipboardData; if (!cd) return;
    if (cd.files && cd.files.length) { e.preventDefault(); add(cd.files); return; }
    if (document.activeElement !== text) { var t = cd.getData('text'); if (t) { e.preventDefault(); text.value = (text.value ? text.value + '\n' : '') + t; } }
  });
  $('qiRead').addEventListener('click', function () {
    show($('qiErr1'));
    if (!files.length && !text.value.trim()) return show($('qiErr1'), 'Drop a screenshot or file, or paste the quote text.');
    var b = this, label = b.textContent; b.disabled = true; b.textContent = 'Reading…';
    var fd = new FormData(); files.forEach(function (f) { fd.append('files', f); }); fd.append('text', text.value);
    fetch('/admin/logistics/quotes/import/read', { method: 'POST', body: fd }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) return show($('qiErr1'), j.error || 'Could not read it.');
      var f = j.fields || {};
      Object.keys(f).forEach(function (k) { if (form.elements[k]) form.elements[k].value = f[k] == null ? '' : f[k]; });
      $('qiSum').textContent = j.summary ? '✦ ' + j.summary : ''; $('qiSum').hidden = !j.summary;
      if (f.is_quote === false) show($('qiErr2'), 'AI did not find a price in this — check the fields or go back.');
      syncFw(); step1.hidden = true; form.hidden = false;
    }).catch(function () { show($('qiErr1'), 'Could not read it — check your connection and try again.'); }).then(function () { b.disabled = false; b.textContent = label; });
  });
  function syncFw() { $('qiFwNameWrap').hidden = !!$('qiFw').value; }
  $('qiFw').addEventListener('change', syncFw);
  $('qiBack').addEventListener('click', function () { form.hidden = true; step1.hidden = false; });
  form.addEventListener('submit', function (e) {
    e.preventDefault(); show($('qiErr2'));
    var b = $('qiSave'), label = b.textContent; b.disabled = true; b.textContent = 'Saving…';
    var fd = new FormData(form); files.forEach(function (f) { fd.append('files', f); });
    fetch('/admin/logistics/quotes/import', { method: 'POST', body: fd }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) return show($('qiErr2'), j.error || 'Could not save.'); // stay in the window: nothing typed is lost
      location.href = '/admin/logistics/quotes?msg=' + encodeURIComponent(j.msg || 'Quote saved.');
    }).catch(function () { show($('qiErr2'), 'Could not save — check your connection and try again.'); }).then(function () { b.disabled = false; b.textContent = label; });
  });
})();
