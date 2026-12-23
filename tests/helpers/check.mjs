export function makeCheck() {
  const t = { pass: 0, fail: 0 };
  t.check = (label, ok, extra) => {
    if (ok) { t.pass++; console.log(`  ok - ${label}`); }
    else { t.fail++; console.log(`  FAIL - ${label}${extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`); }
  };
  t.finish = () => { console.log(`\n${t.pass} passed, ${t.fail} failed`); if (t.fail) process.exit(1); };
  return t;
}
