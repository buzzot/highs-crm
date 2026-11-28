// Groups a document's text sections for printing: "Payment terms" + "Payment schedule" become one Payment box,
// "Bank details" becomes a box of label / value rows, and neighbouring boxes sit side by side. Used by the PDF and the print view.
const has = t => t != null && String(t).trim() !== '';

export function bankRows(text) {
  return String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^([^:]{1,32}):\s*(.+)$/.exec(l);
    return m ? { k: m[1], v: m[2] } : { k: '', v: l };
  });
}

/** → [{ kind: 'pay', heading, lead, sub } | { kind: 'text', heading, text }]  (plain blocks, no boxes) */
export function layoutSections(sections) {
  const list = (sections || []).filter(s => has(s.text));
  const terms = list.find(s => s.heading === 'Payment terms'), sched = list.find(s => s.heading === 'Payment schedule');
  const out = []; let payDone = false;
  for (const s of list) {
    if (s === terms || s === sched) {
      if (payDone) continue; payDone = true;
      out.push({ kind: 'pay', heading: 'Payment', lead: terms ? String(terms.text).trim() : null, sub: sched ? String(sched.text).trim() : null });
    } else out.push({ kind: 'text', heading: s.heading, text: String(s.text) });
  }
  return out;
}
