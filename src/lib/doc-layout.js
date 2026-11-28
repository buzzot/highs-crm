// Groups a document's text sections for printing: "Payment terms" + "Payment schedule" become one Payment box,
// "Bank details" becomes a box of label / value rows, and neighbouring boxes sit side by side. Used by the PDF and the print view.
const has = t => t != null && String(t).trim() !== '';

export function bankRows(text) {
  return String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^([^:]{1,32}):\s*(.+)$/.exec(l);
    return m ? { k: m[1], v: m[2] } : { k: '', v: l };
  });
}

/** → [{ kind: 'row', boxes: [{ heading, lead?, sub?, rows? }] } | { kind: 'text', heading, text }] */
export function layoutSections(sections) {
  const list = (sections || []).filter(s => has(s.text));
  const find = h => list.find(s => s.heading === h);
  const terms = find('Payment terms'), sched = find('Payment schedule'), bank = find('Bank details');
  const out = []; let payDone = false;
  const pushBox = box => { const last = out[out.length - 1]; if (last && last.kind === 'row' && last.boxes.length < 2) last.boxes.push(box); else out.push({ kind: 'row', boxes: [box] }); };
  for (const s of list) {
    if (s === terms || s === sched) {
      if (payDone) continue; payDone = true;
      pushBox({ heading: 'Payment', lead: terms ? String(terms.text).trim() : null, sub: sched ? String(sched.text).trim() : null });
    } else if (s === bank) pushBox({ heading: 'Bank details', rows: bankRows(s.text) });
    else out.push({ kind: 'text', heading: s.heading, text: String(s.text) });
  }
  return out;
}
