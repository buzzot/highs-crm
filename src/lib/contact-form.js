// Pure form check for a company contact person (no database)
const s = (v, n) => String(v ?? '').trim().slice(0, n);
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Clean and check the form of one person. */
export function contactBody(b) {
  const v = { name: s(b.name, 120), title: s(b.title, 120), email: s(b.email, 200).toLowerCase(), phone: s(b.phone, 60), wechat: s(b.wechat, 80) };
  const errors = {};
  if (!v.name) errors.name = 'Enter the name.';
  if (v.email && !EMAIL.test(v.email)) errors.email = 'That email address does not look right.';
  return { values: v, error: Object.values(errors)[0] || null };
}
